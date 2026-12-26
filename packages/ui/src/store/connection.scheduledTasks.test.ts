// @vitest-environment jsdom
import { act, createElement } from "react";
import { expect, it, vi } from "vitest";

import type { ConnectionState } from "../daemon-client";
import { workspaceOf, MACOS_MACHINE, projectOf } from "../fixtures/builders";
import { scheduledTaskOf } from "../fixtures/scheduledTaskBuilders";
import type { ClientRequestBody, Event, ScheduledTask, ScheduledTaskRun } from "../protocol";
import { useScheduledTaskRuns } from "../scheduledTasks/useScheduledTaskRuns";
import { useScheduledTasksSync } from "../scheduledTasks/useScheduledTasksSync";
import { mountHost } from "../test/mountHost";
import { DEFAULT_SETTINGS } from "./defaultSettings";
import { createDaemon, createInertDaemon } from ".";
import type { WindowNotification } from "./notifications";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const client = vi.hoisted(() => ({
  onEvent: undefined as ((event: Event) => void) | undefined,
  onEvents: undefined as ((events: Event[]) => void) | undefined,
  connection: undefined as ((state: ConnectionState) => void) | undefined,
  request: vi.fn<(body: ClientRequestBody) => Promise<Event>>(),
}));
vi.mock("../daemon-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../daemon-client")>()),
  DaemonClient: class {
    onEvent(listener: (event: Event) => void) { client.onEvent = listener; }
    onEvents(listener: (events: Event[]) => void) { client.onEvents = listener; }
    onConnectionChange(listener: (state: ConnectionState) => void) { client.connection = listener; }
    request = client.request;
    onRetryPendingChange() {}
  },
}));

function runOf(id: string, taskId = "t-1"): ScheduledTaskRun {
  return { id, task_id: taskId, ran_at: 1, due_at: null, trigger: "scheduled", outcome: { kind: "failed", code: "internal_error", params: {}, message: "no" } };
}

it("hands each run the daemon records to every listener, never as a notification of the window, and stops at the unsubscribe", () => {
  const daemon = createDaemon({ origin: "http://localhost:1234", key: "k" });
  const heard: ScheduledTaskRun[] = [];
  const other = vi.fn();
  const notifications: WindowNotification[] = [];
  daemon.onNotification((notification) => notifications.push(notification));
  const unsubscribe = daemon.onScheduledTaskRun((run) => heard.push(run));
  daemon.onScheduledTaskRun(other);
  client.onEvent!({ type: "scheduled_task_run_added", run: runOf("r-1") });
  client.onEvent!({ type: "scheduled_task_run_added", run: runOf("r-2") });
  expect(heard.map((run) => run.id)).toEqual(["r-1", "r-2"]);
  expect(other).toHaveBeenCalledTimes(2);
  expect(notifications).toEqual([]);
  unsubscribe();
  client.onEvent!({ type: "scheduled_task_run_added", run: runOf("r-3") });
  expect(heard).toHaveLength(2);
  expect(other).toHaveBeenCalledTimes(3);
});

it("drops a recorded run nobody listens for without failing", () => {
  createDaemon({ origin: "http://localhost:1234", key: "k" });
  expect(() => client.onEvent!({ type: "scheduled_task_run_added", run: runOf("r-1") })).not.toThrow();
});

it("has a subscription on the inert daemon that hears nothing and unsubscribes", () => {
  const unsubscribe = createInertDaemon().onScheduledTaskRun(() => {});
  expect(unsubscribe()).toBeUndefined();
});

const owner = workspaceOf("c", "Main");
const project = projectOf("p", owner.id, "Website");
const task = scheduledTaskOf("t", owner.id, { project_id: project.id, schedule: { kind: "manual" }, next_run_at: null, created_at: 1, updated_at: 1 });
const edited = { ...task, prompt: "Changed elsewhere" };
const snapshot: Event = {
  type: "snapshot", hosts: [], workspaces: [owner], projects: [project], sessions: [], trusted_directories: [], settings: DEFAULT_SETTINGS,
  providers: [], git_statuses: [], agent_availability: [], account_quotas: [], account_logins: [], account_sharing: [], agent_cli_statuses: [],
  home_dir: MACOS_MACHINE.homeDir, host: MACOS_MACHINE.host, keep_awake_held: false, shell_terminals: [], daemon_update: null, remote_access: null,
};
const create = { type: "create_scheduled_task", workspace_id: owner.id, project_id: project.id, prompt: task.prompt, schedule: task.schedule } as const;
const upsert: Event = { type: "scheduled_task_upserted", task: edited };
const deletion: Event = { type: "scheduled_task_deleted", task: task.id };
const list = (tasks: ScheduledTask[], zone: string | null = null): Extract<Event, { type: "scheduled_tasks_listed" }> => ({ type: "scheduled_tasks_listed", id: null, tasks, time_zone: zone });
const saved: Event = { type: "scheduled_task_saved", id: null, task };

