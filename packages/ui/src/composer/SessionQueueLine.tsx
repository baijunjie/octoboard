import React, { useRef, useState } from "react";

import { StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { FadeOverflow } from "../components/text/FadeOverflow";
import { useT } from "../i18n/react";
import { liveAnnouncerProps } from "../primitives";
import { TerminalNoticeBar } from "../terminal/TerminalNoticeBar";
import { useAnnouncedOnRise } from "../terminal/useAnnouncedOnRise";
import { failedCount, useMessageQueue } from "./messageQueue";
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

/** The terminal's queue announcement, and its compact queue line while the composer is closed. While a queued message
 * is back marked Not delivered or Refused, the line is a warning, its count followed by a badge counting those, and the
 * first such mark is announced once; a Send now refused with its message back on its row is announced with its reason. */
export function SessionQueueLine({ session, held, deferred = false, composerOn = false }: {
  session: string;
  /** Hold announcements while the terminal is out of reach or under a pending cover. */
  deferred?: boolean;
  composerOn?: boolean;
  held: { onFocus: (event: React.FocusEvent) => void; onBlur: (event: React.FocusEvent) => void };
}): React.ReactElement {
  const t = useT();
  const messages = useMessageQueue(session);
  const queueRegion = useRef<HTMLDivElement>(null);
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
  const queuedSaid = useSentenceAsDue(useAnnouncedOnRise(session, count > 0, t("queue.count", { count }), deferred));
  const said = refusalSaid ?? failedSaid ?? queuedSaid;
  // A live announcer, as the terminal's attended regions are: the write may come with an unrelated modal open. It takes no
  // layout box, so it adds no gap among the bars over the terminal.
  const announcer = <div {...liveAnnouncerProps()} className="contents"><StatusAnnouncer text={said} clearAfterRead /></div>;
  if (count === 0 || composerOn) return announcer;
  return (
    <>
      {announcer}
      <div ref={queueRegion} data-region="queue" {...held} className="flex w-full justify-center">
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
