import { Hand, Plus, Settings } from "lucide-react";
import React, { memo, useRef } from "react";

import { joinPhrases } from "../i18n/joinPhrases";
import type { ShownStatusKind } from "../sessions/sessionStatus";
import { isolate } from "../i18n/isolate";
import { useCurrentLanguage, useT } from "../i18n/react";
import { isRailPeekArea, PHONE_SLIDE_AWAY } from "../layout/paneOverlay";
import type { Workspace } from "../protocol";
import { statusLabel } from "../sessions/sessionLabel";
import { workspaceMenu, type WorkspaceMenuHandlers } from "../sidebar/menus";
import type { OpenSettings } from "../settings/settingsLauncher";
import { RailRemoteDevices, REMOTE_DEVICES_BUTTON_ID } from "./RailRemoteDevices";
import { RailScheduledTasks } from "./RailScheduledTasks";
import { RailRemoteGap } from "./RailRemoteGap";
import { RailSeparator } from "./RailSeparator";
import { RailQuotaEntry } from "./RailQuotaEntry";
import { RailProcessesEntry } from "./RailProcessesEntry";
import { RailUpdateEntry } from "./RailUpdateEntry";
import { RailForwardsEntry } from "./RailForwardsEntry";
import { RailCountBadge } from "./RailCountBadge";
import type { ProcessJump } from "../process/processJump";
import { useArchivedOwnerSessions, useWorkspaceStatusCounts, useDaemonStore } from "../store";
import { ActionMenu } from "../components/menus/ActionMenu";
import { CHROME_BUTTON_FILLS, CHROME_CURRENT_FILLS, ChromeButton } from "./ChromeButton";
import { WorkspaceAvatar } from "./WorkspaceAvatar";
import { WorkspaceAvatarBadge } from "./WorkspaceAvatarBadge";
import { NotificationsBell } from "./NotificationsBell";
import { useListMotion } from "../components/motion/useListMotion";
import { HeadedTooltip } from "../components/hint/HeadedTooltip";
import { FadedScroller } from "../components/scroll/scrollFade";
import { BadgeAnchor, Button, FIXED_SMALL_ICON_BUTTONS_CLASS } from "../primitives";

const TOOLTIP_STATUSES: readonly ShownStatusKind[] = ["waiting_user", "dormant", "paused", "done", "idle", "delegated", "background", "working", "starting", "switching", "reconnecting", "unknown", "interrupted"];

const NEW_WORKSPACE_ID = "rail-new-workspace";

/** At the tablet boundary and below a rail that is `onDemand` leaves the row and lies over the open
 * drawer's card (`drawerClass` in `layout/paneOverlay.tsx`, whose `max-tablet:` padding leaves the
 * rail's width free for it): the same inset from the window's edge, the top bar and the bottom
 * chrome as the card, so the two are one card. The rail paints nothing of its own but the groove
 * on its end edge, which is the seam between it and the sidebar; the card's surface, edge, shadow and
 * corners are all the card's. It comes in and goes out with the card, the same 240ms, easing and
 * slide in from the start edge (`PHONE_SLIDE_AWAY`), `visibility` staying on until the exit has
 * finished and then keeping the away rail out of reach. `z-41` keeps it above the card (`z-40`),
 * which comes later in the document and would otherwise paint over it. */
const ON_DEMAND_FRAME =
  "max-tablet:fixed max-tablet:start-(--peek-gap) max-tablet:top-[calc(var(--top-chrome-height)+var(--peek-gap))] max-tablet:bottom-[calc(var(--bottom-chrome-height)+var(--peek-gap))] max-tablet:z-41 max-tablet:groove-e max-tablet:transition-[translate,opacity,visibility] max-tablet:duration-240 max-tablet:ease-[cubic-bezier(0.2,0,0,1)] max-tablet:motion-reduce:transition-none";
const ON_DEMAND_OPEN = "max-tablet:opacity-100";
const ON_DEMAND_AWAY = `max-tablet:opacity-0 max-tablet:invisible ${PHONE_SLIDE_AWAY}`;

/** Puts focus on the rail's New workspace button, by identity (the workspace tiles come before it), or, where the rail has
 * none (the daemon is not usable), on its Remote devices button. */
export function focusNewWorkspace(): void {
  (document.getElementById(NEW_WORKSPACE_ID) ?? document.getElementById(REMOTE_DEVICES_BUTTON_ID))?.focus();
}

