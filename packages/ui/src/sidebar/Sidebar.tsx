import React, { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { FadedScroller } from "../components/scroll/scrollFade";
import { STICKY_HEADING_HEIGHT } from "../components/scroll/StickyHeading";
import type { Workspace, Project, Session } from "../protocol";
import type { PaneWidth } from "../layout/paneWidth";
import type { DockPhase } from "../layout/paneDockMotion";
import type { PanePeek } from "../layout/usePaneToggles";
import { indexSessions, sessionsOf } from "../sessions/sessionIndex";
import { useHubSessions, useDaemonStore, useOwnerSessions, useProjectSessions } from "../store";
import { WorkspaceBody, WorkspaceHeader } from "./WorkspaceView";
import { HubSessionFocusView, ProjectFocusView } from "./FocusView";
import { NO_FILTER, type ProjectFilter } from "./ProjectFilter";
import { pinAfterFoldAction, projectFoldControl, reconcileExpandPins } from "./projectFold";
import { DEVICES_VIEW_KEY, SidebarFrame } from "./SidebarFrame";
import type { FocusTarget, SidebarHandlers } from "./types";

interface SidebarProps extends SidebarHandlers {
  projects: Project[];
  selectedSessionId?: string;
  /** The workspace the sidebar shows: the current one, or while the hidden sidebar floats in, the one
   * whose avatar the pointer is on. The caller resolves it to an existing one; with none (no workspace at all) the
   * sidebar is only for a page of the window (`page`). */
  shownWorkspace: Workspace | undefined;
  /** The project or hub session in focus mode, if any; it belongs to `shownWorkspace`. */
  focus?: FocusTarget;
  /** Whether the drawer is open below the sidebar's docking threshold; above it the docked sidebar is
   * shown or, with `peek`, hidden (`usePaneToggles` owns the state, resetting it once the window no
   * longer needs it). */
  open: boolean;
  /** The drawer is closed below the sidebar's docking threshold, its exit included: out of reach. */
  drawerAway?: boolean;
  /** The hover reveal of the sidebar while the user has hidden it from the top bar. The card
   * (fixed, inset from the rail and the other chrome, rounded, edged) is only up
   * while this hover is, or while that card is sliding away. The rest of the time a hidden docked
   * sidebar is the same column as the shown one, clipped to nothing. `undefined` while the docked
   * sidebar is shown. */
  peek?: Pick<PanePeek, "active" | "keep" | "leave">;
  /** Hears the docked column's show/hide phase, including one settled before paint, so a sibling
   * such as the resize handle can follow it. */
  onColumnPhase?: (phase: DockPhase) => void;
  /** A press began inside the sidebar while it is hidden-docked (floating or sliding away), before
   * whatever was pressed acts: where the workspace it is showing, if that is not the current one,
   * becomes the current one. */
  onPeekPress?: () => void;
  /** The docked-mode width and its setters; `App` owns it (`app/usePaneWidths.ts`) so it can also
   * be read from outside the sidebar. */
  sidebarWidth: PaneWidth;
  /** What the sidebar lists in place of the workspace while a page of the window shows (the Remote devices page's devices,
   * the Scheduled tasks page's tasks), named by `label`.
   * The sidebar stays mounted, so what it holds of the workspace (its folds and filters) is there when the page is left. */
  page?: { label: string; content: React.ReactNode };
}

/** The sidebar: one workspace at a time, the current one picked on the rail, or the one a hover on the rail previews (see
 * docs/product/sidebar.md, and "Previewing a workspace from the rail" in docs/product/workspace-switcher.md), with its
 * hub sessions and projects — or, in focus mode, one project or one hub session alone. Expand/collapse state
 * is purely local UI state; the daemon has no notion of it. */
export function Sidebar({
  projects,
  selectedSessionId,
  shownWorkspace,
  focus,
  open,
  drawerAway = false,
  peek,
  onPeekPress,
  onColumnPhase,
  sidebarWidth,
  page,
  visibleProjectPanels,
  onSelectSession,
  onSwitchHubSession,
  onOpenHubSession,
  onOpenDialog,
  onQuickCreateSession,
  onFocus,
  onOpenArchive,
  onOpenProjectPanel,
  onOpenProjectDirectory,
  onOpenSystemTerminal,
  onOpenRepository,
  onCopyProjectName,
  onLoadProjectCopyPathItem,
  onCopySessionId,
  onPullProjectBranch,
  onPushProjectBranch,
  onLoadProjectBranches,
  onSetSessionColour,
  onSetLocked,
  onBindSession,
  onSetPinned,
  onReopenSession,
  onArchiveSession,
  onOpenSettings,
}: SidebarProps): React.ReactElement {
  // Built from its members rather than gathered with a rest pattern, which makes a new object on
  // every render: every row takes it, and the React Compiler keeps this one while its members stay.
  const handlers = {
    visibleProjectPanels,
    onSelectSession,
    onSwitchHubSession,
    onOpenHubSession,
    onOpenDialog,
    onQuickCreateSession,
    onFocus,
    onOpenArchive,
    onOpenProjectPanel,
    onOpenProjectDirectory,
    onOpenSystemTerminal,
    onOpenRepository,
    onCopyProjectName,
    onLoadProjectCopyPathItem,
    onCopySessionId,
    onPullProjectBranch,
    onPushProjectBranch,
    onLoadProjectBranches,
    onSetSessionColour,
    onSetLocked,
    onBindSession,
    onSetPinned,
    onReopenSession,
    onArchiveSession,
    onOpenSettings,
  } satisfies Record<keyof SidebarHandlers, unknown>;
  const inactive = useDaemonStore(useShallow((s) => {
    const { byProject } = indexSessions(s.sessions);
    return projects.map((project) => !sessionsOf(byProject, project.id).some((session) => session.status !== "archived"));
  }));
  // A project starts collapsed when it has no unarchived session, including one arriving after the
  // initial snapshot. After that its state moves only when that changes: gaining an unarchived
  // session expands it, losing its last one collapses it. Any other session update leaves a manual
  // fold as it was.
  const [folds, setFolds] = useState<Map<string, boolean>>(new Map());
  const [seenInactive, setSeenInactive] = useState<Map<string, boolean>>(new Map());
  if (projects.some((project, index) => seenInactive.get(project.id) !== inactive[index])) {
    const nextInactive = new Map(seenInactive);
    const nextFolds = new Map(folds);
    projects.forEach((project, index) => {
      if (nextInactive.get(project.id) === inactive[index]) return;
      nextInactive.set(project.id, inactive[index]!);
      nextFolds.set(project.id, inactive[index]!);
    });
    setSeenInactive(nextInactive);
    setFolds(nextFolds);
  }
  const collapsed = new Set(projects.filter((project) => folds.get(project.id)).map((project) => project.id));
  // Per workspace. Set when the Projects heading's fold button should keep offering Expand until
  // every project of that workspace is expanded again. A mixed list does not change it; only
  // collapsing or expanding all of them, or pressing the button, does.
  const [expandPinned, setExpandPinned] = useState<Map<string, boolean>>(new Map());
  // Each workspace's project filter (keyword and tags), held here rather than in the project list so
  // that focus mode, which replaces the list, and switching workspaces both leave it in place.
  const [filters, setFilters] = useState<Map<string, ProjectFilter>>(new Map());

  // Opening or closing the last project, or a project arriving or leaving, can make a workspace
  // uniformly open or shut without a press of the heading's button. The pin follows that; a
  // mixed workspace is left as it was. It sets the pins only when they change: a set that changes nothing still leaves
  // an update queued in this effect's lane, and the next render in another lane (a daemon event's) then costs the
  // sidebar a second render to process it.
  useEffect(() => {
    if (!reconcileExpandPins(expandPinned, projects, collapsed)) return;
    setExpandPinned((prev) => reconcileExpandPins(prev, projects, collapsed) ?? prev);
  }, [projects, collapsed]);

  const toggle = (id: string) =>
    setFolds((prev) => new Map(prev).set(id, !prev.get(id)));

  // Collapse or expand a whole list of projects at once. It is given the ids rather than reading
  // the workspace's projects itself, so a filtered list only moves the projects it shows; the ones
  // the filter hides keep the state they had. Pressing it again once they are all there is an
  // ordinary thing to do, so unchanged state is returned as it was and the tree is left alone.
  const setCollapsedFor = (ids: string[], value: boolean) =>
    setFolds((prev) => {
      if (ids.every((id) => prev.get(id) === value)) return prev;
      const next = new Map(prev);
      for (const id of ids) next.set(id, value);
      return next;
    });

  let content: React.ReactNode;
  if (page) {
    content = page.content;
  } else if (!shownWorkspace) {
    content = null;
  } else if (focus && "project" in focus) {
    content = (
      <ProjectFocus
        handlers={handlers}
        workspace={shownWorkspace}
        project={focus.project}
        selectedSessionId={selectedSessionId}
      />
    );
  } else if (focus) {
    content = (
      <HubSessionFocus
        handlers={handlers}
        workspace={shownWorkspace}
        hubSession={focus.hubSession}
        projects={projects.filter((p) => p.workspace_id === shownWorkspace.id)}
        selectedSessionId={selectedSessionId}
      />
    );
  } else {
    const workspaceProjects = projects.filter((p) => p.workspace_id === shownWorkspace.id);
    // Every project of the workspace, including any a filter is hiding: the button press changes
    // only the listed ones, but the action it offers follows the whole workspace.
    const foldControl = projectFoldControl(
      expandPinned.get(shownWorkspace.id) ?? false,
      workspaceProjects.map((project) => project.id),
      collapsed,
    );
    content = (
      <>
        <WorkspaceHeader handlers={handlers} current={shownWorkspace} />
        <FadedScroller stickyHeadingHeight={STICKY_HEADING_HEIGHT.list} className="min-h-0 flex-1 px-(--row-fill-inset) pb-2">
          <WorkspaceBody
            key={shownWorkspace.id}
            handlers={handlers}
            workspace={shownWorkspace}
            projects={workspaceProjects}
            selectedSessionId={selectedSessionId}
            collapsed={collapsed}
            toggle={toggle}
            setCollapsedFor={setCollapsedFor}
            foldControl={foldControl}
            onFold={() => {
              const workspaceId = shownWorkspace.id;
              const pin = pinAfterFoldAction(foldControl);
              setExpandPinned((prev) => {
                if ((prev.get(workspaceId) ?? false) === pin) return prev;
                const next = new Map(prev);
                next.set(workspaceId, pin);
                return next;
              });
            }}
            filter={filters.get(shownWorkspace.id) ?? NO_FILTER}
            setFilter={(update) =>
              setFilters((prev) => new Map(prev).set(shownWorkspace.id, update(prev.get(shownWorkspace.id) ?? NO_FILTER)))
            }
          />
        </FadedScroller>
      </>
    );
  }

  return (
    <SidebarFrame
      shownWorkspaceId={page || !shownWorkspace ? DEVICES_VIEW_KEY : shownWorkspace.id}
      focus={page ? undefined : focus}
      open={open}
      drawerAway={drawerAway}
      peek={peek}
      onPeekPress={onPeekPress}
      onColumnPhase={onColumnPhase}
      sidebarWidth={sidebarWidth}
      label={page?.label}
    >
      {content}
    </SidebarFrame>
  );
}

/** A project's focus mode over the project's sessions and the workspace's hub sessions. */
function ProjectFocus({
  handlers,
  workspace: thisWorkspace,
  project,
  selectedSessionId,
}: {
  handlers: SidebarHandlers;
  workspace: Workspace;
  project: Project;
  selectedSessionId?: string;
}): React.ReactElement {
  const sessions = useProjectSessions(project.id);
  const ownerSessions = useOwnerSessions(thisWorkspace.id);
  // Every project row takes it, so it is kept while the hub sessions stay the same.
  const owners = new Map(ownerSessions.map((s) => [s.id, s]));
  return (
    <ProjectFocusView
      handlers={handlers}
      workspace={thisWorkspace}
      project={project}
      sessions={sessions}
      owners={owners}
      selectedSessionId={selectedSessionId}
    />
  );
}

/** A hub session's focus mode over every session of the workspace. */
function HubSessionFocus({
  handlers,
  workspace: thisWorkspace,
  hubSession,
  projects,
  selectedSessionId,
}: {
  handlers: SidebarHandlers;
  workspace: Workspace;
  hubSession: Session;
  projects: Project[];
  selectedSessionId?: string;
}): React.ReactElement {
  const sessions = useHubSessions(thisWorkspace.id);
  return (
    <HubSessionFocusView
      handlers={handlers}
      workspace={thisWorkspace}
      hubSession={hubSession}
      projects={projects}
      sessions={sessions}
      selectedSessionId={selectedSessionId}
    />
  );
}
