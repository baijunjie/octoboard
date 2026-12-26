import type { Project, Session } from "../protocol";
import { hubSessionAbove } from "../sessions/order";
import type { FocusTarget } from "./types";

/** The id of the project or hub session in focus. */
export function focusTargetId(target: FocusTarget): string {
  return "project" in target ? target.project.id : target.hubSession.id;
}

/** The focused thing as the stored key `resolveFocus` reads. */
export function focusKey(target: FocusTarget): string {
  return `${"project" in target ? "project" : "hubSession"}:${focusTargetId(target)}`;
}

/** The focused thing a stored `key` names, while it exists and belongs to the workspace shown. A
 * hub session that is archived no longer has a row in the sidebar, so it counts as gone. */
export function resolveFocus(
  key: string | undefined,
  workspaceId: string | undefined,
  projects: Map<string, Project>,
  sessions: Map<string, Session>,
): FocusTarget | undefined {
  const separator = key?.indexOf(":") ?? -1;
  if (!key || separator < 0) return undefined;
  const id = key.slice(separator + 1);
  switch (key.slice(0, separator)) {
    case "project": {
      const project = projects.get(id);
      return project && project.workspace_id === workspaceId ? { project } : undefined;
    }
    case "hubSession": {
      const hubSession = sessions.get(id);
      return hubSession?.kind === "hub" && hubSession.workspace_id === workspaceId && hubSession.status !== "archived"
        ? { hubSession }
        : undefined;
    }
    default:
      return undefined;
  }
}

/** Whether `session` belongs to the focused context. Every session of a project belongs to its
 * focus mode: a hub-bound session hidden from the cards is still represented by the summary.
 * A hub session's focus mode contains itself, its live team and the archived sessions its
 * archive reaches. `sessions` resolves the owner chain for that workspace context. */
export function belongsToFocus(target: FocusTarget, session: Session, sessions: Map<string, Session>): boolean {
  if ("project" in target) return session.project_id === target.project.id;
  if (session.id === target.hubSession.id) return true;
  // A live session under it is a card of the view, a bound coordinator's own sessions among them. Its
  // archive reaches less far than that chain does (`boundArchivedSessions`): an archived session of
  // a bound coordinator that is still live is listed in its project's archive, not here, so selecting it
  // leaves this focus mode rather than leaving nothing on screen for the selection.
  if (session.status !== "archived") {
    return hubSessionAbove(session, (id) => sessions.get(id))?.id === target.hubSession.id;
  }
  if (session.bound_to === target.hubSession.id) return true;
  const owner = session.bound_to ? sessions.get(session.bound_to) : undefined;
  return owner?.status === "archived" && owner.bound_to === target.hubSession.id;
}

/** The focus mode to be in while `session` is selected: `focus`, unless the session belongs to
 * another context (`belongsToFocus`), which leaves it. Every way of selecting a session applies
 * this rule. */
export function focusFor(
  focus: FocusTarget | undefined,
  session: Session | undefined,
  sessions: Map<string, Session>,
): FocusTarget | undefined {
  return focus && session && !belongsToFocus(focus, session, sessions) ? undefined : focus;
}

/** The focus mode to be in after selecting `session`: that hub session's own when `enterFocus`
 * asks for it, otherwise what `focusFor` leaves of `focus`. */
export function focusAfterSelect(
  focus: FocusTarget | undefined,
  session: Session,
  enterFocus: boolean,
  sessions: Map<string, Session>,
): FocusTarget | undefined {
  return enterFocus ? { hubSession: session } : focusFor(focus, session, sessions);
}

/** How ⌃Tab selects the hub session it moves to: its focus mode is entered, as with a press on
 * its chip, but an interrupted session is only shown, not resumed — a held or repeated ⌃Tab passes
 * over hub sessions on its way, and must not start an agent in each. */
export const KEY_SWITCH_SELECTION = { enterFocus: true, resume: false } as const;

/** The selected session's eligible context: its hub session owner, through any coordinators, else its project.
 * Stored targets use the same availability rules as a focus view. */
export function selectedSessionFocusTarget(
  selected: Session | undefined,
  projects: Map<string, Project>,
  sessions: Map<string, Session>,
): FocusTarget | undefined {
  if (!selected || (selected.kind === "hub" && selected.status === "archived")) return undefined;
  const owner = selected.kind === "hub" ? selected : hubSessionAbove(selected, (id) => sessions.get(id));
  const key = owner ? `hubSession:${owner.id}` : selected.project_id ? `project:${selected.project_id}` : undefined;
  return resolveFocus(key, selected.workspace_id, projects, sessions);
}

/** The hub session ⌃Tab (`backward`: ⌃⇧Tab) moves to from `currentId`, going round the strip's
 * hub sessions (`switchStrip`) at either end. `undefined` when there is nowhere to go: fewer
 * than two hub sessions, or `currentId` is not one of them. */
export function cycleHubSession(strip: Session[], currentId: string, backward: boolean): Session | undefined {
  const index = strip.findIndex((s) => s.id === currentId);
  if (strip.length < 2 || index < 0) return undefined;
  return strip[(index + (backward ? -1 : 1) + strip.length) % strip.length];
}