/** One workspace on the rail: its avatar, marked with what is going on in it, and the current one on the current fill. The tooltip and accessible name count the workspace's sessions by shown status.
 * The decorative badge has no tooltip of its own. A right-click offers the workspace's own actions, from a menu whose trigger is not drawn: the
 * sidebar's header has the same menu on a visible button. */
const WorkspaceTile = memo(function WorkspaceTile({
  workspace: thisWorkspace,
  current,
  onSelect,
  onHoverChange,
  hoverOpensSidebar,
  handlers,
}: {
  workspace: Workspace;
  current: boolean;
  onSelect: () => void;
  /** A mouse pointer entered or left the avatar; touch and pen are ignored. */
  onHoverChange: (hovered: boolean) => void;
  /** Hovering the avatar floats the hidden sidebar in, so the tooltip then waits for keyboard
   * focus. The tooltip says more than that sidebar's header does (the activity, not only the
   * name), so a mouse user with the docked sidebar hidden never reads those words; the activity
   * is reachable there only from the session rows' own status glyphs. */
  hoverOpensSidebar: boolean;
  handlers: WorkspaceMenuHandlers;
}): React.ReactElement {
  const t = useT();
  const memory = useDaemonStore((s) => s.settings.memory_enabled);
  // Read here rather than handed down, so an event about a session renders only its workspace's tile.
  const counts = useWorkspaceStatusCounts(thisWorkspace.id);
  const language = useCurrentLanguage();
  const sessions = useArchivedOwnerSessions(thisWorkspace.id);
  const tileRef = useRef<HTMLDivElement>(null);
  const entries = TOOLTIP_STATUSES.filter((kind) => counts[kind]).map((kind) => ({
    kind,
    count: counts[kind]!,
    text: t("rail.statusCount", { status: statusLabel(t, kind), count: counts[kind]! }),
  }));
  const label = entries.length ? t("session.status.named", { name: isolate(thisWorkspace.name), status: joinPhrases(language, entries.map((entry) => entry.text)) }) : thisWorkspace.name;
  const tooltip = entries.length ? (
    <HeadedTooltip heading={thisWorkspace.name}>
      <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0.5">
        {entries.map(({ kind, count }) => (
          <React.Fragment key={kind}>
            <dt className="min-w-0 text-app-muted [overflow-wrap:anywhere]">{statusLabel(t, kind)}</dt>
            <dd className="text-end tabular-nums">{count.toLocaleString(language)}</dd>
          </React.Fragment>
        ))}
      </dl>
    </HeadedTooltip>
  ) : thisWorkspace.name;
  return (
    <div ref={tileRef} data-list-motion={thisWorkspace.id} className="flex">
      <BadgeAnchor>
        <Button
          tooltip={tooltip}
          // A tall tooltip centred beside the first avatar can reach the macOS window buttons.
          tooltipPlacement="end top"
          tooltipFocusOnly={hoverOpensSidebar}
          iconOnly
          size="sm"
          variant="ghost"
          label={label}
          // The markup tooltip repeats the name, which a button only detects for plain text.
          describedBy=""
          current={current}
          // Not styling: `usePanePeekPointer` (`Sidebar.tsx`) matches this to keep the floating sidebar
          // up while the pointer is on an avatar, which lies outside the card and its gap. Without it
          // the card slides away from under a pointer resting here.
          data-sidebar-peek-keep=""
          focusOnPress={false}
          onPress={onSelect}
          onMouseHoverChange={onHoverChange}
          // Round, with the avatar 4px inside it, so the fill shows around the avatar as it shows around a rail button's
          // glyph and the current workspace's circle matches the current page button's (by the user's decision).
          className={`size-8 min-w-0 rounded-full p-0 ${current ? CHROME_CURRENT_FILLS : CHROME_BUTTON_FILLS}`}
        >
          <WorkspaceAvatar name={thisWorkspace.name} icon={thisWorkspace.icon} className="size-6" />
        </Button>
        <WorkspaceAvatarBadge waiting={Boolean(counts.waiting_user)} count={Object.values(counts).reduce((sum, count) => sum + count, 0)} />
      </BadgeAnchor>
      <ActionMenu
        className="hidden"
        label={t("sidebar.workspace.actions", { name: isolate(thisWorkspace.name) })}
        tooltip={false}
        items={workspaceMenu(t, thisWorkspace, handlers, sessions, { memory })}
        contextTargetRef={tileRef}
      />
    </div>
  );
});

