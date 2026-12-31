// @vitest-environment jsdom
// The system notification of a scheduled task's run: raised for the outcomes whose switch is on (a failure alone by
// default), naming the task and the outcome, and choosing it opens the page on that task.
import { format } from "../i18n/catalog";
import { act } from "react";
import { beforeEach, expect, it, vi } from "vitest";

import { workspaceOf, sessionOf } from "../fixtures/builders";
import { setLanguage } from "../i18n/language";
import type { PlatformAdapter } from "../platform";
import type { ScheduledTask, ScheduledTaskRun, Session, Settings } from "../protocol";
import { DEFAULT_SETTINGS } from "../store";
import { BROWSER_HOST } from "../test/hosts";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { withoutIsolates } from "../test/dom";
import { useScheduledRunNotifications } from "./useScheduledRunNotifications";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const main = workspaceOf("c-main", "Main");
const REPORT: ScheduledTask = {
  id: "t-report",
  workspace_id: main.id,
  project_id: null,
  launch: { title: "Morning report", compatibility: {} },
  prompt: "Summarise yesterday's commits",
  schedule: { kind: "manual" },
  enabled: true,
  created_at: 1,
  updated_at: 1,
  next_run_at: null,
  last_run_at: null,
  auto_archive: false,
  catch_up_hours: 0,
  script: null,
  script_running: false,
  run_sessions: [],
};

function runOf(outcome: ScheduledTaskRun["outcome"]): ScheduledTaskRun {
  return { id: "r-1", task_id: REPORT.id, ran_at: 1, due_at: 1, trigger: "scheduled", outcome };
}

beforeEach(() => setLanguage("en"));

const SCRIPT_OUTCOME: Extract<ScheduledTaskRun["outcome"], { kind: "condition_not_met" }>["script"] = { end: { kind: "exited", code: 1 }, stdout_tail: "", stderr_tail: "", stdout_cut: false, stderr_cut: false, condition_held: false };

const STARTED = { kind: "started", session: "s-1", started_independent: false } as const;
const FAILED = { kind: "failed", code: "some_future_failure", params: {}, message: "spawn failed" } as const;
const NOT_MET = { kind: "condition_not_met", script: SCRIPT_OUTCOME } as const;

function Probe({ onOpen }: { onOpen: (taskId: string) => void }): null {
  useScheduledRunNotifications(onOpen);
  return null;
}

async function mount({ permitted = true, tasks = [REPORT], notifyFails = false, settings = {}, sessions = [] }: { permitted?: boolean; tasks?: ScheduledTask[]; notifyFails?: boolean; settings?: Partial<Settings>; sessions?: Session[] } = {}) {
  let record!: (run: ScheduledTaskRun) => void;
  let choose!: (target: string) => void;
  const notify = vi.fn((_: { title: string; body: string; target?: string }) => (notifyFails ? Promise.reject(new Error("no notifications")) : Promise.resolve()));
  const platform: PlatformAdapter = {
    kind: "browser",
    host: BROWSER_HOST,
    notifications: {
      ensurePermission: () => Promise.resolve(permitted),
      notify,
      onChosen: (listener) => {
        choose = listener;
        return () => {};
      },
    },
  };
  const daemon = testDaemon({
    state: { workspaces: new Map([[main.id, main]]), scheduledTasks: new Map(tasks.map((task) => [task.id, task])), sessions: new Map(sessions.map((session) => [session.id, session])), settings: { ...DEFAULT_SETTINGS, ...settings } },
    onScheduledTaskRun: (listener) => {
      record = listener;
      return () => {};
    },
  });
  const onOpen = vi.fn<(taskId: string) => void>();
  await act(async () => void mountHost(<Probe onOpen={onOpen} />, { daemon, platform }));
  return { notify, onOpen, record: (run: ScheduledTaskRun) => act(async () => record(run)), choose: (target: string) => act(async () => choose(target)) };
}

