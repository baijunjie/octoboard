import type { Session, SessionKind } from "../protocol";
import { knownValues } from "../values/knownValue";

/** Whether `raw` is a kind of session this build knows. */
export const isSessionKind = knownValues<SessionKind>({ hub: true, project: true });

/** Whether a workspace lists `session` among its hub sessions: a hub session, or one of a kind this build does
 * not know (a newer daemon's) that belongs to no project, which is shown there and nothing hub-session-specific is
 * offered for it (those read `kind === "hub"`). */
export function listedAmongHubSessions(session: Pick<Session, "kind" | "project_id">): boolean {
  return session.kind === "hub" || (!isSessionKind(session.kind) && !session.project_id);
}
