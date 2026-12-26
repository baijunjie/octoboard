import { useEffect, useRef } from "react";

import { useStableHandler } from "../components/hooks/useLatest";
import type { PanelKind } from "../layout/panelKind";
import { openPanel, restoreStack, type OwnerKind, type PanelStack, type PanelStacks } from "../panels/stackState";
import { useDaemonStore } from "../store";

/**
 * What the newest arrival decides about a maximized panel, whichever of the two came last:
 *
 * - A revision, or a push when no report page is in view, in the session the pane follows (`reportSession`) maximizes its
 *   Report panel, opening it first when the user closed it. Only live arrivals count (`State.pageArrivals`): the pages
 *   listed as the window opens or after a reconnect, and what a session got while it was not the one followed, maximize
 *   nothing, as a rise is only noticed while the same session stays followed. Where panels float, reveal the report immediately.
 * - A new question set arriving for the selected session, while its card is on screen, restores a maximized panel once, as
 *   the card floats over the terminal the panel covers. Maximizing again afterwards simply covers the card; selecting the
 *   session again, or the card coming back from the archive view or a page, restores nothing.
 */
export function useMaximizedPanelTakeover({
  ownerKind,
  ownerOrder,
  panelStacks,
  setPanelStack,
  revealReport,
  reportSession,
  reportShown,
  selectedSessionId,
  questionSet,
  questionsCardShown,
}: {
  ownerKind: OwnerKind | undefined;
  ownerOrder: readonly string[];
  panelStacks: PanelStacks;
  setPanelStack: (owner: OwnerKind, stack: PanelStack, options?: { persist?: boolean }) => void;
  /** The session whose pages the pane follows, with or without pages yet (`useProjectReportSession`). */
  revealReport: (owner: OwnerKind) => void;
  reportSession: string | undefined;
  reportShown: boolean;
  selectedSessionId: string | undefined;
  /** The selected session's offered question set (`questions/offeredQuestionSet.ts`). */
  questionSet: string | undefined;
  /** The card of that set is on screen and expanded. */
  questionsCardShown: boolean;
}): void {
  const arrivals = useDaemonStore((s) => reportSession === undefined ? undefined : s.pageArrivals.get(reportSession));
  const reading = useDaemonStore((s) => reportShown && reportSession !== undefined && !!s.pages.get(reportSession)?.length);
  const heard = useRef<{ session: string; created: number; updated: number; reading: boolean } | undefined>(undefined);
  const maximizeReport = useStableHandler((kind: OwnerKind) => {
    setPanelStack(kind, { ...openPanel(panelStacks[kind], "report" satisfies PanelKind, ownerOrder), maximized: "report" });
    revealReport(kind);
  });
  useEffect(() => {
    const before = heard.current;
    const { created, updated } = arrivals ?? { created: 0, updated: 0 };
    heard.current = reportSession === undefined ? undefined : { session: reportSession, created, updated, reading };
    if (!ownerKind || !before || before.session !== reportSession) return;
    // Resizing a report in view reflows its content and can clamp its scroll position.
    if (updated > before.updated || (created > before.created && !before.reading)) maximizeReport(ownerKind);
  }, [reportSession, arrivals, reading]);

  const seenSet = useRef<{ session: string | undefined; set: string | undefined } | undefined>(undefined);
  const restoreMaximized = useStableHandler((kind: OwnerKind) => {
    if (panelStacks[kind].maximized !== undefined) setPanelStack(kind, restoreStack(panelStacks[kind]), { persist: false });
  });
  useEffect(() => {
    const before = seenSet.current;
    seenSet.current = { session: selectedSessionId, set: questionSet };
    if (ownerKind && questionsCardShown && before !== undefined && before.session === selectedSessionId && before.set !== questionSet) restoreMaximized(ownerKind);
  }, [selectedSessionId, questionSet, questionsCardShown]);
}
