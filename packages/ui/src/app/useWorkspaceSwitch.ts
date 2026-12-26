import { useEffect } from "react";
import { flushSync } from "react-dom";

import { useStableHandler } from "../components/hooks/useLatest";
import { ownerAfterMove, ownerForSession, sameOwner, type AsideOwner } from "../layout/asideOwner";
import { type HeldChoices, useWorkspaceSwitchFollowUp } from "../layout/useWorkspaceSwitchFollowUp";
import type { Project, Session } from "../protocol";
import { useLastSessionPerWorkspace } from "../sidebar/lastSessionPerWorkspace";
import type { ArchiveScope } from "../sidebar/types";
import { useDaemon } from "../store";

/**
 * What making another workspace current brings with it: the aside's owner follows the move, and the
 * workspace's last session and that session's aside come back, at once or, for a press in the
 * previewing sidebar, once the press is over (`followUp`). A selection or an owner the user sets
 * meanwhile goes through `setSelectionByUser` and `setOwnerByUser`, which settle what the press holds.
 * `ready` is whether the first snapshot has arrived: before it, an owner the store does not hold yet
 * is not gone. Making a workspace current is a way of leaving a page with a form that holds changes not saved, so it goes
 * through `leavePage` whole (the workspace already current included, the rail's avatar of it leaving the page).
 */
export function useWorkspaceSwitch({
  ready,
  projects,
  currentWorkspaceId,
  selectWorkspace,
  selectedSession,
  setSelectedSessionId,
  asideOwnerState,
  asideOwner,
  setAsideOwner,
  setArchiveScopeByUser,
  leavePage,
}: {
  ready: boolean;
  projects: ReadonlyMap<string, Project>;
  currentWorkspaceId: string | undefined;
  selectWorkspace: (workspaceId: string) => void;
  selectedSession: Session | undefined;
  setSelectedSessionId: (id: string | undefined) => void;
  /** The aside's owner as last set, which may name something gone. */
  asideOwnerState: AsideOwner | undefined;
  /** The aside's owner while what it names is there. */
  asideOwner: AsideOwner | undefined;
  setAsideOwner: (owner: AsideOwner | undefined) => void;
  /** Changes what the archive view shows or closes it, as a move the user made (`useArchiveView`). */
  setArchiveScopeByUser: (scope: ArchiveScope | undefined) => void;
  /** Runs `go` as a way of leaving the page that shows, after the question about changes not saved where there are any
   * (`App`'s `leavePage`). */
  leavePage: (go: () => void) => void;
}) {
  const { store } = useDaemon();
  // An owner that is gone leaves no aside, and is not brought back by anything that appears later.
  useEffect(() => {
    if (asideOwnerState && !asideOwner && ready) setAsideOwner(undefined);
  }, [asideOwnerState, asideOwner, ready]);
  const lastSessionIn = useLastSessionPerWorkspace(selectedSession, () => store.getState().sessions);
  /** Shows the session last selected in `workspaceId`, if it is still there, and the aside of that
   * session; each part only where `choices` says so. Like Back and Forward it only shows it: an
   * interrupted session is not resumed, an archived one not reopened. */
  const showLastSession = (workspaceId: string | undefined, { selection, owner }: HeldChoices) => {
    const session = workspaceId ? lastSessionIn(workspaceId) : undefined;
    if (selection) setSelectedSessionId(session?.id);
    if (owner) setAsideOwner(ownerForSession(session));
  };
  // Making another workspace current closes a browser of a project of the workspace left behind (a
  // workspace the floating sidebar only previews is not current), and coming back to the selected
  // session's workspace gives the aside back to the session's own owner. A workspace made current by a
  // press in the previewing sidebar then shows its last session and that session's aside once the
  // press has ended, except what the press chose itself (`commitPreview`).
  const followUp = useWorkspaceSwitchFollowUp(
    currentWorkspaceId,
    () => {
      const next = ownerAfterMove(asideOwnerState, selectedSession, currentWorkspaceId, projects);
      if (!sameOwner(next, asideOwnerState)) setAsideOwner(next);
    },
    // Rendered at once: the history's recording effect has to run before the navigation join ends
    // (`commitPreview`), or the restore would be a visit of its own.
    (choices) => flushSync(() => showLastSession(currentWorkspaceId, choices)),
  );
  /** The owner as the user just set it, which settles a workspace change held for the same press. */
  const setOwnerByUser = (owner: AsideOwner | undefined) => {
    followUp.claim("owner");
    setAsideOwner(owner);
  };
  /** The selection as the user just made it, which settles a workspace change held for the same press. */
  const setSelectionByUser = (id: string | undefined) => {
    followUp.claim("selection");
    setSelectedSessionId(id);
  };
  /** Makes a workspace current by a press on the rail, or a workspace this window created: the terminal
   * and the aside go with it, and an open archive view gives way. */
  const switchNow = useStableHandler((workspaceId: string) => {
    if (workspaceId === currentWorkspaceId) return;
    selectWorkspace(workspaceId);
    setArchiveScopeByUser(undefined);
    showLastSession(workspaceId, { selection: true, owner: true });
  });
  const switchWorkspace = (workspaceId: string) => leavePage(() => switchNow(workspaceId));
  const stableSwitchWorkspace = useStableHandler(switchWorkspace);
  return { followUp, setOwnerByUser, setSelectionByUser, switchWorkspace, stableSwitchWorkspace };
}
