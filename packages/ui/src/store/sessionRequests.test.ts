import { expect, it } from "vitest";

import type { Event } from "../protocol";
import { SCHEDULE_KINDS } from "../values/scheduleKind";
import { isExtensionRequest, isScheduledTaskRequest, sessionRequestOf, withRequest } from "./sessionRequests";

const event: Extract<Event, { type: "session_request" }> = {
  type: "session_request", request_id: "r", session: "requester", action: "handoff", kind: "project", workspace: "c", project: "p", agent: "receiving", target: "original", owner: null, reopened_owners: [], account: null, conversation: null, branches: ["feat/a"], model: "model", effort: "high", compatibility: { first: false, second: true }, requested_at: 2,
};
it("carries the handoff event's compatibility, including false, into the form request", () => {
  expect(sessionRequestOf(event)).toEqual({ requestId: "r", session: "requester", action: "handoff", kind: "project", workspace: "c", project: "p", agent: "receiving", target: "original", account: null, branches: ["feat/a"], model: "model", effort: "high", compatibility: { first: false, second: true }, requestedAt: 2 });
});
it.each(["handoff", "switch", "resume", "reopen"] as const)("does not offer a %s without its target", (action) => {
  expect(sessionRequestOf({ ...event, action, target: null })).toBeUndefined();
});
it("requires a record's conversation and rejects unknown actions", () => {
  expect(sessionRequestOf({ ...event, action: "resume_record", conversation: null })).toBeUndefined();
  expect(sessionRequestOf({ ...event, action: "future" as never })).toBeUndefined();
});
it("does not offer a request for a session kind this client does not know", () => {
  expect(sessionRequestOf({ ...event, kind: "from_a_newer_daemon" })).toBeUndefined();
  expect(sessionRequestOf({ ...event, kind: "hub" })).toMatchObject({ kind: "hub" });
});
it.each(["resume", "reopen", "resume_record", "switch", "start", "claim_branches"] as const)("retains the fields needed to approve %s", (action) => {
  const request = sessionRequestOf({ ...event, action, conversation: "conversation", owner: "owner", reopened_owners: ["ancestor"] });
  expect(request).toMatchObject({ action, requestId: "r", branches: ["feat/a"] });
  if (action === "resume" || action === "reopen") expect(request).toMatchObject({ target: "original", owner: "owner", reopenedOwners: ["ancestor"] });
  if (action === "resume_record") expect(request).toMatchObject({ conversation: "conversation", account: null });
  if (action === "switch") expect(request).toMatchObject({ target: "original", account: null });
});
// A claim is for branches nobody holds, so it names no target session, account or conversation.
it("offers a branch claim with the branches and no target", () => {
  expect(sessionRequestOf({ ...event, action: "claim_branches", target: null, conversation: null })).toEqual({
    requestId: "r", session: "requester", action: "claim_branches", kind: "project", workspace: "c", project: "p", agent: "receiving", branches: ["feat/a"], requestedAt: 2,
  });
});
it("orders requests by when they were made without modifying the original list", () => {
  const newer = sessionRequestOf(event)!; const older = { ...newer, requestId: "older", requestedAt: 1 };
  const initial = [newer]; expect(withRequest(initial, older)).toEqual([older, newer]); expect(initial).toEqual([newer]);
});

