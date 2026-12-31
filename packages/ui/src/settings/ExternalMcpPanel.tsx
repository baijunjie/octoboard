import { Ban, Pencil } from "lucide-react";
import React, { useCallback, useId, useLayoutEffect, useRef, useState } from "react";

import { ErrorAlert } from "../components/alerts/ErrorAlert";
import { FailureAlert } from "../components/alerts/FailureAlert";
import { alertAppDataFailure } from "../components/alerts/raiseError";
import { AFTER_FOCUS_MOVE_DELAY_MS, StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { CopyCommand } from "../components/controls/CopyBox";
import { CopyButton } from "../components/controls/CopyButton";
import { ConfirmDialog } from "../components/dialog/ConfirmDialog";
import { Dialog } from "../components/dialog/Dialog";
import { useDialogAction, useRefocusIfLost, useSubmitValidation } from "../components/dialog/dialogHooks";
import { useHandoffAfterRemoval } from "../components/focus/HandoffOnUnmount";
import { focusAfterModalCloses } from "../components/focus/modalFocus";
import { TextInput } from "../components/form/TextInput";
import { textLength } from "../components/form/textLength";
import { useConnectionSnapshot } from "../components/hooks/useConnectionSnapshot";
import { usePolled } from "../components/hooks/usePoll";
import { ActionMenu } from "../components/menus/ActionMenu";
import { CodedError } from "../errors/codedError";
import { appDataRecovery } from "../errors/errorRecovery";
import { InlineReference } from "../i18n/InlineReference";
import { isolate } from "../i18n/isolate";
import { Message, useCurrentLanguage, useT } from "../i18n/react";
import { Button } from "../primitives";
import type { ReplyOf } from "../requests";
import { useDaemon } from "../store";
import { activeDestination, type Destination, McpRelaySettings, usable } from "./McpRelaySettings";
import { PortDialog } from "./PortDialog";
import { SettingRow, SettingSwitch } from "./SettingRow";
import { SettingsSearchBlock } from "./settingsSearchFilter";
import { ACTIONS_CELL, CELL, HEADER, SettingsTable } from "./SettingsTable";

type Reply = ReplyOf<"get_external_mcp">;
type AppToken = Reply["tokens"][number];
type GrantAction = { issue: string; destination?: Destination } | { rename: AppToken } | { revoke: AppToken };
type Issued = { secret: string; address: string | null; id?: string; destination?: Destination };
export const MCP_STATUS_POLL_MS = 2_000;
const NAME_LIMIT = 100;

// The one-time credential belongs only to the result dialog, never to a refreshed list.
function overview({ enabled, address, configured_port, unavailable_port, tokens, internet }: Reply) {
  return { enabled, address, configured_port, unavailable_port, tokens, internet };
}

type Overview = ReturnType<typeof overview>;

function configAddress(issued: Issued, value?: Overview) {
  if (!value?.enabled) return null;
  const { destination, address, id } = issued;
  if (!destination) {
    return address === value.address && (!id || value.tokens.some((token) => token.id === id)) ? address : null;
  }
  const status = value.internet;
  return status && status.audience === destination.audience && status.relay === destination.relay &&
    status.tokens.some((token) => token.id === id && token.audience === destination.audience) &&
    usable(status) === address ? address : null;
}

export function ExternalMcpPanel(): React.ReactElement {
  const epoch = useConnectionSnapshot();
  const { request } = useDaemon();
  const ask = useCallback(async () => overview(await request({ type: "get_external_mcp" })), [request]);
  // Only read the local control socket. A status poll never dials the relay or signer.
  const polled = usePolled(epoch === undefined ? undefined : String(epoch), ask, MCP_STATUS_POLL_MS, { stopsOnFirstFailure: true });
  const [issued, setIssued] = useState<{ token: Issued; epoch?: number }>();
  // A reconnect can keep the one-time secret visible but must never pair it
  // with a URL from the next connection.
  const attached = issued && issued.epoch === epoch;
  const result = issued && <IssuedToken {...issued.token} onClose={() => setIssued(undefined)}
    address={attached && !polled.error ? configAddress(issued.token, polled.value) : null} />;
  return (
    <>
      <McpControls key={epoch} epoch={epoch} polled={polled} onIssued={(token) => setIssued({ token, epoch })} />
      {result}
    </>
  );
}

type GrantCallbacks = {
  onIssued: (issued: Issued) => void;
  update: (answer: Reply) => void;
  retry: () => void;
};

function McpControls({ epoch, polled, onIssued }: {
  epoch: number | undefined;
  polled: ReturnType<typeof usePolled<Overview>>;
  onIssued: GrantCallbacks["onIssued"];
}): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  const { value, error, retry, revise } = polled;
  const [action, setAction] = useState<"port" | "enable">();
  const toggle = useRef<HTMLInputElement>(null);
  const close = () => setAction(undefined);
  const failed = t("settings.externalMcp.failed");
  const update = (answer: Reply) => revise(() => overview(answer));
  const change = async (enabled: boolean) => {
    update(await request({ type: "set_external_mcp", enabled }));
    if (enabled) close();
  };
  const loading = epoch === undefined ? t("connection.reconnecting") : !value && !error ? t("common.loading") : undefined;
  useRefocusIfLost(() => toggle.current, [value?.enabled, !!error]);
  const callbacks = { onIssued, retry, update };
  const copyLocal = useId();
  const handoffFrom = useHandoffAfterRemoval(() => toggle.current);
  return (
    <>
      <SettingsSearchBlock id="remote-access.mcp">
        <StatusAnnouncer text={loading} />
        {loading && <p className="py-4 text-sm text-app-muted" aria-hidden>{loading}</p>}
        {error && <FailureAlert announce className="my-4" title={t("settings.externalMcp.loadFailed")} message={error} onRetry={retry} focusFallback={() => toggle.current} />}
        {value && <>
          <SettingRow compact label={t("settings.externalMcp.allow")} description={value.enabled && !value.address ? undefined : t(value.enabled ? "settings.externalMcp.on" : "settings.externalMcp.off")}
            below={value.enabled && !value.address && (
              <ErrorAlert announce title={t("settings.externalMcp.unavailable")} remedy={t(value.configured_port === undefined ? "settings.externalMcp.port" : "daemon.external_mcp_port_unavailable")}>
                {value.configured_port === undefined && value.unavailable_port !== undefined && <Message id="settings.remoteAccess.port.current" params={{ port: String(value.unavailable_port) }} />}
              </ErrorAlert>
            )}>
            <SettingSwitch inputRef={toggle} label={t("settings.externalMcp.allow")} isSelected={value.enabled}
              onChange={(on) => on ? setAction("enable") : change(false).catch(alertAppDataFailure(failed))} />
          </SettingRow>
          {(value.address || value.configured_port !== undefined) && <SettingRow compact label={t("settings.externalMcp.local")}
            status={!value.address && value.configured_port !== undefined && <Message id="settings.remoteAccess.port.current" params={{ port: String(value.configured_port) }} />}
            below={value.address && <div id={copyLocal}>
              {handoffFrom(`#${CSS.escape(copyLocal)}`)}
              <CopyCommand text={value.address} copyText={t("settings.remoteAccess.address.copy")} failedText={t("settings.remoteAccess.address.copyFailed")} />
            </div>}>
            {value.configured_port !== undefined && <Button size="sm" variant="secondary" focusOnPress={false} onPress={() => setAction("port")}>
              {t("settings.remoteAccess.port.change")}
            </Button>}
          </SettingRow>}
          <McpRelaySettings enabled={value.enabled} internet={value.internet} update={update} />
          <McpGrants {...callbacks} value={value} destination={!error ? activeDestination(value) : undefined} />
        </>}
      </SettingsSearchBlock>
      {action === "port" && value?.configured_port !== undefined && <PortDialog initialPort={value.configured_port}
        title={t("settings.remoteAccess.port.change")} description={t("settings.externalMcp.portHelp")} failure={failed}
        save={async (port) => update(await request({ type: "set_external_mcp_port", port }))} onClose={close} />}
      {action === "enable" && <ConfirmDialog lending="local" destructive title={t("settings.externalMcp.enableTitle")} errorTitle={failed} errorRecovery={appDataRecovery}
        message={<>
          <p>{t("settings.externalMcp.access")}</p>
          <p>{t("settings.externalMcp.tokenLifetime")}</p>
          <p>{t(value?.tokens.length ? "settings.externalMcp.restore" : "settings.externalMcp.warning")}</p>
        </>}
        confirmLabel={t("settings.remoteAccess.confirm.confirm")} onConfirm={() => change(true)} onCancel={close} />}
    </>
  );
}

