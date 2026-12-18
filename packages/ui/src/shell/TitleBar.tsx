import { ArrowLeft, ArrowRight, ChevronRight, type LucideIcon, PanelLeft, PanelLeftDashed, PanelRight, PanelRightDashed, Server } from "lucide-react";
import React, { useSyncExternalStore } from "react";

import { PANE_ID } from "../layout/paneOverlay";
import { useCurrentLanguage, useT } from "../i18n/react";
import { isolate } from "../i18n/isolate";
import { remoteDaemonName } from "../platform";
import { usePlatform } from "../platform/react";
import type { Session } from "../protocol";
import { sessionDisplayTitle } from "../sessions/sessionLabel";
import { useDaemonStore, useSessionShownStatus } from "../store";
import { ChromeButton } from "./ChromeButton";
import { RailCountBadge } from "./RailCountBadge";
import { Badge } from "../primitives";
import { textDirection } from "../i18n/languages";
import { FadeOverflow } from "../components/text/FadeOverflow";
import { HandoffOnUnmount } from "../components/focus/HandoffOnUnmount";
import { focusFellToPage } from "../components/focus/regionFocus";
import { ringForAutomaticFocus } from "../input/lastInput";
import { StatusBadge } from "../components/status/StatusBadge";
import { StatusIcon } from "../components/status/StatusIcon";
import { STATUS_MARK_POPOVER } from "../components/status/StatusMark";
import { RECOVERED_DISPLAY_MARK_ID, RecoveredDisplayMark } from "../terminal/RecoveredDisplayMark";

/** The bar's frame: full window width, above everything, painting nothing of its own (the window's
 * background shows, `--window-background` in `style.css`), and the window's drag handle where the
 * platform has no native titlebar. `deep` makes every non-interactive descendant draggable, and
 * Tauri's drag script already leaves buttons alone; a double-click zooms the window like a native
 * titlebar. `data-escape-scope`: Escape on one of its controls closes an open drawer too.
 *
 * It is a plain `header` rather than HeroUI's `Toolbar`, which would make its buttons one roving
 * tab stop; every control here has to be a tab stop of its own. */
function BarFrame({ children }: { children: React.ReactNode }): React.ReactElement {
  const { windowChrome } = usePlatform();
  const inset = useWindowControlsInset();
  return (
    <header
      data-escape-scope
      data-region="topbar"
      data-tauri-drag-region={windowChrome ? "deep" : undefined}
      className="flex h-(--title-bar-height) shrink-0 items-stretch select-none rtl:pl-(--window-controls-inset)"
      style={{ "--window-controls-inset": `${inset}px` } as React.CSSProperties}
    >
      {children}
    </header>
  );
}

const noSubscribe = () => () => {};
const noInset = () => 0;

/** The inset the window controls cover, which changes as they come and go (fullscreen); 0 without
 * them. The macOS traffic lights sit at the window's physical left whatever the reading direction,
 * so the clear space is physical too: under left-to-right a spacer at the start of the bar's first
 * segment (`LeftInset`), under right-to-left, where that segment is on the right, the bar's own
 * left padding (`rtl:pl-*` in `BarFrame`). */
function useWindowControlsInset(): number {
  const { windowChrome } = usePlatform();
  return useSyncExternalStore(windowChrome?.subscribe ?? noSubscribe, windowChrome?.leftInset ?? noInset);
}

function LeftInset(): React.ReactElement | null {
  const { windowChrome } = usePlatform();
  return windowChrome ? <div className="w-(--window-controls-inset) shrink-0 rtl:hidden" /> : null;
}

/** The name of the daemon the window shows, in a window opened on a daemon elsewhere (`remoteDaemonName`), so that
 * windows of several daemons are told apart; nothing in the local daemon's window. A green bordered `StatusBadge` with
 * the Server glyph, so that it stands off the title bar, as it marks the machine and is no level of the breadcrumb's
 * path. It shrinks only to what its row leaves it, where a name too long for that room fades, runs as a marquee on
 * hover and shows in full in a tooltip. Its text falls short of 4.5:1 on the dark macOS material, an exception the
 * user kept; the figures are in the comment on the window's surfaces in styles/surfaces.css. */
function RemoteDaemonName(): React.ReactElement | null {
  const t = useT();
  const name = remoteDaemonName();
  if (name === undefined) return null;
  return (
    <StatusBadge color="success" separated={false} overflow="fade" className="gap-1.5">
      <Server className="size-3 shrink-0" />
      <span className="sr-only">{t("titleBar.remoteDaemon", { name: isolate(name) })}</span>
      <span aria-hidden="true" className="flex min-w-0">
        <FadeOverflow as="span" dir="auto" className="min-w-0" titleWhenClipped={name}>
          {name}
        </FadeOverflow>
      </span>
    </StatusBadge>
  );
}

