import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";

import { workspacePreference, currentWorkspaceOf } from "../store";
import { createPersistedPreference } from "../preferences/persistedPreference";
import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";
import type { Workspace } from "../protocol";
import { useDaemonStore } from "../store";
import { focusKey, resolveFocus } from "./focus";
import type { FocusTarget } from "./types";

/** What is in focus mode, if anything, as `project:<id>` or `hubSession:<id>`; kept like the current
 * workspace (`currentWorkspace.ts`). */
const focusPreference = createPersistedPreference<string | undefined>(
  PREFERENCE_KEYS.sidebarFocus,
  (raw) => raw ?? undefined,
  (value) => value ?? null,
  { scope: "daemon" },
);

export interface SidebarView {
  /** The workspace shown: the chosen one while it exists, otherwise the first. */
  currentWorkspace?: Workspace;
  /** What is in focus mode, while it exists and belongs to `currentWorkspace`. */
  focus?: FocusTarget;
  selectWorkspace: (workspaceId: string) => void;
  setFocus: (target: FocusTarget | undefined) => void;
}

/** The sidebar's view of `workspaces`. The projects and sessions its focus mode names are read from
 * the store here, as the one record in focus, so a change of any other session leaves it alone. */
export function useSidebarView(workspaces: Workspace[]): SidebarView {
  const workspaceId = workspacePreference.useValue();
  const focusId = focusPreference.useValue();
  const currentWorkspace = currentWorkspaceOf(workspaces, workspaceId);
  const currentId = currentWorkspace?.id;
  // `resolveFocus` wraps the record in a new object each call; shallowly equal, it is the same one.
  const focus = useDaemonStore(useShallow((s) => resolveFocus(focusId, currentId, s.projects, s.sessions)));
  // A hub session archived while in focus is left for good: were the memory kept, reopening it
  // later would put the sidebar straight back into its focus mode. A record that is merely not
  // known yet (before the first snapshot) is kept, as a project's is.
  const archivedInFocus = useDaemonStore(
    (s) => focusId?.startsWith("hubSession:") === true && s.sessions.get(focusId.slice("hubSession:".length))?.status === "archived",
  );
  useEffect(() => {
    if (archivedInFocus) focusPreference.set(undefined);
  }, [archivedInFocus]);
  return {
    currentWorkspace,
    focus,
    selectWorkspace: (id) => {
      if (id === currentWorkspace?.id) return;
      workspacePreference.set(id);
      focusPreference.set(undefined);
    },
    setFocus: (target) => focusPreference.set(target && focusKey(target)),
  };
}
