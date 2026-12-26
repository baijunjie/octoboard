import { expect, it } from "vitest";

import { TEST_AGENTS, TEST_PROVIDERS } from "../test/testProviders";
import { workspaceOf, projectOf, sessionOf } from "../fixtures/builders";
import type { Agent, AgentAvailability } from "../protocol";
import { terminalEmptyState } from "./emptyState";

const workspace = workspaceOf("c", "Main");
const project = projectOf("p", workspace.id, "Website");
const other = projectOf("other", workspace.id, "API");
const archive = sessionOf("old", workspace.id, project.id, "Old work", "archived");
const live = sessionOf("live", workspace.id, project.id, "Work", "interrupted");
const owner = sessionOf("owner", workspace.id, undefined, "Owner", "idle");
const pending = new Map<Agent, AgentAvailability>();
const unavailable = new Map(TEST_AGENTS.map((value) => [value, { agent: value, availability: "unavailable" as const, default_account_dir: null }]));

it("does not treat pre-snapshot empty collections as a bare workspace", () => {
  expect(terminalEmptyState(false, workspace, undefined, [], [], pending, null, TEST_PROVIDERS)).toBeUndefined();
});

it("counts a session of a kind it does not know with no project as one of the workspace's sessions", () => {
  const unknown = { ...sessionOf("odd", workspace.id, undefined, "Odd", "idle"), kind: "from_a_newer_daemon" } as unknown as typeof owner;
  expect(terminalEmptyState(true, workspace, undefined, [project], [unknown], pending, null, TEST_PROVIDERS)).not.toMatchObject({ kind: "new-hub-session" });
});

it.each([
  { projects: [project], sessions: [live, { ...owner, status: "archived" as const }], kind: "new-hub-session" },
  { projects: [project], sessions: [owner, archive, live], kind: "new-session" },
  { projects: [project, other], sessions: [owner], kind: undefined },
  { projects: [], sessions: [], kind: "new-hub-session" },
  { projects: [], sessions: [owner], kind: "add-project" },
])("offers $kind in normal mode based on hub sessions and project count", ({ projects, sessions, kind }) => {
  const state = terminalEmptyState(true, workspace, undefined, projects, sessions, pending, null, TEST_PROVIDERS);
  expect(state?.kind).toBe(kind);
  if (state?.kind === "new-session") expect(state).toEqual({ kind, project, binding: { kind: "choose" } });
});

it("project focus creates an unbound session even when another owner's team is live", () => {
  const coordinator = { ...live, bound_to: owner.id };
  const child = sessionOf("child", workspace.id, project.id, "Child", "working", { bound_to: coordinator.id });
  expect(terminalEmptyState(true, workspace, { project }, [project], [archive, owner, coordinator, child], pending, null, TEST_PROVIDERS))
    .toEqual({ kind: "new-session", project, binding: { kind: "unbound" } });
  expect(terminalEmptyState(true, workspace, { project }, [project], [live], pending, null, TEST_PROVIDERS)).toBeUndefined();
});

it("a hub session in focus is itself selectable even without bound sessions", () => {
  expect(terminalEmptyState(true, workspace, { hubSession: owner }, [], [owner], pending, null, TEST_PROVIDERS)).toBeUndefined();
});

it("known missing agents explain recovery while undetermined availability still offers creation", () => {
  expect(terminalEmptyState(true, workspace, { project }, [project], [], unavailable, null, TEST_PROVIDERS)).toEqual({ kind: "no-agents", reason: "install" });
  expect(terminalEmptyState(true, workspace, undefined, [project, other], [], unavailable, null, TEST_PROVIDERS)).toEqual({ kind: "no-agents", reason: "install" });
  expect(terminalEmptyState(true, workspace, undefined, [], [owner], unavailable, null, TEST_PROVIDERS)).toEqual({ kind: "add-project" });
  expect(terminalEmptyState(true, workspace, undefined, [project], [owner], unavailable, null, TEST_PROVIDERS)).toEqual({ kind: "no-agents", reason: "install" });
  expect(terminalEmptyState(true, workspace, undefined, [project, other], [owner], unavailable, null, TEST_PROVIDERS)).toBeUndefined();
});

it("counts only added agents and asks to add one when installed agents are waiting to be added", () => {
  const installed = new Map(TEST_AGENTS.map((value) => [value, { agent: value, availability: "available" as const, default_account_dir: null }]));
  expect(terminalEmptyState(true, workspace, { project }, [project], [], installed, [], TEST_PROVIDERS)).toEqual({ kind: "no-agents", reason: "add" });
  expect(terminalEmptyState(true, workspace, { project }, [project], [], installed, ["codex"], TEST_PROVIDERS)).toMatchObject({ kind: "new-session" });
  expect(terminalEmptyState(true, workspace, { project }, [project], [], unavailable, ["codex"], TEST_PROVIDERS)).toEqual({ kind: "no-agents", reason: "install" });
});
