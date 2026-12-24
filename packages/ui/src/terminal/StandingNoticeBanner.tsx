import { X } from "lucide-react";
import React from "react";

import { FailureBody, codedMessageNode, errorDetails, errorRemedy } from "../components/alerts/errorParts";
import { RecoveryLink, failureRecoveryAction } from "../components/alerts/ErrorGuidance";
import { usePopoverOwnerProps } from "../components/hint/popoverOwner";
import { FadedScroller, useFadeRegion } from "../components/scroll/scrollFade";
import { FadeOverflow } from "../components/text/FadeOverflow";
import { useHandoffAfterRemoval } from "../components/focus/HandoffOnUnmount";
import { useFocusHandoff } from "../components/focus/useFocusHandoff";
import { useWaitingMessages } from "../composer/messageQueue";
import { WaitingMessageEntry } from "../composer/WaitingMessageEntry";
import { sendsOthers, type WaitingMessage } from "../composer/writeOrder";
import { CodedError } from "../errors/codedError";
import { daemonMessage } from "../errors/daemonMessage";
import { failureSummaryText } from "../errors/errorText";
import { isUncataloguedFailure } from "../errors/uncataloguedFailure";
import { useCurrentLanguage, useT } from "../i18n/react";
import { Button, Popover, PopoverContent, type ButtonPress } from "../primitives";
import type { Session, StandingNotice } from "../protocol";
import { useDaemonStore } from "../store";
import { shownStandingNotices, standingNoticeKey, waitingMessageKey } from "../store/standingNotices";
import { SkippedItems, skippedItemsText } from "./SkippedItems";
import { TerminalNoticeBar } from "./TerminalNoticeBar";

/** A standing notice worded in the window's language, with the names of the records it names as they are now: its
 * whole plain message, remedy and details included; with `summary`, its summary alone
 * (`failureSummaryText`), as the banner's bar shows it, its remedy and details being in its entry of the list. A code
 * the window has no words for is the daemon's own text either way. */
export function useStandingNoticeText(notice: StandingNotice | undefined, summary = false): string {
  const language = useCurrentLanguage();
  const t = useT();
  return useDaemonStore((s) => {
    if (!notice) return "";
    if (!summary || isUncataloguedFailure(notice)) return daemonMessage(language, notice.code, notice.params, notice.message, s);
    // A code with no summary of its own (`noSummary`) has only its plain message to show.
    return failureSummaryText(t, language, new CodedError(notice.message, notice.code, notice.params), s) || daemonMessage(language, notice.code, notice.params, notice.message, s);
  });
}

/** A standing notice as it is spoken on arrival: its whole plain message, then what it says was left out of the session
 * (`skippedItemsText`). A code the window has no words for is the daemon's own text, which names those itself. */
export function useStandingNoticeAnnouncement(notice: StandingNotice | undefined): string {
  const t = useT();
  const text = useStandingNoticeText(notice);
  if (!notice?.skipped?.length || isUncataloguedFailure(notice)) return text;
  return `${text}${t("common.sentenceSeparator")}${skippedItemsText(t, notice)}`;
}

/** An item to note in a session: a message that waits on its input box, or a standing notice. `key` is what a dismissal hides
 * it by (`State.dismissedStandingNotices`). */
export type SessionWarning =
  | { kind: "wait"; key: string; waiting: WaitingMessage; sendsOthers: boolean }
  | { kind: "notice"; key: string; notice: StandingNotice };

/**
 * The banner of the items to note in a session (`SessionWarning`), in its terminal's top slot: the messages that wait on
 * its input box and its standing notices (`Session.standing_notices`), as a warning bar (`TerminalNoticeBar`'s `warning`
 * kind). One item is its summary on one line, Details and the button that dismisses it; several are how many there are, All
 * and a button that dismisses every one of them, as the bar names none to dismiss alone. A dismissal is for this window
 * only: a message goes on waiting and is written in its time, and an item raised later shows the bar again. Send now is in a waiting message's entry of the list alone. Details and All
 * open the list of the items, the waiting messages first in the order they are written in, then the notices newest
 * first, each with its summary, its remedy and the failure it nests where it has
 * them, its details and what it says was left out of the session (`SkippedItems`). A lone notice with nothing to add to
 * its summary has no Details: its entry would only repeat the bar, whose clipped summary `FadeOverflow` shows whole. A
 * code the window has no words for is shown by the daemon's own English text. The bar's sentence is hidden from
 * assistive technology: the caller speaks a notice as it arrives (`useAnnouncedOnArrival`), and the buttons are described
 * by it, so a screen reader that reaches the bar hears it again.
 *
 * Its controls are compact and take no focus on a press, as everything over the terminal does; the caller makes the
 * bar a stop of the F6 cycle and hands focus back to the terminal when it goes. Focus in the list goes to the dismiss
 * button where Details goes with the notice that needed it.
 */
