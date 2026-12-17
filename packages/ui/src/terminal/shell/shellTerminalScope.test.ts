// @vitest-environment jsdom
import { createElement } from "react";
import { expect, it } from "vitest";

import type { AsideOwner } from "../../layout/asideOwner";
import { consoleOf, sessionOf } from "../../fixtures/builders";
import type { ShellTerminal } from "../../protocol";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { inShellScope, shellScopeKey, useOwnerTerminalScope, type ShellTerminalScope } from "./shellTerminalScope";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const shell = (id: string, created: number, extra: Partial<ShellTerminal> = {}): ShellTerminal => ({
  id, project_id: "p", worktree: null, cwd: "/p", title: id, renamed: false, state: "running", busy: false, created_at: created, ...extra,
});
const project: ShellTerminalScope = { kind: "project", project: "p" };
const console1: ShellTerminalScope = { kind: "console", console: "c" };
const owned = { project_id: null, console_id: "c", cwd: "/home/user" } as const;

it("keeps a console's key apart from a project's of the same id", () => {
  expect(shellScopeKey({ kind: "console", console: "p" })).not.toBe(shellScopeKey(project));
});

it("tells a project's terminals from a console's, and one console's from another's", () => {
  expect(inShellScope(shell("a", 1), project)).toBe(true);
  expect(inShellScope(shell("a", 1), console1)).toBe(false);
  expect(inShellScope(shell("b", 1, owned), console1)).toBe(true);
  expect(inShellScope(shell("b", 1, owned), project)).toBe(false);
  expect(inShellScope(shell("b", 1, owned), { kind: "console", console: "other" })).toBe(false);
});

function scopeOf(owner: AsideOwner | undefined, sessions = [sessionOf("s-hub", "c-2", undefined, "Hub", "idle")]): ShellTerminalScope | undefined {
  let scope: ShellTerminalScope | undefined;
  function Probe() {
    scope = useOwnerTerminalScope(owner);
    return null;
  }
  const daemon = testDaemon({ state: { consoles: new Map([consoleOf("c-2", "Other")].map((c) => [c.id, c])), sessions: new Map(sessions.map((session) => [session.id, session])) } });
  mountHost(createElement(Probe), { daemon });
  return scope;
}

it("gives a project owner its project's scope, a console owner its console's, and a console session's owner the session's console", () => {
  expect(scopeOf({ kind: "project", project: "p" })).toEqual({ kind: "project", project: "p" });
  expect(scopeOf({ kind: "console", console: "c-1" })).toEqual({ kind: "console", console: "c-1" });
  expect(scopeOf({ kind: "report", consoleSession: "s-hub" })).toEqual({ kind: "console", console: "c-2" });
});

it("gives no scope with no owner, or while a console session's record is gone", () => {
  expect(scopeOf(undefined)).toBeUndefined();
  expect(scopeOf({ kind: "report", consoleSession: "s-gone" })).toBeUndefined();
});