it("notifies a failed run, naming the task and the failure, and by default nothing for a started run or one whose condition was not met", async () => {
  const { notify, record } = await mount();
  await record(runOf({ kind: "started", session: "s-1", started_independent: false }));
  await record(runOf({ kind: "condition_not_met", script: SCRIPT_OUTCOME }));
  expect(notify).not.toHaveBeenCalled();
  await record(runOf({ kind: "failed", code: "some_future_failure", params: {}, message: "spawn failed" }));
  expect(notify).toHaveBeenCalledTimes(1);
  const [shown] = notify.mock.calls[0]!;
  expect(shown.title).toBe(format("en", "scheduledTasks.notification.failedTitle"));
  expect(withoutIsolates(shown.body)).toMatch(/^Morning report: /);
  expect(shown.target).toBe("scheduled-task:t-report");
});

it("opens the page on the task when its notification is chosen, and ignores another target", async () => {
  const { onOpen, choose } = await mount();
  await choose("something-else");
  expect(onOpen).not.toHaveBeenCalled();
  await choose("scheduled-task:t-report");
  expect(onOpen).toHaveBeenCalledWith("t-report");
});

it("raises nothing where the permission is not granted, and nothing breaks where the platform's notification fails", async () => {
  const failure = runOf({ kind: "failed", code: "some_future_failure", params: {}, message: "spawn failed" });
  const denied = await mount({ permitted: false });
  await denied.record(failure);
  expect(denied.notify).not.toHaveBeenCalled();

  const failing = await mount({ notifyFails: true });
  await failing.record(failure);
  expect(failing.notify).toHaveBeenCalledTimes(1);
});

it("words the failure alone for a task this window does not hold, still opening the page on it when chosen", async () => {
  const { notify, record } = await mount({ tasks: [] });
  await record(runOf({ kind: "failed", code: "account_disabled", params: { agent: "Codex", account: "Work" }, message: "raw" }));
  const [shown] = notify.mock.calls[0]!;
  expect(withoutIsolates(shown.body)).toContain(format("en", "daemon.account_disabled", { account: "Work", agent: "Codex" }));
  expect(shown.body).not.toContain("Morning report");
  expect(shown.target).toBe("scheduled-task:t-report");
});

it("raises nothing on a platform that has no notifications", async () => {
  let record!: (run: ScheduledTaskRun) => void;
  const daemon = testDaemon({
    state: { workspaces: new Map([[main.id, main]]), scheduledTasks: new Map([[REPORT.id, REPORT]]) },
    onScheduledTaskRun: (listener) => {
      record = listener;
      return () => {};
    },
  });
  await act(async () => void mountHost(<Probe onOpen={vi.fn()} />, { daemon, platform: { kind: "browser", host: BROWSER_HOST } }));
  // No listener was taken, as there is nothing to raise one with.
  expect(record).toBeUndefined();
});

it("raises each outcome's notification only while its own switch is on, the others as they were", async () => {
  const allOutcomes = [FAILED, NOT_MET, STARTED].map(runOf);
  const titles = async (settings: Partial<Settings>) => {
    const { notify, record } = await mount({ settings });
    for (const run of allOutcomes) await record(run);
    return notify.mock.calls.map(([shown]) => shown.title);
  };
  const FAILED_TITLE = format("en", "scheduledTasks.notification.failedTitle");
  const NOT_MET_TITLE = format("en", "scheduledTasks.notification.conditionNotMetTitle");
  const STARTED_TITLE = format("en", "scheduledTasks.notification.startedTitle");
  expect(await titles({})).toEqual([FAILED_TITLE]);
  expect(await titles({ notify_scheduled_task_failed: false })).toEqual([]);
  expect(await titles({ notify_scheduled_task_condition_not_met: true })).toEqual([FAILED_TITLE, NOT_MET_TITLE]);
  expect(await titles({ notify_scheduled_task_started: true })).toEqual([FAILED_TITLE, STARTED_TITLE]);
  expect(await titles({ notify_scheduled_task_failed: false, notify_scheduled_task_condition_not_met: true, notify_scheduled_task_started: true })).toEqual([NOT_MET_TITLE, STARTED_TITLE]);
});

