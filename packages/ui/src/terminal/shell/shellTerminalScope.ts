import { useMemo } from "react";

import type { AsideOwner } from "../../layout/asideOwner";
import type { ShellTerminal } from "../../protocol";
import { useDaemonStore } from "../../store";

/** Whose shell terminals a Terminal panel holds: a project's, or a workspace's, the user-level
 * terminals of the workspace, which start in the daemon user's home directory. */
export type ShellTerminalScope = { kind: "project"; project: string } | { kind: "workspace"; workspace: string };

/** The scope as text, for what is kept per scope: a project's is its bare id, as the shown tab was
 * kept before workspaces had terminals, and a workspace's is prefixed, so the two never meet. */
export function shellScopeKey(scope: ShellTerminalScope): string {
  return scope.kind === "project" ? scope.project : `workspace:${scope.workspace}`;
}

/** Whether `terminal` belongs to `scope`. */
export function inShellScope(terminal: ShellTerminal, scope: ShellTerminalScope): boolean {
  return scope.kind === "project" ? terminal.project_id === scope.project : terminal.project_id === null && terminal.workspace_id === scope.workspace;
}

/** The terminals the Terminal panel of the aside's `owner` holds: a project's, or those of the
 * workspace the owner is (a hub session's own workspace). None while the hub session is gone. */
export function useOwnerTerminalScope(owner: AsideOwner | undefined): ShellTerminalScope | undefined {
  const sessionWorkspace = useDaemonStore((s) => (owner?.kind === "report" ? s.sessions.get(owner.hubSession)?.workspace_id : undefined));
  const project = owner?.kind === "project" ? owner.project : undefined;
  const workspaceId = owner?.kind === "workspace" ? owner.workspace : sessionWorkspace;
  // The same object while the scope is the same, so what is keyed by it is not rebuilt as the owner changes around it.
  return useMemo<ShellTerminalScope | undefined>(
    () => (project !== undefined ? { kind: "project", project } : workspaceId !== undefined ? { kind: "workspace", workspace: workspaceId } : undefined),
    [project, workspaceId],
  );
}
