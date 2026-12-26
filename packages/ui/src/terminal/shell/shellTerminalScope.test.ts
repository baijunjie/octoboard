// @vitest-environment jsdom
import { createElement } from "react";
import { expect, it } from "vitest";

import type { AsideOwner } from "../../layout/asideOwner";
import { workspaceOf, sessionOf } from "../../fixtures/builders";
import type { ShellTerminal } from "../../protocol";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { inShellScope, shellScopeKey, useOwnerTerminalScope, type ShellTerminalScope } from "./shellTerminalScope";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const shell = (id: string, created: number, extra: Partial<ShellTerminal> = {}): ShellTerminal => ({
  id, project_id: "p", worktree: null, cwd: "/p", title: id, renamed: false, state: "running", busy: false, created_at: created, ...extra,
});
const project: ShellTerminalScope = { kind: "project", project: "p" };
const workspace1: ShellTerminalScope = { kind: "workspace", workspace: "c" };
const owned = { project_id: null, workspace_id: "c", cwd: "/home/user" } as const;

it("keeps a workspace's key apart from a project's of the same id", () => {
  expect(shellScopeKey({ kind: "workspace", workspace: "p" })).not.toBe(shellScopeKey(project));
});

it("tells a project's terminals from a workspace's, and one workspace's from another's", () => {
  expect(inShellScope(shell("a", 1), project)).toBe(true);
  expect(inShellScope(shell("a", 1), workspace1)).toBe(false);
  expect(inShellScope(shell("b", 1, owned), workspace1)).toBe(true);
  expect(inShellScope(shell("b", 1, owned), project)).toBe(false);
  expect(inShellScope(shell("b", 1, owned), { kind: "workspace", workspace: "other" })).toBe(false);
});

function scopeOf(owner: AsideOwner | undefined, sessions = [sessionOf("s-hub", "c-2", undefined, "Hub", "idle")]): ShellTerminalScope | undefined {
  let scope: ShellTerminalScope | undefined;
  function Probe() {
    scope = useOwnerTerminalScope(owner);
    return null;
  }
  const daemon = testDaemon({ state: { workspaces: new Map([workspaceOf("c-2", "Other")].map((c) => [c.id, c])), sessions: new Map(sessions.map((session) => [session.id, session])) } });
  mountHost(createElement(Probe), { daemon });
  return scope;
}

it("gives a project owner its project's scope, a workspace owner its workspace's, and a hub session's owner the session's workspace", () => {
  expect(scopeOf({ kind: "project", project: "p" })).toEqual({ kind: "project", project: "p" });
  expect(scopeOf({ kind: "workspace", workspace: "c-1" })).toEqual({ kind: "workspace", workspace: "c-1" });
  expect(scopeOf({ kind: "report", hubSession: "s-hub" })).toEqual({ kind: "workspace", workspace: "c-2" });
});

it("gives no scope with no owner, or while a hub session's record is gone", () => {
  expect(scopeOf(undefined)).toBeUndefined();
  expect(scopeOf({ kind: "report", hubSession: "s-gone" })).toBeUndefined();
});
