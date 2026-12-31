import React, { useId, useRef, useState } from "react";

import { ErrorAlert } from "../components/alerts/ErrorAlert";
import { alertAppDataFailure } from "../components/alerts/raiseError";
import { AttendedStatusAnnouncer } from "../components/announce/AttendedStatusAnnouncer";
import { AFTER_FOCUS_MOVE_DELAY_MS } from "../components/announce/StatusAnnouncer";
import { CopyCommand } from "../components/controls/CopyBox";
import { ConfirmDialog } from "../components/dialog/ConfirmDialog";
import { useHandoffAfterRemoval } from "../components/focus/HandoffOnUnmount";
import { focusAfterModalCloses } from "../components/focus/modalFocus";
import { settle } from "../components/hooks/settle";
import { BadgeRow } from "../components/status/BadgeRow";
import { StatusBadge } from "../components/status/StatusBadge";
import { appDataRecovery } from "../errors/errorRecovery";
import type { PlainMessageKey } from "../i18n/catalog";
import { useT } from "../i18n/react";
import { Button } from "../primitives";
import type { McpInternetState, McpInternetStatus, McpRelayDestination } from "../protocol";
import type { ReplyOf } from "../requests";
import { useDaemon } from "../store";
import { knownValues } from "../values/knownValue";
import { SettingRow, SettingSwitch } from "./SettingRow";

type Reply = ReplyOf<"get_external_mcp">;
export type Destination = McpRelayDestination & { address: string };

const known = knownValues<McpInternetState>({
  setup_required: true, invalid_configuration: true, disabled: true, connecting: true,
  online: true, reconnecting: true, replaced: true, refused: true,
});

const badges: Partial<Record<McpInternetState, PlainMessageKey>> = {
  connecting: "remoteDaemons.state.connecting",
  reconnecting: "remoteDaemons.state.reconnecting",
  online: "settings.direct.ready",
  disabled: "settings.remoteAccess.readOnly.state.off",
};

const problems: Partial<Record<McpInternetState | "signing", { title: PlainMessageKey; message: PlainMessageKey }>> = {
  invalid_configuration: { title: "settings.externalMcp.invalidTitle", message: "settings.externalMcp.invalid" },
  replaced: { title: "settings.externalMcp.replacedTitle", message: "settings.externalMcp.replaced" },
  refused: { title: "settings.externalMcp.refusedTitle", message: "settings.externalMcp.refused" },
  signing: { title: "settings.externalMcp.signingTitle", message: "settings.externalMcp.signing" },
};

export function usable(status?: McpInternetStatus): string | null {
  return status?.enabled && status.state === "online" && !status.signing_failed && status.audience && status.relay
    ? status.address : null;
}

type Profile = Pick<Reply, "enabled" | "internet">;

type Management = Profile & {
  update: (reply: Reply) => void;
};

export function activeDestination({ enabled, internet: status }: Profile): Destination | undefined {
  const address = usable(status);
  if (enabled && address && status?.audience && status.relay) {
    return { address, audience: status.audience, relay: status.relay };
  }
}

function presentation(status: McpInternetStatus) {
  const state = known(status.state) ? status.state : undefined;
  const problem = problems[status.signing_failed ? "signing" : state ?? "invalid_configuration"];
  return { state, problem, badge: state && !problem ? badges[state] : undefined };
}

export function McpRelaySettings({ internet, enabled, update }: Management): React.ReactElement | null {
  return internet ? <Relay enabled={enabled} status={internet} update={update} /> : null;
}

