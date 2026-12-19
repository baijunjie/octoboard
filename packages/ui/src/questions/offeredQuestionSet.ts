import type { Session } from "../protocol";
import { isLive } from "../sessions/sessionStatus";

/**
 * The id of the question set the Questions card is offered for: the selected session's pending set
 * (`Session.pending_question_set`, absent from an older daemon's record) while the session has a running process (an
 * interrupted session has nothing to answer into, and its Resume must stay reachable). `undefined` when it is not
 * offered.
 */
export function offeredQuestionSet(session: Pick<Session, "status" | "pending_question_set"> | undefined): string | undefined {
  return session?.pending_question_set && isLive(session.status) ? session.pending_question_set.id : undefined;
}

/** Whether the card of the offered set is expanded: offered, and its set is not among the ones the user collapsed. A set
 * that is not among them is expanded, so a new or replacing set (a new id) arrives expanded. */
export function questionsExpanded(offered: string | undefined, collapsed: readonly string[]): boolean {
  return offered !== undefined && !collapsed.includes(offered);
}
