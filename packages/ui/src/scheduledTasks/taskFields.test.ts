import { expect, it } from "vitest";

import { accountOf } from "../fixtures/builders";
import type { ScheduledTask, ScheduledTaskLaunch } from "../protocol";
import { CATCH_UP_HOURS, fieldsOf, isAutomaticLaunch, launchOf, launchPresetOf, NO_OWNER, NO_PROJECT, promptOptional, sameLaunch, scheduleOf, scheduleProblems, scriptOf, scriptProblems, type TaskFields, UNKNOWN_SCRIPT } from "./taskFields";

function taskOf(extra: Partial<ScheduledTask> = {}): ScheduledTask {
  return {
    id: "t-1",
    workspace_id: "c-1",
    project_id: null,
    launch: { compatibility: {} },
    prompt: "Do the thing",
    schedule: { kind: "daily", time: { hour: 7, minute: 5 } },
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
    ...extra,
  };
}

// A Thursday, 10:20 UTC.
const NOW = Date.UTC(2026, 10, 19, 10, 20);

it("starts a new task as a daily one at 9:00 in the workspace it opened on, with a one-off at the next full hour", () => {
  expect(fieldsOf(undefined, "c-1", NOW, "UTC")).toEqual({
    workspaceId: "c-1",
    projectId: NO_PROJECT,
    name: "",
    boundTo: NO_OWNER,
    prompt: "",
    kind: "daily",
    runAt: "2026-11-19T11:00",
    minute: 0,
    month: 11,
    day: 19,
    time: "09:00",
    days: ["monday"],
    enabled: true,
    autoArchive: false,
    catchUpHours: 0,
    scriptKind: "none",
    scriptText: "",
    scriptPath: "",
    scriptArgs: "",
    scriptCondition: "always",
    scriptTimeout: 10,
    scriptTimeoutUnit: "minutes",
  });
  expect(fieldsOf(undefined, undefined, NOW, "UTC").workspaceId).toBe("");
  // Exactly on the hour, the next full hour is the one after it, not now.
  expect(fieldsOf(undefined, "c-1", Date.UTC(2026, 10, 19, 10, 0), "UTC").runAt).toBe("2026-11-19T11:00");
  // The zone decides what the wall clock reads.
  expect(fieldsOf(undefined, "c-1", NOW, "Asia/Tokyo").runAt).toBe("2026-11-19T20:00");
});

it.each<[string, Partial<ScheduledTask>, Partial<TaskFields>]>([
  ["an hourly schedule", { schedule: { kind: "hourly", minute: 45 } }, { kind: "hourly", minute: 45 }],
  ["a weekdays schedule", { schedule: { kind: "weekdays", time: { hour: 18, minute: 30 } } }, { kind: "weekdays", time: "18:30" }],
  ["a weekly schedule, its days in week order", { schedule: { kind: "weekly", time: { hour: 8, minute: 0 }, days: ["sunday", "wednesday", "monday"] } }, { kind: "weekly", time: "08:00", days: ["monday", "wednesday", "sunday"] }],
  ["a monthly schedule", { schedule: { kind: "monthly", day: 31, time: { hour: 6, minute: 45 } } }, { kind: "monthly", day: 31, time: "06:45" }],
  ["a yearly schedule", { schedule: { kind: "yearly", month: 2, day: 29, time: { hour: 6, minute: 45 } } }, { kind: "yearly", month: 2, day: 29, time: "06:45" }],
  ["a task that makes up its missed runs for a week", { catch_up_hours: 168 }, { catchUpHours: 168 }],
  ["a task whose daemon sends no catch-up window, as off", { catch_up_hours: undefined as never }, { catchUpHours: 0 }],
  ["a manual-only schedule", { schedule: { kind: "manual" } }, { kind: "manual" }],
  ["a one-off, read in the zone", { schedule: { kind: "once", run_at: Date.UTC(2026, 11, 24, 12, 0) } }, { kind: "once", runAt: "2026-12-24T21:00" }],
  ["a task that is off", { enabled: false }, { enabled: false }],
  ["a named project task reporting to a hub session", { project_id: "p-1", launch: { title: "Nightly", bound_to: "s-hub", compatibility: {} } }, { workspaceId: "c-1", projectId: "p-1", name: "Nightly", boundTo: "s-hub" }],
  ["a workspace task, which has no one to report to", { launch: { bound_to: "s-hub", compatibility: {} } }, { workspaceId: "c-1", projectId: NO_PROJECT, boundTo: NO_OWNER }],
])("holds %s as the form edits it", (_, extra, expected) => {
  const fields = fieldsOf(taskOf(extra), "c-other", NOW, "Asia/Tokyo");
  expect(fields).toMatchObject({ prompt: "Do the thing", ...expected });
});