const taskEvent = (extra: Partial<typeof event>): typeof event => ({ ...event, action: "update_scheduled_task", target: null, branches: [], compatibility: {}, ...extra });
it("carries what a scheduled task request asks for, and the text the agent wrote", () => {
  const launch = { title: "Report", compatibility: {} };
  const schedule = { kind: "manual" } as const;
  expect(sessionRequestOf(taskEvent({ action: "create_scheduled_task", prompt: "Do it", scheduled_task: { launch, schedule, enabled: true } })))
    .toMatchObject({ action: "create_scheduled_task", launch, schedule, enabled: true, prompt: "Do it" });
  expect(sessionRequestOf(taskEvent({ scheduled_task: { task: "t", schedule } }))).toMatchObject({ action: "update_scheduled_task", task: "t", schedule });
  expect(sessionRequestOf(taskEvent({ action: "set_scheduled_task_enabled", scheduled_task: { task: "t", enabled: false } }))).toMatchObject({ task: "t", enabled: false });
  expect(sessionRequestOf(taskEvent({ action: "run_scheduled_task", scheduled_task: { task: "t" } }))).toMatchObject({ action: "run_scheduled_task", task: "t" });
  expect(sessionRequestOf({ ...event, action: "start", prompt: "Brief" })).toMatchObject({ prompt: "Brief" });
  expect(sessionRequestOf({ ...event, action: "start" })).not.toHaveProperty("prompt");
});
it.each([
  { name: "a delete without its task", asked: { action: "delete_scheduled_task" as const, scheduled_task: {} } },
  { name: "a create without its prompt", asked: { action: "create_scheduled_task" as const, scheduled_task: { launch: { compatibility: {} }, schedule: { kind: "manual" as const }, enabled: true } } },
  { name: "a create without its schedule", asked: { action: "create_scheduled_task" as const, prompt: "Do it", scheduled_task: { launch: { compatibility: {} }, enabled: true } } },
  { name: "an enable without its value", asked: { action: "set_scheduled_task_enabled" as const, scheduled_task: { task: "t" } } },
  { name: "an update with a schedule of a kind not known", asked: { scheduled_task: { task: "t", schedule: { kind: "fortnightly" } as never } } },
])("does not offer a task request it cannot describe: $name", ({ asked }) => {
  expect(sessionRequestOf(taskEvent(asked))).toBeUndefined();
});

const TASK_ACTIONS = ["create_scheduled_task", "update_scheduled_task", "set_scheduled_task_enabled", "delete_scheduled_task", "run_scheduled_task"] as const;
it.each(TASK_ACTIONS)("does not offer a %s that carries no scheduled task part at all", (action) => {
  expect(sessionRequestOf(taskEvent({ action, prompt: "Do it" }))).toBeUndefined();
  expect(sessionRequestOf(taskEvent({ action, prompt: "Do it", scheduled_task: {} }))).toBeUndefined();
});
it.each(["update_scheduled_task", "set_scheduled_task_enabled", "run_scheduled_task"] as const)("does not offer a %s without the task it acts on", (action) => {
  expect(sessionRequestOf(taskEvent({ action, scheduled_task: { enabled: true, schedule: { kind: "manual" } } }))).toBeUndefined();
});
it("does not offer a create without its launch settings or with a schedule of a kind not known", () => {
  const launch = { compatibility: {} };
  const schedule = { kind: "manual" } as const;
  expect(sessionRequestOf(taskEvent({ action: "create_scheduled_task", prompt: "Do it", scheduled_task: { schedule, enabled: true } }))).toBeUndefined();
  expect(sessionRequestOf(taskEvent({ action: "create_scheduled_task", prompt: "Do it", scheduled_task: { launch, schedule: { kind: "fortnightly" } as never, enabled: true } }))).toBeUndefined();
});
it.each(SCHEDULE_KINDS.filter((kind) => kind !== "manual"))("offers an update whose schedule is of the known kind %s", (kind) => {
  expect(sessionRequestOf(taskEvent({ scheduled_task: { task: "t", schedule: { kind } as never } }))).toMatchObject({ action: "update_scheduled_task", task: "t", schedule: { kind } });
});
it.each([true, false])("offers a request to turn a task on or off: enabled %s", (enabled) => {
  expect(sessionRequestOf(taskEvent({ action: "set_scheduled_task_enabled", scheduled_task: { task: "t", enabled } }))).toMatchObject({ action: "set_scheduled_task_enabled", task: "t", enabled });
});
it("offers a delete of a task, carrying the target the event names", () => {
  expect(sessionRequestOf(taskEvent({ action: "delete_scheduled_task", kind: "hub", workspace: "c-9", project: null, scheduled_task: { task: "t" } })))
    .toMatchObject({ action: "delete_scheduled_task", task: "t", kind: "hub", workspace: "c-9", project: null });
});
it("tells the requests that act on a scheduled task from the others", () => {
  for (const action of TASK_ACTIONS) {
    const asked = sessionRequestOf(taskEvent({ action, prompt: "Do it", scheduled_task: { task: "t", enabled: true, launch: { compatibility: {} }, schedule: { kind: "manual" } } }));
    expect(asked && isScheduledTaskRequest(asked)).toBe(true);
  }
  for (const action of ["start", "handoff", "switch"] as const) expect(isScheduledTaskRequest(sessionRequestOf({ ...event, action })!)).toBe(false);
});