/** The bar with nothing in it but the daemon's name in a remote window, for the screens that have no session UI yet
 * (starting up, failed to start): it still keeps the window's controls clear and makes the window draggable. */
export function BareTitleBar(): React.ReactElement {
  return (
    <BarFrame>
      <LeftInset />
      <div className="flex min-w-0 items-center px-3">
        <RemoteDaemonName />
      </div>
    </BarFrame>
  );
}

/** Console › Project › session title, with the session's status icon; a console session has no
 * project, so its trail is just the console and its own title. The trail fades at its end edge when
 * too long, the icon always stays. */
function Breadcrumb({ session, focusTerminal }: { session: Session; focusTerminal: () => void }): React.ReactElement {
  const t = useT();
  const status = useSessionShownStatus(session);
  const consoleName = useDaemonStore((s) => s.consoles.get(session.console_id)?.name);
  const projectName = useDaemonStore((s) => (session.project_id ? s.projects.get(session.project_id)?.name : undefined));
  const trail = session.kind === "console" ? [consoleName, sessionDisplayTitle(t, session)] : [consoleName, projectName, sessionDisplayTitle(t, session)];
  return (
    <Trail names={trail.map((part) => part ?? "…")}>
      {/* After the title, before the status: a note about the terminal's display, not a status. */}
      {session.screen_inexact && (
        <>
          {/* The flag clears when the process ends; focus on the mark or its popover goes to the terminal. */}
          <HandoffOnUnmount
            from={`[data-status-mark-id="${RECOVERED_DISPLAY_MARK_ID}"]`}
            ring={false}
            to={() => {
              // Focus on the mark alone, or fallen to the page from its closed popover, goes to the terminal at once.
              if (!document.activeElement?.closest(STATUS_MARK_POPOVER)) {
                ringForAutomaticFocus();
                focusTerminal();
                return;
              }
              // The explanation being removed restores focus from a frame of its own, so the handoff waits two
              // frames for it, then lands only where that restore left focus on the page.
              requestAnimationFrame(() => requestAnimationFrame(() => {
                if (!focusFellToPage()) return;
                ringForAutomaticFocus();
                focusTerminal();
              }));
            }}
          />
          <RecoveredDisplayMark />
        </>
      )}
      {/* Alone on the title bar, so a tap on it opens the popover. */}
      <StatusIcon status={status} withTooltip touchPopover />
    </Trail>
  );
}

/** A trail of names, the last one emphasised; it fades at its end edge when too long, and what
 * follows it (the status icon) always stays. It sits on the window chrome, so the names before the
 * last take `--chrome-muted`, not the panel's `--app-muted` (`style.css`), and the marks after them
 * the chrome's fills (`.chrome-fills`). */
function Trail({ names, children }: { names: string[]; children?: React.ReactNode }): React.ReactElement {
  return (
    <div className="chrome-fills flex min-w-0 items-center gap-1.5 text-sm">
      <FadeOverflow className="min-w-0" titleWhenClipped={names.join(" › ")}>
        <span className="inline-flex items-center gap-1.5">
          {names.map((name, index) => (
            <React.Fragment key={index}>
              {index > 0 && <ChevronRight className="size-3.5 shrink-0 text-chrome-muted rtl:-scale-x-100" />}
              <span dir="auto" className={index === names.length - 1 ? "font-medium" : "text-chrome-muted"}>
                {name}
              </span>
            </React.Fragment>
          ))}
        </span>
      </FadeOverflow>
      {children}
    </div>
  );
}

