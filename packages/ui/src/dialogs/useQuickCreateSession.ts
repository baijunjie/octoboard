import { ActionableError } from "../errors/actionableError";
import { CodedError } from "../errors/codedError";
import { useRef } from "react";

import { noAgentState } from "../agents/agents";
import { providerLabel } from "../agents/providers";
import { useLatest } from "../components/hooks/useLatest";
import { isolate } from "../i18n/isolate";
import { useT } from "../i18n/react";
import { sessionDisplayTitle } from "../sessions/sessionLabel";
import { liveHubSessions } from "../sessions/order";
import { useDaemon } from "../store";
import { useOctoboardTheme } from "../preferences/theme";
import type { NewSessionRequest } from "./dialogRequest";
import { defaultOpenSessionRequest } from "./openSessionRequest";
import type { ConfirmLaunch } from "./useConfirmIncompleteLaunch";
import { raiseError, alertFailure } from "../components/alerts/raiseError";

/**
 * Opens the session `target` asks the session dialog for without the dialog, with the values the dialog opens on
 * untouched (`defaultOpenSessionRequest`), and hands the new session's id to `onOpened`, unless the window moved to
 * another workspace (`currentWorkspaceId`) while the daemon was answering: there is no dialog holding the window still, and
 * the session is not on that screen. It never moves to another agent: where the default one is not installed or not
 * added, or none of its accounts can be used, it opens nothing and shows a short error alert saying which. An account
 * whose last sharing change did not finish is asked about first (`confirmLaunch`), cancelling sending nothing. A press
 * while the previous one is still being answered is ignored, so one gesture cannot open two sessions.
 */
export function useQuickCreateSession(
  onOpened: (sessionId: string) => void,
  currentWorkspaceId: string | undefined,
  confirmLaunch: ConfirmLaunch,
): (target: NewSessionRequest) => void {
  const t = useT();
  const { resolved: appearance } = useOctoboardTheme();
  const { request, store } = useDaemon();
  const pending = useRef(false);
  const latestWorkspaceId = useLatest(currentWorkspaceId);
  return (target) => {
    if (pending.current) return;
    const state = store.getState();
    const { sessions, settings, agentAvailability, providers } = state;
    const project = target.kind === "new-session" ? target.project : undefined;
    const binding = target.kind === "new-session" ? target.binding : { kind: "unbound" as const };
    if (noAgentState(agentAvailability, settings.added_agents, providers)) return;
    if (binding.kind === "bound") {
      // An owner that is no longer live cannot take a session, and there is no dialog to say so.
      const owner = sessions.get(binding.to.id) ?? binding.to;
      if (!liveHubSessions([...sessions.values()], target.workspace.id).some((s) => s.id === owner.id)) {
        raiseError(new ActionableError(t("dialog.session.ownerGone", { name: isolate(sessionDisplayTitle(t, owner)) }), "ownerGone", { code: "quick_create_owner_gone", params: { name: sessionDisplayTitle(t, owner) } }), { title: t("dialog.session.blockedTitle") });
        return;
      }
    }
    const opening = defaultOpenSessionRequest(t, target.workspace, project, binding, state, Date.now(), appearance);
    if (!("request" in opening)) {
      const { refusal } = opening;
      const message = refusal.code === "quick_create_unavailable"
        ? t("daemon.quick_create_unavailable")
        : t(`daemon.${refusal.code}`, { agent: isolate(providerLabel(t, providers, refusal.agent)) });
      // An agent's refusal carries its code's own remedy, as the daemon's would.
      const error = refusal.code === "quick_create_unavailable"
        ? new ActionableError(message, "none", { code: refusal.code })
        : new CodedError(message, refusal.code, { agent: providerLabel(t, providers, refusal.agent), agent_id: refusal.agent });
      raiseError(error, { title: t("dialog.session.blockedTitle") });
      return;
    }
    const startedIn = latestWorkspaceId.current;
    pending.current = true;
    void confirmLaunch(opening.request.account, () => request(opening.request)
      .then((reply) => {
        if (reply.type === "session_opened" && latestWorkspaceId.current === startedIn) onOpened(reply.session.id);
      })
      .catch(alertFailure({ title: t("dialog.session.failedTitle") })))
      .finally(() => {
        pending.current = false;
      });
  };
}
