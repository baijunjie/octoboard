// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

import type { ClientRequestBody, Event, ShellTerminal } from "../../protocol";
import { createStateStore, DEFAULT_SETTINGS } from "../../store";
import { FAKE_FRAME_MS, fakeTimers } from "../../test/clock";
import { testDaemon } from "../../test/testDaemon";
import type { ShellTerminalScope } from "./shellTerminalScope";
import { activePreference, closeIdleShellTerminals, setActiveShellTerminal, shellTerminalsOf, startShellTerminal } from "./shellTerminals";

const project = (id: string): ShellTerminalScope => ({ kind: "project", project: id });
const workspaceScope = (id: string): ShellTerminalScope => ({ kind: "workspace", workspace: id });
const shell = (id: string, scope: ShellTerminalScope, extra: Partial<ShellTerminal> = {}): ShellTerminal => ({
  id,
  project_id: scope.kind === "project" ? scope.project : null,
  ...(scope.kind === "workspace" && { workspace_id: scope.workspace }),
  worktree: null,
  cwd: "/",
  title: id,
  renamed: false,
  state: "running",
  busy: false,
  created_at: 1,
  ...extra,
});

afterEach(() => {
  activePreference.set({});
  localStorage.clear();
});

it("remembers a workspace's shown tab under a prefixed key and a project's under its bare id, so a workspace and a project of one id never meet", () => {
  setActiveShellTerminal(project("x"), "t-project");
  setActiveShellTerminal(workspaceScope("x"), "t-workspace");
  expect(activePreference.get()).toEqual({ x: "t-project", "workspace:x": "t-workspace" });
});

it("changes a scope's remembered tab without touching another scope's", () => {
  setActiveShellTerminal(workspaceScope("c"), "a");
  setActiveShellTerminal(project("p"), "b");
  setActiveShellTerminal(workspaceScope("c"), "c");
  expect(activePreference.get()).toEqual({ p: "b", "workspace:c": "c" });
});

it("keeps 64 scopes' tabs across projects and workspaces together, dropping the one set longest ago", () => {
  for (let index = 0; index < 32; index++) setActiveShellTerminal(project(`p${index}`), `tp${index}`);
  for (let index = 0; index < 32; index++) setActiveShellTerminal(workspaceScope(`c${index}`), `tc${index}`);
  expect(Object.keys(activePreference.get())).toHaveLength(64);
  setActiveShellTerminal(workspaceScope("fresh"), "tf");
  const kept = activePreference.get();
  expect(Object.keys(kept)).toHaveLength(64);
  expect(kept).not.toHaveProperty("p0");
  expect(kept).toHaveProperty("p1", "tp1");
  expect(kept).toHaveProperty("workspace:fresh", "tf");
  setActiveShellTerminal(project("fresh-project"), "tn");
  expect(activePreference.get()).not.toHaveProperty("p1");
  expect(activePreference.get()).toHaveProperty("workspace:c31", "tc31");
});

it("lists a scope's terminals oldest first", () => {
  const terminals = [shell("late", workspaceScope("c"), { created_at: 3 }), shell("project", project("p"), { created_at: 1 }), shell("early", workspaceScope("c"), { created_at: 2 }), shell("elsewhere", workspaceScope("other"), { created_at: 1 })];
  const state = { shellTerminals: new Map(terminals.map((terminal) => [terminal.id, terminal])) };
  expect(shellTerminalsOf(state, workspaceScope("c")).map((terminal) => terminal.id)).toEqual(["early", "late"]);
  expect(shellTerminalsOf(state, project("p")).map((terminal) => terminal.id)).toEqual(["project"]);
});

/** A daemon whose creation requests wait for the test, one at a time, and whose store holds `terminals`. */
function pendingDaemon(terminals: ShellTerminal[] = []) {
  const store = createStateStore({ shellTerminals: new Map(terminals.map((terminal) => [terminal.id, terminal])) });
  const asked: ClientRequestBody[] = [];
  const holds: Array<(reply: Event) => void> = [];
  const request = vi.fn((body: ClientRequestBody) => new Promise<Event>((resolve) => {
    if (body.type !== "create_shell_terminal") return resolve({ type: "ack", id: null } as Event);
    asked.push(body);
    holds.push(resolve);
  }));
  const created = (terminal: ShellTerminal) => ({ type: "shell_terminal_created", id: null, shell_terminal: terminal }) as Event;
  return { daemon: testDaemon({ store, request }), asked, holds, created };
}

