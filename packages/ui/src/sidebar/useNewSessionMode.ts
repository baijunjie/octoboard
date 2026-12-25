import { noAgentState, type NoAgentReason } from "../agents/agents";
import type { NewSessionRequest } from "../dialogs/dialogRequest";
import { quickCreateRefusal, quickCreateRefusalNote } from "../dialogs/openSessionRequest";
import { useT } from "../i18n/react";
import { useDaemonStore } from "../store";
import { useQuickCreateModifier } from "./useQuickCreateModifier";

/**
 * How a session-creating control behaves right now. `quick` is whether it shows and takes its quick form: the modifier
 * is held and there is an agent to create with. `blocked` is whether there is no agent that is added and installed, in
 * which case the control is disabled: the session dialog is not opened without one to offer. `unavailable` is why the
 * quick form has nothing to run on where `target` (what the control would open, if it is there) would create, in its
 * short words: the default agent is not installed or not added, or none of its accounts can open a session (each is not
 * logged in, turned off or changing its sharing; a used-up one still can). The quick form is then unavailable, while
 * the dialog still opens. The time the quotas are judged at is read as the store is, not ticked: the modifier is held
 * only for a moment.
 * Only the small controls call this, so the modifier re-renders them and not the view around them.
 */
export function useNewSessionMode(target?: () => NewSessionRequest | undefined): { quick: boolean; blocked: boolean; unavailable: string | undefined } {
  const t = useT();
  const held = useQuickCreateModifier();
  const blocked = useNoAgentToStart();
  const unavailable = useDaemonStore((s) => {
    const request = held && !blocked ? target?.() : undefined;
    const refusal = request && quickCreateRefusal(request, s, Date.now());
    return refusal && quickCreateRefusalNote(t, s.providers, refusal);
  });
  return { quick: held && !blocked, blocked, unavailable };
}

/** Whether no agent is both added and installed, so no session can be started. */
export function useNoAgentToStart(): boolean {
  return useNoAgentReason() !== undefined;
}

export function useNoAgentReason(): NoAgentReason | undefined {
  return useDaemonStore((s) => noAgentState(s.agentAvailability, s.settings.added_agents, s.providers));
}
