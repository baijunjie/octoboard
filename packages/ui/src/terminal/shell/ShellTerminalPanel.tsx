import { Pencil, Plus, SquareTerminal, X } from "lucide-react";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { ViewedFile } from "../../viewer/viewedFile";
import { ActionMenu } from "../../components/menus/ActionMenu";
import type { ActionMenuEntry } from "../../components/menus/menuEntries";
import { afterCollectionFocus } from "../../components/focus/afterCollectionFocus";
import { CenteredEmptyPanel } from "../../components/panel/EmptyPanel";
import { LoadingState } from "../../components/panel/LoadingState";
import { FadeOverflow } from "../../components/text/FadeOverflow";
import { handFocusOff } from "../../components/focus/handFocusOff";
import { HandoffOnUnmount } from "../../components/focus/HandoffOnUnmount";
import { InlineReference } from "../../i18n/InlineReference";
import { PanelHeader } from "../../components/panel/PanelHeader";
import { focusFellToPage } from "../../components/focus/regionFocus";
import { ROW_ICON_BUTTON_CLASS, RowIconGroup } from "../../components/controls/RowControls";
import { StatusAnnouncer } from "../../components/announce/StatusAnnouncer";
import { StatusBadge } from "../../components/status/StatusBadge";
import { INACTIVE_VEIL_CLASS } from "../../components/status/inactiveVeil";
import { Button, itemKeyOf, itemKeySelector, partSelector, Tab, TabList, TabListContainer, Tabs, useKeyboardModality, useTabPanelLink } from "../../primitives";
import { useLatest, useStableHandler } from "../../components/hooks/useLatest";
import { useListMotion } from "../../components/motion/useListMotion";
import { ConfirmDialog } from "../../components/dialog/ConfirmDialog";
import { dialogAround } from "../../components/dialog/dialogElement";
import { RenameDialog } from "../../components/dialog/RenameDialog";
import { isolate } from "../../i18n/isolate";
import { Message, useCurrentLanguage, useT } from "../../i18n/react";
import type { ShellTerminal } from "../../protocol";
import { useDaemon } from "../../store";
import { useHostPaths } from "../../components/hooks/useHostPaths";
import { ringForAutomaticFocus } from "../../input/lastInput";
import { RECOVERED_DISPLAY_MARK_ID, RecoveredDisplayMark } from "../RecoveredDisplayMark";
import { registerShellTerminalBody } from "./shellTerminalGrid";
import { shellTerminalTitle } from "./shellTerminalTitle";
import { shellScopeKey, type ShellTerminalScope } from "./shellTerminalScope";
import { setActiveShellTerminal, startShellTerminal, takeShellTerminalFocus, useActiveShellTerminal, useShellTerminals, useShellTerminalStarting } from "./shellTerminals";
import { closeShellTerminal, revealInScroller, TabCloseMark, TabContextMenu } from "./shellTerminalTabs";
import { ShellTerminalView, type ShellTerminalViewHandle } from "./ShellTerminalView";
import { useShellTabFocus } from "./useShellTabFocus";

/**
 * The Terminal panel's content: the shell terminals of a project, or of a console (user-level ones,
 * started in the home directory), as tabs, with a header action that
 * starts another. The tab strip is HeroUI's, but the terminals are not in its tab panels, which
 * exist only while their tab is selected: every terminal's view stays mounted, hidden while its tab
 * is not the one shown, so it keeps its screen and its connection. The box holding them is named
 * the shown tab's panel by hand (`role="tabpanel"`, linked to the tab by `useTabPanelLink`).
 *
 * The caller mounts one per scope (keyed by it), so switching scopes shows that scope's tabs;
 * the daemon keeps the others' shells running, and coming back attaches to them again. Which tab is
 * shown is kept per scope and per client (`setActiveShellTerminal`).
 *
 * Closing a tab whose shell is running something asks first; an idle or exited one closes at once.
 * Tabs that arrive or go while the strip is shown move with the shared list motion.
 * Tabs sit below the header, with automatic path titles shortened to their last folder.
 */
