import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { ConfirmDialog } from "../components/dialog/ConfirmDialog";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { raiseError } from "../components/alerts/raiseError";
import { useDialogAction } from "../components/dialog/dialogHooks";
import { PairingCode } from "../components/text/PairingCode";
import { ActionableError } from "../errors/actionableError";
import { useHeldGuard, useLeaveGuard, useUnsavedChanges } from "../components/dialog/UnsavedChanges";
import { focusAfterModalCloses } from "../components/focus/modalFocus";
import { OFFICIAL_ORIGIN } from "../settings/directManager";
import { FormCard } from "../components/card/FormCard";
import { PasteButton } from "../components/controls/PasteButton";
import { Dialog } from "../components/dialog/Dialog";
import { TextInput } from "../components/form/TextInput";
import { StatusBadge } from "../components/status/StatusBadge";
import { TextTabStrip } from "../components/tabs/TextTabStrip";
import type { PlainMessageKey, Translate } from "../i18n/catalog";
import { InlinePath } from "../i18n/InlinePath";
import { InlineReference } from "../i18n/InlineReference";
import { Message, useT } from "../i18n/react";
import type { DirectFailure, DirectReply, RemoteDaemonEntry, RemoteDaemonsCapability, RemoteDaemonStatus } from "../platform";
import { Button, ModalStatusIcon, Spinner, TabPanel, Tabs } from "../primitives";
import { SettingRow } from "../settings/SettingRow";
import { useRemoteDevices } from "./RemoteDevices";

type Direct = NonNullable<RemoteDaemonsCapability["direct"]>;
type Target = Extract<DirectReply, { kind: "target" }>;

const reasons = {
  invalid: "remoteDaemons.direct.invalid",
  incompatible: "daemon.direct_incompatible",
  offline: "remoteDaemons.direct.offline",
  network: "remoteDaemons.direct.network",
  timeout: "remoteDaemons.direct.timeout",
  permission: "remoteDaemons.direct.permission",
  key: "remoteDaemons.direct.key",
  mismatch: "remoteDaemons.direct.mismatch",
  expired: "remoteDaemons.direct.expired",
  rejected: "remoteDaemons.direct.rejected",
  revoked: "remoteDaemons.direct.revoked",
  cancelled: "daemon.direct_cancelled",
  limited: "settings.direct.limited",
  disabled: "daemon.direct_disabled",
  internal: "error.unexpected.summary",
  replay_blocked: "remoteDaemons.direct.replayBlocked",
  ssh_unavailable: "remoteDaemons.direct.sshUnavailable",
} as const satisfies Record<DirectFailure, PlainMessageKey>;

function reasonOf(error: unknown): DirectFailure {
  return typeof error === "string" && Object.hasOwn(reasons, error) ? error as DirectFailure : "internal";
}

// Only the closed set of shell reasons may reach a reportable error.
function actionFailure(t: Translate, reason: DirectFailure): Error {
  return reason === "internal" ? new Error("direct.internal") : new ActionableError(t(reasons[reason]), "none");
}

function focusDevice() {
  focusAfterModalCloses(() => document.querySelector<HTMLElement>('[data-region="devices"] header button, [data-region="devices"] button'));
}

function DirectError({ reason, onClose, onAgain }: { reason: DirectFailure; onClose: () => void; onAgain?: () => void }) {
  const t = useT();
  return <Dialog alert title={t("remoteDaemons.direct.failure")} headerLeading={<ModalStatusIcon status="danger" />} onClose={onClose}
    footer={<Button autoFocus variant="primary" onPress={onAgain ?? onClose}>{t(onAgain ? "remoteDaemons.direct.again" : "common.close")}</Button>}>
    <p className="text-sm">{t(reasons[reason])}</p>
  </Dialog>;
}

const cancelPairing = {
  title: "remoteDaemons.direct.cancelTitle",
  message: "remoteDaemons.direct.cancelMessage",
  confirm: "remoteDaemons.direct.cancel",
  keep: "remoteDaemons.direct.keep",
} as const;

