import { useEffect, useLayoutEffect, useMemo, useState } from "react";

import { useStableHandler } from "../components/hooks/useLatest";
import type { AsideOwner } from "../layout/asideOwner";
import { useDockedPanelVisible } from "../layout/panelVisibility";
import { useAsideFloats, usePaneDocking } from "../layout/paneWidth";
import { MIN_SINGLE_COLUMN_ASIDE_WIDTH, MIN_TWO_COLUMN_ASIDE_WIDTH } from "../layout/panelColumnWidth";
import { usePaneToggles } from "../layout/usePaneToggles";
import { columnStack, maximizedKind, openPanel, OWNER_KINDS, restoreStack, shownKinds, stackedKinds, toggleKind, unavailableKinds as unavailableKindsOf, type OwnerKind, type PanelStack } from "../panels/stackState";
import { isMaximizedOnly, type PanelKind } from "../layout/panelKind";
import { useFloatingPanel } from "../panels/useFloatingPanel";
import { usePanelStacks } from "../panels/usePanelStacks";
import { useProcessPanel } from "../process/useProcessPanel";
import type { Console, Session } from "../protocol";
import { offeredQuestionSet } from "../questions/offeredQuestionSet";
import { useProjectReportSession } from "../report/useProjectReportSession";
import { useDaemon, useDaemonStore } from "../store";
import type { ShellTerminalScope } from "../terminal/shell/shellTerminalScope";
import { closeIdleShellTerminals, shellTerminalsOf, startShellTerminal } from "../terminal/shell/shellTerminals";
import { useFlashKeys } from "./panelFlashKey";
import { usePanelFlash } from "./usePanelFlash";

/**
 * The window's panes around the agent terminal: the sidebar, as a docked column, a drawer or a
 * peek, the right pane's stack of its owner's panels, docked, folded or floating over the terminal,
 * and the rail, which comes in with the drawer at tablet width and below. It hands back what the layout, the
 * toggles, the F6 cycle and the panes' widths read, and the handlers the top bar and the swipes use;
 * `revealArchive` clears what covers the agent terminal's area in the layout as it is, for the archive view and for a quote.
 */