export function StandingNoticeBanner({ session, warnings, onDismiss }: {
  session: string;
  /** The items to show, in the order the list shows them (`useSessionWarnings`); at least one. */
  warnings: readonly SessionWarning[];
  onDismiss: (warnings: readonly SessionWarning[]) => void;
}): React.ReactElement {
  const t = useT();
  const dismissRef = React.useRef<HTMLButtonElement>(null);
  // Of Details; React hears focus in the list, a portal, here too.
  const held = useFocusHandoff(() => dismissRef.current?.focus());
  const [first] = warnings;
  const notice = first?.kind === "notice" ? first.notice : undefined;
  const summary = useStandingNoticeText(notice, true);
  const plain = useStandingNoticeText(notice);
  const several = warnings.length > 1;
  const sentence = several ? t("terminal.standingNotice.count", { count: warnings.length }) : notice ? summary : t("queue.wait.announced");
  // A code this window has no words for is the daemon's English text, whose direction is its own, not the interface's.
  const dir = !several && notice && isUncataloguedFailure(notice) ? "auto" : undefined;
  const listLabel = t("terminal.standingNotice.list");
  const dismissLabel = t(several ? "terminal.standingNotice.dismissAll" : "terminal.standingNotice.dismiss");
  const owner = usePopoverOwnerProps();
  const sentenceId = React.useId();
  const listed = several || !notice || entryAddsToSummary(notice, plain);
  return (
    <TerminalNoticeBar
      kind="warning"
      compact
      sentence={<FadeOverflow as="span" dir={dir} titleWhenClipped={sentence} className="min-w-0 flex-1">{sentence}</FadeOverflow>}
      controls={(
        <>
          <span id={sentenceId} hidden dir={dir}>{sentence}</span>
          <span {...held} className="contents">
            {listed && <Popover>
              <Button size="xs" variant="secondary" describedBy={several ? sentenceId : undefined} focusOnPress={false}>
                {t(several ? "terminal.standingNotice.all" : "error.details")}
              </Button>
              <PopoverContent
                placement="bottom end"
                label={listLabel}
                className="control-fills max-w-[min(28rem,calc(100vw-1.5rem))]"
                dialogClassName="p-0 text-sm [overflow-wrap:anywhere]"
                {...owner}
              >
                <SessionWarningList session={session} warnings={warnings} label={listLabel} />
              </PopoverContent>
            </Popover>}
          </span>
          <Button
            ref={dismissRef}
            size="xs"
            variant="ghost"
            iconOnly
            label={dismissLabel}
            tooltip={dismissLabel}
            describedBy={several ? undefined : sentenceId}
            focusOnPress={false}
            onPress={() => onDismiss(warnings)}
          >
            <X className="size-3.5" />
          </Button>
        </>
      )}
    />
  );
}

/** The items in a scroller that stays within a low window: a named stop for the keyboard while it
 * overflows, since they may hold nothing else to focus. Its padding is the room the focus rings inside it need,
 * which the wrapper's margin leaves out. Focus on a Send now that goes, its message written, lands on the popover, not
 * on the next one, which a repeated Enter would send; and the next one, which moves up to where it was, takes no press
 * that goes on from those on it (`useSettledPress`). */
function SessionWarningList({ session, warnings, label }: { session: string; warnings: readonly SessionWarning[]; label: string }): React.ReactElement {
  const region = useFadeRegion({ label });
  const listRef = React.useRef<HTMLDivElement>(null);
  const handoff = useHandoffAfterRemoval(() => listRef.current?.closest<HTMLElement>("[role=dialog]"));
  const takesPress = useSettledPress(warnings);
  return (
    <div ref={listRef} className="flex max-h-[min(24rem,60vh)] flex-col">
      <div className={`m-2.5 flex min-h-0 flex-col rounded-sm ${region.ring}`}>
        <FadedScroller region={region} className="flex min-h-0 flex-col gap-3 p-0.5">
          {warnings.map((warning) => (warning.kind === "notice" ? <StandingNoticeEntry key={warning.key} notice={warning.notice} /> : (
            <section key={warning.key} data-waiting={warning.waiting.id} className={`${ENTRY_CLASS} text-app-muted`}>
              <WaitingMessageEntry
                session={session}
                waiting={warning.waiting}
                sendsOthers={warning.sendsOthers}
                takesPress={takesPress}
                sendNowGone={handoff(`[data-waiting="${CSS.escape(warning.waiting.id)}"] [data-send-now]`)}
              />
            </section>
          )))}
        </FadedScroller>
      </div>
    </div>
  );
}

/** How long the entries have to stand still, and no pointer to press, before a pointer's press is taken for the entry
 * under it. */
const SETTLED_PRESS_MS = 600;

/** Tells whether a press in the list is meant for the entry it lands on. A mouse's, a finger's or a pen's is not within
 * `SETTLED_PRESS_MS` of its last one, taken or refused, whose message may lose its words at once and draw the entries
 * after it up under the pointer, nor of an entry leaving the list, which does so too: a run of clicks on one Send now
 * never goes on to the next message's. A press by the keyboard or a screen reader goes to what holds focus, which no
 * entry moves under, so it is always taken. */
