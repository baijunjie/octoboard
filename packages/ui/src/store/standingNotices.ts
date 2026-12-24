import { CODE } from "../errors/codes";
import type { QueuedMessage, Session, StandingNotice } from "../protocol";

/** What tells one standing notice of a session from every other: its session, code, `detail` param and the time it was
 * raised (`Session.standing_notices`). A notice raised again, by a later launch or with a new reading, has a new time,
 * so a dismissal of the earlier one does not hide it. */
export function standingNoticeKey(session: string, notice: StandingNotice): string {
  return JSON.stringify([session, notice.code, notice.params.detail ?? null, notice.at]);
}

/** What tells one message waiting on a session's input box from every other, as an item of the banner the user can dismiss: its
 * session, its list (`queued`: the composer queue; `held`: `State.heldMessages`) and its id. Not its place, reason or
 * time, whose changes make no new item of it. */
export function waitingMessageKey(session: string, list: "queued" | "held", id: string): string {
  return JSON.stringify([session, list, id]);
}

/** `dismissed` without the queued messages that `queues` no longer has in delivery: one sent again and held again is a
 * new item, though its id is the same. A held message's id is of one wait only, and stays. */
export function keptDismissals(dismissed: ReadonlySet<string>, queues: ReadonlyMap<string, readonly QueuedMessage[]> | null): ReadonlySet<string> {
  const kept = Array.from(dismissed).filter((key) => {
    const [session, list, id, ...rest] = JSON.parse(key) as [string, string, string, ...unknown[]];
    return rest.length > 0 || list !== "queued" || queues?.get(session)?.some((message) => message.id === id && message.state === "sending");
  });
  return kept.length === dismissed.size ? dismissed : new Set(kept);
}

/** The session a `standingNoticeKey` or `waitingMessageKey` belongs to. */
export function standingNoticeSession(key: string): string {
  const [session] = JSON.parse(key) as [string];
  return session;
}

/** The standing notices of `session` this window shows: those on its record that the user has not dismissed here, in
 * the order the daemon raised them (the newest last). Not `message_waits_on_input` where the daemon tells of each message
 * that waits (`waitsTold`: it sends `State.heldMessages`), which it is raised beside for windows that predate that. */
export function shownStandingNotices(session: Session | undefined, dismissed: ReadonlySet<string>, waitsTold: boolean): readonly StandingNotice[] {
  const notices = session?.standing_notices;
  if (!session || !notices?.length) return NO_NOTICES;
  const shown = notices.filter((notice) => !dismissed.has(standingNoticeKey(session.id, notice)) && !(waitsTold && notice.code === CODE.message_waits_on_input));
  return shown.length === notices.length ? notices : shown;
}

const NO_NOTICES: readonly StandingNotice[] = [];