function Relay({ status, enabled, update }: Omit<Management, "internet"> & {
  status: McpInternetStatus;
}): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  const toggle = useRef<HTMLInputElement>(null);
  const note = useId();
  const [approval, setApproval] = useState<McpRelayDestination>();
  const [busy, setBusy] = useState(false);
  const { relay, audience } = status;
  const internet = t("settings.externalMcp.internet");
  const label = t("settings.externalMcp.secure");
  const failed = t("settings.externalMcp.failed");
  const { state, problem, badge } = presentation(status);
  const current = state && relay && audience ? { relay, audience } : undefined;
  const address = status.enabled && state === "online" ? status.address : null;
  const path = address?.indexOf("/", "https://".length) ?? -1;
  const retry = current && status.enabled &&
    (state === "reconnecting" || state === "replaced" || state === "refused" || state === "disabled");
  const unavailable = !enabled || !current;
  const approvalError = !enabled ? "daemon.external_mcp_disabled"
    : approval && (status.enabled || !current || current.audience !== approval.audience || current.relay !== approval.relay)
      ? "daemon.external_mcp_profile_changed" : undefined;
  const resumesAccess = approval && status.tokens.some((token) => token.audience === approval.audience);
  const change = async (on: boolean) => {
    if (on) {
      setApproval(current);
      return;
    }
    update(await request({ type: "disable_external_mcp_internet" }));
  };
  const refresh = () => {
    setBusy(true);
    return settle(async () => {
      if (!status.enabled) {
        update(await request({ type: "refresh_external_mcp_profiles" }));
      } else if (current) {
        update(await request({ type: "retry_external_mcp_internet", audience: current.audience }));
      }
    }, alertAppDataFailure(status.enabled ? failed : t("settings.externalMcp.loadFailed")), () => setBusy(false));
  };
  const handoffFrom = useHandoffAfterRemoval(() => toggle.current);
  const copyId = useId();
  const reloadId = useId();
  const retryId = useId();
  const problemId = useId();
  const information = state === "setup_required" ? t("settings.externalMcp.setup")
    : !enabled && current ? t("settings.externalMcp.first") : undefined;
  const descriptions = [information && note, problem && problemId].filter(Boolean).join(" ");
  const title = (
    <BadgeRow>
      <span>{internet}</span>
      {current && <StatusBadge color="default">{label}</StatusBadge>}
      {badge && <StatusBadge variant="soft" color={usable(status) ? "success" : "default"}>{t(badge)}</StatusBadge>}
    </BadgeRow>
  );
  return <>
    <AttendedStatusAnnouncer text={badge && status.enabled ? t("settings.externalMcp.status", { mode: label, status: t(badge) }) : undefined} />
    <SettingRow wrapControls label={title}
      status={!address && relay && <bdi dir="ltr" className="font-mono [overflow-wrap:anywhere]">{relay}</bdi>}
      description={information && <span id={note}>{information}</span>}
      below={<>
        {address && <div id={copyId}>
          {handoffFrom(`#${CSS.escape(copyId)}`)}
          <CopyCommand text={address} copyText={t("settings.externalMcp.copyInternet")} failedText={t("settings.remoteAccess.address.copyFailed")}
            content={path > 0 ? <>{address.slice(0, path)}<wbr />{address.slice(path)}</> : undefined} />
        </div>}
        {problem && <React.Fragment key={problem.title}>
          {handoffFrom(`#${CSS.escape(problemId)}`)}
          <div id={problemId}>
            <ErrorAlert announce title={t(problem.title)} status={status.signing_failed ? "warning" : "danger"}
              retry={retry ? { onPress: () => void refresh(), pending: busy } : undefined}
              focusFallback={() => toggle.current}>{t(problem.message)}</ErrorAlert>
          </div>
        </React.Fragment>}
        {status.profile_unavailable && <ErrorAlert announce status="warning" title={t("settings.externalMcp.changedTitle")}>{t("settings.externalMcp.changed")}</ErrorAlert>}
      </>}>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!status.enabled && <>
          {handoffFrom(`#${CSS.escape(reloadId)}`)}
          <Button id={reloadId} variant="secondary" size="sm" pending={busy} onPress={() => void refresh()}>{t("settings.externalMcp.refresh")}</Button>
        </>}
        {retry && !problem && <>
          {handoffFrom(`#${CSS.escape(retryId)}`)}
          <Button id={retryId} variant="secondary" size="sm" pending={busy} onPress={() => void refresh()}>{t("connection.retry")}</Button>
        </>}
        <SettingSwitch inputRef={toggle} label={internet} describedBy={descriptions || undefined} isSelected={status.enabled}
          unavailable={busy || (!status.enabled && unavailable)} onChange={(on) => change(on).catch(alertAppDataFailure(failed))} />
      </div>
    </SettingRow>
    {approval && <ConfirmDialog lending="local" destructive title={t("settings.externalMcp.confirmInternet")} errorTitle={failed} errorRecovery={appDataRecovery}
      message={<>
        <p>{t("settings.externalMcp.internetRisk")}</p>
        <p>{t("settings.externalMcp.tokenLifetime")}</p>
        <p>{t(resumesAccess ? "settings.externalMcp.resumeInternet" : "settings.externalMcp.firstGrant")}</p>
        {approvalError && <ErrorAlert announce announceDelayMs={AFTER_FOCUS_MOVE_DELAY_MS} insideAlertDialog title={failed}>{t(approvalError)}</ErrorAlert>}
      </>}
      confirmDisabled={!!approvalError}
      confirmLabel={t("settings.remoteAccess.confirm.confirm")} onCancel={() => setApproval(undefined)}
      onConfirm={async () => {
        if (approvalError) return;
        update(await request({ type: "enable_managed_external_mcp", audience: approval.audience }));
        setApproval(undefined);
        focusAfterModalCloses(() => toggle.current);
      }} />}
  </>;
}