it("starts a workspace's terminal with its workspace and no worktree or path, whatever place it is given", async () => {
  fakeTimers();
  const test = pendingDaemon();
  const started = startShellTerminal(test.daemon, workspaceScope("c"), { place: { worktree: "w", path: "src" } });
  // A start measures where its terminal will be shown first, and with no panel gives it two frames to appear.
  await vi.advanceTimersByTimeAsync(2 * FAKE_FRAME_MS);
  expect(test.asked).toHaveLength(1);
  expect(test.asked[0]).toMatchObject({ type: "create_shell_terminal", workspace: "c" });
  expect(test.asked[0]).not.toHaveProperty("project");
  expect(test.asked[0]).not.toHaveProperty("worktree");
  expect(test.asked[0]).not.toHaveProperty("path");
  test.holds[0]!(test.created(shell("new", workspaceScope("c"))));
  expect(await started).toBe("new");
  expect(activePreference.get()).toEqual({ "workspace:c": "new" });
});

it("starts none for an opening start when the scope already has a terminal, but another scope's terminals do not count", async () => {
  fakeTimers();
  const test = pendingDaemon([shell("p-shell", project("c")), shell("other", workspaceScope("other"))]);
  const has = startShellTerminal(test.daemon, project("c"), { ifNone: true });
  expect(await has).toBeUndefined();
  expect(test.asked).toEqual([]);
  // The workspace `c` has no terminal though a project of that id and another workspace have.
  const none = startShellTerminal(test.daemon, workspaceScope("c"), { ifNone: true });
  await vi.advanceTimersByTimeAsync(2 * FAKE_FRAME_MS);
  expect(test.asked).toEqual([{ type: "create_shell_terminal", workspace: "c" }]);
  test.holds[0]!(test.created(shell("new", workspaceScope("c"))));
  expect(await none).toBe("new");
});

/** The scope a creation request asks for, as `workspace:<id>` or `project:<id>`. */
const scopeAsked = (body: ClientRequestBody) => ("workspace" in body ? `workspace:${body.workspace}` : `project:${"project" in body ? body.project : ""}`);

it("joins an opening start to the pending one of its own scope only", async () => {
  fakeTimers();
  const test = pendingDaemon();
  const first = startShellTerminal(test.daemon, workspaceScope("c"), { ifNone: true });
  const joined = startShellTerminal(test.daemon, workspaceScope("c"), { ifNone: true });
  const otherWorkspace = startShellTerminal(test.daemon, workspaceScope("d"), { ifNone: true });
  const sameId = startShellTerminal(test.daemon, project("c"), { ifNone: true });
  await vi.advanceTimersByTimeAsync(2 * FAKE_FRAME_MS);
  // One request for workspace c, shared by the two of them, and one each for the others.
  expect(test.asked.map(scopeAsked).sort()).toEqual(["project:c", "workspace:c", "workspace:d"]);
  const hold = (scope: string) => test.holds[test.asked.findIndex((body) => scopeAsked(body) === scope)]!;
  hold("workspace:c")(test.created(shell("c-shell", workspaceScope("c"))));
  hold("workspace:d")(test.created(shell("d-shell", workspaceScope("d"))));
  hold("project:c")(test.created(shell("p-shell", project("c"))));
  expect(await first).toBe("c-shell");
  expect(await joined).toBe("c-shell");
  expect(await otherWorkspace).toBe("d-shell");
  expect(await sameId).toBe("p-shell");
});

const closing = (enabled: boolean, terminals: ShellTerminal[]) => {
  const request = vi.fn(async (_body: ClientRequestBody) => ({ type: "ack", id: null }) as Event);
  const store = createStateStore({
    settings: { ...DEFAULT_SETTINGS, auto_close_idle_shell_terminals: enabled },
    shellTerminals: new Map(terminals.map((terminal) => [terminal.id, terminal])),
  });
  return { daemon: testDaemon({ store, request }), request };
};

it("closes only the idle terminals of the scope the panel was closed for, with the daemon judging idleness", async () => {
  const terminals = [
    shell("c1", workspaceScope("c")),
    shell("c2", workspaceScope("c"), { busy: true }),
    shell("other-workspace", workspaceScope("d")),
    shell("same-id-project", project("c")),
  ];
  const test = closing(true, terminals);
  await closeIdleShellTerminals(test.daemon, workspaceScope("c"));
  expect(test.request.mock.calls.map(([body]) => body).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))).toEqual([
    { type: "close_shell_terminal", shell_terminal: "c1", only_if_idle: true },
    { type: "close_shell_terminal", shell_terminal: "c2", only_if_idle: true },
  ]);
  test.request.mockClear();
  await closeIdleShellTerminals(test.daemon, project("c"));
  expect(test.request.mock.calls.map(([body]) => body)).toEqual([{ type: "close_shell_terminal", shell_terminal: "same-id-project", only_if_idle: true }]);
});

it("closes nothing when the setting is off", async () => {
  const test = closing(false, [shell("c1", workspaceScope("c"))]);
  await closeIdleShellTerminals(test.daemon, workspaceScope("c"));
  expect(test.request).not.toHaveBeenCalled();
});
