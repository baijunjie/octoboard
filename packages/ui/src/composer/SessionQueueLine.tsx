import React, { useRef, useState } from "react";

import { StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { FadeOverflow } from "../components/text/FadeOverflow";
import { useT } from "../i18n/react";
import { liveAnnouncerProps } from "../primitives";
import { TerminalNoticeBar } from "../terminal/TerminalNoticeBar";
import { useAnnouncedOnRise } from "../terminal/useAnnouncedOnRise";
import { useMessageQueue } from "./messageQueue";
import { SessionQueueButton } from "./SessionQueueButton";

/** The terminal's queue announcement, and its compact queue line while the composer is closed. */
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
  // Keep the announcement in the same live region as the queue entry moves between the terminal and the composer.
  // A session opened with messages already queued is silent, and a rise is held with the terminal's announcements.
  const due = useAnnouncedOnRise(session, count > 0, t("queue.count", { count }), deferred);
  // The sentence as it was when it came due, which carries the count at that moment (a change during the attended wait
  // included); a later change while the line shows is not said. Let go once nothing is due, for the next rise.
  const [delivered, setDelivered] = useState<string>();
  if (due === undefined && delivered !== undefined) setDelivered(undefined);
  if (due !== undefined && delivered === undefined) setDelivered(due);
  const said = due === undefined ? undefined : (delivered ?? due);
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
          sentence={<FadeOverflow as="span" titleWhenClipped={t("queue.count", { count })} className="min-w-0 flex-1">{t("queue.count", { count })}</FadeOverflow>}
          controls={<SessionQueueButton session={session} messages={messages} anchor={queueRegion} />}
        />
      </div>
    </>
  );
}
