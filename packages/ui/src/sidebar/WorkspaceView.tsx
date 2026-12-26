import { FolderPlus, ListChevronsDownUp, ListChevronsUpDown, SearchX } from "lucide-react";
import React, { useRef } from "react";
import { useShallow } from "zustand/react/shallow";

import { noAgentState } from "../agents/agents";
import { ActionMenu } from "../components/menus/ActionMenu";
import { EmptyPanel } from "../components/panel/EmptyPanel";
import { PANE_HEADER_FRAME_CLASS } from "../components/panel/paneHeaderFrame";
import { handFocusOff } from "../components/focus/handFocusOff";
import { RowIconGroup } from "../components/controls/RowControls";
import { StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { RowIconButton } from "../components/rows/RowIconButton";
import { RowLabel } from "../components/rows/TreeRow";
import { StickyHeading } from "../components/scroll/StickyHeading";
import { isolate } from "../i18n/isolate";
import { useT } from "../i18n/react";
import { INACTIVE_VEIL_CLASS } from "../components/status/inactiveVeil";
import { useListMotion } from "../components/motion/useListMotion";
import type { Workspace, Project } from "../protocol";
import { INACTIVE_PROJECT_RANK, liveSessions, type ProjectStanding, projectRank, projectRecency, sortProjectsByStanding } from "../sessions/order";
import { indexSessions, sessionsOf } from "../sessions/sessionIndex";
import { listedAmongHubSessions } from "../sessions/sessionKind";
import { sessionOrderPreference, sessionRankingOf, useArchivedOwnerSessions, useDaemonStore, useDaemonStoreEqual, useProviders, useSessionProjectId } from "../store";
import { workspaceMenu } from "./menus";
import { liveAnnouncerProps } from "../primitives";
import { NewSessionButton } from "./NewSessionButton";
import { applyProjectFilter, type FilterUpdate, isFiltering, type ProjectFilter, ProjectFilterButton, ProjectFilterSummary } from "./ProjectFilter";
import type { ProjectFoldControl } from "./projectFold";
import { ProjectNode } from "./ProjectNode";
import { SessionRow } from "./SessionRow";
import { SessionEmptyRow } from "./SessionEmptyRow";
import type { SidebarHandlers } from "./types";

/** The header naming the workspace shown, with the workspace's own actions beside it. Its name only:
 * the workspace's avatar is already marked as the current one on the rail (`Rail.tsx`), which also
 * switches workspaces and carries what is going on in every workspace. */
export function WorkspaceHeader({ handlers, current }: { handlers: SidebarHandlers; current: Workspace }): React.ReactElement {
  const t = useT();
  const memory = useDaemonStore((s) => s.settings.memory_enabled);
  const headerRef = useRef<HTMLDivElement>(null);
  const sessions = useArchivedOwnerSessions(current.id);
  return (
    // The list under this header is inset twice — the scroll area, then each heading and row — so
    // the end padding matches that and this menu lines up with the rows' menus.
    <div ref={headerRef} className={`${PANE_HEADER_FRAME_CLASS} gap-2 px-(--pane-inset)`}>
      <h2 className="min-w-0 flex-1 text-base font-semibold">
        <RowLabel title={current.name} className="block">{current.name}</RowLabel>
      </h2>
      <RowIconGroup>
        <NewSessionButton
          shortcut
          label={t("sidebar.hubSessions.new")}
          quickLabel={t("sidebar.hubSessions.newQuick")}
          target={() => ({ kind: "new-hub-session", workspace: current })}
          onOpen={handlers.onOpenDialog}
          onQuickCreate={handlers.onQuickCreateSession}
        />
        <ActionMenu
          label={t("sidebar.workspace.actions", { name: isolate(current.name) })}
          items={workspaceMenu(t, current, handlers, sessions, { memory })}
          contextTargetRef={headerRef}
        />
      </RowIconGroup>
    </div>
  );
}

export function WorkspaceBody({
  handlers,
  workspace: thisWorkspace,
  projects,
  selectedSessionId,
  collapsed,
  toggle,
  setCollapsedFor,
  foldControl,
  onFold,
  filter: stored,
  setFilter,
}: {
  handlers: SidebarHandlers;
  workspace: Workspace;
  projects: Project[];
  selectedSessionId?: string;
  collapsed: Set<string>;
  toggle: (id: string) => void;
  setCollapsedFor: (ids: string[], value: boolean) => void;
  /** The action the Projects heading's fold button offers. */
  foldControl: ProjectFoldControl;
  /** Records that press. The listed projects are collapsed or expanded here, beside it. */
  onFold: () => void;
  filter: ProjectFilter;
  setFilter: (update: FilterUpdate) => void;
}): React.ReactElement {
  const t = useT();
  const listRef = useListMotion<HTMLDivElement>();
  const standings = useProjectStandings(projects);
  const order = sessionOrderPreference.useValue();
  // Only the project holding the selected session is told which one it is, so a selection moving
  // between two sessions renders those projects alone.
  const selectedProjectId = useSessionProjectId(selectedSessionId);
  const foldButton = useRef<HTMLSpanElement>(null);
  const { vocabulary, filter, shown } = applyProjectFilter(projects, stored);
  const standingOf = new Map(projects.map((p, i) => [p.id, standings[i]]));
  const ordered = sortProjectsByStanding(shown, standingOf, order);
  const foldIds = ordered
    .filter((p) => foldControl === "collapse" || standingOf.get(p.id)!.rank !== INACTIVE_PROJECT_RANK)
    .map((p) => p.id);
  const noMatch = projects.length > 0 && ordered.length === 0 ? t("sidebar.filter.noMatch") : undefined;

  // Collapsing takes away what a project row holds below it (`data-sessions`), and a keyboard user
  // may be standing in there: a mouse press leaves focus where it is (`focusOnPress={false}`), so
  // focus would drop to `<body>` with no blur event and the terminal would stop receiving
  // keystrokes. It is handed to the button that did it, the ring following the last input (a key
  // shows it). The project rows themselves stay, so focus on one of them, or on its controls, is
  // left where it is. Expanding adds rows, so it has nothing to hand off.
  const foldAll = () => {
    if (foldControl === "collapse") {
      handFocusOff(document.activeElement?.closest("[data-sessions]"), foldButton.current, true);
    }
    setCollapsedFor(foldIds, foldControl === "collapse");
    onFold();
  };

  return (
    <>
      <HubSessionsSection handlers={handlers} workspace={thisWorkspace} selectedSessionId={selectedSessionId} />
      <section className="flow-root">
        <StickyHeading
          variant="list"
          inline={projects.length > 0 && isFiltering(filter) && <ProjectFilterSummary filter={filter} />}
          action={
            projects.length > 0 && (
              <>
                <ProjectFilterButton
                  filter={filter}
                  vocabulary={vocabulary}
                  onChange={setFilter}
                />
                {/* Only with something listed: a filter matching nothing leaves them nothing to act
                  on, while the filter button beside them stays, as the way back. */}
                {ordered.length > 0 && (
                  <span ref={foldButton} className="flex">
                    {/* Lines of the list sit on the leading side, so the glyph mirrors under
                      right-to-left. The chevrons stay vertical: inward to collapse, outward to expand. */}
                    <RowIconButton
                      icon={foldControl === "collapse" ? ListChevronsDownUp : ListChevronsUpDown}
                      iconClassName="rtl:-scale-x-100"
                      label={t(foldControl === "collapse" ? "sidebar.collapseAll" : "sidebar.expandAll")}
                      onPress={foldAll}
                    />
                  </span>
                )}
              </>
            )
          }
        >
          {t("sidebar.projects.headingWithCount", { count: ordered.length })}
        </StickyHeading>
        {/* The modal filter popover hides the surrounding sidebar from assistive technology;
          React Aria keeps a mounted live announcer and its ancestors exposed. */}
        <div {...liveAnnouncerProps()}>
          <StatusAnnouncer text={noMatch} />
        </div>
        {noMatch ? (
          <EmptyPanel compact silent icon={SearchX} message={noMatch} />
        ) : ordered.length === 0 ? (
        // A row, as the hub sessions section's own empty state is: the full panel with the same
        // offer now stands in the terminal's area (`TerminalPane`), but only while nothing at all
        // is selected there, which a workspace switch leaves it short of — so the offer stays here
        // too rather than falling back to the workspace header's menu alone.
          <EmptyPanel
            compact
            icon={FolderPlus}
            message={t("sidebar.noProjects")}
            action={{ label: t("sidebar.workspace.addProject"), onPress: () => handlers.onOpenDialog({ kind: "new-project", workspace: thisWorkspace }) }}
          />
        ) : (
        // The inactive projects (no unarchived session) sit at the end, dimmed as one group; pointing at
        // any of them, keyboard focus or an open menu inside one, brings the whole group back.
        // Keyboard focus only (`WorkspaceView.css` lifts the group for it, `.inactive-projects`): focus a
        // mouse-opened menu hands back to its trigger would otherwise keep the group lit after the
        // pointer has gone. An open menu is matched on `aria-haspopup`, since a project
        // row is itself `aria-expanded` while open.
          <div
            ref={listRef}
            className="inactive-projects relative flex flex-col gap-0.5 [&:has(>[data-inactive]:hover)>[data-inactive]]:after:bg-transparent [&:has(>[data-inactive]_[aria-haspopup][aria-expanded=true])>[data-inactive]]:after:bg-transparent"
          >
            {ordered.map((project) => (
              <div
                key={project.id}
                data-list-motion={project.id}
                data-inactive={standingOf.get(project.id)!.rank === INACTIVE_PROJECT_RANK || undefined}
                // Dimmed by a veil of the sidebar's own colour laid over it, not by `opacity`: WebKit
                // composites an element that fades in or out (a row's hover controls, its chevron)
                // inside a translucent ancestor wrongly, painting it as a blank tile. The veil is
                // plain paint and lets every pointer event through. It takes the dimmed names below
                // WCAG AA (about 2.9:1, muted text about 1.9:1) on purpose, by the user's decision: a
                // de-emphasis cue, lifted as soon as the group is pointed at, focused or has a menu open.
                className={`${INACTIVE_VEIL_CLASS} data-inactive:after:bg-panel-sidebar/55`}
              >
                <ProjectNode
                  handlers={handlers}
                  project={project}
                  parentWorkspace={thisWorkspace}
                  selectedSessionId={project.id === selectedProjectId ? selectedSessionId : undefined}
                  isCollapsed={collapsed.has(project.id)}
                  onToggle={toggle}
                />
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

/** The workspace's hub sessions, listed above the project list: every one that is not archived,
 * ordered the way a project's own sessions are (`liveSessions`).
 * The archived ones are reached from the workspace's own menu; see "The hub
 * sessions section and the project list" in `docs/product/sidebar.md`. */
function HubSessionsSection({
  handlers,
  workspace: thisWorkspace,
  selectedSessionId,
}: {
  handlers: SidebarHandlers;
  workspace: Workspace;
  selectedSessionId?: string;
}): React.ReactElement {
  const t = useT();
  const listRef = useListMotion<HTMLDivElement>();
  const agentAvailability = useDaemonStore((s) => s.agentAvailability);
  const providers = useProviders();
  const addedAgents = useDaemonStore((s) => s.settings.added_agents);
  // Only the rows themselves, so a status event that leaves this list as it was renders nothing here.
  const order = sessionOrderPreference.useValue();
  const live = useDaemonStoreEqual((s) => {
    const index = indexSessions(s.sessions);
    return liveSessions(sessionsOf(index.byWorkspace, thisWorkspace.id).filter(listedAmongHubSessions), sessionRankingOf(s), order.sessions);
  });
  // With no agent added and installed, starting a hub session would only be refused by the
  // daemon the moment it tried — so the action is disabled here instead, and `agents.noneAdded` (an
  // installed agent waits to be added) or `agents.noneFound` (none is installed) is shown. It is
  // rendered whenever the workspace is blocked, not only when `live` is empty, because a blocked
  // workspace can still hold hub sessions left over from before: one that was interrupted (an
  // agent removed, or a `PATH` change) stays live and keeps `liveSessions` from being empty.
  const noAgents = noAgentState(agentAvailability, addedAgents, providers);
  const blocked = noAgents !== undefined;
  const openNew = () => handlers.onOpenHubSession(thisWorkspace);

  return (
    <section className="flow-root">
      <StickyHeading variant="list">
        {t("sidebar.hubSessions.headingWithCount", { count: live.length })}
      </StickyHeading>
      {(blocked || live.length === 0) && (
        <SessionEmptyRow
          noAgents={noAgents}
          message={t("sidebar.hubSessions.empty")}
          action={{ label: t("sidebar.hubSessions.new"), onPress: openNew }}
        />
      )}
      {live.length > 0 && (
        <div ref={listRef} className="relative flex flex-col gap-0.5">
          {live.map((session) => (
            <div key={session.id} data-list-motion={session.id}>
              <SessionRow handlers={handlers} session={session} selected={session.id === selectedSessionId} />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** A project's `ProjectStanding` for each of `projects`, in their order. Read from the store as a flat
 * list of numbers (rank, then recency, for each project), so an event that leaves every project's
 * standing as it was does not render the list. */
function useProjectStandings(projects: Project[]): ProjectStanding[] {
  const flat = useDaemonStore(
    useShallow((s) => {
      const { byProject, delegatingIds } = indexSessions(s.sessions);
      return projects.flatMap((p) => {
        const sessions = sessionsOf(byProject, p.id);
        return [projectRank(sessions, delegatingIds, s.queuedAccountSwitches), projectRecency(sessions)];
      });
    }),
  );
  return projects.map((_, i) => ({ rank: flat[2 * i], recency: flat[2 * i + 1] }));
}