function receive(event: Event) {
  client.onEvents!([event]);
  client.onEvent!(event);
}

function connected() {
  const answers: ((reply: Event) => void)[] = [];
  client.request.mockReset().mockImplementation(() => new Promise<Event>((resolve) => answers.push(resolve)));
  const daemon = createDaemon({ origin: "http://localhost:1234", key: "k" });
  client.connection!("open");
  receive(snapshot);
  // The socket delivers a reply to subscribers before the request's promise handlers run.
  function answer(index: number, reply: Extract<Event, { type: "scheduled_task_saved" | "scheduled_tasks_listed" | "scheduled_task_runs_listed" }>) {
    const event = { ...reply, id: String(index + 1) };
    answers[index](event);
    receive(event);
  }
  return { daemon, answer, tasks: () => daemon.store.getState().scheduledTasks };
}

async function listed(initial: ScheduledTask[]) {
  const connection = connected();
  const listing = connection.daemon.request({ type: "list_scheduled_tasks" });
  connection.answer(0, list(initial));
  await listing;
  return connection;
}

function Sync() {
  useScheduledTasksSync(true);
  return null;
}

it.each([
  { when: "first listing", event: upsert, expected: [edited] },
  { when: "first listing", event: deletion, expected: [] },
  { when: "reconnect", event: upsert, expected: [edited] },
  { when: "reconnect", event: deletion, expected: [] },
])("discards a stale list crossed by $event.type on $when and lists again", async ({ when, event, expected }) => {
  const reconnect = when === "reconnect";
  const { daemon, answer, tasks } = connected();
  mountHost(createElement(Sync), { daemon });
  if (reconnect) {
    await act(async () => answer(0, list([task], "Asia/Tokyo")));
    await act(async () => client.connection!("reconnecting"));
    await act(async () => client.connection!("open"));
    await act(async () => receive(snapshot));
  }
  const index = reconnect ? 1 : 0;
  expect(client.request).toHaveBeenCalledTimes(index + 1);
  await act(async () => {
    receive(event);
    receive(event);
  });
  const current = reconnect ? new Map(expected.map((entry) => [entry.id, entry])) : undefined;
  expect(tasks()).toEqual(current);
  const zones: (string | null | undefined)[] = [];
  const unsubscribe = daemon.store.subscribe((state) => zones.push(state.scheduledTasksZone));
  await act(async () => answer(index, list([task], "Europe/Berlin")));
  unsubscribe();
  expect(zones).not.toContain("Europe/Berlin");
  expect(tasks()).toEqual(current);
  expect(daemon.store.getState().scheduledTasksZone).toBe(reconnect ? "Asia/Tokyo" : undefined);
  expect(client.request).toHaveBeenCalledTimes(index + 2);
  expect(client.request).toHaveBeenLastCalledWith({ type: "list_scheduled_tasks" });
  const other = { ...task, id: "other" };
  await act(async () => answer(index + 1, list([...expected, other], "UTC")));
  expect(tasks()).toEqual(new Map([...expected, other].map((entry) => [entry.id, entry])));
  expect(daemon.store.getState().scheduledTasksZone).toBe("UTC");
  expect(client.request).toHaveBeenCalledTimes(index + 2);
});

it.each(["older first", "newer first"])("only applies the last list requested on the same snapshot, %s", async (order) => {
  const { daemon, answer, tasks } = connected();
  const first = daemon.request({ type: "list_scheduled_tasks" });
  const second = daemon.request({ type: "list_scheduled_tasks" });
  if (order === "older first") {
    answer(0, list([task]));
    await first;
    expect(tasks()).toBeUndefined();
  }
  answer(1, list([edited]));
  await second;
  if (order === "newer first") {
    answer(0, list([task]));
    await first;
  }
  expect(tasks()?.get(task.id)).toEqual(edited);
});

it.each(["reply first", "broadcast first"] as const)("keeps a created task's latest broadcast even with equal timestamps, %s", async (order) => {
  const { daemon, answer, tasks } = await listed([]);
  receive({ type: "scheduled_task_deleted", task: "earlier" });
  const creation = daemon.request(create);
  if (order === "broadcast first") receive(upsert);
  answer(1, saved);
  await creation;
  if (order === "reply first") {
    expect(tasks()?.get(task.id)).toEqual(task);
    receive(upsert);
  }
  expect(tasks()?.get(task.id)).toEqual(edited);
});

