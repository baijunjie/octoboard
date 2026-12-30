import { Ban, Pencil } from "lucide-react";
import React, { useCallback, useRef, useState } from "react";

import { ErrorAlert } from "../components/alerts/ErrorAlert";
import { FailureAlert } from "../components/alerts/FailureAlert";
import { alertAppDataFailure } from "../components/alerts/raiseError";
import { StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { CopyButton } from "../components/controls/CopyButton";
import { ConfirmDialog } from "../components/dialog/ConfirmDialog";
import { Dialog } from "../components/dialog/Dialog";
import { useDialogAction, useRefocusIfLost, useSubmitValidation } from "../components/dialog/dialogHooks";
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
import { PortDialog } from "./PortDialog";
import { SettingRow, SettingSwitch } from "./SettingRow";
import { SettingsSearchBlock } from "./settingsSearchFilter";
import { ACTIONS_CELL, CELL, HEADER, SettingsTable } from "./SettingsTable";

type Reply = ReplyOf<"get_external_mcp">;
type Token = Reply["tokens"][number];
type Action = "port" | "enable" | { issue: string } | { rename: Token } | { revoke: Token };
type Issued = { secret: string; address: string | null };
const NAME_LIMIT = 100;

// The one-time credential belongs only to the result dialog, never to a refreshed list.
function overview({ enabled, address, configured_port, unavailable_port, tokens }: Reply) {
  return { enabled, address, configured_port, unavailable_port, tokens };
}

export function ExternalMcpPanel(): React.ReactElement {
  const epoch = useConnectionSnapshot();
  // A reconnect invalidates pending confirmations. Keep a secret already shown until the user closes it.
  const [issued, setIssued] = useState<Issued>();
  return (
    <>
      <McpControls key={epoch} epoch={epoch} onIssued={setIssued} />
      {issued && <IssuedToken {...issued} onClose={() => setIssued(undefined)} />}
    </>
  );
}

function McpControls({ epoch, onIssued }: { epoch: number | undefined; onIssued: (issued: Issued) => void }): React.ReactElement {
  const t = useT();
  const language = useCurrentLanguage();
  const { request } = useDaemon();
  const ask = useCallback(async () => overview(await request({ type: "get_external_mcp" })), [request]);
  const { value, error, retry, revise } = usePolled(epoch === undefined ? undefined : String(epoch), ask, 30_000, { stopsOnFirstFailure: true });
  const [action, setAction] = useState<Action>();
  const toggle = useRef<HTMLInputElement>(null);
  const issue = useRef<HTMLButtonElement>(null);
  const issueToken = () => {
    const names = new Set(value?.tokens.map((token) => token.name));
    let number = 1;
    let name;
    do {
      name = t("settings.externalMcp.defaultName", { number: number++ });
    } while (names.has(name));
    setAction({ issue: name });
  };
  const date = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" });
  const close = () => setAction(undefined);
  const failed = t("settings.externalMcp.failed");
  const update = (answer: Reply) => revise(() => overview(answer));
  const change = async (enabled: boolean) => {
    update(await request({ type: "set_external_mcp", enabled }));
    if (enabled) close();
  };
  const loading = epoch === undefined ? t("connection.reconnecting") : !value && !error ? t("common.loading") : undefined;
  useRefocusIfLost(() => issue.current ?? toggle.current, [value?.tokens.length, value?.enabled]);
  return (
    <>
      <SettingsSearchBlock id="remote-access.mcp">
        <StatusAnnouncer text={loading} />
        {loading && <p className="py-4 text-sm text-app-muted" aria-hidden>{loading}</p>}
        {error && <FailureAlert announce className="my-4" title={t("settings.externalMcp.loadFailed")} message={error} onRetry={retry} />}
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
          {value.configured_port !== undefined && <SettingRow compact label={t("settings.externalMcp.portLabel")}
            description={<>
              {t("settings.externalMcp.portChange")}
              <span className="block"><Message id="settings.remoteAccess.port.current" params={{ port: String(value.configured_port) }} /></span>
            </>}>
            <Button size="sm" variant="secondary" focusOnPress={false} onPress={() => setAction("port")}>
              {t("settings.remoteAccess.port.change")}
            </Button>
          </SettingRow>}
          {value.address && <SettingRow compact label={t("settings.externalMcp.address")}
            status={<bdi dir="ltr" className="font-mono [overflow-wrap:anywhere]">{value.address}</bdi>}>
            <CopyButton variant="secondary" size="sm" text={value.address} beforeCopyText={t("settings.remoteAccess.address.copy")} failedText={t("settings.remoteAccess.address.copyFailed")} />
          </SettingRow>}
          <SettingRow compact label={t("settings.externalMcp.tokens")} description={t("settings.externalMcp.access")}>
            <Button ref={issue} variant="secondary" size="sm" onPress={issueToken}>{t("settings.externalMcp.issue")}</Button>
          </SettingRow>
          {value.tokens.length > 0 && <SettingsTable label={t("settings.externalMcp.tokens")} minWidth="min-w-[29rem]"
            head={<>
              <th scope="col" className={HEADER}>{t("common.name")}</th>
              <th scope="col" className={HEADER}>{t("settings.externalMcp.createdColumn")}</th>
              <th scope="col" className={HEADER}>{t("settings.direct.usedColumn")}</th>
            </>}>
            {value.tokens.map((token) => (
              <tr key={token.id} data-list-motion={token.id} className="group/row bg-overlay">
                <th scope="row" className={`${CELL} text-start font-medium`}>
                  <bdi dir="auto" className="[overflow-wrap:anywhere]">{token.name}</bdi>
                </th>
                <td className={`${CELL} whitespace-nowrap text-app-muted`}>{date.format(token.created_at)}</td>
                <td className={`${CELL} whitespace-nowrap text-app-muted`}>{token.last_used_at === null ? t("settings.direct.never") : date.format(token.last_used_at)}</td>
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
        </>}
      </SettingsSearchBlock>
      {action === "port" && value?.configured_port !== undefined && <PortDialog initialPort={value.configured_port}
        title={t("settings.remoteAccess.port.change")} description={t("settings.externalMcp.portHelp")} failure={failed}
        save={async (port) => update(await request({ type: "set_external_mcp_port", port }))} onClose={close} />}
      {action === "enable" && <ConfirmDialog destructive title={t("settings.externalMcp.enableTitle")} errorTitle={failed} errorRecovery={appDataRecovery}
        subject={t("settings.externalMcp.access")}
        message={t(value?.tokens.length ? "settings.externalMcp.restore" : "settings.externalMcp.warning")}
        confirmLabel={t("settings.direct.enable")} onConfirm={() => change(true)} onCancel={close} />}
      {typeof action === "object" && ("issue" in action || "rename" in action) && <TokenNameDialog
        action={action} onClose={close} onRevoked={() => { close(); retry(); }} onSaved={(reply) => {
          update(reply);
          close();
          if (reply.secret) onIssued({ secret: reply.secret, address: reply.address });
        }} />}
      {typeof action === "object" && "revoke" in action && <ConfirmDialog destructive title={t("settings.externalMcp.revokeTitle")} errorTitle={failed} errorRecovery={appDataRecovery}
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
  const config = address && JSON.stringify({
    mcpServers: {
      "octoboard-user": { type: "http", url: address, headers: { Authorization: `Bearer ${secret}` } },
    },
  }, null, 2);
  return (
    <Dialog size="sm" title={t("settings.externalMcp.token")} onClose={onClose}
      footer={config ? (
        <CopyButton variant="secondary" text={config} beforeCopyText={t("settings.externalMcp.copyConfig")} failedText={failedText}>
          {t("settings.externalMcp.copyConfig")}
        </CopyButton>
      ) : null}>
      <TextInput label={t("settings.externalMcp.token")} hideLabel value={secret} onChange={() => {}} isReadOnly type="password" dir="ltr"
        description={t("settings.externalMcp.once")} trailing={<CopyButton variant="secondary" text={secret} failedText={failedText} />} />
      {config && <p className="text-sm text-app-muted"><Message id="settings.externalMcp.configHelp"
        params={{ format: <InlineReference monospace dir="ltr">mcpServers</InlineReference> }} /></p>}
    </Dialog>
  );
}

function TokenNameDialog({ action, onClose, onRevoked, onSaved }: {
  action: { issue: string } | { rename: Token };
  onClose: () => void;
  onRevoked: () => void;
  onSaved: (reply: Reply) => void;
}): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  const rename = "rename" in action;
  const [name, setName] = useState(rename ? action.rename.name : action.issue);
  const title = t(rename ? "settings.externalMcp.renameTitle" : "settings.externalMcp.issue");
  const { busy, run } = useDialogAction(undefined, t(rename ? "settings.externalMcp.renameFailed" : "settings.externalMcp.issueFailed"), appDataRecovery);
  const { shown, attempt } = useSubmitValidation();
  const message = !name ? t("dialog.nameRequired") : textLength(name) > NAME_LIMIT ? t("daemon.field_too_long.name", { limit: NAME_LIMIT }) : undefined;
  const submit = () => {
    if (!attempt(message)) return;
    void run(async () => {
      if (!rename) {
        onSaved(await request({ type: "issue_external_mcp_token", name }));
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
    <Dialog size="sm" title={title} onClose={onClose} busy={busy} submitLabel={rename ? t("common.save") : title} onSubmit={submit}>
      <TextInput label={t("common.name")} autoFocus value={name} onChange={setName} placeholder={t("settings.externalMcp.placeholder")}
        characterLimit={NAME_LIMIT} errorMessage={shown(message)} description={rename ? undefined : t("settings.externalMcp.access")} />
    </Dialog>
  );
}