it("carries the script of a create and of an update, a removal as null, and takes a create with no prompt only for a script that never starts a session", () => {
  const launch = { compatibility: {} };
  const schedule = { kind: "manual" } as const;
  const script = { source: { kind: "inline", text: "backup.sh" }, condition: "never", timeout_seconds: 600 } as const;
  expect(sessionRequestOf(taskEvent({ action: "create_scheduled_task", prompt: "Do it", scheduled_task: { launch, schedule, enabled: true, script: { ...script, condition: "always" } } })))
    .toMatchObject({ action: "create_scheduled_task", prompt: "Do it", script: { condition: "always" } });
  expect(sessionRequestOf(taskEvent({ action: "create_scheduled_task", scheduled_task: { launch, schedule, enabled: true, script } })))
    .toMatchObject({ action: "create_scheduled_task", prompt: "", script });
  expect(sessionRequestOf(taskEvent({ action: "create_scheduled_task", scheduled_task: { launch, schedule, enabled: true, script: { ...script, condition: "always" } } }))).toBeUndefined();
  expect(sessionRequestOf(taskEvent({ scheduled_task: { task: "t", script } }))).toMatchObject({ action: "update_scheduled_task", script });
  expect(sessionRequestOf(taskEvent({ scheduled_task: { task: "t", script: null } }))).toMatchObject({ script: null });
  expect(sessionRequestOf(taskEvent({ scheduled_task: { task: "t" } }))).not.toMatchObject({ script: null });
});

it("carries the prompt an update changes, blank where it clears it, and leaves it out where the call does not change it", () => {
  expect(sessionRequestOf(taskEvent({ scheduled_task: { task: "t", prompt: "" } }))).toMatchObject({ action: "update_scheduled_task", prompt: "" });
  expect(sessionRequestOf(taskEvent({ prompt: "New", scheduled_task: { task: "t", prompt: "New" } }))).toMatchObject({ prompt: "New" });
  expect(sessionRequestOf(taskEvent({ scheduled_task: { task: "t" } }))).not.toHaveProperty("prompt", "");
});

it("takes an update's prompt from what the request says it changes, else from the event's own text, which an older daemon sends alone", () => {
  expect(sessionRequestOf(taskEvent({ prompt: "Old daemon's", scheduled_task: { task: "t", launch: { compatibility: {} } } }))).toMatchObject({ action: "update_scheduled_task", prompt: "Old daemon's" });
  expect(sessionRequestOf(taskEvent({ prompt: "Text", scheduled_task: { task: "t", prompt: "Asked" } }))).toMatchObject({ prompt: "Asked" });
});

it.each([
  ["a source of a kind it does not know", { source: { kind: "from_a_newer_daemon" } as never, condition: "never" as const, timeout_seconds: 60 }],
  ["a condition it does not know", { source: { kind: "inline" as const, text: "ls" }, condition: "from_a_newer_daemon", timeout_seconds: 60 }],
])("does not offer a create or an update whose script has %s", (_, script) => {
  const launch = { compatibility: {} };
  const schedule = { kind: "manual" } as const;
  expect(sessionRequestOf(taskEvent({ action: "create_scheduled_task", prompt: "Do it", scheduled_task: { launch, schedule, enabled: true, script } }))).toBeUndefined();
  expect(sessionRequestOf(taskEvent({ scheduled_task: { task: "t", script } }))).toBeUndefined();
});