export function usePaneLayout({
  asideOwner,
  terminalScope,
  hasAside,
  asideProjectId,
  consoles,
  currentConsole,
  selectedSession,
  selectedSessionId,
  focusTerminal,
  sidebarWithoutConsole = false,
}: {
  asideOwner: AsideOwner | undefined;
  /** Whose terminals the owner's Terminal panel holds (`useOwnerTerminalScope`). */
  terminalScope: ShellTerminalScope | undefined;
  hasAside: boolean;
  /** The aside owner's project, while it is a project the store holds. */
  asideProjectId: string | undefined;
  consoles: ReadonlyMap<string, Console>;
  currentConsole: Console | undefined;
  selectedSession: Session | undefined;
  selectedSessionId: string | undefined;
  focusTerminal: () => void;
  /** The Remote devices page shows, whose sidebar (the list of devices) is there with no console too. */
  sidebarWithoutConsole?: boolean;
}) {
  const daemon = useDaemon();
  // `currentConsole` falls back to the first console (`sidebarView.ts`), so it is missing exactly
  // when there is no console at all, and `shownConsole` below with it. No console means no project
  // and no session either, so the content area has nothing for its sidebar, terminal and aside and
  // shows the welcome screen instead. The panes' saved visibility and widths are left as they are:
  // this is an absence of content, not a choice, and they come back as the user left them.
  const noConsoles = currentConsole === undefined;
  // What has no sidebar and no drawer: no console, unless the page of devices has its own list there.
  const noSidebar = noConsoles && !sidebarWithoutConsole;
  // The right pane is a stack of its owner's panels (`panels/stackState.ts`) and shows while one is
  // open: the top bar's toggles, the F6 cycle and the pane itself all read the owner's stack. With
  // none open the pane stays hidden until a panel is explicitly opened.
  // Its Report panel is a session's, not the project's (`panels/usePanelStacks.ts`): the pages are
  // those of the console session that owns the pane, or of the selected project session.
  const projectReport = useProjectReportSession(asideOwner, selectedSession);
  const projectReportSession = projectReport.session;
  const ownerKind = asideOwner?.kind;
  // The Questions panel is a kind of the stack of the owner whose session asked (`questions/offeredQuestionSet.ts`); it is
  // only ever shown maximized, over the conversation view's area at every width, and open for as long as its set is not
  // among the ones the user closed (`panels/usePanelStacks.ts`).
  const questionSet = offeredQuestionSet(asideOwner, selectedSession);
  const { stacks: panelStacks, stored: storedStacks, setStack: setPanelStack, questionsOpen, openQuestions, closeQuestions } = usePanelStacks(projectReportSession, ownerKind ? { owner: ownerKind, set: questionSet } : undefined);
  const ownerOrder = ownerKind ? OWNER_KINDS[ownerKind] : [];
  const reportSessionId = asideOwner?.kind === "report" ? asideOwner.consoleSession : projectReportSession;
  // A session's kind has no toggle and no panel while its session has no pages to show.
  const unavailableKinds = unavailableKindsOf(ownerKind, reportSessionId, questionSet);
  // Memoized: the top bar's toggles are rebuilt from it, and a new array each render would render the top bar again.
  const availableKinds = useMemo(() => (ownerKind ? OWNER_KINDS[ownerKind].filter((kind) => !unavailableKinds.includes(kind)) : []), [ownerKind, unavailableKinds]);
  // At tablet width and below: one panel at a time floats over the agent
  // terminal, which keeps the whole width (`useAsideFloats`, `panels/useFloatingPanel.ts`). The
  // drawer's open state is kept here, as the floating panel has to know it before the pane toggles
  // run.
  const asideFloats = useAsideFloats();
  const [asidePinned, setAsidePinned] = useDockedPanelVisible("aside");
  const [revealAside, setRevealAside] = useState(false);
  const drawer = useState(false);
  const drawerOpen = drawer[0];
  const floating = useFloatingPanel({ floats: asideFloats, owner: ownerKind, stacks: panelStacks, drawerOpen, focusTerminal, unavailable: unavailableKinds });
  // Stable handlers: the right pane takes them (`onPanelClose`, the floating panel's `onClose`), and a new function each render would render it again.
  const notePanelClosed = useStableHandler((kind: PanelKind) => {
    if (kind === "terminal" && terminalScope) void closeIdleShellTerminals(daemon, terminalScope);
  });
  const closeFloating = useStableHandler(() => {
    if (floating.kind !== undefined) notePanelClosed(floating.kind);
    floating.close();
  });
  const floatingShown = floating.kind !== undefined;
  // What the pane's column and the floating group are worked out from holds no Questions panel, which lies over the
  // conversation view's area (`columnStack`).
  const storedStack = ownerKind ? panelStacks[ownerKind] : undefined;
  const columnOwnerStack = useMemo(() => (storedStack ? columnStack(storedStack) : undefined), [storedStack]);
  const ownerStack = asideFloats && ownerKind ? { open: floating.kind ? [floating.kind] : [], shares: {} } : columnOwnerStack;
  // The Questions panel is open over the area whether or not the group is revealed, and at every width.
  const questionsCovering = questionsOpen;
  const openPanels = useMemo(() => (ownerStack ? (shownKinds(ownerStack, ownerOrder) as PanelKind[]) : []), [ownerStack, ownerOrder]);
  const paneShown = openPanels.length > 0;
  const [sidebarRequested] = useDockedPanelVisible("sidebar");
  const dockedPanelCount = ownerStack ? stackedKinds(ownerStack, ownerOrder).length : 0;
  const { sidebarDockable, asideDockable } = usePaneDocking(!noSidebar && sidebarRequested,
    dockedPanelCount > 2 ? MIN_TWO_COLUMN_ASIDE_WIDTH : MIN_SINGLE_COLUMN_ASIDE_WIDTH);
  const isNarrow = !sidebarDockable;
  const asideOverlay = !asideFloats && (!asideDockable || !asidePinned);
  // A maximized panel (`PanelStack.tsx`) leaves the pane's column and covers
  // the agent terminal's area, which is inert meanwhile and not an F6 stop; the sidebar and the
  // panels left in the column stay as they are. With none left there, the column folds away and the
  // area, with the panel over it, reaches the window's end.
  const covered = !asideOverlay && ownerStack !== undefined && maximizedKind(ownerStack, ownerOrder) !== undefined;
  // The conversation view's area is covered by a maximized panel of the column or by the Questions panel.
  const areaCovered = covered || questionsCovering;
  const stackedPanels = ownerStack ? stackedKinds(asideOverlay ? restoreStack(ownerStack) : ownerStack, ownerOrder) : [];
  const columnShown = stackedPanels.length > 0;
  // Hover reveals only an existing floating group; docked and closed cards need a press.
  const panes = usePaneToggles({
    hasSidebar: !noSidebar,
    isNarrow,
    // Below the width that floats panels over the terminal a panel opens only on a press.
    asidePeekable: hasAside && asideOverlay && paneShown && !asideFloats,
    focusTerminal,
    floatingPanel: floatingShown,
    closeFloatingPanel: closeFloating,
    drawer,
  });
  const asideDocked = hasAside && columnShown && !asideFloats && !asideOverlay;
  useEffect(() => {
    if (!revealAside || !asideOverlay) return;
    if (paneShown) panes.asidePeek.reveal(true);
    setRevealAside(false);
  }, [revealAside, asideOverlay, paneShown]);
  /** Floats `kind` of `owner`, out of the sidebar's drawer's way. */
  const openFloating = (owner: OwnerKind, kind: PanelKind) => {
    floating.open(owner, kind);
    if (panes.sidebarOpen) panes.closeSidebar();
  };
  const [peekKind, setPeekKind] = useState<PanelKind>();
  // The project menu omits panels already on screen.
  const panelsOnScreen: PanelKind[] = [...(questionsCovering ? ["questions" as const] : []), ...(asideOverlay && !panes.asidePeek.active ? [] : openPanels)];
  // Every sidebar row takes it, so it keeps its identity until the panels on screen change.
  const panelsKey = panelsOnScreen.filter((kind) => !isMaximizedOnly(kind)).join(",");
  const ownerProjectId = ownerKind === "project" ? asideProjectId : undefined;
  const visibleProjectPanels = ownerProjectId === undefined ? undefined : { project: ownerProjectId, kinds: panelsKey === "" ? [] : panelsKey.split(",") };
  // Where the pane floats, the list is also kept up to date, slowly, for the swipe to know whether the panel has anything to show.
  const processPanel = useProcessPanel(asideOwner, selectedSessionId, panelsOnScreen.includes("processes") ? "live" : asideFloats ? "background" : "off");
  // What each open panel shows content of: a kind announces itself when it opens or its content passes to another owner
  // (`usePanelFlash`). The hover peek opens nothing, so it is not here. The window's layout only takes a new
  // baseline.
  const hostsReady = useDaemonStore((s) => s.hosts !== undefined);
  // What is open at the start is the baseline, the selected session's Report panel included, which is offered only once
  // its pages are listed: the window is ready once that is known for the first time, not again for a later session.
  const [started, setStarted] = useState(false);
  if (!started && hostsReady && projectReport.settled) setStarted(true);
  const flashKeys = useFlashKeys([...(questionsCovering ? ["questions" as const] : []), ...openPanels], asideOwner, terminalScope, { reportSessionId, questionSet, followedProcessSession: processPanel.followedSessionId });
  const { flashes: panelFlashes, request: flashPanel } = usePanelFlash(flashKeys, started, asideFloats ? "floating" : "docked");
  const hasShellTerminals = useDaemonStore((s) => terminalScope !== undefined && shellTerminalsOf(s, terminalScope).length > 0);
  // A swipe opens only a panel with something to show: processes until the list is known to be empty, a terminal once there is one.
  const swipeable = (kind: PanelKind) => {
    if (kind === "processes") return processPanel.error !== undefined || processPanel.trees === undefined || processPanel.trees.length > 0;
    return kind !== "terminal" || hasShellTerminals;
  };
  // The Questions panel is not one a swipe brings in or sends away: it is only shown maximized, over the area.
  const swipeKinds = availableKinds.filter((kind) => !isMaximizedOnly(kind) && swipeable(kind));
  // Pressing the Questions panel's toggle opens or closes it for its set; no shell is started. Opening it at 768 px and
  // below closes the panel floating over the area, so the card is seen (a set that arrives by itself does not).
  const [questionsFocus, setQuestionsFocus] = useState<number>();
  const toggleQuestions = () => {
    if (!ownerKind) return;
    if (questionsOpen) return closeQuestions();
    openQuestions();
    if (asideFloats && floating.kind !== undefined) {
      // Focus inside the card that goes is handed to the Questions card as it appears; left to the card's removal it would fall to `<body>`.
      if (document.activeElement?.closest("[data-panel-card]")) setQuestionsFocus((request) => (request ?? 0) + 1);
      closeFloating();
    }
  };
  const togglePanel = (kind: PanelKind) => {
    if (kind === "questions") return toggleQuestions();
    if (!ownerKind || !ownerStack) return;
    if (asideFloats) {
      panes.asidePeek.hide(false);
      if (floating.kind === kind) return closeFloating();
      openFloating(ownerKind, kind);
      if (kind === "terminal" && terminalScope) void startShellTerminal(daemon, terminalScope, { ifNone: true });
      return;
    }
    if (asideOverlay) {
      const opened = !openPanels.includes(kind);
      const closing = !opened && panes.asidePeek.active;
      if (closing) notePanelClosed(kind);
      const next = closing ? toggleKind(ownerStack, kind, ownerOrder) : openPanel(ownerStack, kind, ownerOrder);
      const remaining = shownKinds(next, ownerOrder) as PanelKind[];
      setPanelStack(ownerKind, next);
      setPeekKind(closing ? remaining[0] : kind);
      if (remaining.length === 0) panes.asidePeek.hide();
      else panes.asidePeek.reveal(true);
      if (!closing) floating.noteOpened(ownerKind, kind);
      if (kind === "terminal" && opened && terminalScope) void startShellTerminal(daemon, terminalScope, { ifNone: true });
      return;
    }
    panes.asidePeek.hide(false);
    const next = toggleKind(ownerStack, kind, ownerOrder);
    if (shownKinds(ownerStack, ownerOrder).includes(kind) && !shownKinds(next, ownerOrder).includes(kind)) notePanelClosed(kind);
    setPanelStack(ownerKind, next);
    // Opening the Terminal panel on a project or console with no terminal starts one; floating it in does not.
    const opened = !shownKinds(ownerStack, ownerOrder).includes(kind) && shownKinds(next, ownerOrder).includes(kind);
    if (opened) floating.noteOpened(ownerKind, kind);
    if (kind === "terminal" && opened && terminalScope) void startShellTerminal(daemon, terminalScope, { ifNone: true });
  };
  // A maximized panel is its owner kind's: once the pane passes to an owner of another kind (a
  // console session) or to none, it is restored, so coming back shows
  // the stack as it was. Moving between projects keeps it.
  useEffect(() => {
    for (const kind of Object.keys(OWNER_KINDS) as OwnerKind[]) {
      if (kind !== ownerKind && panelStacks[kind].maximized !== undefined) setPanelStack(kind, restoreStack(panelStacks[kind]), { persist: false });
    }
  }, [ownerKind]);
  // Opening the Questions panel restores a maximized Report or Terminal panel for good, so closing it finds nothing to
  // maximize again. The stack as read already names `questions` as the maximized one, so no frame shows two.
  const storedMaximized = ownerKind ? storedStacks[ownerKind].maximized : undefined;
  useEffect(() => {
    if (ownerKind && questionsOpen && storedMaximized !== undefined) setPanelStack(ownerKind, restoreStack(storedStacks[ownerKind]), { persist: false });
  }, [ownerKind, questionsOpen, storedMaximized]);
  // The pointer resting on a toggle that goes away (the Report toggle, once its last page is
  // deleted) never leaves it, so no pointerleave would end the peek, and the card would float back
  // by itself when a page arrives long after the pointer has moved on.
  const peekGone = peekKind !== undefined && unavailableKinds.includes(peekKind);
  const hidePeek = panes.asidePeek.hide;
  useLayoutEffect(() => {
    if (peekGone) hidePeek();
  }, [peekGone]);
  const hoverPanelToggle = (kind: PanelKind, hovered: boolean) => {
    if (!hovered) return panes.asidePeek.leave();
    if (!asideOverlay || !paneShown) return;
    setPeekKind(openPanels.includes(kind) ? kind : openPanels[0]);
    panes.asidePeek.reveal();
  };
  const hoverAside = (hovered: boolean) => {
    if (!asideOverlay || !ownerKind || !paneShown) return;
    if (!hovered) return panes.asidePeek.leave();
    setPeekKind(openPanels[0]);
    panes.asidePeek.reveal();
  };
  // The hidden sidebar floats in showing the console whose avatar the pointer is on, which is not
  // the current one until something is pressed in it. That is a plain console view: a focus mode
  // belongs to the current console.
  const peekedId = panes.sidebarPeek.consoleId;
  const peekedConsole = peekedId ? consoles.get(peekedId) : undefined;
  const shownConsole = peekedConsole ?? currentConsole;
  const previewing = shownConsole !== currentConsole;
  // A previewed console that is deleted takes its avatar, and so the pointer's leaving it, with it.
  const { active: peeking, leaveConsole } = panes.sidebarPeek;
  useEffect(() => {
    if (peekedId && peeking && !consoles.has(peekedId)) leaveConsole();
  }, [peekedId, peeking, consoles]);
  // At the tablet boundary and below the rail leaves the row and comes in with the sidebar's drawer; the
  // welcome screen has no drawer, and the rail stays as the way to New console and Settings.
  const railOnDemand = !noSidebar;
  const railAway = railOnDemand && asideFloats && !panes.sidebarOpen;
  // The drawer closing takes the rail with it: focus left in it would fall to `<body>`. A layout
  // effect, so it runs before the browser's own focus fix-up for what just became `inert`, which a
  // swipe's close (from a native listener) would otherwise reach first.
  useLayoutEffect(() => {
    if (railAway && document.activeElement?.closest("[data-region=rail]")) focusTerminal();
  }, [railAway]);

  // The archive view, and a quote's input, are in the agent terminal's area: what covers it, in the layout as it is, is
  // cleared, and nothing else. At tablet width and below that is the panel floating over it, and the remembered stacks
  // stay as they are (a maximization is used again when the pane docks). Above it, a group that floats in on hover is
  // sent away, and the remembered maximization is left (it returns on docking); only a docked, maximized panel is
  // restored.
  // An open Questions panel is closed for its set first, in every layout, and covers nothing until its toggle opens it again.
  const revealArchive = () => {
    if (questionsOpen) closeQuestions();
    if (asideFloats) {
      floating.close();
      return;
    }
    if (asideOverlay) {
      panes.asidePeek.hide();
      return;
    }
    if (ownerKind && columnOwnerStack && maximizedKind(columnOwnerStack, ownerOrder) !== undefined) setPanelStack(ownerKind, restoreStack(columnOwnerStack), { persist: false });
  };
  const stableToggleAsideDocked = useStableHandler(() => {
    if (!asideDockable) {
      if (!paneShown) return;
      setPeekKind(openPanels[0]);
      panes.asidePeek.reveal(true);
      return;
    }
    setAsidePinned(!asidePinned);
    if (asidePinned) setRevealAside(true);
    else panes.asidePeek.hide(false);
  });
  // The stack the F6 regions are read from begins with the Questions panel while it is open, whether or not the group is revealed.
  const shownStack = asideOverlay && !panes.asidePeek.active ? undefined : ownerStack;
  const regionStack: PanelStack | undefined = questionsCovering ? { open: ["questions", ...(shownStack?.open ?? [])], shares: shownStack?.shares ?? {}, maximized: "questions" } : shownStack;
  const stableToggleSidebar = useStableHandler(panes.toggleSidebar);
  const stableTogglePanel = useStableHandler(togglePanel);
  const stableHoverPanelToggle = useStableHandler(hoverPanelToggle);
  const stableHoverAside = useStableHandler(hoverAside);
  return {
    noConsoles,
    noSidebar,
    ownerKind,
    ownerOrder,
    reportSessionId,
    availableKinds,
    asideFloats,
    asideOverlay,
    asidePinned,
    asideDockable,
    notePanelOpened: (owner: OwnerKind, kind: PanelKind) => {
      floating.noteOpened(owner, kind);
      if (asideOverlay) panes.asidePeek.reveal(true);
    },
    toggleAsideDocked: stableToggleAsideDocked,
    floating: { ...floating, close: closeFloating },
    notePanelClosed,
    floatingShown,
    ownerStack,
    openPanels,
    panelFlashes,
    flashPanel,
    questionsFocusRequest: questionsFocus,
    panelsOnScreen,
    paneShown,
    covered,
    areaCovered,
    questionSet,
    questionsCovering,
    regionStack,
    closeQuestions,
    stackedPanels,
    columnShown,
    panes,
    isNarrow,
    asideDocked,
    openFloating,
    panelStacks,
    setPanelStack,
    peekKind: asideOverlay && paneShown ? peekKind : undefined,
    visibleProjectPanels,
    processPanel,
    swipeKinds,
    togglePanel,
    shownConsole,
    previewing,
    railOnDemand,
    railAway,
    revealArchive,
    stableToggleSidebar,
    stableTogglePanel,
    stableHoverPanelToggle,
    stableHoverAside,
  };
}