it("words the two further outcomes by the task's name alone, and opens the page on the task when chosen", async () => {
  const { notify, record, choose, onOpen } = await mount({ settings: { notify_scheduled_task_condition_not_met: true, notify_scheduled_task_started: true } });
  await record(runOf(NOT_MET));
  await record(runOf(STARTED));
  const [notMet, started] = notify.mock.calls.map(([shown]) => shown);
  // The title says what happened, so the body names the task alone (and the session a run started, where this window holds it).
  expect(withoutIsolates(notMet!.body)).toBe("Morning report");
  expect(withoutIsolates(started!.body)).toBe("Morning report");
  expect(notMet!.target).toBe("scheduled-task:t-report");
  expect(started!.target).toBe("scheduled-task:t-report");
  await choose(started!.target!);
  expect(onOpen).toHaveBeenCalledWith("t-report");
});

it("words the two further outcomes alone for a task this window does not hold", async () => {
  const { notify, record } = await mount({ tasks: [], settings: { notify_scheduled_task_condition_not_met: true, notify_scheduled_task_started: true } });
  await record(runOf(NOT_MET));
  await record(runOf(STARTED));
  // Nothing else to say of a task and a session this window does not hold.
  expect(notify.mock.calls.map(([shown]) => shown.body)).toEqual([format("en", "scheduledTasks.runs.conditionNotMet"), format("en", "scheduledTasks.notification.startedReason")]);
});

it("names the session a started run opened after the task, where this window holds the session", async () => {
  const { notify, record } = await mount({ settings: { notify_scheduled_task_started: true }, sessions: [sessionOf("s-1", main.id, undefined, "Summary of commits", "working")] });
  await record(runOf(STARTED));
  expect(withoutIsolates(notify.mock.calls[0]![0].body)).toBe("Morning report: Summary of commits");
});

it("follows a switch changed while the window is open, from the next run", async () => {
  let record!: (run: ScheduledTaskRun) => void;
  const daemon = testDaemon({
    state: { workspaces: new Map([[main.id, main]]), scheduledTasks: new Map([[REPORT.id, REPORT]]), settings: DEFAULT_SETTINGS },
    onScheduledTaskRun: (listener) => {
      record = listener;
      return () => {};
    },
  });
  const notify = vi.fn((_: { title: string; body: string; target?: string }) => Promise.resolve());
  const platform: PlatformAdapter = { kind: "browser", host: BROWSER_HOST, notifications: { ensurePermission: () => Promise.resolve(true), notify } };
  await act(async () => void mountHost(<Probe onOpen={vi.fn()} />, { daemon, platform }));
  await act(async () => record(runOf(STARTED)));
  expect(notify).not.toHaveBeenCalled();
  daemon.store.setState({ settings: { ...DEFAULT_SETTINGS, notify_scheduled_task_started: true } });
  await act(async () => record(runOf(STARTED)));
  expect(notify).toHaveBeenCalledTimes(1);
});

it("notifies a failed run for a daemon that sends no such setting", async () => {
  // The store holds what the daemon sent, here without the switch.
  const { notify, record } = await mount({ settings: { notify_scheduled_task_failed: undefined } as unknown as Partial<Settings> });
  await record(runOf({ kind: "failed", code: "some_future_failure", params: {}, message: "spawn failed" }));
  expect(notify).toHaveBeenCalledTimes(1);
});

it("says in a notification that no account can run a session, without listing them", async () => {
  const { notify, record } = await mount();
  await record(runOf({ kind: "failed", code: "no_usable_account", params: { accounts: JSON.stringify([{ agent: "Codex", account: "Work", cause: "disabled" }]) }, message: "raw" }));
  expect(withoutIsolates(notify.mock.calls[0]![0].body)).toBe("Morning report: No account can run a session.");
});