it("carries the catch-up window of a create and of an update, 0 included, and leaves it out where the call does not say it", () => {
  const launch = { compatibility: {} };
  const schedule = { kind: "manual" } as const;
  const create = (scheduled_task: Parameters<typeof taskEvent>[0]["scheduled_task"]) => sessionRequestOf(taskEvent({ action: "create_scheduled_task", prompt: "Do it", scheduled_task }));
  expect(create({ launch, schedule, enabled: true, catch_up_hours: 72 })).toMatchObject({ action: "create_scheduled_task", catchUpHours: 72 });
  expect(create({ launch, schedule, enabled: true, catch_up_hours: 0 })).toMatchObject({ catchUpHours: 0 });
  expect((create({ launch, schedule, enabled: true }) as { catchUpHours?: number }).catchUpHours).toBeUndefined();
  expect(sessionRequestOf(taskEvent({ scheduled_task: { task: "t", catch_up_hours: 168 } }))).toMatchObject({ action: "update_scheduled_task", task: "t", catchUpHours: 168 });
  expect(sessionRequestOf(taskEvent({ scheduled_task: { task: "t", catch_up_hours: 0 } }))).toMatchObject({ catchUpHours: 0 });
  expect((sessionRequestOf(taskEvent({ scheduled_task: { task: "t", schedule } })) as { catchUpHours?: number }).catchUpHours).toBeUndefined();
});

it("offers a create or an update of a yearly schedule", () => {
  const schedule = { kind: "yearly", month: 3, day: 15, time: { hour: 9, minute: 0 } } as const;
  expect(sessionRequestOf(taskEvent({ action: "create_scheduled_task", prompt: "Do it", scheduled_task: { launch: { compatibility: {} }, schedule, enabled: true } }))).toMatchObject({ action: "create_scheduled_task", schedule });
  expect(sessionRequestOf(taskEvent({ scheduled_task: { task: "t", schedule } }))).toMatchObject({ action: "update_scheduled_task", schedule });
});

