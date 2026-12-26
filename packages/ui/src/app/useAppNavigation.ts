import type { ArchiveViewState } from "../archive/ArchiveView";
import { useStableHandler } from "../components/hooks/useLatest";
import { focusTopBar } from "../components/focus/regionFocus";
import { ownerAfterMove, ownerForSession, type AsideOwner } from "../layout/asideOwner";
import { archiveKey, isLive, type Location } from "../navigation/history";
import { useNavigationHistory } from "../navigation/useNavigationHistory";
import type { Workspace, Project, Session } from "../protocol";
import { focusFor, focusKey, resolveFocus } from "../sidebar/focus";
import type { ArchiveScope, FocusTarget } from "../sidebar/types";
import { useDaemon } from "../store";

/**
 * Back and Forward through what the content area has shown: the current workspace, the selected session, the focus
 * mode, the archive view, and the Remote devices and Scheduled tasks pages with the device or task each shows. Going back or forward sets that state
 * straight. A press in the previewing sidebar that makes its workspace current is one visit with what the press goes
 * on to select (`stableCommitPreview`). `ready` is whether there is something to record from: the first snapshot has
 * arrived, or the window is showing why it will not, and the page that shows, if one does, has its list.
 */
export function useAppNavigation({
  ready,
  focus,
  setFocus,
  selectWorkspace,
  currentWorkspaceId,
  selectedSession,
  selectedSessionId,
  setSelectedSessionId,
  archiveOpen,
  archiveScope,
  setArchiveScopeByUser,
  setArchiveRestore,
  archiveViewStates,
  revealArchive,
  workspaces,
  projects,
  asideOwner,
  setAsideOwner,
  holdForPress,
  releasePress,
  previewing,
  shownWorkspace,
  focusTerminal,
  devices,
  deviceIds,
  setDevices,
  tasks,
  taskIds,
  setTasks,
  offline,
  confirm,
}: {
  ready: boolean;
  /** The sidebar's focus mode. */
  focus: FocusTarget | undefined;
  setFocus: (target: FocusTarget | undefined) => void;
  selectWorkspace: (workspaceId: string) => void;
  currentWorkspaceId: string | undefined;
  selectedSession: Session | undefined;
  selectedSessionId: string | undefined;
  setSelectedSessionId: (id: string | undefined) => void;
  archiveOpen: boolean;
  archiveScope: ArchiveScope | undefined;
  /** Changes what the archive view shows or closes it, as a move the user made (`useArchiveView`). */
  setArchiveScopeByUser: (scope: ArchiveScope | undefined) => void;
  setArchiveRestore: (state: ArchiveViewState | undefined) => void;
  /** How far each scope's archive list was loaded and scrolled, by `archiveKey`. */
  archiveViewStates: { readonly current: Map<string, ArchiveViewState> };
  revealArchive: () => void;
  workspaces: Map<string, Workspace>;
  projects: Map<string, Project>;
  asideOwner: AsideOwner | undefined;
  setAsideOwner: (owner: AsideOwner | undefined) => void;
  /** The workspace switch's follow-up waits for the press (`useWorkspaceSwitchFollowUp`). */
  holdForPress: () => void;
  releasePress: () => void;
  /** The sidebar shows a workspace other than the current one, which the press would make current. */
  previewing: boolean;
  shownWorkspace: Workspace | undefined;
  focusTerminal: () => void;
  /** The device the Remote devices page shows (empty while none is saved), or `undefined` while the page does not show. */
  devices: string | undefined;
  /** The ids of the saved devices, which a location naming one is live by. */
  deviceIds: ReadonlySet<string>;
  /** Sets whether the Remote devices page shows, and the device it shows, to what `target` says (`devices`, with the
   * workspace and the session it is shown over). */
  setDevices: (target: Location) => void;
  /** The task the Scheduled tasks page shows (empty while there is none), or `undefined` while the page does not show. */
  tasks: string | undefined;
  /** The ids of the tasks, which a location naming one is live by; `undefined` while they have not been listed. */
  taskIds: ReadonlySet<string> | undefined;
  /** Sets whether the Scheduled tasks page shows, and the task it shows, to what `target` says. */
  setTasks: (target: Location) => void;
  /** The local daemon cannot be used: what the window shows then is a place Back can return to, until the daemon can. */
  offline: boolean;
  /** Runs a Back or Forward move after asking about changes not saved, where the window holds any (`useNavigationHistory`). */
  confirm: (move: () => void) => void;
}) {
  const { store } = useDaemon();
  // What the content area shows, for Back and Forward. A session that is gone counts as none selected.
  const location: Location = {
    workspace: currentWorkspaceId,
    session: selectedSession?.id,
    focus: focus && focusKey(focus),
    archive: archiveOpen ? archiveScope : undefined,
    devices,
    tasks,
    offline: offline || undefined,
  };
  const navigation = useNavigationHistory({
    location,
    ready,
    isLive: (target, sessions) => isLive(target, { workspaces, projects, sessions, devices: deviceIds, tasks: taskIds, offline }),
    // Sets the state straight, not through `selectSession`: going back to an interrupted session
    // must not resume it. A focus mode outside the session's context is left, as selecting does.
    apply: (target) => {
      if (target.workspace) selectWorkspace(target.workspace);
      const sessions = store.getState().sessions;
      const session = target.session ? sessions.get(target.session) : undefined;
      setFocus(focusFor(resolveFocus(target.focus, target.workspace, projects, sessions), session, sessions));
      setSelectedSessionId(target.session);
      // The aside follows the session moved to, as selecting it does, and a move that keeps the
      // session leaves it to whoever owns it; either way under the rule of making another workspace
      // current, as the place moved to may have another current workspace than its session's.
      const owner = target.session !== selectedSessionId ? ownerForSession(session) : asideOwner;
      setAsideOwner(ownerAfterMove(owner, session, target.workspace, projects));
      setArchiveRestore(target.archive && archiveViewStates.current.get(archiveKey(target.archive)));
      setArchiveScopeByUser(target.archive);
      if (target.archive) revealArchive();
      setDevices(target);
      setTasks(target);
    },
    confirm,
    // Focus a move leaves nowhere goes to the terminal, or, where that takes none (no session, or
    // a touch screen, `focusTerminal`), to the top bar's first control.
    focusTerminal: () => {
      focusTerminal();
      const active = document.activeElement;
      if (!active || active === document.body || active.matches(":disabled")) focusTopBar();
    },
  });

  // A press in the previewing sidebar makes its workspace current. The workspace change and that
  // selection, or the workspace change and the restore of what the workspace last showed (the follow-up
  // `releasePress` runs), are one visit in the history, and neither the last session nor the aside
  // of the workspace change shows for the length of the press. The follow-up's release comes first,
  // then the join ends.
  const commitPreview = () => {
    if (!previewing || !shownWorkspace) return;
    holdForPress();
    navigation.joinPressVisits(releasePress);
    selectWorkspace(shownWorkspace.id);
    setArchiveScopeByUser(undefined);
  };
  const stableCommitPreview = useStableHandler(commitPreview);
  const stableBack = useStableHandler(navigation.back);
  const stableForward = useStableHandler(navigation.forward);
  const { canGoBack, canGoForward } = navigation;
  return { canGoBack, canGoForward, stableBack, stableForward, stableCommitPreview };
}
