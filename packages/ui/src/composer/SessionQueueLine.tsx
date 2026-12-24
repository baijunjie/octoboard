import React, { useRef, useState } from "react";

import { StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { FadeOverflow } from "../components/text/FadeOverflow";
import { useT } from "../i18n/react";
import { liveAnnouncerProps } from "../primitives";
import { TerminalNoticeBar } from "../terminal/TerminalNoticeBar";
import { waitingMessageKey } from "../store/standingNotices";
import { useAnnouncedOnArrival } from "../terminal/useAnnouncedOnArrival";
import { useAnnouncedOnRise } from "../terminal/useAnnouncedOnRise";
import { failedCount, useMessageQueue, useWaitingMessages } from "./messageQueue";
import { useDaemonStore } from "../store";
import { useSendNowRefusalSaid } from "./queueRefusals";
import { FailedBadge, SessionQueueButton } from "./SessionQueueButton";

/** The sentence `due` as it was when it came due, which carries the count at that moment (a change during the attended
 * wait included); a later change while it stays due is not said. Let go once nothing is due, for the next rise. */
function useSentenceAsDue(due: string | undefined): string | undefined {
  const [delivered, setDelivered] = useState<string>();
  if (due === undefined && delivered !== undefined) setDelivered(undefined);
  if (due !== undefined && delivered === undefined) setDelivered(due);
  return due === undefined ? undefined : (delivered ?? due);
}

/** The one of `due`, sentences in order of precedence, to be said: the last to come due, or the first of several that do
 * at once. Each is said for its own rise alone: once a later one took its place or it is no longer due, one still due from
 * before is not said again. */
function useLastDue(due: ReadonlyArray<string | undefined>): string | undefined {
  const [seen, setSeen] = useState<{ due: ReadonlyArray<string | undefined>; at: number }>({ due: [], at: -1 });
  let at = seen.at;
  if (due.some((sentence, index) => sentence !== seen.due[index])) {
    const risen = due.findIndex((sentence, index) => sentence !== undefined && sentence !== seen.due[index]);
    if (risen >= 0) at = risen;
    else if (due[at] === undefined) at = -1;
    setSeen({ due, at });
  }
  return due[at];
}

/** The terminal's queue announcement, and its compact queue line while the composer is closed. While a queued message
 * is back marked Not delivered or Refused, the line is a warning, its count followed by a badge counting those, and the
 * first such mark is announced once; a Send now refused with its message back on its row is announced with its reason. */
export function SessionQueueLine({ session, held: heldFocus, deferred = false, composerOn = false }: {
  session: string;
  /** Hold announcements while the terminal is out of reach or under a pending cover. */
  deferred?: boolean;
  composerOn?: boolean;
  held: { onFocus: (event: React.FocusEvent) => void; onBlur: (event: React.FocusEvent) => void };
}): React.ReactElement {
  const t = useT();
  const messages = useMessageQueue(session);
  const queueRegion = useRef<HTMLDivElement>(null);
  const waiting = useWaitingMessages(session);
  const count = messages.length;
  const failed = failedCount(messages);
  // A Send now refused with its message back on its row raises no alert: its reason is said here, once for each refusal,
  // whether or not a mark already stood (`sendQueuedNow`).
  const refusal = useSendNowRefusalSaid(session, deferred);
  // The first message marked as not gone is said once, whether the line or the composer's button shows the queue; the
  // count is said as it was when the mark came. Only the first mark is said, not each one after it while one stands: a
  // user-accepted exception to `docs/standards/ui-accessibility.md`, "Announcements", so a run of failures does not
  // talk over the session; the badge's count and each row's mark carry the rest. A mark that comes with a refused Send
  // now (a first one, or one its row had before it was sent and gets back) is said by the refusal's reason, and counts
  // as said here.
  const failedSaid = useSentenceAsDue(useAnnouncedOnRise(session, failed > 0, t("queue.failedAnnounced", { count: failed }), deferred, { stillDue: () => !refusal.pending }));
  const refusalSaid = refusal.said;
  // Keep the announcement in the same live region as the queue entry moves between the terminal and the composer.
  // A session opened with messages already queued is silent, and a rise is held with the terminal's announcements.
  // One that comes with a message that waits on the input box or is back marked is said by that one's own sentence.
  const queuedSaid = useSentenceAsDue(useAnnouncedOnRise(session, count > 0, t("queue.count", { count }), deferred, { stillDue: () => waiting.length === 0 && failed === 0 }));
  // Each message that starts to wait on the input box is said once, whichever list it is of, as the standing notices it
  // is shown among are; a change of its place, reason or time is not said, nor a wait told of again, nor one whose
  // entry the user dismissed. One of the queue that is sent again is a new wait (`keptDismissals`).
  const dismissed = useDaemonStore((s) => s.dismissedStandingNotices);
  const waitingSaid = useAnnouncedOnArrival(
    session,
    waiting.map(({ list, id }) => waitingMessageKey(session, list, id)).filter((key) => !dismissed.has(key)),
    t("queue.wait.announced"),
    deferred,
    messages.filter(({ state }) => state !== "sending").map(({ id }) => waitingMessageKey(session, "queued", id)),
  );
  const said = useLastDue([refusalSaid, failedSaid, waitingSaid, queuedSaid]);
  // A live announcer, as the terminal's attended regions are: the write may come with an unrelated modal open. It takes no
  // layout box, so it adds no gap among the bars over the terminal.
  const announcer = <div {...liveAnnouncerProps()} className="contents"><StatusAnnouncer text={said} clearAfterRead /></div>;
  if (count === 0 || composerOn) return announcer;
  return (
    <>
      {announcer}
      <div ref={queueRegion} data-region="queue" {...heldFocus} className="flex w-full justify-center">
        <TerminalNoticeBar
          compact
          kind={failed > 0 ? "warning" : "plain"}
          sentence={(
            <>
              <FadeOverflow as="span" titleWhenClipped={t("queue.count", { count })} className="min-w-0 flex-1">{t("queue.count", { count })}</FadeOverflow>
              {failed > 0 && <span className="ms-2 shrink-0"><FailedBadge failed={failed} /></span>}
            </>
          )}
          controls={<SessionQueueButton session={session} messages={messages} anchor={queueRegion} />}
        />
      </div>
    </>
  );
}
