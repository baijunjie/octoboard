import type { AsideOwner } from "../layout/asideOwner";
import type { Session } from "../protocol";
import { isLive } from "../sessions/sessionStatus";

/**
 * The id of the question set the Questions panel is offered for, with its top-bar toggle: the selected session's
 * pending set (`Session.pending_question_set`, absent from an older daemon's record), while `owner`, whose stack
 * carries the panel, is the session's own (the console session that owns the pane, or the project the session belongs
 * to) and the session has a running process (an interrupted session has nothing to answer into, and its Resume must
 * stay reachable). `undefined` when it is not offered: while the pane shows another project's panels, is the current console's (its Terminal panel alone), or has no owner,
 * nothing is taken over.
 */
export function offeredQuestionSet(owner: AsideOwner | undefined, session: Pick<Session, "id" | "kind" | "project_id" | "status" | "pending_question_set"> | undefined): string | undefined {
  if (!owner || owner.kind === "console" || !session?.pending_question_set || !isLive(session.status)) return undefined;
  const ownsPane = owner.kind === "report" ? session.kind === "console" && session.id === owner.consoleSession : session.kind !== "console" && session.project_id === owner.project;
  return ownsPane ? session.pending_question_set.id : undefined;
}

/** Whether the panel is open: offered, and its set is not among the ones the user closed. A set that is not among them
 * is open, so a new or replacing set (a new id) opens by itself. */
export function questionsOpen(offered: string | undefined, closed: readonly string[]): boolean {
  return offered !== undefined && !closed.includes(offered);
}
