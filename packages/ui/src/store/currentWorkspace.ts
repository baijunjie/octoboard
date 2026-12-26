import { useMemo } from "react";

import { createPersistedPreference } from "../preferences/persistedPreference";
import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";
import type { Workspace } from "../protocol";
import { useDaemonStore } from "./react";

/** The current workspace, which the sidebar shows. Kept per daemon in `localStorage` (`PreferenceScope`), like the panes'
 * visibility: a convenience, so a stored id that no longer names a record is simply ignored. */
export const workspacePreference = createPersistedPreference<string | undefined>(
  PREFERENCE_KEYS.sidebarWorkspace,
  (raw) => raw ?? undefined,
  (value) => value ?? null,
  { scope: "daemon" },
);

/** The workspace shown: the chosen one while it exists, otherwise the first. */
export function currentWorkspaceOf(workspaces: Workspace[], chosenId: string | undefined): Workspace | undefined {
  return workspaces.find((c) => c.id === chosenId) ?? workspaces[0];
}

/** The workspace the sidebar shows, for what acts on "the workspace in hand" from outside it. The
 * daemon's workspaces in the order the store holds them, which is the order the sidebar is given. */
export function useCurrentWorkspace(): Workspace | undefined {
  const workspaces = useDaemonStore((s) => s.workspaces);
  const chosenId = workspacePreference.useValue();
  return useMemo(() => currentWorkspaceOf(Array.from(workspaces.values()), chosenId), [workspaces, chosenId]);
}
