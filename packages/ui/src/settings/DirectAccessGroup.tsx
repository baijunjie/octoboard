import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Ban, Laptop, MonitorSmartphone, Pencil, Smartphone, Tablet } from "lucide-react";

import { AttendedStatusAnnouncer } from "../components/announce/AttendedStatusAnnouncer";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { ErrorAlert } from "../components/alerts/ErrorAlert";
import { ConfirmDialog } from "../components/dialog/ConfirmDialog";
import { CopyButton } from "../components/controls/CopyButton";
import { Dialog } from "../components/dialog/Dialog";
import { QrCode, QR_QUIET_ZONE } from "../components/qr/QrCode";
import { BadgeRow } from "../components/status/BadgeRow";
import { StatusBadge } from "../components/status/StatusBadge";
import { InlineReference } from "../i18n/InlineReference";
import { isolate } from "../i18n/isolate";
import { Message, useCurrentLanguage, useT } from "../i18n/react";
import { Button } from "../primitives";
import { useDaemon, useDaemonStore } from "../store";
import { ReadOnlyAccessRow } from "./ReadOnlyAccessRow";
import { SettingRow, SettingSwitch } from "./SettingRow";
import { SettingsSearchBlock } from "./settingsSearchFilter";

import { FailureAlert } from "../components/alerts/FailureAlert";
import { StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { focusAfterModalCloses } from "../components/focus/modalFocus";
import { useDocsUrl } from "../components/hooks/useDocsUrl";
import { ACTIONS_CELL, CELL, HEADER, SettingsTable } from "./SettingsTable";
import { PairingCode } from "../components/text/PairingCode";
import { ExternalLink } from "../components/text/ExternalLink";
import { errorPresentation } from "../errors/errorPresentation";
import { DOCS_LINKS } from "../format/docsLinks";
import type { useDirectHost } from "./directHost";
import { type Change, DirectManager, OFFICIAL_ORIGIN, serviceProblem, validName } from "./directManager";
import { deviceSourceLabel } from "./DeviceDetails";
import { TextInput } from "../components/form/TextInput";
import { ActionMenu } from "../components/menus/ActionMenu";
import { useRefocusIfLost, useSubmitValidation } from "../components/dialog/dialogHooks";

export function DirectAccessGroup({ readOnly, protectDirect, target }: {
  readOnly: boolean;
  protectDirect: boolean;
  target: ReturnType<typeof useDirectHost>;
}): React.ReactElement {
  const t = useT();
  const language = useCurrentLanguage();
  const daemon = useDaemon();
  const privacy = useDocsUrl(DOCS_LINKS.directPrivacy);
  const date = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" });
  const displayName = (name: string) => validName(name) ? name : t("settings.direct.unknownDevice");
  const canRename = useDaemonStore((s) => s.host?.direct_device_rename === true);
  const online = useDaemonStore((s) => s.connectionState === "open");
  const manager = useMemo(() => new DirectManager(daemon, readOnly), [daemon, readOnly]);
  const { overview, busy, question, loadError, expired, issuing, retrying } = useSyncExternalStore(manager.subscribe, manager.snapshot);
  useLayoutEffect(manager.start, [manager]);
  const toggle = useRef<HTMLInputElement>(null);
  const pairButton = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement | HTMLInputElement | null>(null);
  // A successful approval can add a row before the modal hands focus back.
  useRefocusIfLost(() => pairButton.current ?? toggle.current, [overview?.devices.length]);
  const alerts = useSyncExternalStore(errorAlerts.subscribe, errorAlerts.getSnapshot);
  const rememberOpener = (control: HTMLButtonElement | HTMLInputElement | null) => {
    // A pointer or virtual press can run before the control receives focus. Give the modal the same return target.
    opener.current = control;
    control?.focus({ preventScroll: true });
  };
  const ask = (change: Change, control: HTMLButtonElement | HTMLInputElement | null) => {
    rememberOpener(control);
    manager.ask(change);
  };
  useEffect(() => {
    // The approval replaces the invitation. An operation error can replace either dialog before focus returns.
    if (question?.kind === "invitation" || question?.kind === "approve" || issuing) opener.current = pairButton.current;
    if (question || alerts.length || issuing || !opener.current) return;
    const button = opener.current;
    opener.current = null;
    focusAfterModalCloses(() => button);
  }, [alerts, question, issuing]);
  const host = target.name && <InlineReference wrap dir="auto">{target.name}</InlineReference>;
  const client = question?.kind === "approve" && <InlineReference wrap dir="auto">{question.client.name}</InlineReference>;
  const devices = overview?.devices ?? [];
  const status = overview?.status;
  const enabled = status?.enabled === true;
  const problem = status && serviceProblem(status);
  const ready = !problem && status?.service === "online";
  const connected = devices.filter((device) => device.connected);
  const change = question?.kind === "change" ? question.change : undefined;
  const close = manager.close;
  const confirmation = { onCancel: close, errorTitle: t("settings.direct.failed"), onConfirm: manager.confirm, lending: "local" as const };
  const service = ready ? t("settings.direct.ready") : t("remoteDaemons.state.connecting");
  const announcement = enabled && !problem ? t("settings.direct.serviceStatus", { status: service }) : undefined;
  const loading = !online ? t("connection.reconnecting") : !status && !loadError ? t("common.loading") : undefined;
  const showOrigin = status && (status.origin !== OFFICIAL_ORIGIN || problem || !target.local);
  return (
    <>
      <SettingsSearchBlock id="remote-access.direct">
        <AttendedStatusAnnouncer text={announcement} />
        <StatusAnnouncer text={loading} />
        {loading && <p aria-hidden className="py-4 text-sm text-app-muted">{loading}</p>}
        {loadError != null && <FailureAlert announce className="my-4" title={t("settings.direct.loadFailed")} message={errorPresentation(loadError)} pending={retrying} onRetry={() => void manager.refresh(true)} />}
        {expired && <ErrorAlert announce className="my-4" title={t("daemon.direct_expired")} />}
        {status && <>
          {readOnly || protectDirect ? (
            <ReadOnlyAccessRow label={t("settings.direct.label")} state={enabled ? "serving" : "off"} />
          ) : (
            <SettingRow compact label={t("settings.direct.allow")}
              description={t(enabled ? "settings.direct.on" : "settings.direct.off")}>
              <SettingSwitch inputRef={toggle} label={t("settings.direct.allow")} unavailable={busy} isSelected={enabled} onChange={() => ask(enabled ? "disable" : "enable", toggle.current)} />
            </SettingRow>
          )}
          {enabled && <SettingRow compact
            label={<BadgeRow><span>{t("settings.direct.service")}</span>{!problem && <StatusBadge variant="soft" color={ready ? "success" : "default"}>{service}</StatusBadge>}</BadgeRow>}
            status={showOrigin && <bdi dir="ltr" className="font-mono [overflow-wrap:anywhere]">{status.origin}</bdi>}
            below={problem && <ErrorAlert announce title={t("settings.direct.unavailable")}>{t(problem)}</ErrorAlert>} />}
          {((enabled && !readOnly) || devices.length > 0) && (
            <SettingRow compact label={t("settings.direct.devices")}
              description={t(enabled ? "settings.direct.authorityUnnamed" : "settings.direct.restore")}>
              {enabled && !readOnly && <Button ref={pairButton} size="sm" variant="secondary" pending={issuing} unavailable={!ready || busy} onPress={() => { rememberOpener(pairButton.current); void manager.issue(); }}>{t("settings.direct.pair")}</Button>}
            </SettingRow>
          )}
          {devices.length > 0 && (
            <SettingsTable label={t("settings.direct.devices")} actions={!readOnly} minWidth="min-w-[36rem]"
              head={<>
                <th scope="col" className={HEADER}>{t("settings.direct.deviceColumn")}</th>
                <th scope="col" className={HEADER}>{t("settings.direct.pairedColumn")}</th>
                <th scope="col" className={HEADER}>{t("settings.direct.usedColumn")}</th>
                <th scope="col" className={HEADER}>{t("settings.direct.sourceColumn")}</th>
              </>}>
              {devices.map((device) => {
                const Icon = device.kind === "phone" ? Smartphone : device.kind === "tablet" ? Tablet : device.kind === "computer" ? Laptop : MonitorSmartphone;
                return <tr key={device.device} data-list-motion={device.device} className="group/row bg-overlay">
                  <th scope="row" className={`${CELL} text-start font-medium`}>
                    <div className="flex min-w-24 items-center gap-2">
                      <Icon size={16} aria-hidden className="shrink-0 text-app-muted" />
                      <BadgeRow>
                        <bdi dir="auto" className="[overflow-wrap:anywhere]">{displayName(device.name)}</bdi>
                        {enabled && (device.connected || device.current) && <StatusBadge color="success" variant={device.current ? "bordered" : "soft"}>{t(device.current ? "settings.direct.current" : "settings.direct.ready")}</StatusBadge>}
                      </BadgeRow>
                    </div>
                  </th>
                  <td className={`${CELL} whitespace-nowrap text-app-muted`}>{date.format(device.paired_at)}</td>
                  <td className={`${CELL} whitespace-nowrap text-app-muted`}>{device.last_used_at === null ? t("settings.direct.never") : date.format(device.last_used_at)}</td>
                  <td className={`${CELL} whitespace-nowrap text-app-muted`}>{t(deviceSourceLabel(device))}</td>
                  {!readOnly && <td className={ACTIONS_CELL}>
                    <div className="flex justify-end">
                      {canRename ? <ActionMenu label={t("settings.externalMcp.actions", { name: isolate(displayName(device.name)) })} items={[
                        { label: t("settings.accounts.renameDefault"), icon: Pencil, onClick: () => manager.askRename(device) },
                        ...(device.current ? [] : ["separator" as const,
                          { label: t("settings.direct.revoke"), ariaLabel: t("settings.direct.revokeName", { device: isolate(displayName(device.name)) }),
                            icon: Ban, destructive: true, onClick: () => manager.ask(device) }]),
                      ]} /> : !device.current && <RevokeButton name={displayName(device.name)} busy={busy} onRevoke={(button) => ask(device, button)} />}
                    </div>
                  </td>}
                </tr>;
              })}
            </SettingsTable>
          )}
        </>}
      </SettingsSearchBlock>
      {question?.kind === "rename" && <RenameDeviceDialog initial={validName(question.device.name) ? question.device.name : ""}
        busy={busy} onClose={close} onSave={manager.rename} />}
      {change === "enable" && <ConfirmDialog {...confirmation} destructive title={t("settings.direct.enableTitle")}
        subject={host ? <Message id="settings.direct.authority" params={{ host }} /> : t(target.local ? "settings.direct.authorityLocal" : "settings.direct.authorityUnnamed")}
        message={<div className="flex flex-col gap-3"><p><Message id="settings.direct.network" params={{ origin: <InlineReference monospace wrap dir="ltr">{overview?.status.origin}</InlineReference> }} />{" "}<ExternalLink href={privacy}>{t("remoteDaemons.prompt.learnMore")}</ExternalLink></p><p>{t("settings.direct.limits")}</p>{devices.length > 0 && <p>{t("settings.direct.restore")}</p>}</div>}
        confirmLabel={t("settings.direct.enable")} />}
      {/* Not lent: closing it loses the invitation, which is shown this once. */}
      {question?.kind === "invitation" && <Dialog lending="none" size="sm" title={t("settings.direct.pair")} onClose={close}
        footer={<><Button variant="secondary" onPress={close}>{t("common.cancel")}</Button>
          <CopyButton variant="secondary" text={question.uri} beforeCopyText={t("settings.direct.copy")} failedText={t("settings.direct.copyFailed")}>{t("settings.direct.copy")}</CopyButton></>}>
        <div className="flex flex-col items-center gap-4 text-center text-sm">
          <p>{t("settings.direct.scan")}</p>
          <QrCode rows={question.qr} size={2 * (question.qr.length + 2 * QR_QUIET_ZONE)} label={t("settings.direct.qr")} />
          <p className="text-app-muted">{t("settings.direct.expiry", { time: new Intl.DateTimeFormat(language, { timeStyle: "short" }).format(question.expires_at) })}</p>
        </div>
      </Dialog>}
      {question?.kind === "approve" && <ConfirmDialog lending="local" unprompted title={t("settings.direct.approveTitle")}
        errorTitle={t("settings.direct.failed")} onCancel={close} hideCancel
        subject={host
          ? <Message id="settings.direct.request" params={{ device: client, host }} />
          : <Message id={target.local ? "settings.direct.requestLocal" : "settings.direct.requestUnnamed"} params={{ device: client }} />}
        message={<div className="flex flex-col gap-3"><p>{t("settings.direct.check")}</p>
          <PairingCode code={question.client.code} />
        </div>}
        confirmLabel={t("settings.direct.approve")} otherAction={{ label: t("settings.direct.reject"), onPress: () => manager.decide("reject") }}
        onConfirm={() => manager.decide("approve")} />}
      {change === "disable" && <ConfirmDialog {...confirmation} destructive title={t("settings.direct.disableTitle")}
        subject={host ? <Message id="settings.direct.disconnect" params={{ host }} /> : t(target.local ? "settings.direct.disconnectLocal" : "settings.direct.disconnectUnnamed")} message={<div className="flex flex-col gap-3">
          {connected.length > 0 && <div><p>{t("settings.direct.disconnectList")}</p>
            <ul className="list-disc ps-5">{connected.map(({ device, name }) => <li key={device}><bdi dir="auto" className="[overflow-wrap:anywhere]">{displayName(name)}</bdi></li>)}</ul>
          </div>}
          <p>{t("settings.direct.restore")}</p>
        </div>}
        confirmLabel={t("settings.direct.disable")} />}
      {typeof change === "object" && <ConfirmDialog {...confirmation} destructive title={t("settings.direct.revokeTitle")}
        message={<p><Message id={change.connected ? "settings.direct.revokeBody" : "settings.direct.revokeOffline"} params={{ device: <InlineReference wrap dir="auto">{displayName(change.name)}</InlineReference> }} /></p>}
        confirmLabel={t("settings.direct.revoke")} />}
    </>
  );
}

function RenameDeviceDialog({ initial, busy, onClose, onSave }: {
  initial: string; busy?: boolean; onClose: () => void; onSave: (name: string) => Promise<void>;
}): React.ReactElement {
  const t = useT();
  const [name, setName] = useState(initial);
  const { shown, attempt } = useSubmitValidation();
  const message = !name ? t("dialog.nameRequired") : !validName(name) ? t("settings.direct.invalidName") : undefined;
  return (
    <Dialog size="sm" title={t("settings.direct.renameTitle")} onClose={onClose} busy={busy} submitLabel={t("common.save")}
      onSubmit={() => { if (attempt(message)) void onSave(name); }}>
      <TextInput label={t("common.name")} autoFocus value={name} onChange={setName} placeholder={t("settings.direct.namePlaceholder")} characterLimit={64} errorMessage={shown(message)} />
    </Dialog>
  );
}

function RevokeButton({ name, busy, onRevoke }: { name: string; busy?: boolean; onRevoke: (button: HTMLButtonElement | null) => void }): React.ReactElement {
  const t = useT();
  const button = useRef<HTMLButtonElement>(null);
  return (
    <Button ref={button} size="xs" variant="danger-soft" label={t("settings.direct.revokeName", { device: isolate(name) })}
      unavailable={busy} onPress={() => onRevoke(button.current)}>{t("settings.direct.revoke")}</Button>
  );
}