it("keeps the other kinds' fields at their defaults while a saved task has another kind", () => {
  const fields = fieldsOf(taskOf({ schedule: { kind: "hourly", minute: 45 } }), "c-1", NOW, "UTC");
  expect(fields).toMatchObject({ time: "09:00", days: ["monday"], runAt: "2026-11-19T11:00" });
  expect(fieldsOf(taskOf(), "c-1", NOW, "UTC")).toMatchObject({ time: "07:05", minute: 0, day: 19 });
  // A new monthly schedule starts on today's day in the daemon's zone.
  expect(fieldsOf(undefined, "c-1", Date.UTC(2026, 10, 19, 23, 0), "Asia/Tokyo").day).toBe(20);
});

it("starts a new yearly schedule on today's month and day in the daemon's zone, and a saved monthly one's day is kept for it", () => {
  expect(fieldsOf(undefined, "c-1", Date.UTC(2026, 10, 19, 23, 0), "UTC")).toMatchObject({ month: 11, day: 19 });
  // 2026-12-31 20:00 UTC is already 1 January in Tokyo.
  expect(fieldsOf(undefined, "c-1", Date.UTC(2026, 11, 31, 20, 0), "Asia/Tokyo")).toMatchObject({ month: 1, day: 1 });
  expect(fieldsOf(taskOf({ schedule: { kind: "yearly", month: 3, day: 15, time: { hour: 9, minute: 0 } } }), "c-1", NOW, "UTC")).toMatchObject({ month: 3, day: 15 });
  expect(fieldsOf(taskOf(), "c-1", NOW, "UTC")).toMatchObject({ month: 11, day: 19 });
});

it("lists the catch-up windows the daemon takes, off first", () => {
  expect([...CATCH_UP_HOURS]).toEqual([0, 1, 6, 12, 24, 72, 168]);
});

function fieldsWith(patch: Partial<TaskFields>): TaskFields {
  return { ...fieldsOf(undefined, "c-1", NOW, "UTC"), ...patch };
}

it("finds a one-off's time missing when it is not a date and time, and past only while it is being changed", () => {
  const past = fieldsWith({ kind: "once", runAt: "2026-11-19T10:20" });
  const future = fieldsWith({ kind: "once", runAt: "2026-11-19T10:21" });
  expect(scheduleProblems(fieldsWith({ kind: "once", runAt: "" }), NOW, true, "UTC")).toEqual({ runAt: "missing" });
  expect(scheduleProblems(past, NOW, true, "UTC")).toEqual({ runAt: "past" });
  expect(scheduleProblems(future, NOW, true, "UTC")).toEqual({});
  // A saved one-off whose time has passed stays as it is.
  expect(scheduleProblems(past, NOW, false, "UTC")).toEqual({});
  // Read in the daemon's zone: 19:21 in Tokyo is still ahead of 10:20 UTC, 19:19 is behind it.
  expect(scheduleProblems(fieldsWith({ kind: "once", runAt: "2026-11-19T19:21" }), NOW, true, "Asia/Tokyo")).toEqual({});
  expect(scheduleProblems(fieldsWith({ kind: "once", runAt: "2026-11-19T19:19" }), NOW, true, "Asia/Tokyo")).toEqual({ runAt: "past" });
});