function Pair({ direct, id = null, onCancel, modal = false, onBusy, scope }: { scope?: object; direct: Direct; id?: string | null; onCancel: () => void; modal?: boolean; onBusy?: (busy: boolean) => void }) {
  const t = useT();
  const { paired } = useRemoteDevices();
  const [link, setLink] = useState("");
  const [target, setTarget] = useState<Target>();
  const [failure, setFailure] = useState<DirectFailure>();
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState<string>();
  const active = useRef<string | undefined>(undefined);
  const field = useRef<HTMLDivElement>(null);
  const alerts = useSyncExternalStore(errorAlerts.subscribe, errorAlerts.getSnapshot);
  const restoreField = useRef(false);
  useEffect(() => {
    if (restoreField.current && alerts.length === 0) {
      restoreField.current = false;
      focusAfterModalCloses(() => field.current?.querySelector("input"));
    }
  }, [alerts]);

  const discard = () => {
    const token = active.current;
    active.current = undefined;
    if (token) void direct({ kind: "cancel", token }).catch(() => {});
  };
  const reset = () => {
    discard();
    setTarget(undefined);
    setBusy(false);
    onBusy?.(false);
    setCode(undefined);
  };
  useEffect(() => discard, [direct]);
  const guard = useHeldGuard();
  const [ownScope] = useState(() => ({}));
  const pairing = scope ?? ownScope;
  useUnsavedChanges({ unsaved: busy, saving: false, discard: reset, scope: pairing, question: cancelPairing });
  const close = () => {
    reset();
    onCancel();
    focusDevice();
  };
  const failed = (token: string, error: unknown) => {
    if (active.current !== token) return;
    reset();
    const reason = reasonOf(error);
    if (reason === "internal") {
      restoreField.current = true;
      raiseError(new Error("direct.internal"), { title: t("remoteDaemons.direct.failure") });
    } else setFailure(reason);
  };
  useEffect(() => {
    if (!target) return;
    const token = active.current;
    const timer = setTimeout(() => { if (token) failed(token, "expired"); }, Math.min(120000, target.expiresAt + 30000 - Date.now()));
    return () => clearTimeout(timer);
  }, [target]);

  const edit = (value: string) => {
    discard();
    setTarget(undefined);
    setFailure(undefined);
    setLink(value);
  };
  const inspect = (value: string) => {
    if (!value.trim() || active.current || busy) return;
    const token = crypto.randomUUID();
    active.current = token;
    void direct({ kind: "inspect", token, id, uri: value.trim() }).then((reply) => {
      if (active.current !== token) return;
      if (reply.kind === "target") setTarget(reply);
      else failed(token, "invalid");
    }, (error: unknown) => failed(token, error));
  };
  const paste = (value: string) => { edit(value); inspect(value); };
  const request = async (token: string) => {
    setLink("");
    setBusy(true);
    onBusy?.(true);
    const waiting = await direct({ kind: "start", token });
    if (active.current !== token) return;
    if (waiting.kind !== "waiting") return failed(token, "invalid");
    setCode(waiting.code);
    const result = await direct({ kind: "wait", token });
    if (active.current !== token) return;
    if (result.kind !== "paired") return failed(token, "invalid");
    active.current = undefined;
    onBusy?.(false);
    setBusy(false);
    await paired(result.id);
    if (id) onCancel();
    focusDevice();
  };
  const submit = () => {
    if (busy) return;
    if (!target) return inspect(link);
    const token = active.current;
    if (token) void request(token).catch((error: unknown) => failed(token, error));
  };
  const status = code ? t("remoteDaemons.direct.waiting") : t("remoteDaemons.direct.sending");
  const body = <>
    <StatusAnnouncer text={busy ? [status, code?.split("").join(" ")].join(" ") : target?.name} />
    {busy && target ? (
      <div className="flex flex-col items-center gap-4 py-3 text-center text-sm">
        <div className="flex items-center gap-2 font-medium"><Spinner size="sm" />{status}</div>
        {code && <>
          <p><Message id="remoteDaemons.direct.compare" params={{ host: <InlineReference dir="auto" wrap>{target.name}</InlineReference> }} /></p>
          <PairingCode code={code} />
        </>}
      </div>
    ) : <div ref={field} className="flex flex-col gap-4" onPaste={(event) => {
      if (!(event.target instanceof HTMLInputElement)) return;
      event.preventDefault();
      paste(event.clipboardData.getData("text/plain"));
    }}>
      <TextInput autoFocus ltrValue type="password" label={t("remoteDaemons.direct.link")} value={link} onChange={edit} placeholder={t(modal ? "common.paste" : "remoteDaemons.direct.placeholder")}
        description={<Message id="remoteDaemons.direct.instructions" params={{ path: <InlinePath steps={[t("rail.settings"), t("settings.section.access"), t("settings.direct.label"), t("settings.direct.pair")]} /> }} />}
        trailing={<PasteButton failedText={t("remoteDaemons.direct.pasteFailed")} variant="secondary" onPaste={paste} />} />
      {target && <div className="flex flex-col gap-2 text-sm [overflow-wrap:anywhere]">
        <div className="font-medium text-start"><bdi>{target.name}</bdi></div>
        <p className="text-app-muted">{target.origin === OFFICIAL_ORIGIN
          ? t("remoteDaemons.direct.officialNetwork")
          : <Message id="settings.direct.network" params={{ origin: <InlineReference monospace dir="ltr" wrap>{target.origin}</InlineReference> }} />}</p>
        <p>{t("remoteDaemons.direct.storage")}</p>
      </div>}
    </div>}
  </>;
  const cancel = <Button key={busy ? "stop" : "cancel"} autoFocus={busy} size="sm" variant="secondary" onPress={!id && busy ? reset : close}>{t(busy ? "remoteDaemons.direct.cancel" : "common.cancel")}</Button>;
  const send = !busy && <Button type="submit" variant="primary" size="sm" disabled={!link.trim()}>{t(target ? "remoteDaemons.direct.send" : "remoteDaemons.direct.review")}</Button>;
  const dismiss = () => {
    setFailure(undefined);
    focusAfterModalCloses(() => field.current?.querySelector("input"));
  };
  return <>
    {modal ? <Dialog title={t("remoteDaemons.direct.again")} onClose={() => busy && guard ? guard.run(close, pairing) : close()} onSubmit={submit} footer={<>{cancel}{send}</>}>{body}</Dialog>
      : <form className="flex flex-col gap-5" onSubmit={(event) => { event.preventDefault(); submit(); }}>
        <FormCard>{body}</FormCard>
        <div className="flex flex-wrap gap-2">{send}{cancel}</div>
      </form>}
    {failure && <DirectError reason={failure} onClose={dismiss} onAgain={failure === "expired" ? dismiss : undefined} />}
  </>;
}