it.each([
  ["a task", deletion],
  ["its project", { type: "project_deleted", project: project.id }],
  ["its workspace", { type: "workspace_deleted", workspace: owner.id }],
] as const)("does not restore a task from a late save after deleting %s", async (_label, event) => {
  const { daemon, answer, tasks } = await listed([task]);
  const update = daemon.request({ type: "update_scheduled_task", task: task.id, prompt: edited.prompt });
  receive(event);
  answer(1, { type: "scheduled_task_saved", id: null, task: edited });
  await update;
  expect(tasks()).toEqual(new Map());
});

it.each([deletion, snapshot])("does not seed a creation crossed by $type before the task was ever held", async (event) => {
  const { daemon, answer, tasks } = await listed([]);
  const creation = daemon.request(create);
  receive(event);
  answer(1, saved);
  await creation;
  expect(tasks()).toEqual(new Map());
});

it("drops a list requested before a newer snapshot even if its replacement has yet to be requested", async () => {
  const { daemon, answer, tasks } = connected();
  const listing = daemon.request({ type: "list_scheduled_tasks" });
  receive(snapshot);
  answer(0, list([task]));
  await listing;
  expect(tasks()).toBeUndefined();
});

const history = (taskId: string, runs: ScheduledTaskRun[]): Extract<Event, { type: "scheduled_task_runs_listed" }> => ({
  type: "scheduled_task_runs_listed", id: null, task: taskId, runs,
});

function History({ taskId }: { taskId: string }) {
  const { runs } = useScheduledTaskRuns(taskId);
  return runs?.map((run) => run.id).join(",") ?? null;
}

it.each(["first listing", "snapshot refresh", "reconnect"])("keeps a run announced during the history's %s and fetches the complete list", async (when) => {
  const { daemon, answer } = await listed([task]);
  const page = mountHost(createElement(History, { taskId: task.id }), { daemon });
  const previous = runOf("previous", task.id);
  const latest = runOf("latest", task.id);
  const first = when === "first listing";
  if (!first) {
    await act(async () => answer(1, history(task.id, [previous])));
    expect(page.textContent).toBe("previous");
    if (when === "reconnect") {
      await act(async () => client.connection!("reconnecting"));
      await act(async () => client.connection!("open"));
    }
    await act(async () => receive(snapshot));
  }
  const index = first ? 1 : 2;
  expect(client.request).toHaveBeenCalledTimes(index + 1);
  expect(client.request).toHaveBeenLastCalledWith({ type: "list_scheduled_task_runs", task: task.id });
  await act(async () => {
    receive({ type: "scheduled_task_run_added", run: latest });
    receive({ type: "scheduled_task_run_added", run: latest });
  });
  const held = first ? "" : "latest,previous";
  expect(page.textContent).toBe(held);
  await act(async () => answer(index, history(task.id, [previous])));
  expect(page.textContent).toBe(held);
  expect(client.request).toHaveBeenCalledTimes(index + 2);
  expect(client.request).toHaveBeenLastCalledWith({ type: "list_scheduled_task_runs", task: task.id });
  await act(async () => answer(index + 1, history(task.id, [latest, runOf("missed", task.id), previous])));
  expect(page.textContent).toBe("latest,missed,previous");
  expect(client.request).toHaveBeenCalledTimes(index + 2);
});

it.each(["while away", "after returning"])("isolates a task's history from another task and its own stale reply arriving %s", async (when) => {
  const other = { ...task, id: "other" };
  const { daemon, answer } = await listed([task, other]);
  const page = mountHost(createElement(History, { taskId: task.id }), { daemon });
  page.render(createElement(History, { taskId: other.id }));
  const latest = runOf("latest", task.id);
  await act(async () => receive({ type: "scheduled_task_run_added", run: latest }));
  if (when === "while away") await act(async () => answer(1, history(task.id, [])));
  await act(async () => answer(2, history(other.id, [runOf("other-run", other.id)])));
  expect(page.textContent).toBe("other-run");
  expect(client.request).toHaveBeenCalledTimes(3);
  page.render(createElement(History, { taskId: task.id }));
  expect(client.request).toHaveBeenLastCalledWith({ type: "list_scheduled_task_runs", task: task.id });
  await act(async () => answer(3, history(task.id, [latest])));
  if (when === "after returning") await act(async () => answer(1, history(task.id, [])));
  expect(client.request).toHaveBeenCalledTimes(4);
  expect(page.textContent).toBe("latest");
  expect(daemon.store.getState().scheduledTaskRuns.get(other.id)?.map((run) => run.id)).toEqual(["other-run"]);
});