export function ShellTerminalPanel({
  scope,
  switching,
  resizing = false,
  onViewFile,
}: {
  scope: ShellTerminalScope;
  /** The panel appears in a pane already on screen as the scope changed under it: it fades in
   * where it stands. Read once, as it mounts. */
  switching: boolean;
  /** The panel is being resized every frame: its views keep their size until this ends. */
  resizing?: boolean;
  onViewFile?: (file: ViewedFile, returnFocus?: () => boolean) => void;
}): React.ReactElement {
  const t = useT();
  const language = useCurrentLanguage();
  const daemon = useDaemon();
  const { style } = useHostPaths();
  const [fadesIn] = useState(switching);
  const scopeKey = shellScopeKey(scope);
  const terminals = useShellTerminals(scope);
  const starting = useShellTerminalStarting(scope);
  // The tab to show in place of each one closed from here, once it has gone: the tab after it,
  // or before it. The closed one stays shown until the daemon has ended it, so focus inside it is
  // handed on as it goes (`HandoffOnUnmount`) rather than lost to a hidden tab.
  const [replacements, setReplacements] = useState<ReadonlyMap<string, string>>(new Map());
  const activeId = useActiveShellTerminal(scope, terminals, replacements);
  useEffect(() => {
    if (activeId !== undefined) setActiveShellTerminal(scope, activeId);
  }, [activeId]);
  const activeTerminal = terminals.find((terminal) => terminal.id === activeId);
  const [closingIds, setClosingIds] = useState<ReadonlySet<string>>(new Set());
  // The busy terminal a close is being asked about, and where the close was asked from.
  const [confirmClose, setConfirmClose] = useState<{ id: string; from: CloseOrigin }>();
  // Whether that question was declined, after which its dialog gives focus back where it was asked from.
  const closeDeclined = useRef(false);
  // An element inside the confirmation's dialog, kept past its unmount, so the dialog can be found as it goes.
  const confirmScope = useRef<HTMLElement | null>(null);
  const [renaming, setRenaming] = useState<string>();
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const newRef = useRef<HTMLButtonElement>(null);
  const views = useRef(new Map<string, ShellTerminalViewHandle>());
  const stripRef = useListMotion<HTMLDivElement>({ contentWidth: true });
  const tabs = useRef(new Map<string, HTMLElement>());
  // The tab elements again, as state: a tab's context menu attaches to its element once, as it
  // mounts, and react-aria renders the tabs in a commit of their own, after this component's.
  const [tabNodes, setTabNodes] = useState<ReadonlyMap<string, HTMLElement>>(new Map());
  // One callback for every tab, for the life of the panel: a new one each render would detach and
  // attach every tab again. The tab's id is its element's key.
  const [registerTab] = useState(() => (element: HTMLDivElement | null) => {
    const id = itemKeyOf(element);
    if (!element || id === undefined) return;
    tabs.current.set(id, element);
    setTabNodes((nodes) => (nodes.get(id) === element ? nodes : new Map(nodes).set(id, element)));
    return () => {
      if (tabs.current.get(id) === element) tabs.current.delete(id);
      setTabNodes((nodes) => {
        if (nodes.get(id) !== element) return nodes;
        const next = new Map(nodes);
        next.delete(id);
        return next;
      });
    };
  });
  // The shown tab scrolls into view in the strip as it arrives, and again whenever the strip is
  // resized, as the panel or the row around it changes width. Scrolling the strip does not resize
  // it: its scroll buttons are laid over its ends. Only the strip scrolls: `scrollIntoView` would
  // scroll the page's ancestors too.
  const activeTab = activeId === undefined ? undefined : tabNodes.get(activeId);
  useLayoutEffect(() => {
    if (!activeTab) return;
    const scroller = activeTab.closest<HTMLElement>(partSelector.tabScroller);
    if (!scroller) return;
    const reveal = () => revealInScroller(scroller, activeTab);
    reveal();
    const resize = new ResizeObserver(reveal);
    resize.observe(scroller);
    return () => resize.disconnect();
  }, [activeTab]);
  const latest = useLatest({ activeId, keyboard: useKeyboardModality() });

  const { focusShown, focusShownTabNow, focusShownTab } = useShellTabFocus({ latest, views, tabs, newRef });

  // The terminal a start from here made, to be focused once its view is shown: its record can come
  // after the reply that names it.
  const focusOnShown = useRef<string>(undefined);
  const previousActiveId = useRef(activeId);
  // The tab a pointer press just chose, whose view `select` focuses a frame later.
  const pressedTab = useRef<string>(undefined);
  // A tab that becomes the shown one while focus is in the one it replaces (a terminal arriving, or
  // the shown one chosen from elsewhere) takes the focus, which the replaced view's hiding would
  // otherwise drop to `<body>`; and so does the terminal a start from here made, or one a start from
  // outside asked to have focused (`takeShellTerminalFocus`). A tab pressed with the pointer is left
  // to `select`: focused here, inside the press's `pointerdown`, the view would lose focus at once to
  // the tab the `mousedown` focuses, which react-aria then reads as a focus with no input behind it
  // (virtual modality), and the view `select` focuses next would draw a keyboard focus ring.
  useLayoutEffect(() => {
    const previous = previousActiveId.current;
    previousActiveId.current = activeId;
    const pressed = pressedTab.current === activeId;
    pressedTab.current = undefined;
    const view = activeId === undefined ? undefined : views.current.get(activeId);
    if (!view) return;
    const leavesFocus = previous !== undefined && previous !== activeId && document.getElementById(`shell-terminal-${previous}`)?.contains(document.activeElement);
    // Taken whenever its terminal is shown, so a request not acted on cannot act on a later choice of that tab.
    const requested = activeId !== undefined && takeShellTerminalFocus(activeId);
    if (leavesFocus || focusOnShown.current === activeId || requested) {
      focusOnShown.current = undefined;
      if (!pressed) view.focus();
    }
  }, [activeId, terminals]);

  const select = (id: string) => {
    const pointer = !latest.current.keyboard;
    if (pointer) pressedTab.current = id;
    setActiveShellTerminal(scope, id);
    // A tab pressed with the pointer is for typing into; one reached with the arrow keys keeps
    // focus in the strip.
    if (pointer) requestAnimationFrame(() => views.current.get(id)?.focus());
  };

  /** Starts a terminal from the panel's own controls and puts focus in it: a press that leaves
   * focus where it was would leave it in a view about to be hidden, or in the empty state that goes.
   * With none yet it starts only if no start is already in flight, as the empty state's button
   * (gone while one is) would. */
  const start = async () => {
    const none = terminals.length === 0;
    // The empty state's button goes as the start begins, and focus on it would fall to `<body>`.
    if (none) handFocusOff(bodyRef.current, newRef.current, latest.current.keyboard);
    const id = await startShellTerminal(daemon, scope, { ifNone: none });
    if (id === undefined) {
      focusShown();
      return;
    }
    requestAnimationFrame(() => {
      const view = views.current.get(id);
      if (view && latest.current.activeId === id) view.focus();
      else focusOnShown.current = id;
    });
  };

  const close = async (terminal: ShellTerminal) => {
    if (closingIds.has(terminal.id)) return;
    const at = terminals.indexOf(terminal);
    const next = terminals[at + 1] ?? terminals[at - 1];
    if (next) setReplacements((held) => new Map(held).set(terminal.id, next.id));
    setClosingIds((ids) => new Set(ids).add(terminal.id));
    await closeShellTerminal(daemon, terminal.id);
    setClosingIds((ids) => {
      const next = new Set(ids);
      next.delete(terminal.id);
      return next;
    });
  };
  /** Closes at once a terminal with nothing running, and asks first about one that is busy. */
  const requestClose = useStableHandler((terminal: ShellTerminal, from: CloseOrigin) => {
    if (terminal.state === "running" && terminal.busy) {
      closeDeclined.current = false;
      setConfirmClose({ id: terminal.id, from });
    } else void close(terminal);
  });
  const declineClose = useStableHandler(() => {
    closeDeclined.current = true;
    setConfirmClose(undefined);
  });

  /** Focus for the panel once the close confirmation has gone, when the element its dialog would give
   * focus back to went with the terminal (its tab, the menu item, its view), so focus fell to the page:
   * the shown tab after a close asked from a menu, the shown terminal after one asked from the terminal
   * itself, the ring following the last input. The dialog's own return of focus, a frame after it closes, comes first
   * and stands, and so does focus left where it was when the daemon refused the close. */
  const focusAfterConfirmedClose = (from: CloseOrigin) =>
    afterCollectionFocus(() => {
      if (!focusFellToPage()) return;
      ringForAutomaticFocus();
      if (from === "menu") focusShownTabNow();
      else focusShown();
    });

  const actionsOf = (terminal: ShellTerminal): ActionMenuEntry[] => [
    { label: t("shellTerminal.rename"), icon: Pencil, onClick: () => setRenaming(terminal.id) },
    { label: t("shellTerminal.close"), icon: X, onClick: () => requestClose(terminal, "menu"), disabled: closingIds.has(terminal.id) },
  ];

  // The box of terminals is the shown tab's panel. A tab that arrives in a commit of its own renders
  // this component again (`tabNodes`).
  useTabPanelLink(bodyRef, activeTab);
  // Where a new terminal's start size is measured (`shellTerminalStartSize`).
  useLayoutEffect(() => (bodyRef.current ? registerShellTerminalBody(scopeKey, bodyRef.current) : undefined), [scopeKey]);

  const tabLabel = (terminal: ShellTerminal, title = shellTerminalTitle(terminal, style)) =>
    terminal.state === "exited" ? t("shellTerminal.tab.exited", { title: isolate(title) }) : title;

  const newTerminalButton = (
    <Button tooltip={t("shellTerminal.new")} ref={newRef} data-region-landing={terminals.length === 0 ? "" : undefined} iconOnly size="xs" variant="ghost" className={ROW_ICON_BUTTON_CLASS} label={t("shellTerminal.new")} focusOnPress={false} onPress={() => void start()}>
      <Plus className="size-4" />
    </Button>
  );

  return (
    <>
      <div ref={rootRef} className={`${fadesIn ? "panel-switch " : ""}relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden`}>
        <Tabs
          selectedKey={activeId ?? ""}
          onSelectionChange={(key) => select(String(key))}
          className="flex flex-none flex-col gap-0"
        >
          <PanelHeader
            title={t("panel.terminal.name")}
            titleMark={terminals.length > 0 && (
              <StatusBadge color="success" separated={false} className="ms-1 tabular-nums">
                {terminals.length.toLocaleString(language)}
              </StatusBadge>
            )}
          />
          {/* No start inset, by the user's decision: the list's 6px padding alone places the first tab, 6px from the
              card's edge as from the row's top. The end keeps the pane inset, less the controls' own 6px, so New
              terminal and the actions menu line up with the title bar's buttons. */}
          <div className="flex min-h-11 min-w-0 items-center groove-b pe-[calc(var(--pane-inset)-6px)]">
            {terminals.length > 0 && (
              <TabListContainer
                className="min-w-0 flex-initial rounded-none bg-transparent">
                {/* The scroller clips outside this padding; leave room for the focus ring and its offset.
                    Positioned, so a departing tab's visual stays in the strip's scroll. */}
                <TabList ref={stripRef} label={t("shellTerminal.tabs")} className="relative w-max min-w-0 gap-1.5 p-1.5">
                  {terminals.map((terminal) => (
                    <Tab
                      key={terminal.id}
                      id={terminal.id}
                      label={tabLabel(terminal, terminal.title)}
                      ref={registerTab}
                      data-list-motion={terminal.id}
                      data-closing={closingIds.has(terminal.id) || undefined}
                      indicator={false}
                      className={tabClass(terminal)}
                    >
                      {/* First among what goes away with the tab, so focus inside it is still found. */}
                      <HandoffOnUnmount from={itemKeySelector(terminal.id)} to={focusShownTab} />
                      <FadeOverflow as="span" dir="auto" className="max-w-40 min-w-0" title={shellTerminalTitle(terminal, style) !== terminal.title ? tabLabel(terminal, terminal.title) : undefined} titleWhenClipped={tabLabel(terminal)}>{tabLabel(terminal)}</FadeOverflow>
                      <TabCloseMark title={t("shellTerminal.close")} onClose={() => requestClose(terminal, "terminal")} />
                    </Tab>
                  ))}
                </TabList>
              </TabListContainer>
            )}
            {/* Not inside the tab, whose close mark is its one control: after the strip, named for the terminal.
                Keyed by the terminal, so closing a marked terminal while the remaining one is marked too removes
                this mark, and runs its handoff, instead of reusing it under the other terminal's name. */}
            {activeTerminal?.screen_inexact && (
              <span key={activeTerminal.id} className="ms-1 flex shrink-0 items-center">
                {/* First among what goes away with the mark, so focus on it or its popover is still found. */}
                <HandoffOnUnmount from={`[data-status-mark-id="${RECOVERED_DISPLAY_MARK_ID}"]`} to={focusShownTab} />
                <RecoveredDisplayMark terminalTitle={activeTerminal.title} />
              </span>
            )}
            <RowIconGroup className="ms-auto px-1.5">
              {newTerminalButton}
              {activeTerminal && (
                <ActionMenu
                  label={t("shellTerminal.actions", { title: isolate(activeTerminal.title) })}
                  items={actionsOf(activeTerminal)}
                />
              )}
            </RowIconGroup>
          </div>
        </Tabs>
        {/* Outside `Tabs`, which renders a hidden copy of all it holds to build its collection: a
            terminal view in that copy would be a second emulator with a connection of its own to
            the same terminal.
            A column, so the starting and empty states centre in it; the views are absolute. */}
        <div ref={bodyRef} role={activeTerminal ? "tabpanel" : undefined} className="relative flex min-h-0 flex-1 flex-col">
          {terminals.map((terminal) => (
            <React.Fragment key={terminal.id}>
              {/* First among what goes away with the view, so focus inside it is still found. */}
              <HandoffOnUnmount from={`#shell-terminal-${terminal.id}`} to={focusShown} />
              <ShellTerminalView
                ref={(handle: ShellTerminalViewHandle | null) => {
                  if (handle) views.current.set(terminal.id, handle);
                  else views.current.delete(terminal.id);
                }}
                terminal={terminal}
                shown={terminal.id === activeId}
                resizing={resizing}
                onViewFile={onViewFile}
                onClose={() => requestClose(terminal, "terminal")}
              />
            </React.Fragment>
          ))}
          <StatusAnnouncer text={terminals.length === 0 && starting ? t("shellTerminal.starting") : undefined} />
          {terminals.length === 0 && starting && (
            <LoadingState size="md" label={t("shellTerminal.starting")} />
          )}
          {terminals.length === 0 && !starting && (
            <CenteredEmptyPanel
              icon={SquareTerminal}
              message={t("shellTerminal.none")}
              description={t(scope.kind === "project" ? "shellTerminal.none.description" : "shellTerminal.none.description.console")}
              action={{ label: t("shellTerminal.new"), icon: Plus, onPress: () => void start() }}
            />
          )}
        </div>
      </div>
      {terminals.map((terminal) => {
        const tab = tabNodes.get(terminal.id);
        return tab && <TabContextMenu key={terminal.id} label={t("shellTerminal.actions", { title: isolate(terminal.title) })} items={actionsOf(terminal)} tab={tab} onGone={focusShownTab} />;
      })}
      {confirmClose !== undefined && terminals.some((terminal) => terminal.id === confirmClose.id) && (
        <>
          {/* First, so focus is still found in the dialog as it goes. */}
          <HandoffOnUnmount
            from={() => (closeDeclined.current ? null : dialogAround(confirmScope) ?? null)}
            to={() => focusAfterConfirmedClose(confirmClose.from)}
            ring={false}
          />
          <ConfirmDialog
            title={<span ref={(element) => { if (element) confirmScope.current = element; }}>{t("shellTerminal.closeBusy.title")}</span>}
            subject={<Message id="shellTerminal.closeBusy.subject" params={{ title: <InlineReference dir="auto" wrap>{terminals.find((terminal) => terminal.id === confirmClose.id)!.title}</InlineReference> }} />}
            message={t("shellTerminal.closeBusy.message")}
            confirmLabel={t("shellTerminal.close")}
            destructive
            onCancel={declineClose}
            errorTitle={t("shellTerminal.closeFailedTitle")}
            onConfirm={async () => {
              const terminal = terminals.find((candidate) => candidate.id === confirmClose.id);
              setConfirmClose(undefined);
              if (terminal) await close(terminal);
            }}
          />
        </>
      )}
      {renaming !== undefined && terminals.some((terminal) => terminal.id === renaming) && (
        <RenameDialog
          title={t("shellTerminal.renameDialog.title")}
          errorTitle={t("shellTerminal.renameDialog.failedTitle")}
          label={t("shellTerminal.renameDialog.field")}
          initialValue={terminals.find((terminal) => terminal.id === renaming)!.title}
          placeholder={t("shellTerminal.renameDialog.namePlaceholder")}
          requiredMessage={t("shellTerminal.renameDialog.required")}
          onSubmit={async (title) => {
            await daemon.request({ type: "rename_shell_terminal", shell_terminal: renaming, title });
          }}
          onClose={() => setRenaming(undefined)}
        />
      )}
    </>
  );
}