function McpGrants({ value, destination, onIssued, update, retry }: GrantCallbacks & {
  value: Overview;
  destination?: Destination;
}): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  const language = useCurrentLanguage();
  const [action, setAction] = useState<GrantAction>();
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const close = () => setAction(undefined);
  const failed = t("settings.externalMcp.failed");
  const issue = useRef<HTMLButtonElement>(null);
  const label = t("settings.externalMcp.tokens");
  const tokens = value.tokens;
  const issueToken = (target?: Destination) => {
    const names = new Set(tokens.map((token) => token.name));
    let number = 1;
    let name;
    do {
      name = t("settings.externalMcp.defaultName", { number: number++ });
    } while (names.has(name));
    setAction({ issue: name, destination: target });
  };
  const date = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" });
  const previous = (token: AppToken) => token.audience && token.audience !== value.internet?.audience;
  const scope = (token: AppToken) => <span className="block text-sm text-app-muted">
    {t("settings.externalMcp.local")}
    {token.audience && <span className="block">{t("settings.externalMcp.internet")}</span>}
    {previous(token) && <span className="block">{t("settings.externalMcp.previous")}</span>}
  </span>;
  const changeAccess = async (token: AppToken, enabled: boolean) => {
    const audience = enabled ? destination?.audience : token.audience;
    if (!audience) return;
    try {
      update(await request({ type: "set_external_mcp_token_internet", token_id: token.id, enabled, audience }));
    } catch (error) {
      retry();
      alertAppDataFailure(failed)(error);
    }
  };
  const internetHeading = useId();
  const handoffFrom = useHandoffAfterRemoval(() => issue.current);
  const localOnly = value.internet?.state === "setup_required";
  const scopes = localOnly && !tokens.some((token) => token.audience);
  const showInternet = !!value.internet || tokens.some((token) => token.audience);
  useRefocusIfLost(() => issue.current, [tokens.length, showInternet, localOnly]);
  return (
    <>
      <SettingRow compact label={label} description={t("settings.externalMcp.access")}>
        <Button ref={issue} variant="secondary" size="sm" onPress={() => issueToken(destination)}>
          {t("settings.externalMcp.issue")}
        </Button>
      </SettingRow>
      {tokens.length > 0 && <SettingsTable label={label} minWidth="min-w-[29rem]"
        head={<>
          <th scope="col" className={HEADER}>{t("common.name")}</th>
          <th scope="col" className={HEADER}>{t("settings.externalMcp.createdColumn")}</th>
          <th scope="col" className={HEADER}>{t("settings.direct.usedColumn")}</th>
          {showInternet && <th id={internetHeading} scope="col" className={HEADER}>{t(scopes ? "settings.externalMcp.scopeColumn" : "settings.externalMcp.internet")}</th>}
        </>}>
        {tokens.map((token) => (
          <tr key={token.id} data-list-motion={token.id} className="group/row bg-overlay">
            <th scope="row" className={`${CELL} text-start font-medium`}>
              <bdi id={`${internetHeading}-${token.id}`} dir="auto" className="[overflow-wrap:anywhere]">{token.name}</bdi>
              {previous(token) && <span id={`${internetHeading}-previous-${token.id}`} className="block text-xs text-app-muted">{t("settings.externalMcp.previous")}</span>}
            </th>
            <td className={`${CELL} whitespace-nowrap text-app-muted`}>{date.format(token.created_at)}</td>
            <td className={`${CELL} whitespace-nowrap text-app-muted`}>{token.last_used_at === null ? t("settings.direct.never") : date.format(token.last_used_at)}</td>
            {showInternet && <td className={CELL}>
              {localOnly && !token.audience ?
                <span className="text-sm text-app-muted">{t("settings.externalMcp.local")}</span> :
                <div id={`${internetHeading}-switch-${token.id}`}>
                  {handoffFrom(`#${CSS.escape(`${internetHeading}-switch-${token.id}`)}`)}
                  <SettingSwitch label={t("settings.externalMcp.internet")} labelledBy={`${internetHeading} ${internetHeading}-${token.id}`}
                    describedBy={previous(token) ? `${internetHeading}-previous-${token.id}` : undefined}
                    isSelected={!!token.audience} unavailable={!token.audience && !destination ? t("settings.externalMcp.needSecure") : undefined}
                    onChange={(enabled) => changeAccess(token, enabled)} />
                </div>}
            </td>}
            <td className={ACTIONS_CELL}>
              <div className="flex justify-end">
                <ActionMenu label={t("settings.externalMcp.actions", { name: isolate(token.name) })} items={[
                  { label: t("settings.accounts.renameDefault"), icon: Pencil, onClick: () => setAction({ rename: token }) },
                  "separator",
                  { label: t("settings.externalMcp.revoke"), ariaLabel: t("settings.externalMcp.revokeName", { name: isolate(token.name) }), icon: Ban,
                    destructive: true, onClick: () => setAction({ revoke: token }) },
                ]} />
              </div>
            </td>
          </tr>
        ))}
      </SettingsTable>}
      {action && ("issue" in action || "rename" in action) && <TokenNameDialog
        action={action} destination={destination} renameScope={"rename" in action ? scope(action.rename) : undefined} onClose={close} onRevoked={() => { close(); retry(); }} onSaved={(reply, target) => {
          // A late reply from an earlier connection cannot open a secret dialog.
          if (!active.current) return;
          update(reply);
          close();
          if (reply.secret && "issue" in action) {
            onIssued({ secret: reply.secret, id: reply.issued_token_id, destination: target, address: target ? target.address : reply.address });
          }
        }} />}
      {action && "revoke" in action && <ConfirmDialog lending="local" destructive title={t("settings.externalMcp.revokeTitle")} errorTitle={failed} errorRecovery={appDataRecovery}
        subject={scope(action.revoke)}
        message={<p><Message id="settings.externalMcp.revokeBody" params={{ name: <InlineReference wrap dir="auto">{action.revoke.name}</InlineReference> }} /></p>}
        confirmLabel={t("settings.externalMcp.revoke")} onCancel={close} onConfirm={async () => {
          update(await request({ type: "revoke_external_mcp_token", token_id: action.revoke.id }));
          close();
          focusAfterModalCloses(() => issue.current);
        }} />}
    </>
  );
}