export function AddRoutes({ direct, children, onCancel }: { direct: Direct; children: React.ReactNode; onCancel: () => void }) {
  const t = useT();
  const [route, setRoute] = useState("direct");
  const [busy, setBusy] = useState(false);
  const leave = useLeaveGuard();
  const guard = useHeldGuard();
  const [scope] = useState(() => ({}));
  return (
    <Tabs variant="underline" selectedKey={route} onSelectionChange={(next) => {
      if (busy && next !== route && guard) guard.run(() => setRoute(next), scope);
      else setRoute(next);
    }} className="gap-6">
      <TextTabStrip label={t("remoteDaemons.direct.available")} underline="groove" tabs={[{ id: "direct", label: t("settings.direct.label") }, { id: "ssh", label: t("remoteDaemons.direct.ssh") }]} />
      <TabPanel id="direct" className="mt-0 p-0"><Pair direct={direct} scope={scope} onCancel={() => leave(onCancel)} onBusy={setBusy} /></TabPanel>
      <TabPanel id="ssh" keepMounted hidden={route !== "ssh"} className="mt-0 p-0">{children}</TabPanel>
    </Tabs>
  );
}

export function SavedRoutes({ entry, direct, status, onAddSsh, addSshRef }: { addSshRef: React.RefObject<HTMLButtonElement | null>; entry: RemoteDaemonEntry; direct: Direct; status?: RemoteDaemonStatus; onAddSsh?: () => void }) {
  const t = useT();
  const { paired, switchToSsh } = useRemoteDevices();
  const [editing, setEditing] = useState<"pair" | "remove" | "rename">();
  const [name, setName] = useState(entry.name);
  const rename = useDialogAction(entry.id, t("remoteDaemons.direct.renameFailed"));
  const retry = useDialogAction(entry.id, t("remoteDaemons.direct.failure"));
  const close = () => { setEditing(undefined); focusDevice(); };
  const change = async (kind: "rename" | "remove" | "retry") => {
    const request = kind === "rename" ? { kind, id: entry.id, name: name.trim() } : { kind, id: entry.id };
    try {
      await direct(request);
    } catch (error) {
      throw actionFailure(t, reasonOf(error));
    }
    await paired(entry.id);
    close();
  };
  const active = status?.state === "connected";
  const usingDirect = active && status.via === "direct";
  const usingSsh = active && !usingDirect;
  const reconnecting = status?.state === "reconnecting" && status.via === "direct";
  return <>
    <FormCard title={t("remoteDaemons.direct.available")}>
      <div className="-my-4">
        {!entry.host && <SettingRow compact label={t("remoteDaemons.form.name")} description={<bdi className="[overflow-wrap:anywhere]">{entry.name}</bdi>}>
          <Button size="sm" variant="secondary" onPress={() => { setName(entry.name); setEditing("rename"); }}>{t("sidebar.project.rename")}</Button>
        </SettingRow>}
        <SettingRow
          compact={!entry.needsPairing && !reconnecting}
          wrapControls
          label={t("settings.direct.label")}
          description={entry.host && !entry.needsPairing ? t(entry.direct ? "remoteDaemons.direct.first" : "remoteDaemons.direct.existing") : undefined}
          below={entry.direct && <div className="flex flex-wrap gap-2">
            {reconnecting && !entry.needsPairing && <Button size="sm" variant="primary" pending={retry.busy} onPress={() => void retry.run(() => change("retry"))}>{t("remoteDaemons.direct.retry")}</Button>}
            {reconnecting && !entry.needsPairing && status.sshFallback && entry.host && <Button size="sm" variant="secondary" onPress={() => switchToSsh(entry)}>{t("remoteDaemons.direct.switch")}</Button>}
            <Button size="sm" variant={entry.needsPairing ? "primary" : "secondary"} onPress={() => setEditing("pair")}>{t("remoteDaemons.direct.again")}</Button>
            {entry.host && <Button size="sm" variant="danger-soft" onPress={() => setEditing("remove")}>{t("remoteDaemons.direct.remove")}</Button>}
          </div>}
        >
          {entry.direct
            ? <StatusBadge overflow="wrap" variant="soft" color={entry.needsPairing || reconnecting ? "warning" : usingDirect ? "success" : "default"}>{t(entry.needsPairing ? "remoteDaemons.direct.required" : reconnecting ? "remoteDaemons.state.reconnecting" : usingDirect ? "remoteDaemons.direct.current" : "remoteDaemons.direct.paired")}</StatusBadge>
            : !editing && <Button variant="secondary" size="sm" onPress={() => setEditing("pair")}>{t("remoteDaemons.direct.add")}</Button>}
        </SettingRow>
        {(entry.host || onAddSsh) && <SettingRow compact label={t("remoteDaemons.direct.ssh")}>
          {entry.host ? <StatusBadge variant="soft" color={usingSsh ? "success" : "default"}>{t(usingSsh ? "remoteDaemons.direct.current" : entry.direct ? "remoteDaemons.direct.backup" : "remoteDaemons.direct.saved")}</StatusBadge>
            : <Button ref={addSshRef} variant="secondary" size="sm" onPress={onAddSsh}>{t("remoteDaemons.direct.addSsh")}</Button>}
        </SettingRow>}
      </div>
    </FormCard>
    {editing === "pair" && <Pair modal={entry.direct} id={entry.id} direct={direct} onCancel={close} />}
    {editing === "rename" && <Dialog title={t("sidebar.project.rename")} onClose={close} submitLabel={t("common.save")} submitDisabled={!name.trim() || name.trim() === entry.name} busy={rename.busy} onSubmit={() => void rename.run(() => change("rename"))}>
      <TextInput autoFocus label={t("remoteDaemons.form.name")} value={name} onChange={setName} />
    </Dialog>}
    {editing === "remove" && <ConfirmDialog lending="local" errorTitle={t("remoteDaemons.direct.removeFailed")} title={t("remoteDaemons.direct.remove")} message={t("remoteDaemons.direct.removeBoth")} confirmLabel={t("common.remove")} destructive onCancel={close} onConfirm={() => change("remove")} />}
  </>;
}