/** A Terminal panel tab: an approved departure from HeroUI's tab look, by the user's decision, for this panel only —
 * compact rectangular tabs with modest rounding and always-visible close marks, the selected one in an accent-soft fill
 * with an accent outline, the hovered one in the default fill. The fill is drawn on the tab (`ui-selected:`), with no
 * `Tabs.Indicator`, as the strip adds and selects a tab at once. */
const TAB_CLASS = `${INACTIVE_VEIL_CLASS} h-8 w-auto flex-none scroll-mx-1.5 gap-2 rounded-md border border-transparent px-2 whitespace-nowrap after:-m-px after:rounded-md hover:bg-default hover:text-foreground ui-selected:border-accent ui-selected:bg-accent-soft ui-selected:text-(--tint-accent-fg) data-closing:after:bg-panel-sidebar/55`;

/** A tab's classes. Built from whole class names, none of them glued to an interpolation, which
 * Tailwind's scanner would read as one unknown class and drop. A tab being closed (`data-closing`) is
 * dimmed with a veil of the panel card's colour, not `opacity` (see `INACTIVE_VEIL_CLASS`): it holds a
 * fading overflow mark and a close mark with a colour transition. The veil's negative margin grows it
 * over the 1px border, so a selected tab's accent border dims with the rest. */
function tabClass(terminal: ShellTerminal): string {
  return terminal.state === "exited" ? `${TAB_CLASS} text-app-muted` : TAB_CLASS;
}

/** Where a close was asked from: a menu (a tab's context menu, the tab row's) or the terminal itself (its
 * tab's close mark, its view's Close button), which decides where focus goes once a confirmed close has
 * taken away what held it. */
type CloseOrigin = "menu" | "terminal";