interface TitleBarProps {
  /** The sidebar lists the devices of the Remote devices page, which its toggle is named for. */
  devicesShown?: boolean;
  /** The sidebar lists the tasks of the Scheduled tasks page, which its toggle is named for. */
  tasksShown?: boolean;
  /** Whether the sidebar is currently shown, docked or as an open drawer; a hidden sidebar that is
   * only floating in on hover (from its toggle or a console's avatar on the rail) does not count, since pressing
   * the toggle docks it. */
  sidebarShown: boolean;
  sidebarRevealOnly?: boolean;
  /** Whether there is a sidebar at all; with no console there is none, and its toggle would control nothing. */
  hasSidebar: boolean;
  /** The docked sidebar column's target width in px (0 while hidden), which the start segment
   * follows while the sidebar can dock. */
  sidebarSpan: number;
  /** The column is easing to `sidebarSpan`, so the segment eases with it instead of jumping. */
  sidebarEasing: boolean;
  onToggleSidebar: () => void;
  /** The pointer is on the sidebar's toggle: with the docked sidebar hidden, that floats it in
   * showing the current console. */
  onSidebarToggleEnter: () => void;
  onSidebarToggleLeave: () => void;
  /** The docked aside's width in px (0 while hidden), which the end segment follows, so the
   * breadcrumb ends where the aside begins. */
  asideSpan: number;
  asidePinned?: boolean;
  onToggleAsideDocked?: () => void;
  asideAutomatic?: boolean;
  asideRevealed?: boolean;
  onAsideHoverChange?: (hovered: boolean) => void;
  /** One control per kind of panel the pane's owner has, at the window's end. A control toggles a
   * visible card or reveals it in a hidden floating group. `open` is whether the panel
   * is on screen (the button then keeps the fills of a pressed one, and `Icon` shows which), and
   * `regionId` is the panel's id while it is in the document. The pointer resting on one reveals
   * the open floating group (`onHoverChange`). A toggle that goes away while it has focus
   * (its panel has nothing to show any more) hands it to `focusTerminal`. `waiting` says questions wait for an answer
   * behind the Questions panel's toggle while its panel is not on screen, which the label says and the waving hand marks. */
  panelToggles?: ReadonlyArray<{
    kind: string;
    label: string;
    Icon: LucideIcon;
    count?: number;
    waiting?: boolean;
    open: boolean;
    regionId?: string;
    onPress: () => void;
    onHoverChange: (hovered: boolean) => void;
  }>;
  canGoBack: boolean;
  canGoForward: boolean;
  onBack: () => void;
  onForward: () => void;
  focusTerminal: () => void;
  selectedSession?: Session;
  /** What the content area shows instead of the selected session's terminal (the archive view),
   * as the breadcrumb's names; it then takes the session's place in the bar. */
  viewTrail?: string[];
}

const toggleId = (kind: string) => `panel-toggle-${kind}`;

/**
 * The bar across the top of the window, on the window chrome like the rail below it: Back and
 * Forward, the sidebar toggle, in a remote window the daemon's chip, the selected session's breadcrumb with its status icon, and at the
 * end one toggle per panel kind the aside's owner has. The rest of the end is the window's drag
 * area: the other window controls are on the rail (`Rail.tsx`). The end is the reading direction's,
 * so under right-to-left it is at the window's left, where the bar's own padding keeps the macOS
 * window buttons clear (`BarFrame`). While the sidebar can dock, the start segment tracks the
 * docked sidebar's clip (`.title-bar-start`); the end segment tracks the aside's while it is docked
 * (`.title-bar-end`), so the breadcrumb stays over the main area while either column eases open or
 * closed (the aside's does not ease).
 */