/** The configuration contains the same one-time secret. Keep it out of the overview and
 * clipboard until the user explicitly copies it. */
function IssuedToken({ address, secret, onClose }: Issued & { onClose: () => void }): React.ReactElement {
  const t = useT();
  const failedText = t("error.copyTextFailed");
  const copySecret = useId();
  const copyConfig = useId();
  const handoffFrom = useHandoffAfterRemoval(() => document.getElementById(copySecret));
  const config = address && JSON.stringify({
    mcpServers: {
      "octoboard-user": { type: "http", url: address, headers: { Authorization: `Bearer ${secret}` } },
    },
  }, null, 2);
  return (
    // Not lent: closing it loses the token.
    <Dialog lending="none" size="sm" title={t("settings.externalMcp.token")} onClose={onClose}
      footer={config ? <>
        {handoffFrom(`#${CSS.escape(copyConfig)}`)}
        <CopyButton id={copyConfig} variant="secondary" text={config} beforeCopyText={t("settings.externalMcp.copyConfig")} failedText={failedText}>
          {t("settings.externalMcp.copyConfig")}
        </CopyButton>
      </> : null}>
      <TextInput label={t("settings.externalMcp.token")} hideLabel value={secret} onChange={() => {}} isReadOnly type="password" dir="ltr"
        description={t("settings.externalMcp.once")} trailing={<CopyButton id={copySecret} variant="secondary" text={secret} failedText={failedText} />} />
      {config && <p className="text-sm text-app-muted"><Message id="settings.externalMcp.configHelp"
        params={{ format: <InlineReference monospace dir="ltr">mcpServers</InlineReference> }} /></p>}
    </Dialog>
  );
}