export function DirectRecovery({ entry, failure, sshFallback, onClose, onRetry, onSwitch }: { sshFallback: boolean; entry: RemoteDaemonEntry; failure: DirectFailure; onClose: () => void; onRetry: () => void; onSwitch: () => void }) {
  const t = useT();
  const { direct } = useRemoteDevices();
  const [pairing, setPairing] = useState(false);
  const retryable = ["offline", "timeout", "network", "limited", "disabled", "key"].includes(failure);
  const trust = ["mismatch", "revoked", "expired"].includes(failure);
  const close = () => { onClose(); focusDevice(); };
  if (pairing && direct) return <Pair modal id={entry.id} direct={direct} onCancel={close} />;
  if (!retryable) return <DirectError reason={reasonOf(failure)} onClose={close} onAgain={trust && direct ? () => setPairing(true) : undefined} />;
  return <Dialog alert title={t("remoteDaemons.direct.failure")} headerLeading={<ModalStatusIcon status="danger" />} onClose={close}
    footer={<>
      {sshFallback && entry.host && <Button variant="secondary" onPress={onSwitch}>{t("remoteDaemons.direct.switch")}</Button>}
      <Button autoFocus variant="primary" onPress={onRetry}>{t("remoteDaemons.direct.retry")}</Button>
    </>}>
    <p className="text-sm">{t(reasons[failure])}</p>
  </Dialog>;
}