export function TitleBar({
  devicesShown = false,
  tasksShown = false,
  sidebarShown,
  sidebarRevealOnly,
  hasSidebar,
  sidebarSpan,
  sidebarEasing,
  onToggleSidebar,
  onSidebarToggleEnter,
  onSidebarToggleLeave,
  asideSpan,
  asidePinned = true,
  onToggleAsideDocked,
  asideAutomatic,
  asideRevealed,
  onAsideHoverChange,
  panelToggles,
  canGoBack,
  canGoForward,
  onBack,
  onForward,
  focusTerminal,
  selectedSession,
  viewTrail,
}: TitleBarProps): React.ReactElement {
  const t = useT();
  const rtl = textDirection(useCurrentLanguage()) === "rtl";
  const renderToggle = ({ kind, label, Icon, count, waiting, open, regionId, onPress, onHoverChange }: NonNullable<typeof panelToggles>[number]) => (
    <React.Fragment key={kind}>
      {/* First among what goes away with the toggle, so focus on it is still found. */}
      <HandoffOnUnmount from={`#${toggleId(kind)}`} to={focusTerminal} />
      {/* The badge's wrapper stays while the dot goes, so the toggle keeps the focus a press gave it (the count badge's way). */}
      <ChromeButton
        id={toggleId(kind)}
        badge={kind === "report" ? <RailCountBadge count={count ?? 0} color="warning" overflowLabel={t("rail.countBadgeOverflow")} /> : kind === "questions" ? <>{waiting && <Badge color="warning" placement={rtl ? "top-left" : "top-right"} />}</> : undefined}
        label={label}
        onPress={onPress}
        expanded={open}
        selected={open}
        regionId={regionId}
        paneToggle={PANE_ID.aside}
        onMouseHoverChange={onHoverChange}
      >
        <Icon className="size-4" />
      </ChromeButton>
    </React.Fragment>
  );

  return (
    <BarFrame>
      {/* While the sidebar fits, as wide as the rail plus its clip, and never narrower than these
          buttons and, in a remote window, the daemon's chip where it keeps its width. The breadcrumb after it stays over the main area while the
          column eases; a floating sidebar contributes no span. */}
      <div
        className={`title-bar-start flex shrink-0 items-center ${sidebarEasing ? "title-bar-start-easing" : ""}`}
        style={{ "--sidebar-span": `${sidebarSpan}px` } as React.CSSProperties}
      >
        <LeftInset />
        <div className="flex min-w-0 flex-1 items-center gap-1 px-2">
          <ChromeButton label={t("titleBar.back")} onPress={onBack} isDisabled={!canGoBack}>
            <ArrowLeft className="size-4 rtl:-scale-x-100" />
          </ChromeButton>
          <ChromeButton label={t("titleBar.forward")} onPress={onForward} isDisabled={!canGoForward}>
            <ArrowRight className="size-4 rtl:-scale-x-100" />
          </ChromeButton>
          {hasSidebar && (
            <ChromeButton
              label={devicesShown ? t(sidebarShown && !sidebarRevealOnly ? "titleBar.devices.hide" : "titleBar.devices.show") : tasksShown ? t(sidebarShown && !sidebarRevealOnly ? "titleBar.scheduledTasks.hide" : "titleBar.scheduledTasks.show") : t(sidebarShown && !sidebarRevealOnly ? "titleBar.sidebar.hide" : "titleBar.sidebar.show")}
              onPress={onToggleSidebar}
              expanded={sidebarShown}
              controls={PANE_ID.sidebar}
              onMouseHoverChange={(hovered) => (hovered ? onSidebarToggleEnter() : onSidebarToggleLeave())}
            >
              {sidebarShown ? (
                <PanelLeft className="size-4 rtl:-scale-x-100" />
              ) : (
                <PanelLeftDashed className="size-4 rtl:-scale-x-100" />
              )}
            </ChromeButton>
          )}
          {/* The daemon's chip, at the segment's end. Over a settled docked sidebar the segment's width is the
              sidebar's, and a zero width keeps the chip out of the segment's `min-content`, so it shrinks only when the
              name does not fit. Otherwise, with no docked sidebar or while the column eases, it keeps its whole width
              and the segment never goes narrower than the buttons and the chip: with none docked they follow one
              another, and while easing the chip rides the segment's end instead of collapsing with it. */}
          {remoteDaemonName() !== undefined && (
            <div className={`flex min-w-0 grow justify-end ps-1 ${sidebarSpan > 0 && !sidebarEasing ? "w-0" : "shrink-0"}`}>
              <RemoteDaemonName />
            </div>
          )}
        </div>
      </div>
      <div className="flex min-w-0 flex-1 items-center px-3">
        {viewTrail ? <Trail names={viewTrail} /> : selectedSession && <Breadcrumb session={selectedSession} focusTerminal={focusTerminal} />}
      </div>
      {/* While the aside is docked, as wide as it and never narrower than its toggles, so the
          breadcrumb stops over the main area instead of running on above the aside. */}
      <div
        className="title-bar-end flex shrink-0 items-center justify-end"
        style={{ "--aside-span": `${asideSpan}px` } as React.CSSProperties}
      >
        {panelToggles && panelToggles.length > 0 && (
          <div className="flex items-center gap-1 px-2">
            {/* The Questions panel's toggle is left of the float toggle: the toggles after it are the panels it floats and docks,
                which the Questions panel, always maximized, does not. Where the float toggle is not drawn it stays where the
                other toggles start. */}
            {panelToggles.filter((toggle) => toggle.kind === "questions").map(renderToggle)}
            {onToggleAsideDocked && (
              <>
                <HandoffOnUnmount from="#aside-float-toggle" to={focusTerminal} />
                <ChromeButton
                  id="aside-float-toggle"
                  label={asideAutomatic ? t("titleBar.aside.show") : asidePinned ? t("titleBar.aside.float") : t("titleBar.aside.dock")}
                  onPress={onToggleAsideDocked}
                  onMouseHoverChange={onAsideHoverChange}
                  expanded={asideAutomatic ? asideRevealed : undefined}
                  popupId={asideAutomatic && asideRevealed ? PANE_ID.aside : undefined}
                  paneToggle={PANE_ID.aside}
                >
                  {(asideAutomatic ? asideRevealed : asidePinned) ? <PanelRight className="size-4 rtl:-scale-x-100" /> : <PanelRightDashed className="size-4 rtl:-scale-x-100" />}
                </ChromeButton>
              </>
            )}
            {panelToggles.filter((toggle) => toggle.kind !== "questions").map(renderToggle)}
          </div>
        )}
      </div>
    </BarFrame>
  );
}
