import { errorPresentation, type ErrorPresentation } from "../errors/errorPresentation";
import { FileText } from "lucide-react";
import React, { useContext, useEffect, useId, useLayoutEffect, useState } from "react";

import { PagerButton } from "../components/controls/PagerButton";
import { PaneFailure } from "../components/alerts/PaneFailure";
import { ChangeAnnouncer } from "../components/announce/ChangeAnnouncer";
import { StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { RetryStatusMark } from "../components/status/RetryStatusMark";
import { StatusBadge } from "../components/status/StatusBadge";
import { HandoffOnUnmount } from "../components/focus/HandoffOnUnmount";
import { handFocusToRegionLanding } from "../components/focus/modalFocus";
import { PanelHeader } from "../components/panel/PanelHeader";
import { CenteredEmptyPanel } from "../components/panel/EmptyPanel";
import { FadeOverflow } from "../components/text/FadeOverflow";
import { withoutMarks } from "../format/textMarkdown";
import { useCurrentLanguage, useT } from "../i18n/react";
import type { Page } from "../protocol";
import { markPageSeen, useDaemon, useDaemonStore } from "../store";
import { listPages } from "./listPages";
import { formatPageTime } from "./pageTime";
import { SelectablePage } from "../viewer/SelectablePage";
import { PageView } from "./page/PageView";
import { ReportShownContext } from "./reportShown";

/**
 * A session's report panel: the Report panel of the right pane (`panels/panelRegistry.tsx`) while
 * a console session owns the pane (see `layout/asideOwner.ts`) or a project session with pages is
 * selected, which is what makes its pages visible at all. Lists pages (`listPages.ts`) on mount and on
 * every snapshot — the daemon never replays a missed `page_created` on its own (see the `page_list`
 * row under "Daemon to client" in `apps/daemon/PROTOCOL.md`), so re-listing is the only way to recover
 * from one. Switching to another session mounting a fresh instance, so that its position is
 * not carried over from the previous one, is the call site's concern, not this component's.
 *
 * Every page is read-only: a page is a report, and what the user is asked goes through the Questions card. A page
 * stored with a form before then shows its fields as values to read (`PageView`).
 */
export function ReportPanel({ sessionId }: { sessionId: string }): React.ReactElement {
  const t = useT();
  const { request, store } = useDaemon();
  const language = useCurrentLanguage();
  const heldPages = useDaemonStore((s) => s.pages.get(sessionId));
  const unseenPages = useDaemonStore((s) => s.unseenPages.get(sessionId));
  const deletedPages = useDaemonStore((s) => s.deletedPages.get(sessionId));
  const listed = useDaemonStore((s) => s.listedPages.has(sessionId));
  const connectionState = useDaemonStore((s) => s.connectionState);
  const snapshotEpoch = useDaemonStore((s) => s.snapshotEpoch);
  const shown = useContext(ReportShownContext);

  // The user's position, held as the id of the page they paged to rather than an index —
  // `undefined` means "following the newest". An id survives the list changing size or shape
  // (a reconnect's re-list, or a `page_created` appending) because it is looked up fresh on every
  // render instead of being carried across one as a stale index would be.
  const [anchorId, setAnchorId] = useState<string>();
  // Whether the page this showing of the panel starts on has been chosen. Hiding the panel, mounted or not, ends the
  // showing.
  const [opened, setOpened] = useState(false);
  // The page last shown while following the newest.
  const [followedId, setFollowedId] = useState<string>();
  // Why the last listing failed, until one succeeds; `attempt` asks again. With no pages to show it is
  // the state of the panel, a whole-card failure that announces itself; with pages it is a mark at
  // the title (`showsPages`), which the panel's status region says.
  const [listFailure, setListFailure] = useState<ErrorPresentation>();
  // Counts the failures, so a whole-card failure that repeats in the same words is announced again.
  const [failures, setFailures] = useState(0);
  // The snapshot whose listing failed last: until another, the pages held are all there is to show.
  const [failedEpoch, setFailedEpoch] = useState<number>();
  // The failure (by its count) the whole card announced, which a mark that replaces it must not say again.
  const [spokenAsCard, setSpokenAsCard] = useState(0);
  const markId = useId();
  // A page pushed after a snapshot, or an old one an older daemon revised, arrives ahead of the listing. While the page
  // to show is not among those held, showing one of them would flash it and mark it seen, so the panel waits for the
  // listing as if it held none. Following, the page last followed not being held is what says the newest is not known.
  const position = anchorId ?? followedId;
  const awaited = opened ? (position === undefined ? [] : [position]) : Array.from(shown ? (unseenPages ?? []) : []);
  const awaitsListing = !listed && failedEpoch !== snapshotEpoch
    && awaited.some((id) => !deletedPages?.has(id) && !heldPages?.some((page) => page.id === id));
  const sessionPages = awaitsListing ? undefined : heldPages;
  const showsPages = sessionPages !== undefined && sessionPages.length > 0;
  const [attempt, setAttempt] = useState(0);
  // Whether Try again's listing is out: its button stays where it is, unavailable, rather than
  // taking a second press, and the failure stays shown until the listing answers.
  const [retrying, setRetrying] = useState(false);

  // `snapshotEpoch` (rather than `connectionState` alone) is what makes lag recovery re-list too:
  // the daemon answers a lagged broadcast receiver with a fresh `snapshot` on the same socket, so
  // the connection never goes through a state change of its own.
  useEffect(() => {
    if (connectionState !== "open") {
      setRetrying(false);
      return;
    }
    // Guards against a slow reply for a session the user has since switched away from (and
    // possibly back to) landing a now-stale error after the fact.
    let stale = false;
    listPages({ request, store }, sessionId, snapshotEpoch).then(
      () => {
        if (stale) return;
        setListFailure(undefined);
        setRetrying(false);
      },
      (err: unknown) => {
        if (stale) return;
        setListFailure(errorPresentation(err));
        setFailures((n) => n + 1);
        setFailedEpoch(snapshotEpoch);
        setRetrying(false);
      },
    );
    return () => {
      stale = true;
    };
  }, [sessionId, connectionState, snapshotEpoch, attempt, request, store]);

  if (listFailure !== undefined && !showsPages && spokenAsCard !== failures) setSpokenAsCard(failures);

  // Coming on screen starts at the oldest page not seen yet, chosen while rendering so that no other page is drawn, or
  // marked seen, first. With none unseen the position stays: the newest page for a panel just mounted.
  if (!shown && opened) setOpened(false);
  if (shown && !opened && sessionPages !== undefined) {
    setOpened(true);
    const oldestUnseen = sessionPages.find((page) => unseenPages?.has(page.id));
    // Before the listing, the last page held is the newest if it was pushed live, but a revised one can be of any age.
    const newest = oldestUnseen === sessionPages.at(-1) && (listed || !oldestUnseen?.content_revision);
    if (oldestUnseen) setAnchorId(newest ? undefined : oldestUnseen.id);
  } else if (listed && anchorId !== undefined && sessionPages?.at(-1)?.id === anchorId) {
    // The pages after it were withdrawn: the page read is the newest now, so the next push is followed.
    setAnchorId(undefined);
  } else if (opened && anchorId === undefined && showsPages && sessionPages.at(-1)?.id !== followedId) {
    setFollowedId(sessionPages.at(-1)?.id);
  }

  const retryList = () => {
    setRetrying(true);
    setAttempt((n) => n + 1);
  };

  // Pages already here stay usable, so the failure to refresh them is a warning at the title, not an
  // Alert above them. A failure with no pages is the whole-card one, which announces itself.
  const listingFailureMark = listFailure !== undefined && showsPages && (
    <>
      {/* The mark goes as the listing answers; focus it or its popover held goes to the header's first control. */}
      <HandoffOnUnmount from={`[data-status-mark-id="${markId}"]`} to={() => handFocusToRegionLanding("panel-report")} />
      <RetryStatusMark tone="warning" markId={markId} label={t("report.listFailed")} error={listFailure} retrying={retrying} onRetry={retryList}>
        <p>{t("report.listFailed.sentence")}</p>
      </RetryStatusMark>
    </>
  );
  // The panel keeps its place while the first `list_pages` is in flight: dropping out and back
  // would resize the terminal pane, a real SIGWINCH to the agent, on every session switch.
  const renderPanel = (): React.ReactElement => {
    // A fragment like the states after it, so the header, and focus on its Close button, survives the
    // list arriving.
    if (sessionPages === undefined && listFailure === undefined) return <><PanelHeader title={t("panel.report.name")} /></>;
    if (sessionPages === undefined || (sessionPages.length === 0 && listFailure !== undefined)) {
      return (
        <>
          <PanelHeader title={t("panel.report.name")} />
          {listFailure && (
            <FailureGoes className="contents">
              <PaneFailure title={t("report.listFailed")} message={listFailure} announce attempt={failures} pending={retrying} onRetry={retryList} />
            </FailureGoes>
          )}
        </>
      );
    }

    if (sessionPages.length === 0) {
      return (
        <>
          <PanelHeader title={t("panel.report.name")} />
          <CenteredEmptyPanel icon={FileText} message={t("report.empty")} />
        </>
      );
    }

    // Look the anchor up fresh: an id either still names a page in the current list or it does not,
    // and falling back to the newest on a miss is the "re-arm following" behaviour `goTo` relies on.
    const anchorIndex = anchorId !== undefined ? sessionPages.findIndex((p) => p.id === anchorId) : -1;
    const displayIndex = anchorIndex === -1 ? sessionPages.length - 1 : anchorIndex;
    const page = sessionPages[displayIndex];

    const goTo = (index: number) => {
      // Clearing the anchor on the newest page makes "following" its own state again: the next
      // `page_created` then needs no special-casing to keep the view on the new newest page.
      setAnchorId(index === sessionPages.length - 1 ? undefined : sessionPages[index].id);
    };

    return (
      <>
        {/* A previous / next pager with "n / m", hand-assembled from buttons: HeroUI's `Pagination` is a list of
          numbered pages, which neither reads as nor behaves like this. After it comes the page's timestamp and the
          states it is in. The timestamp's width is whatever the user's locale makes of it, so it is the element that
          gives way, down to nothing, rather than pushing the pager, the badge or the header's buttons off the panel's
          edge when narrow. */}
        <PanelHeader title={t("panel.report.name")} titleMark={listingFailureMark || undefined} growChildren>
          <div className="flex min-w-0 flex-1 items-center gap-2 text-xs text-app-muted">
            <div className="flex shrink-0 items-center gap-1">
              <PagerButton
                label={t("report.previous")}
                direction="previous"
                isDisabled={displayIndex === 0}
                onPress={() => goTo(displayIndex - 1)}
              />
              {/* The page count is a range written with `/`, which reads left to right whatever the
                interface direction is: mirrored, "1 / 12" would say page 12 of 1. */}
              <span dir="ltr" className="whitespace-nowrap">
                {t("report.position", { index: displayIndex + 1, total: sessionPages.length })}
              </span>
              <PagerButton
                label={t("report.next")}
                direction="next"
                isDisabled={displayIndex === sessionPages.length - 1}
                onPress={() => goTo(displayIndex + 1)}
              />
            </div>
            <FadeOverflow as="span" className="min-w-0 flex-1 contain-inline-size">
              {formatPageTime(page.created_at, language)}
            </FadeOverflow>
            {/* A page stored with a form that was submitted before pages became read-only. */}
            {page.submission !== null && (
              <StatusBadge variant="soft" color="success">
                {t("report.submitted")}
              </StatusBadge>
            )}
          </div>
        </PanelHeader>
        <PageSection key={page.id} sessionId={sessionId} page={page} />
      </>
    );
  };

  // The mark's words are said once through the panel's own status region, mounted through every state
  // above, unless this failure was already announced as the whole card before pages arrived.
  const markSpoken = listFailure !== undefined && showsPages && spokenAsCard !== failures;
  return (
    <>
      <StatusAnnouncer text={markSpoken ? t("report.listFailed") : undefined} />
      {renderPanel()}
    </>
  );
}

/** Holds a failure shown in the panel, and hands focus on when it goes while it holds focus (the
 * listing answered after Try again was pressed from the keyboard): its button goes with it, and
 * the focus would fall to the page. */
function FailureGoes({ className, children }: { className: string; children: React.ReactNode }): React.ReactElement {
  const id = useId();
  return (
    <>
      <HandoffOnUnmount from={`[id="${id}"]`} to={() => handFocusToRegionLanding("panel-report")} />
      <div id={id} className={className}>{children}</div>
    </>
  );
}

/** One page's content, in a scroller of its own. Keyed by `page.id` at the call site, so another page starts with a view
 * of its own. While the panel is on screen, the page it shows is seen, again after each revision counted while
 * it is in view: the other pages stay counted on the Report toggle until they are paged to. */
function PageSection({ sessionId, page }: { sessionId: string; page: Page }): React.ReactElement {
  const t = useT();
  const { store } = useDaemon();
  const shown = useContext(ReportShownContext);
  const unseen = useDaemonStore((s) => s.unseenPages.get(sessionId)?.has(page.id) ?? false);
  useLayoutEffect(() => {
    if (shown && unseen) markPageSeen(store, sessionId, page.id);
  }, [store, sessionId, page.id, shown, unseen]);
  const pageId = useId();
  const epoch = useDaemonStore((s) => s.snapshotEpoch);
  return (
    <>
      <HandoffOnUnmount from={`[id="${pageId}"]`} to={() => handFocusToRegionLanding("panel-report")} />
      <PageChange key={epoch} page={page} />
      <SelectablePage id={pageId} content={page.content} label={page.content.title === undefined ? t("panel.report.name") : withoutMarks(page.content.title)} className="min-h-0 flex-1">
        <PageView content={page.content} submission={page.submission} />
      </SelectablePage>
    </>
  );
}

/** A new view and a snapshot both establish a baseline. Only a revision of the page still in view is announced. */
function PageChange({ page }: { page: Page }): React.ReactElement {
  const t = useT();
  const [before, setBefore] = useState(page);
  const [count, setCount] = useState(0);
  if (before !== page) {
    setBefore(page);
    if ((page.content_revision ?? 0) > (before.content_revision ?? 0)) setCount(count + 1);
  }
  return <ChangeAnnouncer count={count} text={t("report.pageUpdated")} />;
}