/** The workspace menu's handlers serve the avatars' menus; `onOpenDialog` also opens New workspace. */
interface RailProps extends WorkspaceMenuHandlers {
  workspaces: Workspace[];
  /** The current workspace, which the sidebar shows unless it is previewing another. */
  currentWorkspaceId?: string;
  selectedSessionId?: string;
  onSelectWorkspace: (workspaceId: string) => void;
  /** The pointer is on a workspace's avatar: with the docked sidebar hidden, that floats it in
   * showing this workspace. */
  onWorkspaceEnter: (workspaceId: string) => void;
  onWorkspaceLeave: () => void;
  onRailHoverChange?: (hovered: boolean) => void;
  /** Whether the hidden sidebar can float in on hovering an avatar right now. */
  hoverOpensSidebar: boolean;
  /** The Remote devices page shows in place of the session UI, which the Remote devices button says and no workspace's
   * tile does; `onOpenRemoteDevices` shows it. */
  remoteDevicesShown: boolean;
  onOpenRemoteDevices: () => void;
  /** The Scheduled tasks page shows, which the Scheduled tasks button is then drawn as current for, as the Remote
   * devices button is; `onOpenScheduledTasks` shows it. */
  scheduledTasksShown?: boolean;
  onOpenScheduledTasks: () => void;
  waitingCount: number;
  onNextWaiting: () => void;
  /** Shows the Processes panel that owns a tree the global process list names; false when that project or session is gone. */
  onOpenProcesses: (target: ProcessJump) => boolean;
  onOpenSettings: () => void;
  /** Opens Settings on a section, as the quota panel's way into the accounts one. */
  onOpenSettingsAt: OpenSettings;
  /** Where focus goes when a control that held it goes away (the notifications bell). */
  focusTerminal: () => void;
  /** The local daemon is not there (it is not answering, speaks another protocol generation, refused the page's key or
   * failed to start): the rail holds only the Remote devices button, which does not need it. */
  offline?: boolean;
  /** At the tablet boundary and below the rail is not in the row but comes in with the sidebar's
   * drawer. False where there is no drawer (no workspace): the rail is then the only way to New
   * workspace and Settings, so it stays in the row. */
  onDemand: boolean;
  /** The rail is out of the window for now (`onDemand`, at the tablet boundary and below, the drawer
   * closed): out of reach too, not focusable, skipped by the region cycle and hidden from assistive
   * technology. */
  away: boolean;
}

/**
 * The left rail, the window chrome's second half beside the top bar: at the top the workspace
 * switcher (one avatar per workspace, in their order, then New workspace), under it, in the application's own window, the
 * Remote devices button (`RailRemoteDevices`), at the bottom, pushed down,
 * the waiting count, the notifications bell (browser only, while the permission is undecided), the
 * account quota entry and Settings. It sits at the reading direction's start, like the sidebar, and
 * holds only glyphs and avatars. Everything in it is an item of one stack: every tile and button is a
 * 32px box at every width (`size-8`; the nav pins its icon buttons, which HeroUI otherwise grows to 36px below its
 * `md` breakpoint), a separator is an item of its own, and the nav's single `gap-2` is the only space
 * between any two neighbours; the nav keeps the same 8px (`py-2`) above the first item and below the last as beside
 * every item in the 48px rail. A count badge floats over its item's corner and takes no room. At the tablet boundary
 * and below an `onDemand` rail leaves the row and comes in with the sidebar's drawer (`ON_DEMAND_FRAME`).
 */