function TokenNameDialog({ action, destination, renameScope, onClose, onRevoked, onSaved }: {
  destination?: Destination;
  renameScope?: React.ReactNode;
  action: Exclude<GrantAction, { revoke: AppToken }>;
  onClose: () => void;
  onRevoked: () => void;
  onSaved: (reply: Reply, target?: Destination) => void;
}): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  const rename = "rename" in action;
  const [allowInternet, setAllowInternet] = useState(false);
  const scope = useId();
  const target = !rename ? action.destination : undefined;
  // Pin consent to the destination at open, including during polling and retries.
  const selected = allowInternet ? target : undefined;
  const internetLabel = t("settings.externalMcp.allowInternet");
  const unavailable = !!selected && (selected.audience !== destination?.audience ||
    selected.relay !== destination.relay || selected.address !== destination.address);
  const [name, setName] = useState(rename ? action.rename.name : action.issue);
  const title = t(rename ? "settings.externalMcp.renameTitle" : "settings.externalMcp.issue");
  const { busy, run } = useDialogAction(undefined, t(rename ? "settings.externalMcp.renameFailed" : "settings.externalMcp.issueFailed"), appDataRecovery);
  const { shown, attempt } = useSubmitValidation();
  const message = !name ? t("dialog.nameRequired") : textLength(name) > NAME_LIMIT ? t("daemon.field_too_long.name", { limit: NAME_LIMIT }) : undefined;
  const submit = () => {
    if (unavailable || !attempt(message)) return;
    void run(async () => {
      if (!rename) {
        onSaved(selected
          ? await request({ type: "issue_external_mcp_internet_token", name, audience: selected.audience })
          : await request({ type: "issue_external_mcp_token", name }), selected);
        return;
      }
      try {
        onSaved(await request({ type: "rename_external_mcp_token", token_id: action.rename.id, name }));
      } catch (error) {
        if (error instanceof CodedError && error.code === "external_mcp_token_revoked") onRevoked();
        throw error;
      }
    });
  };
  return (
    <Dialog size="sm" title={title} onClose={onClose} busy={busy} submitDisabled={unavailable} submitLabel={rename ? t("common.save") : title} onSubmit={submit}>
      {renameScope}
      {unavailable && <ErrorAlert announce announceDelayMs={AFTER_FOCUS_MOVE_DELAY_MS} status="warning" title={t("settings.externalMcp.issueFailed")}>{t("settings.externalMcp.hold")}</ErrorAlert>}
      <TextInput label={t("common.name")} autoFocus value={name} onChange={setName} placeholder={t("settings.externalMcp.placeholder")}
        characterLimit={NAME_LIMIT} errorMessage={shown(message)} description={rename ? undefined : t("settings.externalMcp.access")} />
      {target && <SettingRow compact label={internetLabel}
        description={<span id={scope}>{t(allowInternet ? "settings.externalMcp.share" : "settings.externalMcp.shareOff")}</span>}>
        <SettingSwitch label={internetLabel} describedBy={scope}
          isSelected={allowInternet} onChange={setAllowInternet} unavailable={busy} />
      </SettingRow>}
    </Dialog>
  );
}
