import { useShallow } from "zustand/react/shallow";

import type { Session } from "../protocol";
import { useDaemonStore } from "./react";
import type { State } from "./state";
import { type SessionRanking, topStatus } from "../sessions/order";
import { holdsAccountSwitch, sessionShownStatusKind, type ShownStatusKind } from "../sessions/sessionStatus";
import { countWaiting, countWaitingInTree } from "../sessions/waiting";
import { indexSessions, sessionsOf } from "../sessions/sessionIndex";

/** Every session of a workspace, hub sessions included. The array is the same one until a
 * session of this workspace is added, removed or changed, so an event about another workspace's
 * session does not render what reads it. */
export function useHubSessions(workspaceId: string): Session[] {
  return useDaemonStore((s) => sessionsOf(indexSessions(s.sessions).byWorkspace, workspaceId));
}

/** Every session of a project, kept the same way as `useHubSessions`. */
export function useProjectSessions(projectId: string): Session[] {
  return useDaemonStore((s) => sessionsOf(indexSessions(s.sessions).byProject, projectId));
}

/** A workspace's hub sessions, the same array while none of them changes. */
export function useOwnerSessions(workspaceId: string): Session[] {
  return useDaemonStore(useShallow((s) => sessionsOf(indexSessions(s.sessions).byWorkspace, workspaceId).filter((x) => x.kind === "hub")));
}

/** A workspace's archived hub sessions, the same array while none of them changes: all a workspace's
 * menu reads of its sessions. */
export function useArchivedOwnerSessions(workspaceId: string): Session[] {
  return useDaemonStore(
    useShallow((s) =>
      sessionsOf(indexSessions(s.sessions).byWorkspace, workspaceId).filter((x) => x.kind === "hub" && x.status === "archived"),
    ),
  );
}

/** Counts the shown statuses of a workspace's unarchived sessions, including its hub sessions. */
export function useWorkspaceStatusCounts(workspaceId: string): Partial<Record<ShownStatusKind, number>> {
  return useDaemonStore(useShallow((s) => {
    const index = indexSessions(s.sessions);
    const counts: Partial<Record<ShownStatusKind, number>> = {};
    for (const session of sessionsOf(index.byWorkspace, workspaceId)) {
      if (session.status === "archived") continue;
      const status = sessionShownStatusKind(session, index.delegatingIds, s.queuedAccountSwitches);
      counts[status] = (counts[status] ?? 0) + 1;
    }
    return counts;
  }));
}

/** The top status (`topStatus`) of all sessions of a project, a kind, so a collapsed project's row renders again only
 * when its marker changes. */
export function useProjectStatus(projectId: string): ShownStatusKind | undefined {
  return useDaemonStore((s) => {
    return topStatus(sessionsOf(indexSessions(s.sessions).byProject, projectId), sessionRankingOf(s));
  });
}

/** The rankings built so far, by the three parts that make one: rank entries, then queued switches, then delegating ids.
 * Keyed on the parts rather than held in one slot, so any number of stores in one realm each get a stable object. */
const rankings = new WeakMap<object, WeakMap<object, WeakMap<object, SessionRanking>>>();

/** What ranks the sessions of `state` in this window (`SessionRanking`). The same object while none of its three parts
 * changes, in any store, so what reads it renders again, and a memo keyed on it recomputes, only when the order can
 * differ. */
export function sessionRankingOf(state: Pick<State, "sessions" | "queuedAccountSwitches" | "rankEntries">): SessionRanking {
  const delegating = indexSessions(state.sessions).delegatingIds;
  const { queuedAccountSwitches: queuedSwitches, rankEntries: entries } = state;
  let byQueued = rankings.get(entries);
  if (!byQueued) rankings.set(entries, (byQueued = new WeakMap()));
  let byDelegating = byQueued.get(queuedSwitches);
  if (!byDelegating) byQueued.set(queuedSwitches, (byDelegating = new WeakMap()));
  let ranking = byDelegating.get(delegating);
  if (!ranking) byDelegating.set(delegating, (ranking = { delegating, queuedSwitches, entries }));
  return ranking;
}

/** `sessionRankingOf` of the store's state, for what orders sessions by their status. */
export function useSessionRanking(): SessionRanking {
  return useDaemonStore((s) => sessionRankingOf(s));
}

/** What `session` shows as its status: a kind, so a row renders again only when its kind changes. */
export function useSessionShownStatus(session: Session): ShownStatusKind {
  return useDaemonStore((s) => sessionShownStatusKind(session, indexSessions(s.sessions).delegatingIds, s.queuedAccountSwitches));
}

/** Whether an account switch holds `session` (`holdsAccountSwitch`), the daemon's or one queued in this window; false
 * for no session. */
export function useAccountSwitchHeld(session: Pick<Session, "id" | "switching_account"> | undefined): boolean {
  return useDaemonStore((s) => session !== undefined && holdsAccountSwitch(session, s.queuedAccountSwitches));
}

/** Whether any session, in any status, is bound to the session `ownerId`. */
export function useHasBoundSessions(ownerId: string): boolean {
  return useDaemonStore((s) => indexSessions(s.sessions).boundOwnerIds.has(ownerId));
}

/** The session `id` names, or none: it changes only when that one session does. */
export function useSession(id: string | null | undefined): Session | undefined {
  return useDaemonStore((s) => (id ? s.sessions.get(id) : undefined));
}

/** The project the session `id` names belongs to, none for a hub session or an unknown id: it
 * changes only when that does, not with the session's every status event. */
export function useSessionProjectId(id: string | null | undefined): string | null | undefined {
  return useDaemonStore((s) => (id ? s.sessions.get(id)?.project_id : undefined));
}

/** How many sessions are waiting for the user in the sidebar's tree (`countWaitingInTree`): a number,
 * so a status event that changes nothing about who waits renders nothing. */
export function useWaitingCount(): number {
  return useDaemonStore((s) => countWaitingInTree(s.workspaces, s.projects, s.sessions));
}

/** The ids of the sessions waiting for the user, the same array until one starts or stops
 * waiting: a status event that changes nothing about who waits renders nothing. */
export function useWaitingIds(): string[] {
  return useDaemonStore(
    useShallow((s) => {
      const ids: string[] = [];
      for (const session of s.sessions.values()) if (session.status === "waiting_user") ids.push(session.id);
      return ids;
    }),
  );
}

/** How many sessions count as waiting for the user (`countWaiting`), wherever they sit: the app icon's badge, which
 * leaves out a session whose process cannot be reached until the link is back, as the in-app badge does. */
export function useShownWaitingCount(): number {
  return useDaemonStore((s) => countWaiting(s.sessions.values()));
}