it("finds a time of day missing for daily, weekdays, monthly and weekly schedules, and no day for a weekly one", () => {
  for (const kind of ["daily", "weekdays", "monthly", "yearly"] as const) {
    expect(scheduleProblems(fieldsWith({ kind, time: "" }), NOW, true)).toEqual({ time: "missing" });
    expect(scheduleProblems(fieldsWith({ kind, time: "06:30" }), NOW, true)).toEqual({});
  }
  expect(scheduleProblems(fieldsWith({ kind: "weekly", time: "", days: [] }), NOW, true)).toEqual({ time: "missing", days: "missing" });
  expect(scheduleProblems(fieldsWith({ kind: "weekly", time: "06:30", days: [] }), NOW, true)).toEqual({ days: "missing" });
  expect(scheduleProblems(fieldsWith({ kind: "weekly", time: "06:30", days: ["friday"] }), NOW, true)).toEqual({});
  expect(scheduleProblems(fieldsWith({ kind: "hourly", time: "" }), NOW, true)).toEqual({});
  expect(scheduleProblems(fieldsWith({ kind: "manual", time: "" }), NOW, true)).toEqual({});
});

it("builds the schedule the fields describe, and none while a field it needs holds no value", () => {
  expect(scheduleOf(fieldsWith({ kind: "once", runAt: "2026-11-20T08:00" }), "UTC")).toEqual({ kind: "once", run_at: Date.UTC(2026, 10, 20, 8, 0) });
  expect(scheduleOf(fieldsWith({ kind: "once", runAt: "2026-11-20T08:00" }), "Asia/Tokyo")).toEqual({ kind: "once", run_at: Date.UTC(2026, 10, 19, 23, 0) });
  expect(scheduleOf(fieldsWith({ kind: "once", runAt: "" }))).toBeUndefined();
  expect(scheduleOf(fieldsWith({ kind: "hourly", minute: 15 }))).toEqual({ kind: "hourly", minute: 15 });
  expect(scheduleOf(fieldsWith({ kind: "daily", time: "09:30" }))).toEqual({ kind: "daily", time: { hour: 9, minute: 30 } });
  expect(scheduleOf(fieldsWith({ kind: "weekdays", time: "18:00" }))).toEqual({ kind: "weekdays", time: { hour: 18, minute: 0 } });
  expect(scheduleOf(fieldsWith({ kind: "monthly", day: 31, time: "09:00" }))).toEqual({ kind: "monthly", day: 31, time: { hour: 9, minute: 0 } });
  expect(scheduleOf(fieldsWith({ kind: "monthly", day: 5, time: "" }))).toBeUndefined();
  expect(scheduleOf(fieldsWith({ kind: "yearly", month: 3, day: 15, time: "09:30" }))).toEqual({ kind: "yearly", month: 3, day: 15, time: { hour: 9, minute: 30 } });
  expect(scheduleOf(fieldsWith({ kind: "yearly", month: 2, day: 29, time: "09:00" }))).toEqual({ kind: "yearly", month: 2, day: 29, time: { hour: 9, minute: 0 } });
  // A day past the month's longest length is never sent.
  expect(scheduleOf(fieldsWith({ kind: "yearly", month: 2, day: 31, time: "09:00" }))).toEqual({ kind: "yearly", month: 2, day: 29, time: { hour: 9, minute: 0 } });
  expect(scheduleOf(fieldsWith({ kind: "yearly", month: 4, day: 31, time: "09:00" }))).toEqual({ kind: "yearly", month: 4, day: 30, time: { hour: 9, minute: 0 } });
  expect(scheduleOf(fieldsWith({ kind: "yearly", month: 3, day: 15, time: "" }))).toBeUndefined();
  expect(scheduleOf(fieldsWith({ kind: "daily", time: "" }))).toBeUndefined();
  expect(scheduleOf(fieldsWith({ kind: "weekly", time: "07:00", days: ["monday", "friday"] }))).toEqual({ kind: "weekly", time: { hour: 7, minute: 0 }, days: ["monday", "friday"] });
  expect(scheduleOf(fieldsWith({ kind: "weekly", time: "07:00", days: [] }))).toBeUndefined();
  expect(scheduleOf(fieldsWith({ kind: "weekly", time: "", days: ["monday"] }))).toBeUndefined();
  expect(scheduleOf(fieldsWith({ kind: "manual" }))).toEqual({ kind: "manual" });
});