// A request to change the extension library is offered with what it acts on, and not without it.
const localServer = { type: "local", command: "npx", args: ["-y", "@acme/mcp"], env: { ACME_TOKEN: { kind: "env", text: "${ACME_TOKEN}" }, ACME_KEY: { kind: "secret", set: false } } };
const remoteServer = { type: "remote", url: "https://mcp.acme.dev/mcp", transport: "streamable_http", headers: { Authorization: { kind: "secret", set: true } } };
const extensionEvent = (action: string, extension: object | undefined): typeof event => ({ ...event, action: action as never, target: null, branches: [], compatibility: {}, ...(extension && { extension }) });
const rules = [
  { session_kinds: "project" as const, agents: ["claude"] },
  { session_kinds: "hub" as const, agents: ["codex"] },
];
it.each([
  { action: "add_extension_marketplace", asked: { source: "acme/plugins", format: "codex" }, expected: { source: "acme/plugins", format: "codex" } },
  { action: "remove_extension_marketplace", asked: { marketplace: "m-1", marketplace_name: "acme", source: "acme/plugins" }, expected: { marketplace: "m-1", marketplaceName: "acme", source: "acme/plugins" } },
  { action: "install_marketplace_plugin", asked: { marketplace: "m-1", marketplace_name: "acme", plugin: "lint", name: "Lint", rules }, expected: { marketplace: "m-1", marketplaceName: "acme", plugin: "lint", name: "Lint", rules } },
  { action: "import_extension", asked: { source: "/tmp/skill.zip", rules }, expected: { source: "/tmp/skill.zip", rules } },
  { action: "install_extension_update", asked: { extension: "e-1", name: "lint", kind: "plugin", marketplace: "m-1", marketplace_name: "acme" }, expected: { extension: "e-1", name: "lint", packageKind: "plugin", marketplaceName: "acme" } },
  { action: "delete_extension", asked: { extension: "e-1", kind: "skill" }, expected: { extension: "e-1", packageKind: "skill" } },
  { action: "set_extension_auto_update", asked: { extension: "e-1", auto_update: false }, expected: { extension: "e-1", autoUpdate: false } },
  { action: "set_extension_enabled", asked: { extension: "e-1", kind: "plugin", skill: "doc-check", enabled: false }, expected: { extension: "e-1", packageKind: "plugin", skill: "doc-check", enabled: false } },
  { action: "set_extension_enabled", asked: { extension: "e-1", kind: "plugin", server: "github", enabled: false }, expected: { extension: "e-1", packageKind: "plugin", server: "github", enabled: false } },
  { action: "set_extension_enabled", asked: { extension: "e-1", kind: "plugin", enabled: false }, expected: { extension: "e-1", packageKind: "plugin", enabled: false } },
  { action: "set_extension_rules", asked: { extension: "e-1", rules }, expected: { extension: "e-1", rules } },
  { action: "set_extension_rules", asked: { extension: "e-1", rules: [] }, expected: { extension: "e-1", rules: [] } },
  { action: "delete_extension", asked: { extension: "e-1", kind: "connector" }, expected: { extension: "e-1", packageKind: "connector" } },
  { action: "create_connector", asked: { name: "acme", kind: "connector", connector: localServer, rules }, expected: { name: "acme", server: localServer, rules } },
  { action: "update_connector", asked: { extension: "e-1", name: "acme", kind: "connector", new_name: "acme-two" }, expected: { extension: "e-1", name: "acme", packageKind: "connector", newName: "acme-two", descriptionCleared: false } },
  { action: "update_connector", asked: { extension: "e-1", description_cleared: true, connector: remoteServer }, expected: { extension: "e-1", descriptionCleared: true, server: remoteServer } },
  { action: "update_plugin_server", asked: { extension: "e-1", name: "docs-writer", kind: "plugin", server: "github", plugin_server: { variables: { TOKEN: { kind: "secret", set: false } }, oauth_off: true } }, expected: { extension: "e-1", name: "docs-writer", packageKind: "plugin", server: "github", asked: { variables: { TOKEN: { kind: "secret", set: false } }, oauth_off: true } } },
  { action: "update_plugin_server", asked: { extension: "e-1", server: "github", plugin_server: { variables: {} } }, expected: { extension: "e-1", server: "github", asked: { variables: {} } } },
])("offers $action with what it acts on", ({ action, asked, expected }) => {
  const request = sessionRequestOf(extensionEvent(action, asked));
  expect(request).toMatchObject({ action, requestId: "r", session: "requester", ...expected });
  expect(request && isExtensionRequest(request)).toBe(true);
  expect(request && isScheduledTaskRequest(request)).toBe(false);
});
it("leaves the format of a marketplace whose catalogue is detected out, and the session kind alone", () => {
  const request = sessionRequestOf(extensionEvent("add_extension_marketplace", { source: "acme/plugins", format: null }));
  expect(request).not.toHaveProperty("format");
  expect(request).toMatchObject({ kind: "project" });
});
it("does not name a package kind this client does not word", () => {
  expect(sessionRequestOf(extensionEvent("delete_extension", { extension: "e-1", kind: "theme" }))).toMatchObject({ packageKind: undefined });
});
it.each([
  { name: "an added marketplace without its source", action: "add_extension_marketplace", asked: {} },
  { name: "an install without the rules it gives", action: "install_marketplace_plugin", asked: { marketplace: "m-1", plugin: "lint" } },
  { name: "an import without the rules it gives", action: "import_extension", asked: { source: "/tmp/a" } },
  { name: "a removal without its marketplace", action: "remove_extension_marketplace", asked: { marketplace_name: "acme" } },
  { name: "an install without its plugin", action: "install_marketplace_plugin", asked: { marketplace: "m-1" } },
  { name: "an install without its marketplace", action: "install_marketplace_plugin", asked: { plugin: "lint" } },
  { name: "an import without its source", action: "import_extension", asked: { rules } },
  { name: "an import whose rules match a session kind not known", action: "import_extension", asked: { source: "/tmp/a", rules: [{ session_kinds: "remote" }] } },
  { name: "an update without its package", action: "install_extension_update", asked: { name: "lint" } },
  { name: "a delete without its package", action: "delete_extension", asked: {} },
  { name: "an automatic-update change without its value", action: "set_extension_auto_update", asked: { extension: "e-1" } },
  { name: "an on or off change without its value", action: "set_extension_enabled", asked: { extension: "e-1" } },
  { name: "a rules change without its rules", action: "set_extension_rules", asked: { extension: "e-1" } },
  { name: "a rules change whose rules match a session kind not known", action: "set_extension_rules", asked: { extension: "e-1", rules: [{ session_kinds: "remote" }] } },
  { name: "an extension request without what it asks", action: "delete_extension", asked: undefined },
  { name: "a connector creation without its server", action: "create_connector", asked: { name: "acme", rules } },
  { name: "a connector creation without its rules", action: "create_connector", asked: { name: "acme", connector: localServer } },
  { name: "a connector creation of a server type not known", action: "create_connector", asked: { name: "acme", connector: { type: "socket", path: "/tmp/s" }, rules } },
  { name: "a connector creation with a value kind not known", action: "create_connector", asked: { name: "acme", connector: { ...localServer, env: { K: { kind: "vault", path: "x" } } }, rules } },
  { name: "a connector change of a transport not known", action: "update_connector", asked: { extension: "e-1", connector: { ...remoteServer, transport: "websocket" } } },
  { name: "a connector change that changes nothing", action: "update_connector", asked: { extension: "e-1", name: "acme" } },
  { name: "a plugin server change without its plugin", action: "update_plugin_server", asked: { server: "github", plugin_server: { variables: {} } } },
  { name: "a plugin server change without its server", action: "update_plugin_server", asked: { extension: "e-1", plugin_server: { variables: {} } } },
  { name: "a plugin server change without what it gives", action: "update_plugin_server", asked: { extension: "e-1", server: "github" } },
  { name: "a plugin server change with a value kind not known", action: "update_plugin_server", asked: { extension: "e-1", server: "github", plugin_server: { headers: { K: { kind: "vault", path: "x" } } } } },
])("does not offer $name", ({ action, asked }) => {
  expect(sessionRequestOf(extensionEvent(action, asked))).toBeUndefined();
});