export function Rail({
  workspaces,
  currentWorkspaceId,
  selectedSessionId,
  onSelectWorkspace,
  onWorkspaceEnter,
  onWorkspaceLeave,
  onRailHoverChange,
  hoverOpensSidebar,
  remoteDevicesShown,
  onOpenRemoteDevices,
  scheduledTasksShown = false,
  onOpenScheduledTasks,
  onOpenDialog,
  onSelectSession,
  onOpenArchive,
  waitingCount,
  onNextWaiting,
  onOpenProcesses,
  onOpenSettings,
  onOpenSettingsAt,
  focusTerminal,
  onDemand,
  away,
  offline = false,
}: RailProps): React.ReactElement {
  const t = useT();
  const workspacesRef = useListMotion<HTMLDivElement>({ descendants: true });

  return (
    <nav
      // `data-escape-scope`: Escape on one of its controls closes an open drawer too, as on the top bar.
      data-escape-scope
      data-region="rail"
      onPointerEnter={(event) => event.pointerType === "mouse" && onRailHoverChange?.(isRailPeekArea(event.target))}
      onPointerMove={(event) => event.pointerType === "mouse" && onRailHoverChange?.(isRailPeekArea(event.target))}
      onPointerLeave={(event) => event.pointerType === "mouse" && onRailHoverChange?.(false)}
      aria-label={t("rail.label")}
      // `inert` rather than `aria-hidden` and `tabindex`: it takes the whole subtree out of the focus
      // order and the accessibility tree at once, which `invisible` does only once the exit is over.
      inert={away}
      className={`flex w-(--rail-width) shrink-0 flex-col items-center gap-2 py-2 select-none ${FIXED_SMALL_ICON_BUTTONS_CLASS} ${onDemand ? `${ON_DEMAND_FRAME} ${away ? ON_DEMAND_AWAY : ON_DEMAND_OPEN}` : ""}`}
    >
      {offline ? (
        // Only what needs no daemon: the daemon is not there to give workspaces, sessions, accounts or settings.
        <RailRemoteDevices shown={remoteDevicesShown} onPress={onOpenRemoteDevices} />
      ) : (
        <>
          {/* Gives way in a window too short for everything: the Remote devices button below
              (`RailRemoteDevices`) and the bottom group never leave the rail. */}
          <div ref={workspacesRef} className="relative flex min-h-0 shrink flex-col items-center gap-2">
            {/* More workspaces than fit scroll here, the scrollbar left out: the rail is too narrow for
                one, which leaves the fade as the only thing saying there are more. Its padding keeps the
                tiles' focus rings and badges inside the scroll viewport: 8px at the sides, where an avatar's
                widest count badge (99+) overhangs by about 6px, and 4px above and below, where every badge and
                ring overhangs by 4px; the negative margin takes the room of that padding back out of the stack. */}
            <FadedScroller hideScrollBar className="relative -my-1 flex min-h-0 flex-col items-center gap-2 overscroll-contain px-2 py-1">
              {workspaces.map((c) => (
                <WorkspaceTile
                  key={c.id}
                  workspace={c}
                  current={c.id === currentWorkspaceId && !remoteDevicesShown && !scheduledTasksShown}
                  onSelect={() => onSelectWorkspace(c.id)}
                  hoverOpensSidebar={hoverOpensSidebar}
                  onHoverChange={(hovered) => (hovered ? onWorkspaceEnter(c.id) : onWorkspaceLeave())}
                  handlers={{ onOpenDialog, onSelectSession, onOpenArchive }}
                />
              ))}
            </FadedScroller>
            <div data-list-motion="new-workspace" className="flex shrink-0">
              <ChromeButton id={NEW_WORKSPACE_ID} label={t("rail.newWorkspace")} onPress={() => onOpenDialog({ kind: "new-workspace" })} tooltipPlacement="end" className="shrink-0">
                <Plus className="size-4" />
              </ChromeButton>
            </div>
          </div>
          {/* The group of pages, a separator above it, and the gap pushes the bottom group down and draws a separator
          once it is used up. */}
          <RailSeparator />
          <RailScheduledTasks shown={scheduledTasksShown} onPress={onOpenScheduledTasks} />
          <RailRemoteDevices shown={remoteDevicesShown} onPress={onOpenRemoteDevices} />
          <RailRemoteGap />
          {waitingCount > 0 && (
            <ChromeButton label={t("rail.waiting", { count: waitingCount })} onPress={onNextWaiting} tooltipPlacement="end"
              badge={<RailCountBadge count={waitingCount} overflowLabel={t("rail.waitingBadgeOverflow")} color="warning" />}>
              <Hand className="size-4 text-warning-soft-foreground" />
            </ChromeButton>
          )}
          <RailProcessesEntry onOpen={onOpenProcesses} />
          <RailForwardsEntry />
          <NotificationsBell focusTerminal={focusTerminal} />
          <RailQuotaEntry selectedSessionId={selectedSessionId} onOpenSettingsAt={onOpenSettingsAt} />
          <RailUpdateEntry focusTerminal={focusTerminal} onOpenSettingsAt={onOpenSettingsAt} />
          <ChromeButton label={t("rail.settings")} onPress={onOpenSettings} tooltipPlacement="end">
            <Settings className="size-4" />
          </ChromeButton>
        </>
      )}
    </nav>
  );
}
