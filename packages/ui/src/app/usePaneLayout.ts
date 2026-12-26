import { useEffect, useLayoutEffect, useMemo, useState } from "react";

import { useStableHandler } from "../components/hooks/useLatest";
import type { AsideOwner } from "../layout/asideOwner";
import { useDockedPanelVisible } from "../layout/panelVisibility";
import { useAsideFloats, usePaneDocking } from "../layout/paneWidth";
import { MIN_SINGLE_COLUMN_ASIDE_WIDTH, MIN_TWO_COLUMN_ASIDE_WIDTH } from "../layout/panelColumnWidth";
import { usePaneToggles } from "../layout/usePaneToggles";
import { maximizedKind, openPanel, OWNER_KINDS, restoreStack, shownKinds, stackedKinds, toggleKind, unavailableKinds as unavailableKindsOf, type OwnerKind, type PanelStack } from "../panels/stackState";
import type { PanelKind } from "../layout/panelKind";
import { useFloatingPanel } from "../panels/useFloatingPanel";
import { usePanelStacks } from "../panels/usePanelStacks";
import { useProcessPanel } from "../process/useProcessPanel";
import type { Workspace, Session } from "../protocol";
import { collapsedQuestionSetsPreference, collapseQuestionSet, expandQuestionSet } from "../questions/collapsedQuestionSets";
import { offeredQuestionSet, questionsExpanded } from "../questions/offeredQuestionSet";
import { useProjectReportSession } from "../report/useProjectReportSession";
import { useDaemon, useDaemonStore } from "../store";
import type { ShellTerminalScope } from "../terminal/shell/shellTerminalScope";
import { closeIdleShellTerminals, shellTerminalsOf, startShellTerminal } from "../terminal/shell/shellTerminals";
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
  workspaces,
  currentWorkspace,
  selectedSession,
  selectedSessionId,
  focusTerminal,
  sidebarWithoutWorkspace = false,
}: {
  asideOwner: AsideOwner | undefined;
  /** Whose terminals the owner's Terminal panel holds (`useOwnerTerminalScope`). */
  terminalScope: ShellTerminalScope | undefined;
  hasAside: boolean;
  /** The aside owner's project, while it is a project the store holds. */
  asideProjectId: string | undefined;
  workspaces: ReadonlyMap<string, Workspace>;
  currentWorkspace: Workspace | undefined;
  selectedSession: Session | undefined;
  selectedSessionId: string | undefined;
  focusTerminal: () => void;
  /** The Remote devices page shows, whose sidebar (the list of devices) is there with no workspace too. */
  sidebarWithoutWorkspace?: boolean;
}) {
  const daemon = useDaemon();
  // `currentWorkspace` falls back to the first workspace (`sidebarView.ts`), so it is missing exactly
  // when there is no workspace at all, and `shownWorkspace` below with it. No workspace means no project
  // and no session either, so the content area has nothing for its sidebar, terminal and aside and
  // shows the welcome screen instead. The panes' saved visibility and widths are left as they are:
  // this is an absence of content, not a choice, and they come back as the user left them.
  const noWorkspaces = currentWorkspace === undefined;
  // What has no sidebar and no drawer: no workspace, unless the page of devices has its own list there.
  const noSidebar = noWorkspaces && !sidebarWithoutWorkspace;
  // The right pane is a stack of its owner's panels (`panels/stackState.ts`) and shows while one is
  // open: the top bar's toggles, the F6 cycle and the pane itself all read the owner's stack. With
  // none open the pane stays hidden until a panel is explicitly opened.
  // Its Report panel is a session's, not the project's (`panels/usePanelStacks.ts`): the pages are
  // those of the hub session that owns the pane, or of the selected project session.
  const projectReport = useProjectReportSession(asideOwner, selectedSession);
  const projectReportSession = projectReport.session;
  const ownerKind = asideOwner?.kind;
  // The Questions card floats over the conversation view's terminal for the selected session's pending set
  // (`questions/offeredQuestionSet.ts`), expanded for as long as its set is not among the ones the user collapsed
  // (`questions/collapsedQuestionSets.ts`); it is not a panel of the pane's stack.
  const questionSet = offeredQuestionSet(selectedSession);
  const collapsedQuestionSets = collapsedQuestionSetsPreference.useValue();
  const questionsOpen = questionsExpanded(questionSet, collapsedQuestionSets);
  const { stacks: panelStacks, setStack: setPanelStack } = usePanelStacks(projectReportSession);
  const ownerOrder = ownerKind ? OWNER_KINDS[ownerKind] : [];
  const reportSessionId = asideOwner?.kind === "report" ? asideOwner.hubSession : projectReportSession;
  // The session whose pages the pane follows, with or without pages yet (`useMaximizedPanelTakeover`).
  const watchedReportSession = asideOwner?.kind === "report" ? asideOwner.hubSession : projectReport.candidate;
  // A session's kind has no toggle and no panel while its session has no pages to show.
  const unavailableKinds = unavailableKindsOf(ownerKind, reportSessionId);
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
  const columnOwnerStack = ownerKind ? panelStacks[ownerKind] : undefined;
  const ownerStack = asideFloats && ownerKind ? { open: floating.kind ? [floating.kind] : [], shares: {} } : columnOwnerStack;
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
  const panelsOnScreen: PanelKind[] = asideOverlay && !panes.asidePeek.active ? [] : openPanels;
  // Every sidebar row takes it, so it keeps its identity until the panels on screen change.
  const panelsKey = panelsOnScreen.join(",");
  const ownerProjectId = ownerKind === "project" ? asideProjectId : undefined;
  const visibleProjectPanels = ownerProjectId === undefined ? undefined : { project: ownerProjectId, kinds: panelsKey === "" ? [] : panelsKey.split(",") };
  // Where the pane floats, the list is also kept up to date, slowly, for the swipe to know whether the panel has anything to show.
  const processPanel = useProcessPanel(asideOwner, selectedSessionId, panelsOnScreen.includes("processes") ? "live" : asideFloats ? "background" : "off");
  // A kind announces itself when it comes on screen, or on an explicit request (`usePanelFlash`); what a panel already on
  // screen shows changing (another owner included) does not. The hover peek opens nothing, so it is not here. The
  // window's layout only takes a new baseline.
  const hostsReady = useDaemonStore((s) => s.hosts !== undefined);
  // What is open at the start is the baseline, the selected session's Report panel included, which is offered only once
  // its pages are listed: the window is ready once that is known for the first time, not again for a later session.
  const [started, setStarted] = useState(false);
  if (!started && hostsReady && projectReport.settled) setStarted(true);
  // The Questions card flashes as it comes on screen too, under the name `questions`, which is no kind of panel.
  const flashKinds = [...(questionsOpen ? ["questions"] : []), ...(asideOwner ? openPanels : [])];
  const { flashes: panelFlashes, request: flashPanel } = usePanelFlash(flashKinds, started, asideFloats ? "floating" : "docked");
  const hasShellTerminals = useDaemonStore((s) => terminalScope !== undefined && shellTerminalsOf(s, terminalScope).length > 0);
  // A swipe opens only a panel with something to show: processes until the list is known to be empty, a terminal once there is one.
  const swipeable = (kind: PanelKind) => {
    if (kind === "processes") return processPanel.error !== undefined || processPanel.trees === undefined || processPanel.trees.length > 0;
    return kind !== "terminal" || hasShellTerminals;
  };
  const swipeKinds = availableKinds.filter(swipeable);
  const collapseQuestions = useStableHandler(() => {
    if (questionSet !== undefined) collapseQuestionSet(questionSet);
  });
  const expandQuestions = useStableHandler(() => {
    if (questionSet !== undefined) expandQuestionSet(questionSet);
  });
  const togglePanel = (kind: PanelKind) => {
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
    // Opening the Terminal panel on a project or workspace with no terminal starts one; floating it in does not.
    const opened = !shownKinds(ownerStack, ownerOrder).includes(kind) && shownKinds(next, ownerOrder).includes(kind);
    if (opened) floating.noteOpened(ownerKind, kind);
    if (kind === "terminal" && opened && terminalScope) void startShellTerminal(daemon, terminalScope, { ifNone: true });
  };
  // A maximized panel is its owner kind's: once the pane passes to an owner of another kind (a
  // hub session) or to none, it is restored, so coming back shows
  // the stack as it was. Moving between projects keeps it.
  useEffect(() => {
    for (const kind of Object.keys(OWNER_KINDS) as OwnerKind[]) {
      if (kind !== ownerKind && panelStacks[kind].maximized !== undefined) setPanelStack(kind, restoreStack(panelStacks[kind]), { persist: false });
    }
  }, [ownerKind]);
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
  // The hidden sidebar floats in showing the workspace whose avatar the pointer is on, which is not
  // the current one until something is pressed in it. That is a plain workspace view: a focus mode
  // belongs to the current workspace.
  const peekedId = panes.sidebarPeek.workspaceId;
  const peekedWorkspace = peekedId ? workspaces.get(peekedId) : undefined;
  const shownWorkspace = peekedWorkspace ?? currentWorkspace;
  const previewing = shownWorkspace !== currentWorkspace;
  // A previewed workspace that is deleted takes its avatar, and so the pointer's leaving it, with it.
  const { active: peeking, leaveWorkspace } = panes.sidebarPeek;
  useEffect(() => {
    if (peekedId && peeking && !workspaces.has(peekedId)) leaveWorkspace();
  }, [peekedId, peeking, workspaces]);
  // At the tablet boundary and below the rail leaves the row and comes in with the sidebar's drawer; the
  // welcome screen has no drawer, and the rail stays as the way to New workspace and Settings.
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
  const revealArchive = () => {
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
  // The stack the F6 regions are read from.
  const regionStack: PanelStack | undefined = asideOverlay && !panes.asidePeek.active ? undefined : ownerStack;
  const stableToggleSidebar = useStableHandler(panes.toggleSidebar);
  const stableTogglePanel = useStableHandler(togglePanel);
  const stableHoverPanelToggle = useStableHandler(hoverPanelToggle);
  const stableHoverAside = useStableHandler(hoverAside);
  return {
    noWorkspaces,
    noSidebar,
    ownerKind,
    ownerOrder,
    reportSessionId,
    watchedReportSession,
    revealReport: (owner: OwnerKind) => {
      if (asideFloats) {
        if (floating.kind !== "report") openFloating(owner, "report");
      } else if (asideOverlay) {
        setPeekKind("report");
        panes.asidePeek.reveal(true);
      }
    },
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
    panelsOnScreen,
    paneShown,
    covered,
    questionSet,
    questionsOpen,
    regionStack,
    collapseQuestions,
    expandQuestions,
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
    shownWorkspace,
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
