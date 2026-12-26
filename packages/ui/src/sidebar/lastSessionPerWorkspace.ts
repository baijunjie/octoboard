import { useEffect, useRef } from "react";

import type { Session } from "../protocol";

/** The session to bring back when `workspaceId` is made current: the one last selected there, while
 * it exists and still belongs to that workspace. */
export function sessionToRestore(
  lastByWorkspace: ReadonlyMap<string, string>,
  workspaceId: string,
  sessions: ReadonlyMap<string, Session>,
): Session | undefined {
  const id = lastByWorkspace.get(workspaceId);
  const session = id === undefined ? undefined : sessions.get(id);
  return session?.workspace_id === workspaceId ? session : undefined;
}

/** Remembers the session last selected in each workspace, in memory, whichever way it was selected.
 * Returns the lookup of the one to bring back when a workspace is made current, which asks
 * `getSessions` for the sessions as they are when it is called. */
export function useLastSessionPerWorkspace(
  selected: Session | undefined,
  getSessions: () => ReadonlyMap<string, Session>,
): (workspaceId: string) => Session | undefined {
  const lastByWorkspace = useRef(new Map<string, string>());
  useEffect(() => {
    if (selected) lastByWorkspace.current.set(selected.workspace_id, selected.id);
  }, [selected?.id]);
  return (workspaceId) => sessionToRestore(lastByWorkspace.current, workspaceId, getSessions());
}