it("saves a trimmed name and leaves a blank one out, with the agent and account of the choice", () => {
  expect(launchOf(fieldsWith({ name: "  Nightly  " }), { agent: "claude", account: "a-1" }, undefined, false)).toEqual({ title: "Nightly", agent: "claude", account: "a-1", compatibility: {} });
  expect(launchOf(fieldsWith({ name: "   " }), { agent: "claude", account: null }, undefined, false)).toEqual({ agent: "claude", account: null, compatibility: {} });
  // A saved task's own launch may name neither, which stays unsaid.
  expect(launchOf(fieldsWith({}), {}, undefined, false)).toEqual({ compatibility: {} });
});

it("saves the model, effort and switches the user set, and drops a switch set back to the parent's", () => {
  expect(launchOf(fieldsWith({}), { agent: "claude", account: null }, { model: "opus", effort: "high", compatibility: { skip_permissions: true, other: null } }, false)).toEqual({
    agent: "claude",
    account: null,
    model: "opus",
    effort: "high",
    compatibility: { skip_permissions: true },
  });
  // Choosing the agent's own default is a value of its own, not an absent one.
  expect(launchOf(fieldsWith({}), { agent: "claude", account: null }, { model: null, effort: null }, false)).toMatchObject({ model: null, effort: null });
});

it("reports to a hub session only for a project task that chose one", () => {
  const reporting = fieldsWith({ boundTo: "s-hub" });
  const choice = { agent: "claude", account: null } as const;
  expect(launchOf(reporting, choice, undefined, true).bound_to).toBe("s-hub");
  expect(launchOf(reporting, choice, undefined, false)).not.toHaveProperty("bound_to");
  expect(launchOf(fieldsWith({ boundTo: NO_OWNER }), choice, undefined, true)).not.toHaveProperty("bound_to");
});

it("compares launches by what they save: a blank title is none and a field left out is one that is undefined", () => {
  expect(sameLaunch({ compatibility: {} }, { title: "  ", compatibility: {} })).toBe(true);
  expect(sameLaunch({ title: "A", compatibility: {} }, { title: " A ", compatibility: {} })).toBe(true);
  expect(sameLaunch({ title: "A", compatibility: {} }, { title: "B", compatibility: {} })).toBe(false);
  expect(sameLaunch({ compatibility: {}, model: undefined }, { compatibility: {} })).toBe(true);
  expect(sameLaunch({ agent: "claude", compatibility: {} }, { compatibility: {} })).toBe(false);
  expect(sameLaunch({ account: null, compatibility: {} }, { compatibility: {} })).toBe(false);
  expect(sameLaunch({ compatibility: { a: true } }, { compatibility: { a: false } })).toBe(false);
  expect(sameLaunch({ bound_to: "s-1", compatibility: {} }, { compatibility: {} })).toBe(false);
});

it("starts the pickers from the agent and account a saved launch names, with what it holds of the rest", () => {
  expect(launchPresetOf(undefined, [], "claude")).toBeUndefined();
  // One that names neither leaves the agent to each run.
  expect(launchPresetOf(taskOf().launch, [], "claude")).toBeUndefined();
  // One that names an agent alone picks no account, not even the default one, which another names outright.
  expect(launchPresetOf({ agent: "claude", compatibility: {} }, [], "codex")?.choice).toStrictEqual({ agent: "claude", account: undefined });
  expect(launchPresetOf({ agent: "claude", account: null, compatibility: {} }, [], "codex")).toEqual({ choice: { agent: "claude", account: null }, compatibility: {} });
  expect(launchPresetOf({ agent: "codex", account: "a-2", model: "gpt", effort: null, compatibility: { x: true } }, [], "claude")).toEqual({
    choice: { agent: "codex", account: "a-2" },
    model: "gpt",
    effort: null,
    compatibility: { x: true },
  });
});

it("starts the pickers of a launch that names an account alone on that account's agent", () => {
  const accounts = [accountOf("a-2", "codex", "Work", "/a-2")];
  expect(launchPresetOf({ account: "a-2", compatibility: {} }, accounts, "claude")?.choice).toEqual({ agent: "codex", account: "a-2" });
  // The default account is that of the agent its target resolves to.
  expect(launchPresetOf({ account: null, compatibility: {} }, accounts, "claude")?.choice).toEqual({ agent: "claude", account: null });
});

