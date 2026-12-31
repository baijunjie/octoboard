import React from "react";
import { UpdateStatus, type UpdatePhase } from "./UpdateStatus";

import { defaultAccountName } from "../agents/agents";
import { ConfirmConsequences, type SessionRow } from "../components/dialog/ConfirmConsequences";
import { ConfirmDialog, type ConfirmDialogProps } from "../components/dialog/ConfirmDialog";
import { AgentAccountIcon, type NamedAccount } from "../components/icons/SessionAgentIcon";
import { StatusIcon } from "../components/status/StatusIcon";
import type { Translate } from "../i18n/catalog";
import { InlineReference } from "../i18n/InlineReference";
import { Message, useT } from "../i18n/react";
import { exitMessage, restartInterruptions } from "../lifecycle/ExitConfirmDialog";
import type { RemoteDaemonConnectOutcome, RemoteDaemonSession } from "../platform";
import type { ProviderInfo } from "../protocol";
import { agentAccountLabel } from "../sessions/sessionLabel";
import { isKnownSessionStatus } from "../sessions/sessionStatus";
import { useProviders } from "../store";

export type RestartWouldInterrupt = Extract<RemoteDaemonConnectOutcome, { outcome: "restart_would_interrupt" }>;

/** The account a remote daemon's session runs under, as this app names it: the default account with no name of the
 * owner's in this app's words. */
function remoteAccount(t: Translate, session: RemoteDaemonSession): NamedAccount | undefined {
  const account = session.account;
  if (!account) return undefined;
  if (account.path) return { name: account.name, isPath: true };
  return { name: account.name !== "" ? account.name : defaultAccountName(t, undefined, session.agent), isPath: false };
}

/** A remote daemon's session as a row of the shared session list: its status glyph where this app knows the status
 * (an unknown one keeps the glyph's place empty, so the titles stay level), and its agent's mark, which resolves by the
 * provider's id as this app knows it. */
function remoteRow(t: Translate, providers: readonly ProviderInfo[], session: RemoteDaemonSession): SessionRow {
  const account = remoteAccount(t, session);
  return {
    id: session.id,
    title: session.title,
    // The list items are not pressable, so a tap on a mark opens the popover.
    status: isKnownSessionStatus(session.status) ? <StatusIcon status={session.status} withTooltip touchPopover /> : <span aria-hidden className="size-4 shrink-0" />,
    agent: <AgentAccountIcon providers={providers} agent={session.agent} account={account} touchPopover />,
    agentLabel: agentAccountLabel(t, providers, session.agent, account?.name),
  };
}

/** What `restartQuestion` asks about, and what its answers do. */
export interface RestartQuestion {
  /** The saved daemon's name, as a chip. */
  name: React.ReactNode;
  restart: RestartWouldInterrupt;
  /** Restarts the daemon into the version installed; rejects, with the failure, where the restart failed. */
  onRestart: () => Promise<void>;
  onLater: () => void;
}

/**
 * The question an update of a remote daemon asks when restarting the daemon into the version it installed would
 * interrupt work on the server (`restart_would_interrupt`), as `ConfirmDialog`'s props, for the version mismatch dialog
 * to ask in place of its own (`RemoteDaemonMismatchDialog`) and for `RemoteDaemonRestartDialog`: it names the server and
 * both versions, says what the restart interrupts as the app's own restart says it (the sessions in the same list, each
 * with its status glyph and its agent's mark, those without a title counted, the terminals that may end), and offers
 * Restart, which restarts it all the same, or Later, which leaves the version installed and the daemon running its own
 * until it restarts (as do the × and Escape). The question is the owner's answer to an update they started, but a
 * restart that interrupts work is not entered with Enter: focus starts on the dialog (`unprompted`).
 */
export function restartQuestion(t: Translate, providers: readonly ProviderInfo[], { name, restart, onRestart, onLater }: RestartQuestion): ConfirmDialogProps {
  const titled = restart.sessions.filter((session) => session.title.trim() !== "");
  const unnamedSessions = restart.sessions.length - titled.length;
  const terminals = restart.shellTerminals.length > 0;
  const nothingListed = restart.sessions.length === 0 && !terminals && restart.unreachedShellTerminals === 0;
  const detail = { uncertain: restart.uncertain, unnamedSessions, unreachedTerminals: restart.unreachedShellTerminals };
  const message = exitMessage(true, { sessions: restart.sessions.length > 0, terminals }, titled.length, detail);
  const { named, more, lines } = restartInterruptions(t, titled, detail, message.unreachedInMessage);
  return {
    title: t("remoteDaemons.update.restart.title"),
    errorTitle: t("remoteDaemons.update.failed.title"),
    subject: (
      <Message
        id="remoteDaemons.update.restart.subject"
        params={{
          name,
          version: <InlineReference monospace>{restart.version}</InlineReference>,
          remoteVersion: <InlineReference monospace>{restart.remoteVersion}</InlineReference>,
        }}
      />
    ),
    message: <p>{nothingListed ? t("remoteDaemons.update.restart.unknown") : "count" in message ? t(message.key, { count: message.count }) : t(message.key)}</p>,
    consequences: <ConfirmConsequences rows={named?.map((session) => remoteRow(t, providers, session))} sessionsMore={more} lines={lines} />,
    confirmLabel: t("common.restart"),
    cancelLabel: t("updates.notice.later"),
    destructive: true,
    unprompted: true,
    onConfirm: onRestart,
    onCancel: onLater,
  };
}

/** `restartQuestion` on its own, for a restart left for the owner by an update whose dialog is gone (one the shell
 * handed back after the page was loaded again). `busy`: an update of this daemon is running, whichever dialog started
 * it (one resumed from the password dialog); the question is busy until it ends. */
export function RemoteDaemonRestartDialog({ busy, progress, ...props }: RestartQuestion & { busy?: boolean; progress?: UpdatePhase }): React.ReactElement {
  const t = useT();
  const providers = useProviders();
  return <ConfirmDialog {...restartQuestion(t, providers, props)} lending="local" busy={busy} extraControl={busy && progress && <UpdateStatus progress={progress} />} />;
}