function useSettledPress(warnings: readonly SessionWarning[]): (pointerType: ButtonPress["pointerType"]) => boolean {
  const keys = warnings.map(({ key }) => key);
  const shown = React.useRef<readonly string[]>(keys);
  const settling = React.useRef<ReturnType<typeof setTimeout>>(undefined);
  const settle = () => {
    clearTimeout(settling.current);
    settling.current = setTimeout(() => { settling.current = undefined; }, SETTLED_PRESS_MS);
  };
  React.useLayoutEffect(() => {
    if (shown.current.some((key) => !keys.includes(key))) settle();
    shown.current = keys;
  }, [keys.join("\n")]);
  React.useEffect(() => () => clearTimeout(settling.current), []);
  return (pointerType) => {
    if (pointerType !== "mouse" && pointerType !== "touch" && pointerType !== "pen") return true;
    const settled = settling.current === undefined;
    settle();
    return settled;
  };
}

/** Whether a notice's entry in the list (`StandingNoticeEntry`) holds more than the summary the bar shows: a remedy or
 * details, which `FailureBody` lays out under it, or what was left out of the session. A code with no words here is its text alone. `text` is the notice's
 * plain message. */
function entryAddsToSummary(notice: StandingNotice, text: string): boolean {
  if (isUncataloguedFailure(notice)) return false;
  if (notice.skipped?.length) return true;
  const presentation = new CodedError(text, notice.code, notice.params);
  return !!errorRemedy(presentation) || !!errorDetails(presentation);
}

/** An entry of the list, a line between it and the one before it. */
const ENTRY_CLASS = "flex flex-col gap-1 [&:not(:first-child)]:pt-3 [&:not(:first-child)]:hairline-t";

/** One notice in the banner's list: its sentence, then its remedy and the failure it nests where its record names them,
 * then its details, as a failure mark's popover lays a failure out (`FailureBody`); the link out of a remedy that has
 * one under them, and what was left out of the session last. A code with no words here is its English text alone, in its own direction. */
function StandingNoticeEntry({ notice }: { notice: StandingNotice }): React.ReactElement {
  const t = useT();
  const text = useStandingNoticeText(notice);
  if (isUncataloguedFailure(notice)) {
    return <section className={`${ENTRY_CLASS} text-foreground`}><p dir="auto">{notice.message}</p></section>;
  }
  const presentation = new CodedError(text, notice.code, notice.params);
  // A standing notice's sentence carries its own step (an account read as logged out says to log in in the terminal):
  // it is read in the banner and, by a window that predates the banner, as a toast. So the remedy its record names for
  // the dialogs that refuse on it (`accountNotSignedIn`: choose another account, or log in) is not added here; only the
  // remedy `FailureBody` words, a remedy line of the code's own or of the failure it nests, is.
  return (
    <section className={`${ENTRY_CLASS} text-app-muted [&>p:first-child]:text-foreground`}>
      <FailureBody error={presentation} summary={codedMessageNode(notice, text, "summary")} />
      <RecoveryLink action={failureRecoveryAction(t, presentation)} size="xs" />
      <SkippedItems notice={notice} />
    </section>
  );
}

/** The standing notices of `session` this window shows (`shownStandingNotices`), none for an archived session, whose
 * history covers its terminal. */
export function useShownStandingNotices(session: Session | undefined): readonly StandingNotice[] {
  const dismissed = useDaemonStore((s) => s.dismissedStandingNotices);
  const waitsTold = useDaemonStore((s) => s.heldMessages !== null);
  return React.useMemo(() => (session?.status === "archived" ? NO_NOTICES : shownStandingNotices(session, dismissed, waitsTold)), [session, dismissed, waitsTold]);
}

/** The items to note in `session` that this window shows, in the order the banner lists them: its messages that
 * wait on the input box, in the order they are written in, then its standing notices, newest first; without those
 * dismissed here. */
export function useSessionWarnings(session: Session | undefined): readonly SessionWarning[] {
  const id = session?.id;
  const archived = session?.status === "archived";
  const notices = useShownStandingNotices(session);
  const waiting = useWaitingMessages(id);
  const dismissed = useDaemonStore((s) => s.dismissedStandingNotices);
  return React.useMemo(() => {
    if (id === undefined || archived) return [];
    const waits = waiting.map((message, index): SessionWarning => ({
      kind: "wait",
      key: waitingMessageKey(id, message.list, message.id),
      waiting: message,
      sendsOthers: sendsOthers(waiting, index),
    }));
    return [
      ...waits.filter(({ key }) => !dismissed.has(key)),
      ...[...notices].reverse().map((notice): SessionWarning => ({ kind: "notice", key: standingNoticeKey(id, notice), notice })),
    ];
  }, [id, archived, notices, waiting, dismissed]);
}

const NO_NOTICES: readonly StandingNotice[] = [];