it("is Automatic only for a launch that names neither an agent nor an account, whatever else it holds", () => {
  expect(isAutomaticLaunch({ title: "A", model: "m", compatibility: {} } as ScheduledTaskLaunch)).toBe(true);
  expect(isAutomaticLaunch({ agent: "claude" })).toBe(false);
  expect(isAutomaticLaunch({ account: null })).toBe(false);
  expect(isAutomaticLaunch({ account: "a-2" })).toBe(false);
});

it("holds a saved task's inline script, its condition and its timeout as the form edits them", () => {
  const fields = fieldsOf(taskOf({ script: { source: { kind: "inline", text: "git fetch\n" }, condition: "exit_code_nonzero", timeout_seconds: 7200 } }), "c-1", NOW, "UTC");
  expect(fields).toMatchObject({ scriptKind: "inline", scriptText: "git fetch\n", scriptPath: "", scriptArgs: "", scriptCondition: "exit_code_nonzero", scriptTimeout: 2, scriptTimeoutUnit: "hours" });
});

it("holds a saved task's file script with its arguments one to a line", () => {
  const fields = fieldsOf(taskOf({ script: { source: { kind: "file", path: "/bin/check", args: ["-v", "/var/data"] }, condition: "never", timeout_seconds: 45 } }), "c-1", NOW, "UTC");
  expect(fields).toMatchObject({ scriptKind: "file", scriptText: "", scriptPath: "/bin/check", scriptArgs: "-v\n/var/data", scriptCondition: "never", scriptTimeout: 45, scriptTimeoutUnit: "seconds" });
});

it("keeps a condition this client does not know as it is, so the script reads back as the saved one until one is picked", () => {
  const script = { source: { kind: "inline" as const, text: "ls" }, condition: "from_a_newer_daemon", timeout_seconds: 600 };
  const fields = fieldsOf(taskOf({ script }), "c-1", NOW, "UTC");
  expect(fields.scriptCondition).toBe("from_a_newer_daemon");
  expect(scriptOf(fields)).toEqual(script);
});

it("holds a script whose source is of a kind this client does not know as one that stands for the saved script", () => {
  const script = { source: { kind: "from_a_newer_daemon" } as never, condition: "always" as const, timeout_seconds: 600 };
  const fields = fieldsOf(taskOf({ script }), "c-1", NOW, "UTC");
  expect(fields.scriptKind).toBe("unknown");
  expect(scriptOf(fields)).toBe(UNKNOWN_SCRIPT);
  expect(scriptProblems(fields)).toEqual({});
  expect(promptOptional({ ...fields, scriptCondition: "never" })).toBe(true);
});

function scripted(patch: Partial<TaskFields>): TaskFields {
  return fieldsWith({ scriptKind: "inline", scriptText: "ls", ...patch });
}

it("builds the script the fields describe: none, an inline script as written, a file's path trimmed with its arguments", () => {
  expect(scriptOf(fieldsWith({ scriptText: "ls" }))).toBeNull();
  expect(scriptOf(scripted({ scriptText: "  ls -la\n", scriptCondition: "stdout_not_empty" }))).toEqual({ source: { kind: "inline", text: "  ls -la\n" }, condition: "stdout_not_empty", timeout_seconds: 600 });
  expect(scriptOf(scripted({ scriptKind: "file", scriptPath: " /bin/check ", scriptArgs: "-v\n\n--all\r\n", scriptTimeout: 2, scriptTimeoutUnit: "hours" })))
    .toEqual({ source: { kind: "file", path: "/bin/check", args: ["-v", "--all"] }, condition: "always", timeout_seconds: 7200 });
});

