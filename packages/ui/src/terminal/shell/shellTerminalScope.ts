import { useMemo } from "react";

import type { AsideOwner } from "../../layout/asideOwner";
import type { ShellTerminal } from "../../protocol";
import { useDaemonStore } from "../../store";

/** Whose shell terminals a Terminal panel holds: a project's, or a console's, the user-level
 * terminals of the console, which start in the daemon user's home directory. */
export type ShellTerminalScope = { kind: "project"; project: string } | { kind: "console"; console: string };

/** The scope as text, for what is kept per scope: a project's is its bare id, as the shown tab was
 * kept before consoles had terminals, and a console's is prefixed, so the two never meet. */
export function shellScopeKey(scope: ShellTerminalScope): string {
  return scope.kind === "project" ? scope.project : `console:${scope.console}`;
}

/** Whether `terminal` belongs to `scope`. */
export function inShellScope(terminal: ShellTerminal, scope: ShellTerminalScope): boolean {
  return scope.kind === "project" ? terminal.project_id === scope.project : terminal.project_id === null && terminal.console_id === scope.console;
}

/** The terminals the Terminal panel of the aside's `owner` holds: a project's, or those of the
 * console the owner is (a console session's own console). None while the console session is gone. */
export function useOwnerTerminalScope(owner: AsideOwner | undefined): ShellTerminalScope | undefined {
  const sessionConsole = useDaemonStore((s) => (owner?.kind === "report" ? s.sessions.get(owner.consoleSession)?.console_id : undefined));
  const project = owner?.kind === "project" ? owner.project : undefined;
  const consoleId = owner?.kind === "console" ? owner.console : sessionConsole;
  // The same object while the scope is the same, so what is keyed by it is not rebuilt as the owner changes around it.
  return useMemo<ShellTerminalScope | undefined>(
    () => (project !== undefined ? { kind: "project", project } : consoleId !== undefined ? { kind: "console", console: consoleId } : undefined),
    [project, consoleId],
  );
}