it.each([
  { kind: "connector", name: "Acme", server: undefined },
  { kind: "plugin", name: "Acme", server: "docs" },
])("offers sign-in for the $kind and carries its subject", ({ kind, name, server }) => {
  const asked = sessionRequestOf({ ...extensionEvent("sign_in_connector", { extension: "e1", kind, name, server }), kind: "hub", project: null });
  expect(asked).toMatchObject({ action: "sign_in_connector", extension: "e1", packageKind: kind, name, server });
  expect(isExtensionRequest(asked!)).toBe(true);
});

it.each([
  undefined,
  { extension: "e1", name: "Acme", kind: "plugin" },
  { extension: "e1", name: "Acme", kind: "connector", server: "docs" },
  { extension: "e1", name: "Acme", kind: "future" },
])("does not offer a sign-in with a missing or ambiguous target (%j)", (asked) => {
  expect(sessionRequestOf(extensionEvent("sign_in_connector", asked))).toBeUndefined();
});

const migration = { source: "/code/old", destination: "/code/new", check: "empty" };
const migrationEvent: typeof event = {
  ...event, kind: "project", action: "migrate_project", target: null, branches: [], compatibility: {}, migration,
};

it.each(["same", "matched", "empty", "missing", "copy", "copy_empty", "different", "unknown"])(
  "retains the paths and reviewed action for a %s project migration",
  (check) => {
    const details = { ...migration, check };
    expect(sessionRequestOf({ ...migrationEvent, migration: details })).toMatchObject({
      action: "migrate_project", project: "p", migration: details,
    });
  },
);

it.each([
  { project: null },
  { migration: undefined },
  { migration: { ...migration, source: "" } },
  { migration: { ...migration, destination: "" } },
  { migration: { ...migration, check: "occupied" } },
  { migration: { ...migration, check: "unavailable" } },
  { migration: { ...migration, check: "from_a_newer_daemon" } },
])("does not offer an incomplete or invalid migration request (%j)", (changes) => {
  expect(sessionRequestOf({ ...migrationEvent, ...changes })).toBeUndefined();
});