it("keeps a saved file script's arguments, which the field cannot hold, while the Arguments field shows them unchanged", () => {
  const script = { source: { kind: "file" as const, path: "/usr/bin/true", args: ["first\nsecond", "", " ", "--flag"] }, condition: "always" as const, timeout_seconds: 600 };
  const fields = fieldsOf(taskOf({ script }), "c-1", NOW, "UTC");
  expect(scriptOf(fields, undefined, script)).toEqual(script);
  expect(scriptOf({ ...fields, scriptTimeout: 11, scriptTimeoutUnit: "minutes" }, undefined, script)).toEqual({ ...script, timeout_seconds: 660 });
  expect(scriptOf({ ...fields, scriptPath: "/usr/bin/false" }, undefined, script)).toMatchObject({ source: { args: script.source.args } });
  // Once the field itself is edited it is read by its own rules: one argument per line, blank lines skipped.
  expect(scriptOf({ ...fields, scriptArgs: `${fields.scriptArgs}\n--more` }, undefined, script)).toMatchObject({ source: { args: ["first", "second", "--flag", "--more"] } });
  // Edited and set back to what was shown, it stands for the saved arguments again.
  expect(scriptOf({ ...fields, scriptArgs: `${fields.scriptArgs}\n--more`.slice(0, fields.scriptArgs.length) }, undefined, script)).toEqual(script);
  // With no saved script to keep, the field is read the same way.
  expect(scriptOf(fields)).toMatchObject({ source: { args: ["first", "second", "--flag"] } });
});

it("finds the script's text or path missing while it is blank, and checks only the form picked", () => {
  expect(scriptProblems(scripted({ scriptText: " \n\t" }))).toEqual({ text: "missing" });
  expect(scriptOf(scripted({ scriptText: " " }))).toBeUndefined();
  expect(scriptProblems(scripted({ scriptKind: "file", scriptPath: "  ", scriptText: "ls" }))).toEqual({ path: "missing" });
  expect(scriptProblems(scripted({ scriptKind: "file", scriptPath: "/bin/check", scriptText: "" }))).toEqual({});
  expect(scriptProblems(fieldsWith({ scriptKind: "none", scriptText: "" }))).toEqual({});
});

it("makes the prompt optional only for a script whose condition is Never", () => {
  expect(promptOptional(scripted({ scriptCondition: "never" }))).toBe(true);
  expect(promptOptional(scripted({ scriptKind: "file", scriptCondition: "never" }))).toBe(true);
  expect(promptOptional(scripted({ scriptCondition: "always" }))).toBe(false);
  expect(promptOptional(fieldsWith({ scriptKind: "none", scriptCondition: "never" }))).toBe(false);
});

it("shows a file script's path as the host's paths are, the home directory as ~, and saves it expanded", () => {
  const script = { source: { kind: "file" as const, path: "/Users/dev/bin/check", args: [] }, condition: "always" as const, timeout_seconds: 600 };
  const paths = { home: "/Users/dev/", style: "unix" as const };
  const fields = fieldsOf(taskOf({ script }), "c-1", NOW, "UTC", paths);
  expect(fields.scriptPath).toBe("~/bin/check");
  // The task as the form reads it equals the saved one, so a task opened and left alone is not a change.
  expect(scriptOf(fields, paths)).toEqual(script);
  expect(scriptOf({ ...fields, scriptPath: " ~/other " }, paths)).toMatchObject({ source: { path: "/Users/dev/other" } });
  // With no home known, or on a path that is not home-relative, it stays as typed.
  expect(scriptOf({ ...fields, scriptPath: "~/x" }, { home: null, style: "unix" })).toMatchObject({ source: { path: "~/x" } });
  expect(scriptOf({ ...fields, scriptPath: "/opt/x" }, paths)).toMatchObject({ source: { path: "/opt/x" } });
  expect(fieldsOf(taskOf({ script }), "c-1", NOW, "UTC").scriptPath).toBe("/Users/dev/bin/check");
});

it("shows a stored path that starts with a literal ~ as it is, so that it is not a change on open", () => {
  const script = { source: { kind: "file" as const, path: "~/bin/x", args: [] }, condition: "always" as const, timeout_seconds: 600 };
  const paths = { home: "/Users/dev", style: "unix" as const };
  const fields = fieldsOf(taskOf({ script }), "c-1", NOW, "UTC", paths);
  expect(fields.scriptPath).toBe("~/bin/x");
  // A stored path inside the home directory is still shown with the ~, which expands back to it.
  expect(fieldsOf(taskOf({ script: { ...script, source: { ...script.source, path: "/Users/dev/bin/x" } } }), "c-1", NOW, "UTC", paths).scriptPath).toBe("~/bin/x");
});
