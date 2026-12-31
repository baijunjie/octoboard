// @vitest-environment jsdom
// The Scheduled tasks page's sidebar and content area over a store the daemon's replies are applied to, as the window
// shows them: the list, the empty state, the form's validation, save, revert, the enabled switch, delete, Run now, the
// recent runs and the times in the daemon's zone.
import { act, useEffect } from "react";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { detailsButton, openDetails } from "../components/alerts/detailsTestSupport";
import { TICK_MS } from "../format/useNow";
import { useScheduledTasksPage } from "../app/useScheduledTasksPage";
import { accountOf, workspaceOf, projectOf, sessionOf } from "../fixtures/builders";
import { closeOpenTooltip, CONTROL_TOOLTIP_DELAY_MS, enter, leave, openTooltip, tooltipsCooledDown } from "../components/hint/tooltipTestSupport";
import { format, translatorFor } from "../i18n/catalog";
import { setLanguage, t } from "../i18n/language";
import { UnsavedChangesProvider, useUnsavedChangesGuard } from "../components/dialog/UnsavedChanges";
import { LanguageProvider } from "../i18n/react";
import { errorAlerts } from "../components/alerts/errorAlerts";
import type { Account, AccountQuota, ClientRequestBody, Event, ScheduledTask, ScheduledTaskRun, ScriptOutcome, Session, Settings } from "../protocol";
import { applyDaemonEvent, type Daemon } from "../store";
import { acknowledgeAllAlerts } from "../test/alertQueue";
import { daemonError } from "../test/daemonError";
import { fakeTimers } from "../test/clock";
import { buttons, clearSegment, optionElements, pickerNamed, segmentOf, type, typeSegment, withoutIsolates } from "../test/dom";
import { partSelector } from "../primitives";
import { mountHost } from "../test/mountHost";
import { defaultDaemonReply, testDaemon } from "../test/testDaemon";
import { registerSettingsLauncher } from "../settings/settingsLauncher";
import { ScheduledTaskPage } from "./ScheduledTaskPage";
import { formatMonthDay } from "./scheduleText";
import { scheduledTaskPreference } from "./scheduledTaskPreference";
import { ScheduledTasksProvider } from "./ScheduledTasks";
import { ScheduledTasksSidebar } from "./ScheduledTasksSidebar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const main = workspaceOf("c-main", "Main");
const site = projectOf("p-site", main.id, "Website");
const spare = workspaceOf("c-spare", "Spare");
const garage = projectOf("p-garage", spare.id, "Garage");

function taskOf(id: string, extra: Partial<ScheduledTask> = {}): ScheduledTask {
  return {
    id,
    workspace_id: main.id,
    project_id: null,
    launch: { compatibility: {} },
    prompt: "Summarise yesterday's commits",
    schedule: { kind: "daily", time: { hour: 9, minute: 0 } },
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

const REPORT = taskOf("t-report", { launch: { title: "Morning report", compatibility: {} } });

/** The tasks the daemon holds, which its replies are made from. */
let held: ScheduledTask[] = [];
/** The runs it keeps, by task. */
let heldRuns: Record<string, ScheduledTaskRun[]> = {};
/** The zone its listing names. */
let zone: string | null = null;
/** What answers a `run_scheduled_task`, which a test can hold back. */
let runAnswer: () => Promise<void> = async () => {};
/** What answers a `create_scheduled_task`, which a test can hold back. */
let createAnswer: () => Promise<void> = async () => {};
/** The accounts the daemon holds and its readings of their quotas. */
let heldAccounts: Account[] = [];
/** The settings the daemon does not send, as one of the same generation released before them leaves them out. */
let unsentSettings: (keyof Settings)[] = [];
let heldQuotas: AccountQuota[] = [];
/** Whether the daemon holds no workspace, so that a task has nothing to start a session in. */
let noWorkspaces = false;
/** Fails the listing of the tasks, or of the runs, while set. */
let listFailing = false;
let runsFailing = false;
/** Refuses the saving of a task (create, update, enable or disable) while set, or only its enabling or disabling. */
let saveRefused = false;
let enableRefused = false;
/** The `updated_at` the daemon stamped its last change with. As the daemon does, every stored change is stamped past the
 * one before, and a request that changes nothing leaves the task's stamp alone. */
let stamp = 1;
/** Holds back the broadcast of every save until `deliverBroadcasts`, so that its reply arrives first. */
let broadcastsLate = false;
let lateBroadcasts: Event[] = [];
/** What answers an `update_scheduled_task`, which a test can hold back. */
let updateAnswer: () => Promise<void> = async () => {};
const sent = vi.fn<(body: ClientRequestBody) => void>();
const opened = vi.fn<(session: Session) => void>();
const newWorkspace = vi.fn<() => void>();
beforeEach(() => {
  setLanguage("en");
  acknowledgeAllAlerts();
  held = [REPORT];
  heldRuns = {};
  zone = null;
  runAnswer = async () => {};
  createAnswer = async () => {};
  heldAccounts = [];
  heldQuotas = [];
  unsentSettings = [];
  noWorkspaces = false;
  listFailing = false;
  runsFailing = false;
  saveRefused = false;
  enableRefused = false;
  stamp = 1;
  broadcastsLate = false;
  lateBroadcasts = [];
  updateAnswer = async () => {};
  sent.mockClear();
  opened.mockClear();
  newWorkspace.mockClear();
});
// What a test remembers as the task last chosen is held in module memory, which nothing else resets.
afterEach(() => scheduledTaskPreference.set(undefined));

const fixSession = sessionOf("s-fix", main.id, site.id, "Fix header", "idle");
/** The hub sessions a project task can report to: one running, one archived. */
const hub = sessionOf("s-hub", main.id, undefined, "Hub", "idle");
const oldHub = sessionOf("s-old", main.id, undefined, "Old hub", "archived");
/** One that has only just been asked for, which a task can report to all the same. */
const newHub = sessionOf("s-new", main.id, undefined, "New hub", "starting");

function runOf(id: string, outcome: ScheduledTaskRun["outcome"], extra: Partial<ScheduledTaskRun> = {}): ScheduledTaskRun {
  return { id, task_id: REPORT.id, ran_at: new Date(2026, 10, 18, 9, 0).getTime(), due_at: null, trigger: "run_now", outcome, ...extra };
}

/** A daemon whose replies change what it holds and land in the store, as the real one's do. */
function daemonOver(): Daemon {
  const daemon: Daemon = testDaemon({
    state: { hosts: new Map(), connectionState: "open", snapshotEpoch: 1, workspaces: new Map((noWorkspaces ? [] : [main, spare]).map((one) => [one.id, one])), projects: new Map((noWorkspaces ? [] : [site, garage]).map((one) => [one.id, one])), sessions: new Map([fixSession, hub, oldHub, newHub].map((one) => [one.id, one])) },
    request: async (body) => {
      sent(body);
      let reply: Event;
      switch (body.type) {
        case "list_scheduled_tasks":
          if (listFailing) throw daemonError("internal_error", { detail: "database is locked" });
          reply = { type: "scheduled_tasks_listed", id: null, tasks: held, time_zone: zone };
          break;
        case "create_scheduled_task": {
          await createAnswer();
          if (saveRefused) throw daemonError("internal_error", { detail: "database is locked" });
          const task = taskOf(`t-${held.length + 1}`, { workspace_id: body.workspace_id, project_id: body.project_id ?? null, launch: body.launch ?? { compatibility: {} }, prompt: body.prompt, schedule: body.schedule, enabled: body.enabled ?? true, auto_archive: body.auto_archive ?? false, catch_up_hours: body.catch_up_hours ?? 0, script: body.script ?? null });
          held = [...held, task];
          reply = { type: "scheduled_task_saved", id: null, task };
          break;
        }
        case "update_scheduled_task":
        case "set_scheduled_task_enabled": {
          if (body.type === "update_scheduled_task") await updateAnswer();
          if (saveRefused || (enableRefused && body.type === "set_scheduled_task_enabled")) throw daemonError("internal_error", { detail: "database is locked" });
          const current = held.find((one) => one.id === body.task)!;
          const { type: _type, task: _id, ...change } = body;
          // A task already in the state asked for is left as it is, its updated_at included.
          const unchanged = body.type === "set_scheduled_task_enabled" && current.enabled === body.enabled;
          const task = unchanged ? current : { ...current, ...change, updated_at: ++stamp };
          held = held.map((one) => (one.id === task.id ? task : one));
          reply = { type: "scheduled_task_saved", id: null, task };
          break;
        }
        case "list_agent_models":
          reply = { type: "agent_models", id: null, agent: body.agent, account: body.account ?? null, models: [{ id: "opus", name: "Opus", efforts: ["low", "high"] }, { id: "sonnet", name: "Sonnet", efforts: ["low", "high"] }], unavailable: null };
          break;
        case "list_scheduled_task_runs":
          if (runsFailing) throw daemonError("internal_error", { detail: "database is locked" });
          reply = { type: "scheduled_task_runs_listed", id: null, task: body.task, runs: heldRuns[body.task] ?? [] };
          break;
        case "run_scheduled_task":
          await runAnswer();
          return { type: "ack", id: null };
        case "delete_scheduled_task":
          held = held.filter((one) => one.id !== body.task);
          applyDaemonEvent(daemon.store, { type: "scheduled_task_deleted", task: body.task });
          return { type: "ack", id: null };
        default:
          // Whatever else the page's controls ask of the daemon is answered as the window's tests answer ambient reads.
          return defaultDaemonReply(body);
      }
      // The daemon broadcasts a save before it replies, though the two are not ordered on the socket; a reply does not
      // overwrite a task a window holds.
      if (reply.type === "scheduled_task_saved") {
        const broadcast: Event = { type: "scheduled_task_upserted", task: reply.task };
        if (broadcastsLate) lateBroadcasts.push(broadcast);
        else applyDaemonEvent(daemon.store, broadcast);
      }
      applyDaemonEvent(daemon.store, reply);
      return reply;
    },
  });
  if (heldAccounts.length > 0 || heldQuotas.length > 0) daemon.store.setState((state) => ({ settings: { ...state.settings, accounts: heldAccounts }, accountQuotas: heldQuotas }));
  if (unsentSettings.length > 0) daemon.store.setState({ unsentSettings });
  return daemon;
}

/** The window's part of the page: the hook that says what it shows, opened once. */
function Harness() {
  const unsaved = useUnsavedChangesGuard();
  const page = useScheduledTasksPage({ available: true, workspaceId: main.id, sessionId: undefined, held: unsaved.dirty });
  useEffect(() => page.show(), []);
  return (
    <UnsavedChangesProvider guard={unsaved.guard}>
      <ScheduledTasksProvider tasks={page.tasks} listing={page.listing} selectedId={page.task} adding={page.adding} onSelect={page.select} onAdd={page.startAdd} onCancelAdd={page.cancelAdd} onOpenSession={opened}>
        <nav><ScheduledTasksSidebar /></nav>
        {page.shown && <ScheduledTaskPage workspaceId={main.id} onNewWorkspace={newWorkspace} />}
      </ScheduledTasksProvider>
      {unsaved.confirmation}
    </UnsavedChangesProvider>
  );
}

async function mount() {
  const daemon = daemonOver();
  let container!: HTMLElement;
  await act(async () => {
    container = mountHost(<LanguageProvider><Harness /></LanguageProvider>, { daemon });
  });
  return { container, daemon };
}

/** Delivers the broadcasts `broadcastsLate` held back, in the order they were sent. */
const deliverBroadcasts = (daemon: Daemon) => act(async () => {
  for (const event of lateBroadcasts.splice(0)) applyDaemonEvent(daemon.store, event);
});

const sidebar = (container: ParentNode) => container.querySelector("nav")!;
const page = (container: ParentNode) => container.querySelector<HTMLElement>("[data-region=tasks]");

/** What the form's date and time field shows, its segments read in the order the English locale draws them. */
const shownDateTime = (scope: ParentNode) => ["month", "day", "year", "hour", "minute", "dayPeriod"].map((part) => segmentOf(scope, part).textContent).join(" ");

/** Types a date and time into the form's date and time field, a segment at a time, in the 12-hour order of English. */
function enterDateTime(scope: ParentNode, [year, month, day, hour, minute]: [number, number, number, number, number]): void {
  const two = (value: number) => String(value).padStart(2, "0");
  typeSegment(segmentOf(scope, "month"), two(month));
  typeSegment(segmentOf(scope, "day"), two(day));
  typeSegment(segmentOf(scope, "year"), String(year));
  typeSegment(segmentOf(scope, "hour"), two(hour % 12 || 12));
  typeSegment(segmentOf(scope, "minute"), two(minute));
  typeSegment(segmentOf(scope, "dayPeriod"), hour < 12 ? "A" : "P");
}
const heading = (container: ParentNode) => page(container)?.querySelector("h1")?.textContent;
const rows = (container: ParentNode) => [...sidebar(container).querySelectorAll<HTMLElement>("[data-list-motion] [role=button]")];
/** A row's accessible name: the task's, then its state. */
const nameOf = (row: HTMLElement) => withoutIsolates(row.getAttribute("aria-label"));
/** The icons-and-words lines of a row, without its description. */
const meta = (row: HTMLElement) => withoutIsolates([...row.querySelectorAll("[data-task-meta]")].map((line) => line.textContent).join(""));
const when = (row: HTMLElement) => row.querySelector("[data-task-when]")?.textContent;
const named = (root: ParentNode, label: string) => [...root.querySelectorAll<HTMLElement>("[aria-label]")].find((one) => withoutIsolates(one.getAttribute("aria-label")) === label);
const buttonNamed = (root: ParentNode, name: string) => [...root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === name);
const press = (element: HTMLElement | undefined) => act(async () => element!.click());
const modal = () => [...document.body.querySelectorAll<HTMLElement>("[role=dialog], [role=alertdialog]")].at(-1);
const menuItem = (name: string) => [...document.body.querySelectorAll<HTMLElement>("[role=menuitem]")].find((item) => item.textContent?.trim() === name);
const prompt = (container: ParentNode) => page(container)!.querySelector("textarea")!;
const lastSent = (kind: ClientRequestBody["type"]) => sent.mock.calls.map(([body]) => body).filter((body) => body.type === kind).at(-1);
const isDisabled = (element: HTMLElement | undefined) => (element as HTMLButtonElement).disabled || element!.getAttribute("aria-disabled") === "true";

async function choose(picker: string, option: string) {
  await press(pickerNamed(picker));
  await press(optionElements().find((one) => withoutIsolates(one.textContent)?.includes(option)));
}

/** The evening of Thursday, Nov 19, 2026 in the window's zone, which the tests below that show times read as now. */
const EVENING = new Date(2026, 10, 19, 23, 0);

it("lists each task with what it starts, its schedule and when it next runs, and shows the first", async () => {
  fakeTimers({ now: EVENING });
  const at = new Date(2026, 10, 20, 9, 0).getTime();
  held = [
    { ...REPORT, next_run_at: at },
    taskOf("t-deploy", { project_id: site.id, prompt: "Check the deploy\nand report", schedule: { kind: "weekly", time: { hour: 17, minute: 30 }, days: ["friday", "monday"] }, enabled: false }),
  ];
  const { container } = await mount();
  expect(sidebar(container).querySelector("h2")?.textContent).toBe("Scheduled tasks");
  const [report, deploy] = rows(container);
  expect(nameOf(report)).toBe("Morning report, Enabled");
  expect(nameOf(deploy)).toBe("Check the deploy, Off");
  // The line under the name is a few words, the schedule first, and the countdown at its end; the long wording is the
  // row's description.
  expect(meta(report)).toBe(t("scheduledTasks.row.meta", { schedule: t("scheduledTasks.scheduleShort.daily", { time: "9:00 AM" }), target: main.name }));
  expect(when(report)).toBe(t("scheduledTasks.countdown.in", { duration: "10 hr" }));
  expect(withoutIsolates(report.textContent)).toContain(t("scheduledTasks.row.detailNext", {
    target: t("scheduledTasks.form.target.hub", { workspace: main.name }),
    schedule: t("scheduledTasks.scheduleWords.daily", { time: "9:00 AM" }),
    time: "Fri, Nov 20, 2026, 9:00 AM",
  }));
  expect(report.getAttribute("aria-describedby")).toBe(report.querySelector(".sr-only")!.id);
  // Unnamed, a task goes by its prompt's first line; one that is off says so instead of a next run.
  expect(withoutIsolates(deploy.querySelector(".sr-only")!.textContent)).toBe(t("scheduledTasks.row.detail", {
    target: t("scheduledTasks.form.target.project", { project: site.name }),
    schedule: t("scheduledTasks.scheduleWords.weekly", { days: "Mon and Fri", time: "5:30 PM" }),
  }));
  expect(meta(deploy)).toBe(t("scheduledTasks.row.meta", { schedule: t("scheduledTasks.scheduleShort.weekly", { days: "Mon, Fri", time: "5:30 PM" }), target: site.name }));
  expect(when(deploy)).toBe("Off");
  expect(heading(container)).toBe("Morning report");
  expect(report.getAttribute("aria-current")).toBe("true");
  await press(deploy);
  expect(heading(container)).toBe("Check the deploy");
});

it("shows the empty state with none, whose action opens a new task's form, and a compact row in the sidebar", async () => {
  held = [];
  const { container } = await mount();
  expect(rows(container)).toEqual([]);
  expect(sidebar(container).textContent).toContain(t("scheduledTasks.empty"));
  expect(heading(container)).toBe(t("scheduledTasks.empty"));
  await press(buttonNamed(page(container)!, "New scheduled task"));
  expect(heading(container)).toBe("New scheduled task");
  expect(page(container)!.querySelector("form")).not.toBeNull();
});

it("says under the prompt that it is required, saves nothing, and moves focus there", async () => {
  const { container } = await mount();
  await press(named(sidebar(container), "New scheduled task"));
  await press(buttonNamed(page(container)!, "Save"));
  expect(page(container)!.textContent).toContain("Enter a prompt.");
  expect(document.activeElement).toBe(prompt(container));
  expect(lastSent("create_scheduled_task")).toBeUndefined();
});

it("asks for at least one day of a weekly schedule", async () => {
  const { container } = await mount();
  await press(named(sidebar(container), "New scheduled task"));
  type(prompt(container), "Tidy the backlog");
  await choose("Runs", "Every week");
  // A new weekly schedule starts on Monday, which is turned off here.
  await press([...page(container)!.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].find((input) => input.closest("label")?.textContent?.trim() === "Monday"));
  await press(buttonNamed(page(container)!, "Save"));
  expect(page(container)!.textContent).toContain(format("en", "scheduledTasks.form.days.required"));
  expect(lastSent("create_scheduled_task")).toBeUndefined();
});

it("creates a task from the form and then shows it", async () => {
  const { container } = await mount();
  await press(named(sidebar(container), "New scheduled task"));
  type(prompt(container), "  Tidy the backlog  ");
  await choose("Project", "Website");
  await choose("Runs", "Every hour");
  await press(buttonNamed(page(container)!, "Save"));
  const created = lastSent("create_scheduled_task") as Extract<ClientRequestBody, { type: "create_scheduled_task" }>;
  expect(created).toMatchObject({ workspace_id: main.id, project_id: site.id, prompt: "Tidy the backlog", schedule: { kind: "hourly", minute: 0 } });
  // Left on Automatic, it leaves the agent to each run.
  expect(created.launch).toEqual({ compatibility: {} });
  expect(created.launch?.bound_to).toBeUndefined();
  expect(heading(container)).toBe("Tidy the backlog");
  expect(rows(container)).toHaveLength(2);
  // A task the form leaves enabled is created as the daemon creates one, with nothing more to send.
  expect(lastSent("set_scheduled_task_enabled")).toBeUndefined();
});

it("creates a monthly task on today's day of the month and saves a changed day", async () => {
  fakeTimers({ now: EVENING });
  const { container } = await mount();
  await press(named(sidebar(container), "New scheduled task"));
  type(prompt(container), "Close the books");
  await choose("Runs", "Every month");
  const day = () => page(container)!.querySelector<HTMLInputElement>(`${partSelector.numberFieldGroup} input`)!;
  // The test's evening is Thursday, Nov 19.
  expect(day().value).toBe("19");
  expect(page(container)!.textContent).toContain("Day of month");
  for (let step = 0; step < 12; step++) await press(named(page(container)!, "Increase day"));
  expect(day().value).toBe("31");
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("create_scheduled_task")).toMatchObject({ prompt: "Close the books", schedule: { kind: "monthly", day: 31, time: { hour: 9, minute: 0 } } });
});

it("shows a saved monthly task's day and time, saves a changed day alone, and asks for its time", async () => {
  fakeTimers({ now: EVENING });
  held = [{ ...REPORT, schedule: { kind: "monthly", day: 15, time: { hour: 7, minute: 30 } } }];
  const { container } = await mount();
  expect(meta(rows(container)[0])).toBe("Monthly, day 15 7:30 AM · Main");
  const day = page(container)!.querySelector<HTMLInputElement>(`${partSelector.numberFieldGroup} input`)!;
  expect(day.value).toBe("15");
  await press(named(page(container)!, "Decrease day"));
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: REPORT.id, schedule: { kind: "monthly", day: 14, time: { hour: 7, minute: 30 } } });

  clearSegment(segmentOf(page(container)!, "minute"));
  await act(async () => (document.activeElement as HTMLElement).blur());
  expect(page(container)!.textContent).toContain("Enter a time.");
  sent.mockClear();
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("update_scheduled_task")).toBeUndefined();
});

it("saves only what was changed of a saved task, and Revert drops a change", async () => {
  const { container } = await mount();
  const save = () => buttonNamed(page(container)!, "Save");
  const revert = () => buttonNamed(page(container)!, "Revert");
  expect(isDisabled(save())).toBe(true);
  expect(isDisabled(revert())).toBe(true);

  type(prompt(container), "Something else");
  await act(async () => {});
  expect(isDisabled(save())).toBe(false);
  await press(revert());
  expect(prompt(container).value).toBe(REPORT.prompt);
  expect(isDisabled(save())).toBe(true);

  type(prompt(container), "Summarise last week");
  await press(save());
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: REPORT.id, prompt: "Summarise last week" });
  expect(isDisabled(save())).toBe(true);
});

it("turns a task off and on from its row's menu, and from the form's Enabled switch with Save", async () => {
  const { container } = await mount();
  await press(named(sidebar(container), "Actions for scheduled task Morning report"));
  await press(menuItem("Disable"));
  expect(lastSent("set_scheduled_task_enabled")).toEqual({ type: "set_scheduled_task_enabled", task: REPORT.id, enabled: false });
  expect(rows(container)[0].textContent).toContain("Off");

  const enabled = named(page(container)!, "Enabled") as HTMLInputElement;
  expect(enabled.checked).toBe(false);
  await press(enabled);
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("set_scheduled_task_enabled")).toEqual({ type: "set_scheduled_task_enabled", task: REPORT.id, enabled: true });
  expect(lastSent("update_scheduled_task")).toBeUndefined();
  expect(rows(container)[0].textContent).not.toContain("Off");
});

it("asks before deleting a task, naming it, and shows the next one after", async () => {
  held = [REPORT, taskOf("t-other", { launch: { title: "Other", compatibility: {} } })];
  const { container } = await mount();
  await press(named(page(container)!, "Delete Morning report"));
  expect(lastSent("delete_scheduled_task")).toBeUndefined();
  expect(withoutIsolates(modal()!.textContent)).toContain("Morning report will be deleted.");
  await press(buttonNamed(modal()!, "Delete"));
  expect(lastSent("delete_scheduled_task")).toEqual({ type: "delete_scheduled_task", task: REPORT.id });
  expect(rows(container).map(nameOf)).toEqual(["Other, Enabled"]);
  expect(heading(container)).toBe("Other");
});

it("runs a task now from its header and its row's menu, whatever its schedule and whether it is on, but not twice at once", async () => {
  held = [{ ...REPORT, schedule: { kind: "manual" }, enabled: false }];
  let answer!: () => void;
  runAnswer = () => new Promise((resolve) => (answer = resolve));
  const { container } = await mount();
  const runNow = () => named(page(container)!, "Run now: Morning report");
  await press(runNow());
  expect(lastSent("run_scheduled_task")).toEqual({ type: "run_scheduled_task", task: REPORT.id });
  // Its own request is awaiting its answer: neither Run now can ask again.
  expect(isDisabled(runNow())).toBe(true);
  await press(named(sidebar(container), "Actions for scheduled task Morning report"));
  expect(document.body.querySelector("[role=menuitem]")?.textContent?.trim()).toBe("Run now");
  expect(isDisabled(menuItem("Run now"))).toBe(true);
  await act(async () => answer());
  expect(isDisabled(runNow())).toBe(false);

  sent.mockClear();
  runAnswer = async () => {};
  await press(named(sidebar(container), "Actions for scheduled task Morning report"));
  await press(menuItem("Run now"));
  expect(lastSent("run_scheduled_task")).toEqual({ type: "run_scheduled_task", task: REPORT.id });
});

it("shows the task's schedule, next run with a countdown and last run in its header", async () => {
  fakeTimers({ now: EVENING });
  held = [{ ...REPORT, next_run_at: new Date(2026, 10, 20, 9, 0).getTime(), last_run_at: new Date(2026, 10, 19, 9, 0).getTime() }];
  const { container } = await mount();
  const figures = (root: HTMLElement) => [...page(root)!.querySelectorAll("header dl > div")].map((one) => [...one.querySelectorAll("dt, dd > *")].map((part) => withoutIsolates(part.textContent)));
  // What it starts and its schedule in words, then the two figures: the countdown and the time ago over their times.
  expect(withoutIsolates(page(container)!.querySelector("header p")!.textContent)).toBe("MainHub session in Main·Every day at 9:00 AM");
  expect(figures(container)).toEqual([
    ["Next run", t("scheduledTasks.countdown.in", { duration: "10 hr" }), "Fri, Nov 20, 2026, 9:00 AM"],
    ["Last run", "14 hours ago", "Thu, Nov 19, 2026, 9:00 AM"],
  ]);
  // What changes as the minutes pass is kept from assistive technology, which reads the times.
  expect([...page(container)!.querySelectorAll("header dd [aria-hidden=true]")].map((one) => one.textContent)).toEqual([t("scheduledTasks.countdown.in", { duration: "10 hr" }), "14 hours ago"]);
  // The countdown moves with the shared clock, a minute at a time.
  await act(async () => void vi.advanceTimersByTime(TICK_MS * 2));
  expect(figures(container)[0]![1]).toBe("in 9 hr 59 min");
  held = [taskOf("t-new", { schedule: { kind: "manual" } })];
  const second = await mount();
  expect(withoutIsolates(page(second.container)!.querySelector("header p")!.textContent)).toContain("Manual only");
  expect(figures(second.container)).toEqual([["Next run", "None"], ["Last run", "Never"]]);
});

it("rules the Settings and Run history strip with the pane's groove, not a hairline", async () => {
  const { container } = await mount();
  const strip = page(container)!.querySelector('[role="tablist"]')!.parentElement!.closest<HTMLElement>("[class*='h-10']")!;
  expect(strip.classList.contains("groove-b")).toBe(true);
  expect(strip.className).not.toContain("hairline-b");
});

it("pins Save and Revert below the form's scroll, and Save and Cancel for a new task, and gives a new task no Run history", async () => {
  const { container } = await mount();
  const bar = (): HTMLElement => buttonNamed(page(container)!, "Save")!.parentElement!.parentElement!;
  expect(bar().closest("[class*=overflow]")).toBeNull();
  expect(bar().previousElementSibling?.querySelector("form")).not.toBeNull();
  expect(buttonNamed(bar(), "Revert")).toBeDefined();
  await press(named(sidebar(container), "New scheduled task"));
  expect(buttonNamed(bar(), "Cancel")).toBeDefined();
  expect(tabNamed(container, "Run history")).toBeUndefined();
});

it("keeps what was changed while Run history shows, takes the bar away there, and keeps the view as another task is chosen", async () => {
  held = [REPORT, taskOf("t-other", { launch: { title: "Other", compatibility: {} } })];
  const { container } = await mount();
  type(prompt(container), "Changed prompt");
  await showRuns(container);
  expect(buttonNamed(page(container)!, "Save")).toBeUndefined();
  expect(runsCard(container)).toBeDefined();
  await press(tabNamed(container, "Settings"));
  expect(prompt(container).value).toBe("Changed prompt");
  expect(buttonNamed(page(container)!, "Save")).toBeDefined();
  await showRuns(container);
  // The draft is still held while Run history shows, so choosing another task asks.
  await press(rows(container)[1]);
  await answer("Discard");
  expect(heading(container)).toBe("Other");
  expect(runsCard(container)).toBeDefined();
  expect(lastSent("list_scheduled_task_runs")).toEqual({ type: "list_scheduled_task_runs", task: "t-other" });
});

it("says a task has no runs yet", async () => {
  const { container } = await mount();
  await showRuns(container);
  expect(lastSent("list_scheduled_task_runs")).toEqual({ type: "list_scheduled_task_runs", task: REPORT.id });
  expect(runsCard(container)?.textContent).toContain("No runs yet");
});

it("lists the runs most recent first: when, the trigger and the session started, which opens it", async () => {
  heldRuns = {
    [REPORT.id]: [
      runOf("r-2", { kind: "started", session: fixSession.id, started_independent: false }, { trigger: "scheduled", ran_at: new Date(2026, 10, 19, 9, 0).getTime() }),
      runOf("r-1", { kind: "started", session: "s-gone", started_independent: true }, { trigger: "catch_up" }),
    ],
  };
  const { container } = await mount();
  await showRuns(container);
  const [latest, earlier] = runEntries(container);
  expect(withoutIsolates(latest.textContent)).toBe([
    "Thu, Nov 19, 2026, 9:00 AM",
    t("scheduledTasks.runs.trigger.scheduled"),
    t("scheduledTasks.runs.started", { session: fixSession.title! }),
  ].join(""));
  // A session no longer held says so, without a link; one started independent says why.
  expect(withoutIsolates(earlier.textContent)).toBe([
    "Wed, Nov 18, 2026, 9:00 AM",
    t("scheduledTasks.runs.trigger.catchUp"),
    t("scheduledTasks.runs.startedGone"),
    t("scheduledTasks.runs.startedIndependent"),
  ].join(""));
  expect(earlier.querySelector("button")).toBeNull();
  await press(latest.querySelector("button")!);
  expect(opened).toHaveBeenCalledWith(fixSession);
});

it("words a failed run from its code, with its reason behind Details", async () => {
  heldRuns = { [REPORT.id]: [runOf("r-1", { kind: "failed", code: "some_future_failure", params: {}, message: "spawn failed: no such file" })] };
  const { container } = await mount();
  await showRuns(container);
  const [failed] = runEntries(container);
  expect(failed.textContent).toContain("Run now");
  expect(failed.textContent).toContain(format("en", "scheduledTasks.runs.failed"));
  // Nothing of the reason is in the row: it is behind the Details button.
  expect(failed.querySelector("details")).toBeNull();
  expect(failed.textContent).not.toContain("spawn failed");
  expect(buttonNamed(failed, "Details")).toBeDefined();
});

it("adds a run the daemon records to the list", async () => {
  const { container, daemon } = await mount();
  await showRuns(container);
  await act(async () => applyDaemonEvent(daemon.store, { type: "scheduled_task_run_added", run: runOf("r-new", { kind: "started", session: fixSession.id, started_independent: false }) }));
  expect(runEntries(container)).toHaveLength(1);
  expect(runsCard(container)?.textContent).not.toContain("No runs yet");
});

it("shows and enters times in the daemon's zone, naming it where the window's own differs", async () => {
  // Chatham is 13:45 ahead of UTC in November, a zone no test machine runs in.
  zone = "Pacific/Chatham";
  fakeTimers({ now: EVENING });
  const at = Date.UTC(2027, 10, 20, 0, 0);
  held = [{ ...REPORT, schedule: { kind: "once", run_at: at }, next_run_at: at }];
  const { container } = await mount();
  expect(withoutIsolates(rows(container)[0].textContent)).toContain("Next run Sat, Nov 20, 2027, 1:45 PM GMT+13:45");
  expect(meta(rows(container)[0])).toContain("Nov 20, 1:45 PM");
  expect(withoutIsolates(page(container)!.querySelector("header")!.textContent)).toContain(format("en", "scheduledTasks.header.zone", { zone: "Pacific/Chatham" }));
  expect(shownDateTime(page(container)!)).toBe("11 20 2027 1 45 PM");
  enterDateTime(page(container)!, [2027, 11, 21, 8, 0]);
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("update_scheduled_task")).toMatchObject({ schedule: { kind: "once", run_at: Date.UTC(2027, 10, 20, 18, 15) } });
});

it("defaults a project task to reporting directly to the user and saves the hub session chosen", async () => {
  const { container } = await mount();
  await press(named(sidebar(container), "New scheduled task"));
  expect(pickerNamed("Report to")).toBeUndefined();
  await choose("Project", "Website");
  const picker = pickerNamed("Report to");
  expect(withoutIsolates(picker.textContent)).toBe("Me");
  await press(picker);
  const options = optionElements().map((one) => withoutIsolates(one.textContent) ?? "");
  expect(options).toHaveLength(2);
  expect(options[0]).toBe("Me");
  expect(options[1]).toContain("Hub");
  await press(optionElements()[1]);
  type(prompt(container), "Tidy the backlog");
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("create_scheduled_task")).toMatchObject({ project_id: site.id, launch: { bound_to: hub.id } });

  // Back at a workspace target, there is nothing to report to, so nothing is saved of it.
  await press(named(sidebar(container), "New scheduled task"));
  await choose("Project", "Website");
  await press(pickerNamed("Report to"));
  await press(optionElements()[1]);
  await choose("Project", "None (hub session)");
  expect(pickerNamed("Report to")).toBeUndefined();
  type(prompt(container), "Check the logs");
  await press(buttonNamed(page(container)!, "Save"));
  const second = lastSent("create_scheduled_task") as Extract<ClientRequestBody, { type: "create_scheduled_task" }>;
  expect(second.project_id).toBeUndefined();
  expect(second.launch).not.toHaveProperty("bound_to");
});

it("leaves a new task's form with Cancel, saving nothing and showing the task that was selected", async () => {
  const { container } = await mount();
  await press(named(sidebar(container), "New scheduled task"));
  expect(heading(container)).toBe("New scheduled task");
  expect(buttonNamed(page(container)!, "Save")).toBeDefined();
  expect(buttonNamed(page(container)!, "Revert")).toBeUndefined();
  type(prompt(container), "Something typed");
  await press(buttonNamed(page(container)!, "Cancel"));
  expect(lastSent("create_scheduled_task")).toBeUndefined();
  expect(heading(container)).toBe("Morning report");
});

it("shows what is wrong with the prompt only once it was edited and left, and a blank one counts as none", async () => {
  const { container } = await mount();
  type(prompt(container), "   ");
  await act(async () => {});
  expect(page(container)!.textContent).not.toContain("Enter a prompt.");
  act(() => prompt(container).focus());
  act(() => prompt(container).blur());
  expect(page(container)!.textContent).toContain("Enter a prompt.");
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("update_scheduled_task")).toBeUndefined();
  expect(document.activeElement).toBe(prompt(container));
  type(prompt(container), "Back again");
  await act(async () => {});
  expect(page(container)!.textContent).not.toContain("Enter a prompt.");
});

it("refuses a one-off in the past when it is made, and focuses its field", async () => {
  const { container } = await mount();
  await press(named(sidebar(container), "New scheduled task"));
  type(prompt(container), "Remind me");
  await choose("Runs", "Once");
  enterDateTime(page(container)!, [2020, 1, 1, 10, 0]);
  await press(buttonNamed(page(container)!, "Save"));
  expect(page(container)!.textContent).toContain(format("en", "scheduledTasks.form.runAt.past"));
  expect(document.activeElement).toBe(segmentOf(page(container)!, "month"));
  expect(lastSent("create_scheduled_task")).toBeUndefined();

  enterDateTime(page(container)!, [2999, 1, 1, 10, 0]);
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("create_scheduled_task")).toMatchObject({ schedule: { kind: "once", run_at: new Date(2999, 0, 1, 10, 0).getTime() } });
});

it("saves a one-off whose time has passed with its other fields changed, leaving its schedule out", async () => {
  held = [taskOf("t-ran", { launch: { title: "Reminder", compatibility: {} }, schedule: { kind: "once", run_at: new Date(2020, 0, 1, 10, 0).getTime() } })];
  const { container } = await mount();
  expect(page(container)!.textContent).not.toContain(format("en", "scheduledTasks.form.runAt.past"));
  type(prompt(container), "Another reminder");
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: "t-ran", prompt: "Another reminder" });
});

it("changes a saved task's schedule: the kind, and the time of day", async () => {
  const { container } = await mount();
  await choose("Runs", "Weekdays");
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: REPORT.id, schedule: { kind: "weekdays", time: { hour: 9, minute: 0 } } });
  typeSegment(segmentOf(page(container)!, "hour"), "07");
  typeSegment(segmentOf(page(container)!, "minute"), "30");
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: REPORT.id, schedule: { kind: "weekdays", time: { hour: 7, minute: 30 } } });
});

it("counts a time of day with a segment cleared as empty, says so once the field is left, and refuses to save it", async () => {
  const { container } = await mount();
  clearSegment(segmentOf(page(container)!, "minute"));
  expect(page(container)!.textContent).not.toContain("Enter a time.");
  await act(async () => (document.activeElement as HTMLElement).blur());
  expect(page(container)!.textContent).toContain("Enter a time.");
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("update_scheduled_task")).toBeUndefined();
  expect(document.activeElement).toBe(segmentOf(page(container)!, "hour"));
});

it("puts Name before Workspace and Project when editing and creating a task", async () => {
  fakeTimers({ now: EVENING });
  const { container } = await mount();
  const checkOrder = () => {
    const workspacePicker = pickerNamed("Workspace");
    expect(nameField(container).compareDocumentPosition(workspacePicker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(workspacePicker.compareDocumentPosition(pickerNamed("Project")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  };
  checkOrder();
  await press(named(sidebar(container), "New scheduled task"));
  checkOrder();
  act(() => void vi.advanceTimersToNextFrame());
  expect(document.activeElement).toBe(nameField(container));
  expect(withoutIsolates(nameField(container).placeholder)).toBe("Main session");
  await choose("Project", "Website");
  expect(withoutIsolates(nameField(container).placeholder)).toBe("Website session");
  type(nameField(container), "Daily report");
  await choose("Workspace", "Spare");
  expect(nameField(container).value).toBe("Daily report");
  expect(withoutIsolates(nameField(container).placeholder)).toBe("Spare session");
});

it("lists the selected workspace's projects after None, and puts Project back to none as the workspace changes", async () => {
  const { container } = await mount();
  await press(named(sidebar(container), "New scheduled task"));
  expect(withoutIsolates(pickerNamed("Workspace").textContent)).toContain("Main");
  expect(withoutIsolates(pickerNamed("Project").textContent)).toContain("None (hub session)");
  await press(pickerNamed("Project"));
  expect(optionElements().map((one) => withoutIsolates(one.textContent))).toEqual(["None (hub session)", "Website"]);
  await press(optionElements()[1]);
  expect(pickerNamed("Report to")).toBeDefined();
  await choose("Workspace", "Spare");
  expect(withoutIsolates(pickerNamed("Project").textContent)).toContain("None (hub session)");
  expect(pickerNamed("Report to")).toBeUndefined();
  await press(pickerNamed("Project"));
  expect(optionElements().map((one) => withoutIsolates(one.textContent))).toEqual(["None (hub session)", "Garage"]);
  await press(optionElements()[1]);
  type(prompt(container), "Tidy the garage");
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("create_scheduled_task")).toMatchObject({ workspace_id: spare.id, project_id: garage.id });
});

it("moves a saved task to a project, naming the workspace and the project", async () => {
  const { container } = await mount();
  await choose("Project", "Website");
  await press(buttonNamed(page(container)!, "Save"));
  // The workspace did not change, so only the project is sent.
  expect(lastSent("update_scheduled_task")).toMatchObject({ task: REPORT.id, project_id: site.id });
  expect(lastSent("update_scheduled_task")).not.toHaveProperty("workspace_id");
});

const asking = () => document.body.querySelector<HTMLElement>('[role="alertdialog"]');
const answer = (name: string) => press(buttonNamed(asking()!, name));

it("asks before what was changed and not saved is dropped when another task is chosen, and keeps it on Keep editing", async () => {
  held = [REPORT, taskOf("t-other", { launch: { title: "Other", compatibility: {} } })];
  const { container } = await mount();
  type(prompt(container), "Not saved");
  await press(rows(container)[1]);
  expect(asking()!.textContent).toContain(format("en", "unsavedChanges.message"));
  expect(heading(container)).toBe("Morning report");
  await answer("Keep editing");
  expect(asking()).toBeNull();
  expect(prompt(container).value).toBe("Not saved");
});

it("shows the other task once Discard is answered, with nothing sent", async () => {
  held = [REPORT, taskOf("t-other", { launch: { title: "Other", compatibility: {} } })];
  const { container } = await mount();
  type(prompt(container), "Not saved");
  await press(rows(container)[1]);
  await answer("Discard");
  expect(asking()).toBeNull();
  expect(heading(container)).toBe("Other");
  await press(rows(container)[0]);
  expect(asking()).toBeNull();
  expect(prompt(container).value).toBe(REPORT.prompt);
  expect(lastSent("update_scheduled_task")).toBeUndefined();
});

it("asks nothing for an untouched form, the task already shown, Revert, or Cancel of a new task", async () => {
  held = [REPORT, taskOf("t-other", { launch: { title: "Other", compatibility: {} } })];
  const { container } = await mount();
  await press(rows(container)[1]);
  expect(asking()).toBeNull();
  await press(rows(container)[0]);
  type(prompt(container), "Not saved");
  await press(rows(container)[0]);
  expect(asking()).toBeNull();
  await press(buttonNamed(page(container)!, "Revert"));
  expect(prompt(container).value).toBe(REPORT.prompt);

  await press(named(sidebar(container), "New scheduled task"));
  expect(asking()).toBeNull();
  // Asking for the form already open changes nothing, and Cancel is the user's own discard, whatever was typed.
  await press(named(sidebar(container), "New scheduled task"));
  type(prompt(container), "Draft");
  await press(buttonNamed(page(container)!, "Cancel"));
  expect(asking()).toBeNull();
  expect(heading(container)).toBe("Morning report");
});

it("asks before a new task's form with something typed is replaced by another task, and keeps the draft on Keep editing", async () => {
  held = [REPORT, taskOf("t-other", { launch: { title: "Other", compatibility: {} } })];
  const { container } = await mount();
  await press(named(sidebar(container), "New scheduled task"));
  type(prompt(container), "Draft");
  await press(rows(container)[1]);
  expect(asking()).not.toBeNull();
  await answer("Keep editing");
  expect(prompt(container).value).toBe("Draft");
  await press(rows(container)[1]);
  await answer("Discard");
  expect(heading(container)).toBe("Other");
});

it("creates a task that is off with it off from the start", async () => {
  const { container } = await mount();
  await press(named(sidebar(container), "New scheduled task"));
  type(prompt(container), "Tidy the backlog");
  await press(named(page(container)!, "Enabled"));
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("create_scheduled_task")).toMatchObject({ enabled: false });
  expect(lastSent("set_scheduled_task_enabled")).toBeUndefined();
  expect(rows(container)[1].textContent).toContain("Off");
});

it("shows the automatic-archiving switch before Advanced in the task form", async () => {
  const { container } = await mount();
  await choose("Agent", "Codex");
  const form = page(container)!;
  const archive = named(form, "Archive sessions automatically")!;
  const advanced = buttonNamed(form, "Advanced")!;
  expect(archive.compareDocumentPosition(advanced) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("creates a task that archives its sessions with the switch on, and sends nothing of it with the switch off", async () => {
  const { container } = await mount();
  await press(named(sidebar(container), "New scheduled task"));
  type(prompt(container), "Tidy the backlog");
  expect((named(page(container)!, "Archive sessions automatically") as HTMLInputElement).checked).toBe(false);
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("create_scheduled_task")).not.toHaveProperty("auto_archive");
  expect(lastSent("create_scheduled_task")).not.toHaveProperty("script");

  await press(named(sidebar(container), "New scheduled task"));
  type(prompt(container), "Tidy the backlog again");
  await press(named(page(container)!, "Archive sessions automatically"));
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("create_scheduled_task")).toMatchObject({ auto_archive: true });
});

it("saves the automatic-archiving switch of a saved task alone, and makes the form dirty and revertable like any field", async () => {
  const { container } = await mount();
  const archive = () => named(page(container)!, "Archive sessions automatically") as HTMLInputElement;
  const save = () => buttonNamed(page(container)!, "Save");
  expect(archive().checked).toBe(false);
  expect(isDisabled(save())).toBe(true);
  await press(archive());
  expect(isDisabled(save())).toBe(false);
  await press(buttonNamed(page(container)!, "Revert"));
  expect(archive().checked).toBe(false);
  expect(isDisabled(save())).toBe(true);

  await press(archive());
  await press(save());
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: REPORT.id, auto_archive: true });
  expect(lastSent("set_scheduled_task_enabled")).toBeUndefined();
  expect(archive().checked).toBe(true);
  expect(isDisabled(save())).toBe(true);
});

it("shows a task that archives its sessions with the switch on, and leaves the switch alone when another part is edited", async () => {
  held = [{ ...REPORT, auto_archive: true }];
  const { container } = await mount();
  expect((named(page(container)!, "Archive sessions automatically") as HTMLInputElement).checked).toBe(true);
  type(prompt(container), "Summarise last week");
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: REPORT.id, prompt: "Summarise last week" });
});

it("keeps a task when its deletion is cancelled", async () => {
  const { container } = await mount();
  await press(named(page(container)!, "Delete Morning report"));
  await press(buttonNamed(modal()!, "Cancel"));
  expect(modal()).toBeUndefined();
  expect(lastSent("delete_scheduled_task")).toBeUndefined();
  expect(rows(container)).toHaveLength(1);
});

it("raises an error alert when Run now is refused, and lets it be asked again", async () => {
  runAnswer = async () => {
    throw daemonError("daemon_shutting_down", {});
  };
  const { container } = await mount();
  const runNow = () => named(page(container)!, "Run now: Morning report");
  await press(runNow());
  expect(errorAlerts.getSnapshot().map((alert) => alert.title)).toEqual([format("en", "scheduledTasks.runFailedTitle")]);
  expect(isDisabled(runNow())).toBe(false);
});

it("words a failed run of a known code in the application's own words", async () => {
  heldRuns = { [REPORT.id]: [runOf("r-1", { kind: "failed", code: "account_disabled", params: { agent: "Codex", account: "Work" }, message: "raw daemon text" })] };
  const { container } = await mount();
  await showRuns(container);
  const [failed] = runEntries(container);
  expect(failed.textContent).toContain(format("en", "scheduledTasks.runs.failed"));
  // The reason and its remedy are behind Details, not written into the row.
  expect(withoutIsolates(failed.textContent)).not.toContain("is disabled, so a session cannot be opened on it.");
  expect(buttonNamed(failed, "Details")).toBeDefined();
});

it("names no zone where the daemon's is the window's own", async () => {
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  fakeTimers({ now: EVENING });
  held = [{ ...REPORT, next_run_at: new Date(2026, 10, 20, 9, 0).getTime() }];
  const { container } = await mount();
  expect(page(container)!.querySelector("header")!.textContent).not.toContain("Times are in");
  expect(withoutIsolates(rows(container)[0].textContent)).toContain("Next run Fri, Nov 20, 2026, 9:00 AM");
  expect(withoutIsolates(rows(container)[0].textContent)).not.toContain("GMT");
});

it("saves the agent picked, and Revert puts the pickers back to what the task holds", async () => {
  held = [taskOf("t-agent", { launch: { agent: "claude", account: null, compatibility: {} } })];
  const { container } = await mount();
  const save = () => buttonNamed(page(container)!, "Save");
  const agentPicker = () => pickerNamed("Agent");
  const before = withoutIsolates(agentPicker().textContent);
  expect(isDisabled(save())).toBe(true);

  await choose("Agent", "Codex");
  expect(withoutIsolates(agentPicker().textContent)).not.toBe(before);
  expect(isDisabled(save())).toBe(false);
  await press(buttonNamed(page(container)!, "Revert"));
  expect(withoutIsolates(agentPicker().textContent)).toBe(before);
  expect(isDisabled(save())).toBe(true);

  await choose("Agent", "Codex");
  await press(save());
  expect(lastSent("update_scheduled_task")).toMatchObject({ task: "t-agent", launch: { agent: "codex" } });
});

/** The header card's figures: each one's label, value and note, without the bidi isolates. */
const figureRows = (container: ParentNode) => [...page(container)!.querySelectorAll("header dl > div")].map((one) => [...one.querySelectorAll("dt, dd > *")].map((part) => withoutIsolates(part.textContent)));
const minuteField = (container: ParentNode) => page(container)!.querySelector<HTMLInputElement>(`${partSelector.numberFieldGroup} input`)!;
const menuItems = () => [...document.body.querySelectorAll<HTMLElement>("[role=menuitem]")].map((item) => item.textContent?.trim());

it("shows the exact time of the next run in the countdown's tooltip, and opens none on an Off task's mark", async () => {
  await tooltipsCooledDown();
  fakeTimers({ now: EVENING });
  held = [
    { ...REPORT, next_run_at: new Date(2026, 10, 20, 9, 0).getTime() },
    taskOf("t-off", { launch: { title: "Dormant", compatibility: {} }, enabled: false }),
  ];
  const { container } = await mount();
  onTestFinished(closeOpenTooltip);
  const [report, dormant] = rows(container);
  const mark = (row: HTMLElement) => row.querySelector<HTMLElement>("[data-task-when]")!;
  enter(mark(dormant));
  act(() => void vi.advanceTimersByTime(CONTROL_TOOLTIP_DELAY_MS));
  expect(mark(dormant).textContent).toBe("Off");
  expect(openTooltip()).toBeNull();
  leave(mark(dormant));
  enter(mark(report));
  act(() => void vi.advanceTimersByTime(CONTROL_TOOLTIP_DELAY_MS));
  expect(withoutIsolates(openTooltip()?.textContent)).toBe("Fri, Nov 20, 2026, 9:00 AM");
});

it("offers Run now, Disable and Delete in an enabled task's row menu and Enable in a disabled one's, and asks before deleting from it", async () => {
  held = [REPORT, taskOf("t-off", { launch: { title: "Dormant", compatibility: {} }, enabled: false })];
  const { container } = await mount();
  await press(named(sidebar(container), "Actions for scheduled task Morning report"));
  expect(menuItems()).toEqual(["Run now", "Disable", "Delete"]);
  await press(menuItem("Delete"));
  expect(lastSent("delete_scheduled_task")).toBeUndefined();
  expect(withoutIsolates(modal()!.textContent)).toContain("Morning report will be deleted.");
  await press(buttonNamed(modal()!, "Cancel"));
  expect(lastSent("delete_scheduled_task")).toBeUndefined();

  await press(named(sidebar(container), "Actions for scheduled task Dormant"));
  expect(menuItems()).toEqual(["Run now", "Enable", "Delete"]);
  await press(menuItem("Enable"));
  expect(lastSent("set_scheduled_task_enabled")).toEqual({ type: "set_scheduled_task_enabled", task: "t-off", enabled: true });
});

it("leaves the end of an enabled task's line empty with no next run, marks an Off task by words, and hides the line from assistive technology", async () => {
  fakeTimers({ now: EVENING });
  held = [
    { ...REPORT, schedule: { kind: "manual" } },
    taskOf("t-ran", { launch: { title: "Reminder", compatibility: {} }, schedule: { kind: "once", run_at: new Date(2020, 0, 1, 10, 0).getTime() } }),
    taskOf("t-off", { launch: { title: "Dormant", compatibility: {} }, enabled: false }),
    taskOf("t-next", { launch: { title: "Upcoming", compatibility: {} }, next_run_at: new Date(2026, 10, 20, 9, 0).getTime() }),
  ];
  const { container } = await mount();
  const [manual, ran, dormant, upcoming] = rows(container);
  expect(meta(manual)).toBe("Manual · Main");
  for (const row of [manual, ran]) {
    expect(when(row)).toBeUndefined();
    const description = withoutIsolates(row.querySelector(".sr-only")!.textContent)!;
    expect(description).not.toContain("Next run");
    expect(description).not.toContain("Off");
  }
  expect(when(dormant)).toBe("Off");
  expect(when(upcoming)).toBe(t("scheduledTasks.countdown.in", { duration: "10 hr" }));
  const line = (row: HTMLElement) => row.querySelector("[data-task-meta]")!.parentElement!;
  // No row's line is faded: its glyph and the word Off mark a task that is off.
  for (const row of [manual, ran, dormant, upcoming]) expect(line(row).className).not.toContain("disabled-opacity");
  for (const row of [manual, ran, dormant, upcoming]) {
    // The line is for the eye; the row is read by its description, which is not hidden.
    expect(row.querySelector("[data-task-meta]")!.getAttribute("aria-hidden")).toBe("true");
    expect(row.querySelector("[data-task-when]")?.getAttribute("aria-hidden") ?? "true").toBe("true");
    expect(row.querySelector(".sr-only")!.closest("[aria-hidden=true]")).toBeNull();
    // Besides its menu's, a row's only icon is its state's, which the row's name says.
    const icons = [...row.querySelectorAll("svg")].filter((icon) => icon.closest("button") === null);
    expect(icons).toHaveLength(1);
    expect(icons[0].closest("[data-task-state]")!.getAttribute("aria-hidden")).toBe("true");
  }
});

it.each([
  ["a workspace task", undefined, "Main", "Hub session in Main"],
  ["a project task", site.id, "Website", "Project session in Website"],
])("names %s's target in the header by %s to the eye and by the full sentence to assistive technology", async (_, project, shortName, sentence) => {
  held = [{ ...REPORT, project_id: project ?? null }];
  const { container } = await mount();
  const line = page(container)!.querySelector("header p")!;
  const shown = [...line.querySelectorAll("span")].find((one) => one.textContent === shortName)!;
  expect(shown.getAttribute("aria-hidden")).toBe("true");
  const spoken = line.querySelector(".sr-only")!;
  expect(withoutIsolates(spoken.textContent)).toBe(sentence);
  expect(spoken.closest("[aria-hidden=true]")).toBeNull();
});

it("says Off in the header's Next run for a task that is off, though it has a time stored", async () => {
  fakeTimers({ now: EVENING });
  held = [{ ...REPORT, enabled: false, next_run_at: new Date(2026, 10, 20, 9, 0).getTime() }];
  const { container } = await mount();
  expect(figureRows(container)[0]).toEqual(["Next run", "Off"]);
});

it("marks the last run in the header by what came of it, and none while the runs say nothing", async () => {
  fakeTimers({ now: EVENING });
  const last = new Date(2026, 10, 19, 9, 0).getTime();
  const started = t("scheduledTasks.header.lastRun.started");
  const failed = t("scheduledTasks.runs.failed");
  held = [{ ...REPORT, last_run_at: last }];

  heldRuns = { [REPORT.id]: [runOf("r-1", { kind: "started", session: fixSession.id, started_independent: false })] };
  const ok = await mount();
  expect(named(page(ok.container)!, started)).toBeDefined();
  expect(named(page(ok.container)!, failed)).toBeUndefined();

  heldRuns = { [REPORT.id]: [runOf("r-2", { kind: "failed", code: "some_future_failure", params: {}, message: "no" }), runOf("r-1", { kind: "started", session: fixSession.id, started_independent: false })] };
  const bad = await mount();
  expect(named(page(bad.container)!, failed)).toBeDefined();
  expect(named(page(bad.container)!, started)).toBeUndefined();

  heldRuns = {};
  const none = await mount();
  expect(named(page(none.container)!, started)).toBeUndefined();
  expect(named(page(none.container)!, failed)).toBeUndefined();
  expect(figureRows(none.container)[1]![0]).toBe("Last run");
});

it("leads each run in the history with a mark of what came of it", async () => {
  heldRuns = {
    [REPORT.id]: [
      runOf("r-2", { kind: "failed", code: "some_future_failure", params: {}, message: "no" }),
      runOf("r-1", { kind: "started", session: fixSession.id, started_independent: false }),
    ],
  };
  const { container } = await mount();
  await showRuns(container);
  const [failed, started] = runEntries(container);
  expect(failed.querySelector("svg")?.classList.contains("lucide-circle-alert")).toBe(true);
  expect(started.querySelector("svg")?.classList.contains("lucide-circle-check")).toBe(true);
  expect(failed.querySelector("svg")?.closest("[aria-hidden=true]")).not.toBeNull();
});

it.each(["en", "zh-CN"] as const)("asks for the task directly in the prompt placeholder in %s", async (language) => {
  setLanguage(language);
  const { container } = await mount();
  const words = translatorFor(language);
  const expected = words("scheduledTasks.form.prompt.placeholder");
  expect(prompt(container).placeholder).toBe(expected);
});

it.each<[string, string[]]>([
  ["Once", ["Date and time"]],
  ["Every hour", ["Minute past the hour"]],
  ["Every day", ["Time"]],
  ["Weekdays", ["Time"]],
  ["Every week", ["Time", "Days"]],
  ["Every month", ["Time", "Day of month"]],
  ["Manual only", []],
])("offers %s these fields beside its kind and no others", async (kind, offered) => {
  const { container } = await mount();
  await choose("Runs", kind);
  const everyField = ["Date and time", "Minute past the hour", "Time", "Days", "Day of month"];
  const shown = (name: string) => name === "Days"
    ? ["Monday", "Sunday"].every((day) => [...page(container)!.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].some((input) => input.closest("label")?.textContent?.trim() === day))
    : [...page(container)!.querySelectorAll(partSelector.fieldLabel)].some((label) => label.textContent === name);
  expect(everyField.filter(shown)).toEqual(everyField.filter((name) => offered.includes(name)));
});

it("takes an hourly schedule's minute from 0 to 59, clamping what is typed, and saves it", async () => {
  const { container } = await mount();
  await choose("Runs", "Every hour");
  expect(minuteField(container).value).toBe("0");
  expect((named(page(container)!, "Decrease minute") as HTMLButtonElement).disabled).toBe(true);
  act(() => minuteField(container).focus());
  type(minuteField(container), "75");
  await act(async () => minuteField(container).blur());
  expect(minuteField(container).value).toBe("59");
  expect((named(page(container)!, "Increase minute") as HTMLButtonElement).disabled).toBe(true);
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: REPORT.id, schedule: { kind: "hourly", minute: 59 } });
});

it("shows the last-day note for days 29 to 31 of a monthly schedule only", async () => {
  fakeTimers({ now: EVENING });
  held = [{ ...REPORT, schedule: { kind: "monthly", day: 28, time: { hour: 9, minute: 0 } } }];
  const { container } = await mount();
  const note = t("scheduledTasks.form.day.description");
  expect(page(container)!.textContent).not.toContain(note);
  await press(named(page(container)!, "Increase day"));
  expect(minuteField(container).value).toBe("29");
  expect(page(container)!.textContent).toContain(note);
  await press(named(page(container)!, "Decrease day"));
  await press(named(page(container)!, "Decrease day"));
  expect(minuteField(container).value).toBe("27");
  expect(page(container)!.textContent).not.toContain(note);
});

it("saves a weekly schedule's chosen days in week order", async () => {
  held = [{ ...REPORT, schedule: { kind: "weekly", time: { hour: 9, minute: 0 }, days: ["monday"] } }];
  const { container } = await mount();
  const day = (name: string) => [...page(container)!.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].find((input) => input.closest("label")?.textContent?.trim() === name);
  await press(day("Friday"));
  await press(day("Wednesday"));
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: REPORT.id, schedule: { kind: "weekly", time: { hour: 9, minute: 0 }, days: ["monday", "wednesday", "friday"] } });
});

/** The Run history view's panel, once its tab is chosen. */
const runsCard = (container: ParentNode) => page(container)!.querySelector<HTMLElement>("[role=tabpanel][id$=runs]:not([hidden])");
const runEntries = (container: ParentNode) => [...(runsCard(container)?.querySelectorAll<HTMLElement>("li") ?? [])];
const tabNamed = (container: ParentNode, name: string) => [...page(container)!.querySelectorAll<HTMLElement>("[role=tab]")].find((tab) => tab.textContent === name);
const showRuns = (container: ParentNode) => press(tabNamed(container, "Run history"));

const nameField = (container: ParentNode) => page(container)!.querySelector<HTMLInputElement>("[data-task-name] input")!;
const saveButton = (container: ParentNode) => buttonNamed(page(container)!, "Save");
const AGENT_TASK = taskOf("t-agent", { launch: { title: "Morning report", agent: "claude", account: null, compatibility: {} } });

it("follows the agent another client gives a task while the user has changed no launch setting, leaving the form clean", async () => {
  held = [AGENT_TASK];
  const { container, daemon } = await mount();
  const before = withoutIsolates(pickerNamed("Agent").textContent);
  expect(before).not.toContain("Codex");
  await act(async () => applyDaemonEvent(daemon.store, { type: "scheduled_task_upserted", task: { ...AGENT_TASK, launch: { ...AGENT_TASK.launch, agent: "codex" } } }));
  expect(withoutIsolates(pickerNamed("Agent").textContent)).toContain("Codex");
  expect(isDisabled(saveButton(container))).toBe(true);
  // A save of something else sends nothing of the launch, which the user did not change.
  type(prompt(container), "Another prompt");
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: AGENT_TASK.id, prompt: "Another prompt" });
});

it("keeps the agent the user picked and the fields they edited when the task changes elsewhere, and follows the fields they did not", async () => {
  held = [AGENT_TASK];
  const { container, daemon } = await mount();
  await choose("Agent", "Codex");
  type(prompt(container), "My prompt");
  await act(async () => applyDaemonEvent(daemon.store, { type: "scheduled_task_upserted", task: { ...AGENT_TASK, prompt: "Their prompt", launch: { ...AGENT_TASK.launch, title: "Renamed elsewhere" } } }));
  expect(withoutIsolates(pickerNamed("Agent").textContent)).toContain("Codex");
  expect(prompt(container).value).toBe("My prompt");
  expect(nameField(container).value).toBe("Renamed elsewhere");
  expect(isDisabled(saveButton(container))).toBe(false);
});

it("sends project_id null for None (hub session) and the workspace only when it changed", async () => {
  held = [{ ...REPORT, project_id: site.id }];
  const { container } = await mount();
  await choose("Project", "None (hub session)");
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: REPORT.id, project_id: null });
  await choose("Workspace", "Spare");
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: REPORT.id, workspace_id: spare.id, project_id: null });
});

const WORK = accountOf("work", "codex", "Work", "/tmp/codex-work");
const ACCOUNT_TASK = taskOf("t-account", { launch: { title: "Morning report", agent: "codex", account: "work", compatibility: {} } });
const reading = (extra: Partial<AccountQuota>): AccountQuota => ({ agent: "codex", account: "work", fetched_at: 1, plan: null, email: null, windows: [], unavailable: null, ...extra });

it("blocks a save that names a turned-off account with the account field's message, and sends nothing", async () => {
  held = [ACCOUNT_TASK];
  heldAccounts = [{ ...WORK, disabled: true }];
  const { container } = await mount();
  // Untouched, the form saves nothing of the launch, so the account is not named.
  expect(page(container)!.textContent).not.toContain("is disabled");
  type(nameField(container), "Renamed");
  await act(async () => {});
  expect(withoutIsolates(page(container)!.textContent)).toContain(format("en", "accountChoice.disabled.refusal", { name: "Work" }));
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toBeUndefined();
});

it.each([
  ["signed out", reading({ unavailable: { code: "quota_not_signed_in", params: {}, message: "Not signed in" } })],
  ["used up", reading({ windows: [{ kind: "weekly", label: null, used_percent: 100, resets_at: Date.now() + 3_600_000, window_minutes: null }] })],
])("saves a task that names an account that is %s, which is left to the run", async (_, quota) => {
  held = [ACCOUNT_TASK];
  heldAccounts = [WORK];
  heldQuotas = [quota];
  const { container } = await mount();
  type(nameField(container), "Renamed");
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toMatchObject({ task: ACCOUNT_TASK.id, launch: { title: "Renamed", agent: "codex", account: "work" } });
});

it("drops the turned-off account's block once the task is moved to Automatic", async () => {
  held = [ACCOUNT_TASK];
  heldAccounts = [{ ...WORK, disabled: true }];
  const { container } = await mount();
  type(nameField(container), "Renamed");
  await act(async () => {});
  expect(withoutIsolates(page(container)!.textContent)).toContain(format("en", "accountChoice.disabled.refusal", { name: "Work" }));
  await choose("Agent", "Automatic");
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: ACCOUNT_TASK.id, launch: { title: "Renamed", compatibility: {} } });
});

it("never blocks a task that leaves the account to its target, whatever accounts are turned off", async () => {
  heldAccounts = [{ ...WORK, disabled: true }];
  const { container } = await mount();
  type(nameField(container), "Renamed");
  await press(saveButton(container));
  const update = lastSent("update_scheduled_task") as Extract<ClientRequestBody, { type: "update_scheduled_task" }>;
  expect(update.launch).toMatchObject({ title: "Renamed" });
  expect(update.launch).not.toHaveProperty("account");
});

it("shows a hub session to report to that no longer exists as none, leaves the form clean, and does not send it with a change of the name", async () => {
  held = [{ ...REPORT, project_id: site.id, launch: { title: "Morning report", bound_to: "s-gone", compatibility: {} } }];
  const { container } = await mount();
  expect(withoutIsolates(pickerNamed("Report to").textContent)).toBe("Me");
  expect(isDisabled(saveButton(container))).toBe(true);
  type(nameField(container), "Renamed");
  await press(saveButton(container));
  const update = lastSent("update_scheduled_task") as Extract<ClientRequestBody, { type: "update_scheduled_task" }>;
  expect(update.launch).toMatchObject({ title: "Renamed" });
  expect(update.launch).not.toHaveProperty("bound_to");
});

const FUTURE = taskOf("t-future", { launch: { title: "From the future", compatibility: {} }, schedule: { kind: "fortnightly", every: 2 } as unknown as ScheduledTask["schedule"] });
const KIND_LABELS = ["Once", "Every hour", "Every day", "Weekdays", "Every week", "Every month", "Every year", "Manual only"];

it("shows a task of a schedule kind this client does not know by its target alone, with an empty Runs select and no further field", async () => {
  held = [FUTURE];
  const { container } = await mount();
  const [row] = rows(container);
  expect(meta(row)).toBe("Main");
  expect(withoutIsolates(row.querySelector(".sr-only")!.textContent)).toBe("Hub session in Main");
  expect(withoutIsolates(page(container)!.querySelector("header p")!.textContent)).toBe("MainHub session in Main");
  expect(row.textContent).not.toContain("{");
  expect(page(container)!.textContent).not.toContain("{");
  const picker = withoutIsolates(pickerNamed("Runs").textContent)!;
  for (const label of KIND_LABELS) expect(picker).not.toContain(label);
  const labels = [...page(container)!.querySelectorAll(partSelector.fieldLabel)].map((label) => label.textContent);
  for (const field of ["Date and time", "Minute past the hour", "Time", "Days", "Day of month"]) expect(labels).not.toContain(field);
  expect(isDisabled(saveButton(container))).toBe(true);
});

it("saves a change of the prompt of a task of a schedule kind it does not know without a schedule, and a kind picked with one", async () => {
  held = [FUTURE];
  const { container } = await mount();
  type(prompt(container), "Another prompt");
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: FUTURE.id, prompt: "Another prompt" });
  await choose("Runs", "Every day");
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: FUTURE.id, schedule: { kind: "daily", time: { hour: 9, minute: 0 } } });
});

it("shows a failed listing of the tasks in the content area and as a row of the sidebar, each with its own visible Try again, raising no alert, and lists again on either", async () => {
  listFailing = true;
  const { container } = await mount();
  expect(errorAlerts.getSnapshot()).toEqual([]);
  expect(rows(container)).toEqual([]);
  const title = t("scheduledTasks.listFailedTitle");
  expect(sidebar(container).textContent).toContain(title);
  expect(page(container)!.textContent).toContain(title);
  const sidebarRetry = buttonNamed(sidebar(container), "Try again");
  expect(sidebarRetry).toBeDefined();
  expect(sidebarRetry!.closest("[hidden], [aria-hidden=true]")).toBeNull();
  expect(buttonNamed(page(container)!, "Try again")).toBeDefined();
  listFailing = false;
  sent.mockClear();
  await press(sidebarRetry);
  expect(lastSent("list_scheduled_tasks")).toBeDefined();
  expect(rows(container)).toHaveLength(1);
  expect(sidebar(container).textContent).not.toContain(title);
  expect(errorAlerts.getSnapshot()).toEqual([]);
});

it("lists the tasks again from the content area's Try again", async () => {
  listFailing = true;
  const { container } = await mount();
  listFailing = false;
  await press(buttonNamed(page(container)!, "Try again"));
  expect(rows(container)).toHaveLength(1);
  expect(heading(container)).toBe("Morning report");
});

it("shows a failed listing of a task's runs inside Run history with Try again, raising no alert, and lists them again", async () => {
  runsFailing = true;
  const { container } = await mount();
  await showRuns(container);
  expect(runsCard(container)!.textContent).toContain(t("scheduledTasks.runs.listFailedTitle"));
  expect(errorAlerts.getSnapshot()).toEqual([]);
  runsFailing = false;
  await press(buttonNamed(runsCard(container)!, "Try again"));
  expect(runsCard(container)!.textContent).toContain("No runs yet");
  expect(errorAlerts.getSnapshot()).toEqual([]);
});

it.each([
  ["a code it words", { kind: "failed", code: "account_disabled", params: { agent: "Codex", account: "Work" }, message: "raw daemon text" }, "is disabled, so a session cannot be opened on it."],
  ["a code it does not", { kind: "failed", code: "some_future_failure", params: {}, message: "spawn failed: no such file" }, "spawn failed: no such file"],
] as const)("opens a failed run's reason in the popover of its Details button, for %s", async (_, outcome, reason) => {
  heldRuns = { [REPORT.id]: [runOf("r-1", { ...outcome, params: { ...outcome.params } })] };
  const { container } = await mount();
  await showRuns(container);
  const [failed] = runEntries(container);
  expect(detailsButton(failed)).toBeDefined();
  expect(withoutIsolates(failed.textContent)).not.toContain(reason);
  const popover = openDetails(failed);
  expect(failed.contains(popover)).toBe(false);
  expect(withoutIsolates(popover.textContent)).toContain(reason);
});

it("offers New workspace where there is no workspace, and makes the sidebar's New scheduled task unavailable with its reason", async () => {
  noWorkspaces = true;
  held = [];
  const { container } = await mount();
  expect(page(container)!.textContent).toContain(t("scheduledTasks.noWorkspaces.description"));
  await press(buttonNamed(page(container)!, "New workspace"));
  expect(newWorkspace).toHaveBeenCalledTimes(1);
  const add = named(sidebar(container), "New scheduled task")!;
  expect(add.getAttribute("aria-disabled")).toBe("true");
  expect(document.getElementById(add.getAttribute("aria-describedby")!)?.textContent).toBe(t("scheduledTasks.noWorkspaces"));
  await press(add);
  expect(page(container)!.querySelector("form")).toBeNull();
});

it("does nothing for another task chosen while a new task's save is in flight, with Cancel unavailable then", async () => {
  held = [REPORT, taskOf("t-other", { launch: { title: "Other", compatibility: {} } })];
  let answerCreate!: () => void;
  createAnswer = () => new Promise<void>((resolve) => (answerCreate = resolve));
  const { container } = await mount();
  await press(named(sidebar(container), "New scheduled task"));
  type(prompt(container), "Tidy the backlog");
  await press(saveButton(container));
  expect(isDisabled(buttonNamed(page(container)!, "Cancel"))).toBe(true);
  await press(rows(container)[1]);
  expect(asking()).toBeNull();
  expect(heading(container)).toBe("New scheduled task");
  await act(async () => answerCreate());
  expect(heading(container)).toBe("Tidy the backlog");
});

it("hands focus to the Name field when Save or Revert disables itself under it, and to the page when Cancel ends a new task's form", async () => {
  const { container } = await mount();
  for (const name of ["Save", "Revert"]) {
    type(prompt(container), `Edited before ${name}`);
    act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true })));
    const button = buttonNamed(page(container)!, name)!;
    act(() => button.focus());
    expect(document.activeElement).toBe(button);
    await press(button);
    await act(async () => {});
    expect(document.activeElement, name).toBe(nameField(container));
    // A move the user did not make: the ring follows the last input, a key here.
    expect(document.activeElement!.hasAttribute("data-focus-visible"), name).toBe(true);
  }
  await press(named(sidebar(container), "New scheduled task"));
  const cancel = buttonNamed(page(container)!, "Cancel")!;
  act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true })));
  act(() => cancel.focus());
  await press(cancel);
  await act(async () => {});
  expect(document.activeElement).not.toBe(document.body);
  expect(page(container)!.contains(document.activeElement)).toBe(true);
  expect(document.activeElement!.hasAttribute("data-focus-visible")).toBe(true);
});

it("counts a time of day with a segment cleared as empty when Enter is pressed in a segment, so a save cannot read the time the field no longer shows", async () => {
  const { container } = await mount();
  clearSegment(segmentOf(page(container)!, "minute"));
  await act(async () => void segmentOf(page(container)!, "minute").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
  expect(segmentOf(page(container)!, "hour").matches(partSelector.blankSegment)).toBe(true);
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toBeUndefined();
  expect(page(container)!.textContent).toContain("Enter a time.");
});

it.each([
  ["update_scheduled_task", async (container: ParentNode) => type(prompt(container), "Changed prompt")],
  ["set_scheduled_task_enabled", async (container: ParentNode) => press(named(page(container)!, "Enabled"))],
] as const)("raises the error alert for a %s the daemon refuses, and keeps the draft to save again", async (kind, change) => {
  saveRefused = true;
  const { container } = await mount();
  await change(container);
  await press(saveButton(container));
  expect(lastSent(kind)).toBeDefined();
  expect(errorAlerts.getSnapshot().map((alert) => alert.title)).toEqual([t("scheduledTasks.form.saveFailedTitle")]);
  expect(isDisabled(saveButton(container))).toBe(false);
  if (kind === "update_scheduled_task") expect(prompt(container).value).toBe("Changed prompt");
  else expect((named(page(container)!, "Enabled") as HTMLInputElement).checked).toBe(false);
  acknowledgeAllAlerts();
  saveRefused = false;
  await press(saveButton(container));
  expect(isDisabled(saveButton(container))).toBe(true);
});

it("follows a change made elsewhere to a field the user edited back to its saved value, leaving the form clean", async () => {
  const { container, daemon } = await mount();
  const enabled = () => named(page(container)!, "Enabled") as HTMLInputElement;
  await press(enabled());
  await press(enabled());
  expect(isDisabled(saveButton(container))).toBe(true);
  await act(async () => applyDaemonEvent(daemon.store, { type: "scheduled_task_upserted", task: { ...REPORT, enabled: false } }));
  expect(enabled().checked).toBe(false);
  expect(isDisabled(saveButton(container))).toBe(true);
});

it("follows the launch another client changes when the user built it back to what the task held", async () => {
  // Without an account, which a change of agent leaves on Automatic.
  const task = taskOf("t-agent", { launch: { title: "Morning report", agent: "claude", compatibility: {} } });
  held = [task];
  const { container, daemon } = await mount();
  await choose("Agent", "Codex");
  await choose("Agent", "Claude");
  expect(isDisabled(saveButton(container))).toBe(true);
  await act(async () => applyDaemonEvent(daemon.store, { type: "scheduled_task_upserted", task: { ...task, launch: { ...task.launch, agent: "codex" } } }));
  expect(withoutIsolates(pickerNamed("Agent").textContent)).toContain("Codex");
  expect(isDisabled(saveButton(container))).toBe(true);
});

it("opens clean a one-off whose time is not on a whole minute, and one whose workspace or project the window does not hold yet", async () => {
  fakeTimers({ now: EVENING });
  held = [
    taskOf("t-once", { launch: { title: "Seconds", compatibility: {} }, schedule: { kind: "once", run_at: new Date(2026, 10, 25, 9, 0, 30).getTime() } }),
    taskOf("t-new", { workspace_id: "c-new", project_id: "p-new", launch: { title: "Elsewhere", compatibility: {} } }),
  ];
  const { container } = await mount();
  expect(isDisabled(saveButton(container))).toBe(true);
  await press(rows(container)[1]);
  expect(heading(container)).toBe("Elsewhere");
  expect(isDisabled(saveButton(container))).toBe(true);
  type(nameField(container), "Renamed");
  await press(saveButton(container));
  // Only what was changed is sent: the target the window cannot show is not moved.
  const update = lastSent("update_scheduled_task") as Extract<ClientRequestBody, { type: "update_scheduled_task" }>;
  expect(update.workspace_id).toBeUndefined();
  expect(update.project_id).toBeUndefined();
});

it("starts a new task on Automatic, which shows no account or launch setting, and saves the agent picked instead", async () => {
  const { container } = await mount();
  await press(named(sidebar(container), "New scheduled task"));
  expect(withoutIsolates(pickerNamed("Agent").textContent)).toContain("Automatic");
  expect(page(container)!.textContent).toContain(t("scheduledTasks.form.agent.automaticDescription"));
  expect(page(container)!.textContent).not.toContain("Advanced");
  await press(pickerNamed("Agent"));
  expect(withoutIsolates(optionElements()[0]!.textContent)).toBe("Automatic");
  await press(optionElements().find((one) => withoutIsolates(one.textContent)?.includes("Codex")));
  expect(page(container)!.textContent).not.toContain(t("scheduledTasks.form.agent.automaticDescription"));
  expect(page(container)!.textContent).toContain("Advanced");
  type(prompt(container), "Tidy the backlog");
  await press(saveButton(container));
  expect((lastSent("create_scheduled_task") as Extract<ClientRequestBody, { type: "create_scheduled_task" }>).launch).toEqual({ agent: "codex", compatibility: {} });
});

it("saves a task moved to Automatic without its agent, account and settings, and finds them again when the agent is picked back", async () => {
  held = [taskOf("t-auto", { launch: { title: "Report", agent: "claude", account: null, model: "sonnet", compatibility: {} } })];
  const { container } = await mount();
  await choose("Agent", "Automatic");
  expect(isDisabled(saveButton(container))).toBe(false);
  await choose("Agent", "Claude");
  expect(isDisabled(saveButton(container))).toBe(true);
  await choose("Agent", "Automatic");
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: "t-auto", launch: { title: "Report", compatibility: {} } });
});

it("keeps the model a task on Automatic holds, and Revert goes back to Automatic from an agent", async () => {
  held = [taskOf("t-auto", { launch: { title: "Report", model: "sonnet", compatibility: {} } })];
  const { container } = await mount();
  expect(isDisabled(saveButton(container))).toBe(true);
  await choose("Agent", "Codex");
  await press(buttonNamed(page(container)!, "Revert"));
  expect(withoutIsolates(pickerNamed("Agent").textContent)).toContain("Automatic");
  type(nameField(container), "Renamed");
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toMatchObject({ launch: { title: "Renamed", model: "sonnet", compatibility: {} } });
});

it("shows both pickers empty for a task whose account can no longer be picked, and saves it as it is until one is picked", async () => {
  held = [taskOf("t-gone", { launch: { title: "Gone", agent: "claude", account: "a-deleted", compatibility: {} } })];
  const { container } = await mount();
  expect(withoutIsolates(pickerNamed("Agent").textContent)).toContain("Choose an agent");
  expect(page(container)!.textContent).toContain("Choose an account");
  expect(page(container)!.textContent).toContain(t("scheduledTasks.form.agent.gone"));
  expect(isDisabled(saveButton(container))).toBe(true);
  type(prompt(container), "Another prompt");
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: "t-gone", prompt: "Another prompt" });
  await choose("Agent", "Codex");
  expect(withoutIsolates(pickerNamed("Agent").textContent)).toContain("Codex");
  expect(isDisabled(saveButton(container))).toBe(false);
});

it("drops the notice of an account that is gone once the task is moved to Automatic, which it can then be saved on", async () => {
  held = [taskOf("t-gone", { launch: { title: "Gone", agent: "claude", account: "a-deleted", compatibility: {} } })];
  const { container } = await mount();
  expect(page(container)!.textContent).toContain(t("scheduledTasks.form.agent.gone"));
  await choose("Agent", "Automatic");
  expect(page(container)!.textContent).not.toContain(t("scheduledTasks.form.agent.gone"));
  expect(page(container)!.textContent).not.toContain("Choose an account");
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: "t-gone", launch: { title: "Gone", compatibility: {} } });
});

it("follows a task given an agent, or left to each run, elsewhere while its form holds no edit", async () => {
  const automatic = taskOf("t-auto", { launch: { title: "Report", compatibility: {} } });
  held = [automatic];
  const { container, daemon } = await mount();
  const shown = () => withoutIsolates(pickerNamed("Agent").textContent);
  const change = (launch: ScheduledTask["launch"]) => act(async () => applyDaemonEvent(daemon.store, { type: "scheduled_task_upserted", task: { ...automatic, launch } }));
  expect(shown()).toContain("Automatic");
  await change({ title: "Report", agent: "codex", compatibility: {} });
  expect(shown()).toContain("Codex");
  expect(isDisabled(saveButton(container))).toBe(true);
  await change({ title: "Report", compatibility: {} });
  expect(shown()).toContain("Automatic");
  expect(isDisabled(saveButton(container))).toBe(true);
});

it("keeps a task that leaves its account to its target leaving it when another launch setting is changed", async () => {
  held = [taskOf("t-target", { launch: { title: "Target's account", agent: "claude", compatibility: {} } })];
  const { container } = await mount();
  await press(buttonNamed(page(container)!, "Advanced"));
  await choose("Model", "Sonnet");
  expect(isDisabled(saveButton(container))).toBe(false);
  await press(saveButton(container));
  const launch = (lastSent("update_scheduled_task") as Extract<ClientRequestBody, { type: "update_scheduled_task" }>).launch!;
  expect(launch.agent).toBe("claude");
  expect(launch).not.toHaveProperty("account");
  expect(launch.model).toBe("sonnet");
});

it.each([
  ["archived", oldHub],
  ["still starting", newHub],
])("shows a saved hub session to report to that is %s as that session, clean, and saves it with the launch", async (_, owner) => {
  held = [taskOf("t-owner", { project_id: site.id, launch: { title: "Owner", bound_to: owner.id, compatibility: {} } })];
  const { container } = await mount();
  expect(withoutIsolates(pickerNamed("Report to").textContent)).toContain(owner.title);
  // An archived session cannot take a run, which then starts without reporting: the option says so before Run history does.
  expect(withoutIsolates(pickerNamed("Report to").textContent)?.includes("Archived")).toBe(owner.status === "archived");
  expect(isDisabled(saveButton(container))).toBe(true);
  type(nameField(container), "Renamed");
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toMatchObject({ launch: { title: "Renamed", bound_to: owner.id } });
});

it("shows a session to report to that is not a hub session of the task's workspace as none, and does not save it", async () => {
  held = [taskOf("t-other-owner", { project_id: site.id, launch: { title: "Owner", bound_to: fixSession.id, compatibility: {} } })];
  const { container } = await mount();
  expect(withoutIsolates(pickerNamed("Report to").textContent)).toBe("Me");
  expect(isDisabled(saveButton(container))).toBe(true);
  type(nameField(container), "Renamed");
  await press(saveButton(container));
  expect((lastSent("update_scheduled_task") as Extract<ClientRequestBody, { type: "update_scheduled_task" }>).launch).not.toHaveProperty("bound_to");
});

it("hands focus from the pressed Try again of Run history, once the runs are listed, to the Run history tab", async () => {
  runsFailing = true;
  const { container } = await mount();
  await showRuns(container);
  runsFailing = false;
  const retry = buttonNamed(runsCard(container)!, "Try again")!;
  act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true })));
  act(() => retry.focus());
  await press(retry);
  await act(async () => {});
  expect(runsCard(container)!.textContent).toContain("No runs yet");
  const tab = page(container)!.querySelector<HTMLElement>("[role=tab][aria-selected=true]")!;
  expect(tab.textContent).toBe("Run history");
  expect(document.activeElement).toBe(tab);
  // The ring follows the last input, a key here.
  expect(tab.hasAttribute("data-focus-visible")).toBe(true);
});

it("keeps focus in the sidebar, on its first task, when the Try again of its failed listing succeeds", async () => {
  listFailing = true;
  const { container } = await mount();
  listFailing = false;
  const retry = buttonNamed(sidebar(container), "Try again")!;
  act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true })));
  act(() => retry.focus());
  await press(retry);
  await act(async () => {});
  expect(document.activeElement).toBe(rows(container)[0]);
  expect(document.activeElement!.hasAttribute("data-focus-visible")).toBe(true);
});

it("words a task of a schedule kind it does not know in the row's description, with the next run", async () => {
  fakeTimers({ now: EVENING });
  const at = new Date(2026, 10, 20, 9, 0).getTime();
  held = [{ ...FUTURE, next_run_at: at }, { ...FUTURE, id: "t-off", enabled: false }];
  const { container } = await mount();
  const [on, off] = rows(container);
  const target = t("scheduledTasks.form.target.hub", { workspace: main.name });
  expect(withoutIsolates(on.querySelector(".sr-only")!.textContent)).toBe(t("scheduledTasks.row.detailNextNoSchedule", { target, time: "Fri, Nov 20, 2026, 9:00 AM" }));
  expect(withoutIsolates(off.querySelector(".sr-only")!.textContent)).toBe(target);
});

it("keeps the error mark of a field edited and left while a save is in flight once the save is done", async () => {
  let answerUpdate!: () => void;
  updateAnswer = () => new Promise<void>((resolve) => (answerUpdate = resolve));
  const { container } = await mount();
  type(nameField(container), "Renamed");
  await press(saveButton(container));
  // The prompt is emptied and left while the save is out: the save's own clearing of the marks must not drop that.
  act(() => prompt(container).focus());
  type(prompt(container), "");
  act(() => prompt(container).blur());
  await act(async () => answerUpdate());
  expect(page(container)!.textContent).toContain("Enter a prompt.");
});

it("keeps a field the user typed back to its old value while this form's save was out, and the form dirty, once the save lands", async () => {
  let answerUpdate!: () => void;
  updateAnswer = () => new Promise<void>((resolve) => (answerUpdate = resolve));
  const { container } = await mount();
  type(prompt(container), "Saved prompt");
  await press(saveButton(container));
  type(prompt(container), REPORT.prompt);
  await act(async () => answerUpdate());
  expect(prompt(container).value).toBe(REPORT.prompt);
  expect(isDisabled(saveButton(container))).toBe(false);
});

it("keeps a launch setting the user changed back to its old value while this form's save was out, and the form dirty, once the save lands", async () => {
  held = [AGENT_TASK];
  let answerUpdate!: () => void;
  updateAnswer = () => new Promise<void>((resolve) => (answerUpdate = resolve));
  const { container } = await mount();
  const before = withoutIsolates(pickerNamed("Agent").textContent);
  await choose("Agent", "Codex");
  await press(saveButton(container));
  await choose("Agent", "Claude");
  await act(async () => answerUpdate());
  expect(withoutIsolates(pickerNamed("Agent").textContent)).toBe(before);
  expect(isDisabled(saveButton(container))).toBe(false);
});

it("keeps focus in the sidebar, on the header's unavailable New scheduled task, when the Try again of its failed listing succeeds with no task and no workspace", async () => {
  noWorkspaces = true;
  held = [];
  listFailing = true;
  const { container } = await mount();
  listFailing = false;
  const retry = buttonNamed(sidebar(container), "Try again")!;
  act(() => retry.focus());
  await press(retry);
  await act(async () => {});
  expect(document.activeElement).toBe(named(sidebar(container), "New scheduled task"));
});

it("keeps the prompt typed back and the agent picked back while a save of both was out, its reply arriving before its broadcast, and the form dirty", async () => {
  held = [AGENT_TASK];
  broadcastsLate = true;
  let answerUpdate!: () => void;
  updateAnswer = () => new Promise<void>((resolve) => (answerUpdate = resolve));
  const { container, daemon } = await mount();
  const agent = () => withoutIsolates(pickerNamed("Agent").textContent);
  const before = agent();
  type(prompt(container), "Saved prompt");
  await choose("Agent", "Codex");
  await press(saveButton(container));
  type(prompt(container), AGENT_TASK.prompt);
  await choose("Agent", "Claude");
  await act(async () => answerUpdate());
  // Answered while the store does not hold the change yet: what the user did stands.
  expect(prompt(container).value).toBe(AGENT_TASK.prompt);
  expect(agent()).toBe(before);
  await deliverBroadcasts(daemon);
  expect(prompt(container).value).toBe(AGENT_TASK.prompt);
  expect(agent()).toBe(before);
  expect(isDisabled(saveButton(container))).toBe(false);
  updateAnswer = async () => {};
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toMatchObject({ task: AGENT_TASK.id, prompt: AGENT_TASK.prompt, launch: { agent: "claude" } });
});

it("holds a form whose save is answered but not yet in the store, showing what was saved, and lets it go once it is", async () => {
  held = [REPORT, taskOf("t-other", { launch: { title: "Other", compatibility: {} } })];
  broadcastsLate = true;
  const { container, daemon } = await mount();
  type(prompt(container), "Saved prompt");
  await press(saveButton(container));
  expect(prompt(container).value).toBe("Saved prompt");
  await press(rows(container)[1]);
  expect(asking()).not.toBeNull();
  await answer("Keep editing");
  await deliverBroadcasts(daemon);
  expect(prompt(container).value).toBe("Saved prompt");
  expect(isDisabled(saveButton(container))).toBe(true);
  await press(rows(container)[1]);
  expect(asking()).toBeNull();
  expect(heading(container)).toBe("Other");
});

it("keeps what the first request of a save stored as saved and the refused Enabled as the user's, the first's broadcast arriving after the refusal", async () => {
  broadcastsLate = true;
  enableRefused = true;
  const { container, daemon } = await mount();
  const enabled = () => named(page(container)!, "Enabled") as HTMLInputElement;
  type(prompt(container), "Saved prompt");
  await press(enabled());
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: REPORT.id, prompt: "Saved prompt" });
  expect(lastSent("set_scheduled_task_enabled")).toEqual({ type: "set_scheduled_task_enabled", task: REPORT.id, enabled: false });
  expect(errorAlerts.getSnapshot().map((alert) => alert.title)).toEqual([t("scheduledTasks.form.saveFailedTitle")]);
  acknowledgeAllAlerts();
  expect(prompt(container).value).toBe("Saved prompt");
  expect(enabled().checked).toBe(false);
  await deliverBroadcasts(daemon);
  expect(prompt(container).value).toBe("Saved prompt");
  expect(enabled().checked).toBe(false);
  // The prompt is saved; Enabled is all that is left to save.
  enableRefused = false;
  broadcastsLate = false;
  sent.mockClear();
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toBeUndefined();
  expect(lastSent("set_scheduled_task_enabled")).toEqual({ type: "set_scheduled_task_enabled", task: REPORT.id, enabled: false });
  expect(isDisabled(saveButton(container))).toBe(true);
});

it("sends the prompt typed back to the task's value with a second Save pressed before the first landed, and ends on it, clean", async () => {
  broadcastsLate = true;
  const { container, daemon } = await mount();
  type(prompt(container), "Saved prompt");
  await press(saveButton(container));
  // The first save is answered; its broadcast has not arrived, so the store still holds the old prompt.
  type(prompt(container), REPORT.prompt);
  await act(async () => {});
  expect(isDisabled(saveButton(container))).toBe(false);
  sent.mockClear();
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: REPORT.id, prompt: REPORT.prompt });
  await deliverBroadcasts(daemon);
  expect(prompt(container).value).toBe(REPORT.prompt);
  expect(isDisabled(saveButton(container))).toBe(true);
});

it("keeps the agent picked when the save of it is refused, with Save still available", async () => {
  held = [AGENT_TASK];
  saveRefused = true;
  const { container } = await mount();
  await choose("Agent", "Codex");
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toMatchObject({ task: AGENT_TASK.id, launch: { agent: "codex" } });
  expect(errorAlerts.getSnapshot().map((alert) => alert.title)).toEqual([t("scheduledTasks.form.saveFailedTitle")]);
  acknowledgeAllAlerts();
  expect(withoutIsolates(pickerNamed("Agent").textContent)).toContain("Codex");
  expect(isDisabled(saveButton(container))).toBe(false);
});

// The script step.

const INLINE_SCRIPT = { source: { kind: "inline" as const, text: "git fetch\ngit status -sb" }, condition: "stdout_not_empty" as const, timeout_seconds: 600 };
const scriptTextField = (container: ParentNode) => page(container)!.querySelectorAll("textarea")[1] as HTMLTextAreaElement;
const timeoutField = (container: ParentNode) => [...page(container)!.querySelectorAll<HTMLInputElement>(`${partSelector.numberFieldGroup} input`)].at(-1)!;
const fieldNamed = (container: ParentNode, label: string) => [...page(container)!.querySelectorAll("label")].find((one) => one.textContent === label)!.control as HTMLInputElement | HTMLTextAreaElement;

it("shows no script fields until a script is chosen, and asks for the text of an inline one before saving", async () => {
  const { container } = await mount();
  await press(named(sidebar(container), "New scheduled task"));
  expect(page(container)!.textContent).toContain("Script");
  expect(pickerNamed("Source")).toBeDefined();
  expect(page(container)!.querySelectorAll("textarea")).toHaveLength(1);
  expect(page(container)!.textContent).not.toContain("Start a session");
  await choose("Source", "Script text");
  expect(page(container)!.querySelectorAll("textarea")).toHaveLength(2);
  expect(scriptTextField(container).classList.contains("font-mono")).toBe(true);
  type(prompt(container), "Look into it");
  await press(buttonNamed(page(container)!, "Save"));
  expect(page(container)!.textContent).toContain("Enter the script.");
  expect(document.activeElement).toBe(scriptTextField(container));
  expect(lastSent("create_scheduled_task")).toBeUndefined();
});

it("creates a task with an inline script, its condition and its timeout in the unit chosen", async () => {
  const { container } = await mount();
  await press(named(sidebar(container), "New scheduled task"));
  type(prompt(container), "Look into it");
  await choose("Source", "Script text");
  type(scriptTextField(container), "git fetch\ngit status -sb");
  // Ten minutes to start with; the unit changes what the number means.
  expect(timeoutField(container).value).toBe("10");
  await choose("Start a session", "When standard output is not empty");
  await choose("Timeout unit", "Hours");
  expect(timeoutField(container).value).toBe("10");
  await choose("Timeout unit", "Seconds");
  act(() => timeoutField(container).focus());
  type(timeoutField(container), "90");
  await act(async () => timeoutField(container).blur());
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("create_scheduled_task")).toMatchObject({ prompt: "Look into it", script: { source: { kind: "inline", text: "git fetch\ngit status -sb" }, condition: "stdout_not_empty", timeout_seconds: 90 } });
});

it("clamps a timeout typed above a day to the day", async () => {
  const { container } = await mount();
  await press(named(sidebar(container), "New scheduled task"));
  type(prompt(container), "Look into it");
  await choose("Source", "Script text");
  type(scriptTextField(container), "ls");
  await choose("Timeout unit", "Seconds");
  act(() => timeoutField(container).focus());
  type(timeoutField(container), "999999");
  await act(async () => timeoutField(container).blur());
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("create_scheduled_task")).toMatchObject({ script: { timeout_seconds: 86400 } });
});

it("creates a task with a file script, its path trimmed and its arguments one to a line, blank lines skipped", async () => {
  const { container } = await mount();
  await press(named(sidebar(container), "New scheduled task"));
  type(prompt(container), "Look into it");
  await choose("Source", "File");
  await press(buttonNamed(page(container)!, "Save"));
  expect(page(container)!.textContent).toContain(format("en", "scheduledTasks.form.script.path.required"));
  expect(lastSent("create_scheduled_task")).toBeUndefined();
  type(fieldNamed(container, "File path"), "  /usr/local/bin/check-disk ");
  type(fieldNamed(container, "Arguments"), "--verbose\n\n/var/data");
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("create_scheduled_task")).toMatchObject({ script: { source: { kind: "file", path: "/usr/local/bin/check-disk", args: ["--verbose", "/var/data"] }, condition: "always", timeout_seconds: 600 } });
});

it("makes the prompt optional while the script's condition is Never, and sends it blank", async () => {
  const { container } = await mount();
  await press(named(sidebar(container), "New scheduled task"));
  await choose("Source", "Script text");
  type(scriptTextField(container), "backup.sh");
  await press(buttonNamed(page(container)!, "Save"));
  expect(page(container)!.textContent).toContain("Enter a prompt.");
  expect(lastSent("create_scheduled_task")).toBeUndefined();
  await choose("Start a session", "Never, only run the script");
  expect(page(container)!.textContent).not.toContain("Enter a prompt.");
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("create_scheduled_task")).toMatchObject({ prompt: "", script: { condition: "never" } });
});

it("shows a saved task's script, sends it whole when a part changes, and null when it is removed", async () => {
  held = [{ ...REPORT, script: INLINE_SCRIPT }];
  const { container } = await mount();
  expect(scriptTextField(container).value).toBe("git fetch\ngit status -sb");
  expect(isDisabled(saveButton(container))).toBe(true);
  await choose("Start a session", "Always");
  expect(isDisabled(saveButton(container))).toBe(false);
  await press(buttonNamed(page(container)!, "Revert"));
  expect(isDisabled(saveButton(container))).toBe(true);
  await choose("Start a session", "Always");
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: REPORT.id, script: { ...INLINE_SCRIPT, condition: "always" } });
  await choose("Source", "None");
  expect(page(container)!.textContent).not.toContain("Start a session");
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: REPORT.id, script: null });
});

// The Arguments field cannot hold an argument with a line break or one of only whitespace; a session's tool can save them.
const FILE_SCRIPT = { source: { kind: "file" as const, path: "/usr/bin/true", args: ["first\nsecond", "", "--flag"] }, condition: "always" as const, timeout_seconds: 600 };

it.each([
  ["timeout", async (container: HTMLElement) => {
    act(() => timeoutField(container).focus());
    type(timeoutField(container), "11");
    await act(async () => timeoutField(container).blur());
  }, { timeout_seconds: 660 }],
  ["condition", async () => choose("Start a session", "When the exit code is 0"), { condition: "exit_code_zero" }],
  ["path", async (container: HTMLElement) => type(fieldNamed(container, "File path"), "/usr/bin/false"), { source: { ...FILE_SCRIPT.source, path: "/usr/bin/false" } }],
] as const)("keeps a file script's saved arguments exactly when only its %s changes", async (_part, edit, changed) => {
  held = [{ ...REPORT, script: FILE_SCRIPT }];
  const { container } = await mount();
  await edit(container);
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: REPORT.id, script: { ...FILE_SCRIPT, ...changed } });
});

it("saves a file script's arguments as the field reads them once the Arguments field itself is edited", async () => {
  held = [{ ...REPORT, script: FILE_SCRIPT }];
  const { container } = await mount();
  type(fieldNamed(container, "Arguments"), "first\nsecond\n\n--flag\n--more");
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toMatchObject({ script: { source: { kind: "file", path: "/usr/bin/true", args: ["first", "second", "--flag", "--more"] } } });
});

it("leaves a task's script out of a save that changes another part", async () => {
  held = [{ ...REPORT, script: INLINE_SCRIPT }];
  const { container } = await mount();
  type(prompt(container), "Summarise last week");
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: REPORT.id, prompt: "Summarise last week" });
});

it.each([
  [7200, "2", "Hours"],
  [600, "10", "Minutes"],
  [90, "90", "Seconds"],
])("shows a timeout of %i seconds as %s %s, the largest unit that holds it in whole numbers", async (seconds, value, unit) => {
  held = [{ ...REPORT, script: { ...INLINE_SCRIPT, timeout_seconds: seconds } }];
  const { container } = await mount();
  expect(timeoutField(container).value).toBe(value);
  expect(pickerNamed("Timeout unit")!.textContent).toContain(unit);
  expect(isDisabled(saveButton(container))).toBe(true);
});

it("names a task with a blank prompt and no name by its script: the first line of its text, or its file's name", async () => {
  held = [
    taskOf("t-inline", { prompt: "", script: { ...INLINE_SCRIPT, source: { kind: "inline", text: "\n  backup --all\nrest" }, condition: "never" } }),
    taskOf("t-file", { prompt: "", script: { source: { kind: "file", path: "/opt/tools/check-disk.sh", args: [] }, condition: "never", timeout_seconds: 600 } }),
  ];
  const { container } = await mount();
  expect(rows(container).map(nameOf)).toEqual(["backup --all, Enabled", "check-disk.sh, Enabled"]);
  expect(heading(container)).toBe("backup --all");
});

const outcomeOf = (extra: Partial<ScriptOutcome> = {}): ScriptOutcome => ({ end: { kind: "exited", code: 0 }, stdout_tail: "", stderr_tail: "", stdout_cut: false, stderr_cut: false, condition_held: true, ...extra });

it("shows a run's script outcome beside the run's own: the exit code and whether the condition held", async () => {
  heldRuns = {
    [REPORT.id]: [
      runOf("r-3", { kind: "started", session: fixSession.id, started_independent: false, script: outcomeOf() }),
      runOf("r-2", { kind: "started", session: fixSession.id, started_independent: false, script: outcomeOf({ end: { kind: "exited", code: null } }) }),
      runOf("r-1", { kind: "failed", code: "script_timed_out", params: { timeout_seconds: "600" }, message: "no", script: outcomeOf({ end: { kind: "timed_out" }, condition_held: false }) }),
    ],
  };
  const { container } = await mount();
  await showRuns(container);
  const [exited, signalled, timedOut] = runEntries(container);
  expect(exited.textContent).toContain(t("scheduledTasks.runs.script.summary", { end: t("scheduledTasks.runs.script.exited", { code: 0 }), condition: t("scheduledTasks.runs.script.conditionHeld") }));
  expect(signalled.textContent).toContain(t("scheduledTasks.runs.script.summary", { end: t("scheduledTasks.runs.script.signal"), condition: t("scheduledTasks.runs.script.conditionHeld") }));
  expect(timedOut.textContent).toContain(format("en", "scheduledTasks.runs.failed"));
  expect(timedOut.textContent).toContain(format("en", "scheduledTasks.runs.script.timedOut"));
  expect(timedOut.textContent).not.toContain(t("scheduledTasks.runs.script.conditionNotHeld"));
});

it("keeps the script's line on a run that failed after its script ran its course, and has none for a failure that came before a script", async () => {
  heldRuns = {
    [REPORT.id]: [
      runOf("r-2", { kind: "failed", code: "some_future_failure", params: {}, message: "no agent", script: outcomeOf({ end: { kind: "exited", code: 3 } }) }),
      runOf("r-1", { kind: "failed", code: "some_future_failure", params: {}, message: "no agent" }),
    ],
  };
  const { container } = await mount();
  await showRuns(container);
  const [after, before] = runEntries(container);
  expect(after.textContent).toContain(format("en", "scheduledTasks.runs.failed"));
  expect(after.textContent).toContain(t("scheduledTasks.runs.script.summary", { end: t("scheduledTasks.runs.script.exited", { code: 3 }), condition: t("scheduledTasks.runs.script.conditionHeld") }));
  expect(before.textContent).toContain(format("en", "scheduledTasks.runs.failed"));
  expect(before.textContent).not.toContain(t("scheduledTasks.runs.script.exited", { code: 3 }));
});

it("words a run whose script's condition did not hold as no failure, with a mark of its own, in the history and the header", async () => {
  fakeTimers({ now: EVENING });
  held = [{ ...REPORT, last_run_at: new Date(2026, 10, 19, 9, 0).getTime() }];
  heldRuns = { [REPORT.id]: [runOf("r-1", { kind: "condition_not_met", script: outcomeOf({ end: { kind: "exited", code: 1 }, condition_held: false }) })] };
  const { container } = await mount();
  expect(named(page(container)!, t("scheduledTasks.runs.conditionNotMet"))).toBeDefined();
  expect(named(page(container)!, t("scheduledTasks.runs.failed"))).toBeUndefined();
  await showRuns(container);
  const [entry] = runEntries(container);
  expect(entry.textContent).toContain(format("en", "scheduledTasks.runs.conditionNotMet"));
  expect(entry.textContent).toContain(t("scheduledTasks.runs.script.exited", { code: 1 }));
  expect(entry.querySelector("svg")?.classList.contains("lucide-circle-minus")).toBe(true);
  expect(entry.querySelector("svg")?.classList.contains("lucide-circle-alert")).toBe(false);
});

it("keeps a script's output and the reason it could not start behind a disclosure, with a note where the output was cut", async () => {
  heldRuns = {
    [REPORT.id]: [
      runOf("r-2", { kind: "failed", code: "script_could_not_start", params: { detail: "x" }, message: "no", script: outcomeOf({ end: { kind: "could_not_start", message: "No such file or directory" }, condition_held: false }) }),
      runOf("r-1", { kind: "started", session: fixSession.id, started_independent: false, script: outcomeOf({ stdout_tail: "three files changed\n", stdout_cut: true, stderr_tail: "warning: x" }) }),
    ],
  };
  const { container } = await mount();
  await showRuns(container);
  const [couldNot, started] = runEntries(container);
  expect(couldNot.textContent).toContain(format("en", "scheduledTasks.runs.script.couldNotStart"));
  const reason = buttonNamed(couldNot, "Why it could not start")!;
  expect(reason.getAttribute("aria-expanded")).toBe("false");
  await press(reason);
  expect(reason.getAttribute("aria-expanded")).toBe("true");
  expect(couldNot.textContent).toContain("No such file or directory");
  const output = buttonNamed(started, "Script output")!;
  expect(output.getAttribute("aria-expanded")).toBe("false");
  await press(output);
  expect(output.getAttribute("aria-expanded")).toBe("true");
  expect(started.textContent).toContain("Standard output");
  expect(started.textContent).toContain(format("en", "scheduledTasks.runs.script.cut"));
  expect(started.textContent).toContain("three files changed");
  expect(started.textContent).toContain("Standard error");
  expect(started.textContent).toContain("warning: x");
  // A stream that wrote nothing has no block; one that was not cut has no note.
  expect(started.textContent?.match(/Earlier output was cut/g)).toHaveLength(1);
});

it("marks a task as running on its row and in its header while its script executes, and not otherwise", async () => {
  held = [{ ...REPORT, script_running: true }, taskOf("t-quiet", { prompt: "Quiet task" })];
  const { container } = await mount();
  const [running, quiet] = rows(container);
  expect(running.querySelector('[data-task-state="running"]')).not.toBeNull();
  expect(nameOf(running)).toBe("Morning report, Running");
  expect(quiet.querySelector('[data-task-state="running"]')).toBeNull();
  expect(page(container)!.querySelector("header")!.textContent).toContain("Running");
  await press(quiet);
  expect(page(container)!.querySelector("header")!.textContent).not.toContain("Running");
});

it("folds a row's menu away as a session row's, leaving its width to the name", async () => {
  held = [REPORT, taskOf("t-other", { prompt: "Other" })];
  const { container } = await mount();
  const slot = named(sidebar(container), "Actions for scheduled task Other")!.closest('[class*="transition-[opacity,max-width]"]')!;
  for (const folded of ["max-w-0", "overflow-hidden", "opacity-0"]) expect(slot.classList.contains(folded), folded).toBe(true);
});

it.each([
  ["enabled", { enabled: true }, "Enabled", "lucide-alarm-clock"],
  ["off", { enabled: false }, "Off", "lucide-alarm-clock-off"],
  ["running", { enabled: true, script_running: true }, "Running", undefined],
  ["running while it is off", { enabled: false, script_running: true }, "Running", undefined],
] as const)("leads the row of a task that is %s with its state's glyph, in a tooltip and the row's name too", async (_, fields, words, glyph) => {
  await tooltipsCooledDown();
  held = [taskOf("t-one", { launch: { title: "Report", compatibility: {} }, ...fields })];
  const { container } = await mount();
  onTestFinished(closeOpenTooltip);
  const [row] = rows(container);
  expect(nameOf(row)).toBe(`Report, ${words}`);
  const mark = row.querySelector<HTMLElement>("[data-task-state]")!;
  expect(mark.classList.contains("size-4")).toBe(true);
  expect(mark.querySelector(partSelector.spinner) !== null).toBe(glyph === undefined);
  if (glyph) expect(mark.querySelector("svg")!.classList.contains(glyph)).toBe(true);
  // The glyph comes before the name, which has one colour whatever the state.
  const title = [...row.querySelectorAll<HTMLElement>("span")].find((one) => one.textContent === "Report" && one.classList.contains("font-medium"))!;
  expect(mark.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(title.classList.contains("text-app-muted")).toBe(false);
  // Off stays at the line's end, and is read once: in the name, or in the description where the name says Running.
  const off = !fields.enabled;
  expect(when(row)).toBe(off ? "Off" : undefined);
  expect(withoutIsolates(row.querySelector(".sr-only")!.textContent)!.endsWith("Off")).toBe(off && words === "Running");

  fakeTimers({ beforeDrain: closeOpenTooltip });
  enter(mark);
  act(() => void vi.advanceTimersByTime(CONTROL_TOOLTIP_DELAY_MS));
  expect(openTooltip()?.textContent).toBe(words);
});

it.each([
  ["starting", true],
  ["working", true],
  ["idle", false],
  ["archived", false],
] as const)("marks a task whose run's session is %s as running: %s", async (status, marked) => {
  held = [{ ...REPORT, run_sessions: [fixSession.id] }];
  const daemon = daemonOver();
  daemon.store.setState((state) => ({ sessions: new Map(state.sessions).set(fixSession.id, { ...fixSession, status }) }));
  let container!: HTMLElement;
  await act(async () => {
    container = mountHost(<LanguageProvider><Harness /></LanguageProvider>, { daemon });
  });
  expect(rows(container)[0].querySelector('[data-task-state="running"]') !== null).toBe(marked);
});

it("follows the session of a run as it starts working and goes idle", async () => {
  held = [{ ...REPORT, run_sessions: [fixSession.id] }];
  const daemon = daemonOver();
  let container!: HTMLElement;
  await act(async () => {
    container = mountHost(<LanguageProvider><Harness /></LanguageProvider>, { daemon });
  });
  const marked = () => rows(container)[0].querySelector('[data-task-state="running"]') !== null;
  const setStatus = (status: Session["status"]) => act(async () => daemon.store.setState((state) => ({ sessions: new Map(state.sessions).set(fixSession.id, { ...fixSession, status }) })));
  expect(marked()).toBe(false);
  await setStatus("working");
  expect(marked()).toBe(true);
  expect(page(container)!.querySelector("header")!.textContent).toContain("Running");
  await setStatus("idle");
  expect(marked()).toBe(false);
  expect(page(container)!.querySelector("header")!.textContent).not.toContain("Running");
});

it("opens a task from a daemon that sends no automatic-archiving switch clean, with the switch off", async () => {
  held = [{ ...REPORT, auto_archive: undefined as never }];
  const { container } = await mount();
  expect((named(page(container)!, "Archive sessions automatically") as HTMLInputElement).checked).toBe(false);
  expect(isDisabled(saveButton(container))).toBe(true);
});

it.each([false, true])("keeps the archiving rules in help when automatic archiving is %s", async (enabled) => {
  const { container } = await mount();
  const form = page(container)!;
  if (enabled) await press(named(form, "Archive sessions automatically"));
  const row = form.querySelector("[data-task-offered=archive]")!;
  expect(row.querySelector("[data-setting-description]")?.textContent).toBe(
    enabled ? format("en", "scheduledTasks.form.autoArchive.descriptionOn") : format("en", "scheduledTasks.form.autoArchive.descriptionOff"),
  );
  await press(named(row, "About automatic session archiving"));
  const help = document.querySelector('[role="dialog"][aria-label="About automatic session archiving"]')?.textContent;
  expect(help).toContain(t("scheduledTasks.form.autoArchive.help"));
});

/** The names of the labels the page's form shows. */
const labelsOf = (container: ParentNode) => [...page(container)!.querySelectorAll(partSelector.fieldLabel)].map((label) => label.textContent);
const dayInput = (container: ParentNode) => page(container)!.querySelector<HTMLInputElement>(`${partSelector.numberFieldGroup} input`)!;

it("offers Every year between Every month and Manual only", async () => {
  const { container } = await mount();
  await press(pickerNamed("Runs"));
  const labels = optionElements().map((one) => withoutIsolates(one.textContent));
  expect(labels).toEqual(KIND_LABELS);
  expect(labels.indexOf("Every year")).toBe(labels.indexOf("Every month") + 1);
  expect(labels.indexOf("Manual only")).toBe(labels.indexOf("Every year") + 1);
  await press(optionElements().find((one) => withoutIsolates(one.textContent) === "Every year"));
  expect(page(container)).not.toBeNull();
});

it("creates an every-year task on today's month and day, with the day capped at the month's longest length and clamped as the month changes", async () => {
  fakeTimers({ now: EVENING });
  const { container } = await mount();
  await press(named(sidebar(container), "New scheduled task"));
  type(prompt(container), "Renew the licences");
  await choose("Runs", "Every year");
  // The test's evening is Thursday, Nov 19.
  expect(withoutIsolates(pickerNamed("Month").textContent)).toContain("November");
  expect(dayInput(container).value).toBe("19");
  expect(labelsOf(container)).toEqual(expect.arrayContaining(["Month", "Day", "Time"]));
  expect(labelsOf(container)).not.toContain("Day of month");

  // January holds 31 days, and a day past February's 29 is clamped to it when February is picked.
  await choose("Month", "January");
  for (let step = 0; step < 12; step++) await press(named(page(container)!, "Increase day"));
  expect(dayInput(container).value).toBe("31");
  expect((named(page(container)!, "Increase day") as HTMLButtonElement).disabled).toBe(true);
  await choose("Month", "February");
  expect(dayInput(container).value).toBe("29");
  expect((named(page(container)!, "Increase day") as HTMLButtonElement).disabled).toBe(true);
  expect(page(container)!.textContent).toContain(format("en", "scheduledTasks.form.day.descriptionLeap", { date: "February 29", fallback: "February 28" }));
  // April ends on the 30th; a day below its end is kept.
  await choose("Month", "April");
  expect(dayInput(container).value).toBe("29");
  await press(named(page(container)!, "Increase day"));
  expect(dayInput(container).value).toBe("30");
  expect((named(page(container)!, "Increase day") as HTMLButtonElement).disabled).toBe(true);
  expect(page(container)!.textContent).not.toContain(t("scheduledTasks.form.day.descriptionLeap", { date: "February 29", fallback: "February 28" }));
  await choose("Month", "March");
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("create_scheduled_task")).toMatchObject({ prompt: "Renew the licences", schedule: { kind: "yearly", month: 3, day: 30, time: { hour: 9, minute: 0 } } });
});

it("shows the leap-day note under the day a monthly task on day 31 is shown as when switched to Every year in February, and saves that day", async () => {
  fakeTimers({ now: new Date(2026, 1, 10, 23, 0) });
  held = [{ ...REPORT, schedule: { kind: "monthly", day: 31, time: { hour: 9, minute: 0 } } }];
  const { container } = await mount();
  await choose("Runs", "Every year");
  expect(withoutIsolates(pickerNamed("Month").textContent)).toContain("February");
  expect(dayInput(container).value).toBe("29");
  expect(page(container)!.textContent).toContain(format("en", "scheduledTasks.form.day.descriptionLeap", { date: "February 29", fallback: "February 28" }));
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: REPORT.id, schedule: { kind: "yearly", month: 2, day: 29, time: { hour: 9, minute: 0 } } });
});

it("shows no leap-day note under February 28 of an every-year task", async () => {
  fakeTimers({ now: new Date(2026, 1, 10, 23, 0) });
  held = [{ ...REPORT, schedule: { kind: "yearly", month: 2, day: 28, time: { hour: 9, minute: 0 } } }];
  const { container } = await mount();
  expect(dayInput(container).value).toBe("28");
  expect(page(container)!.textContent).not.toContain(t("scheduledTasks.form.day.descriptionLeap", { date: "February 29", fallback: "February 28" }));
});

it.each(["en", "de", "ja", "ar"] as const)("builds the leap-day note from the dates as %s writes them", async (language) => {
  setLanguage(language);
  held = [{ ...REPORT, schedule: { kind: "yearly", month: 2, day: 29, time: { hour: 9, minute: 0 } } }];
  const { container } = await mount();
  const text = withoutIsolates(page(container)!.textContent)!;
  expect(text).toContain(formatMonthDay(language, 2, 29, "long"));
  expect(text).toContain(formatMonthDay(language, 2, 28, "long"));
  expect(text).not.toMatch(/\{(date|fallback)\}/);
  if (language === "en") expect(text).toContain(format("en", "scheduledTasks.form.day.descriptionLeap", { date: "February 29", fallback: "February 28" }));
});

it("shows a saved every-year task's month, day and time, and saves a changed month alone", async () => {
  fakeTimers({ now: EVENING });
  held = [{ ...REPORT, schedule: { kind: "yearly", month: 3, day: 15, time: { hour: 7, minute: 30 } } }];
  const { container } = await mount();
  expect(meta(rows(container)[0])).toBe("Yearly, Mar 15 7:30 AM · Main");
  expect(withoutIsolates(pickerNamed("Month").textContent)).toContain("March");
  expect(dayInput(container).value).toBe("15");
  expect(isDisabled(saveButton(container))).toBe(true);
  await choose("Month", "June");
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: REPORT.id, schedule: { kind: "yearly", month: 6, day: 15, time: { hour: 7, minute: 30 } } });
});

it("offers the catch-up windows with Off the start of a new task, sending nothing of it while it is off and the window chosen otherwise", async () => {
  const { container } = await mount();
  await press(named(sidebar(container), "New scheduled task"));
  type(prompt(container), "Tidy the backlog");
  expect(labelsOf(container)).toContain(format("en", "scheduledTasks.form.catchUp"));
  expect(withoutIsolates(pickerNamed("Catch up missed runs").textContent)).toContain("Off");
  await press(pickerNamed("Catch up missed runs"));
  expect(optionElements().map((one) => withoutIsolates(one.textContent))).toEqual(["Off", "1 hour", "6 hours", "12 hours", "24 hours", "3 days", "7 days"]);
  await press(optionElements().find((one) => withoutIsolates(one.textContent) === "Off"));
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("create_scheduled_task")).not.toHaveProperty("catch_up_hours");

  await press(named(sidebar(container), "New scheduled task"));
  type(prompt(container), "Tidy the backlog again");
  await choose("Catch up missed runs", "7 days");
  await press(buttonNamed(page(container)!, "Save"));
  expect(lastSent("create_scheduled_task")).toMatchObject({ catch_up_hours: 168 });
});

it("saves the catch-up window of a saved task alone, and makes the form dirty and revertable like any field", async () => {
  held = [{ ...REPORT, catch_up_hours: 6 }];
  const { container } = await mount();
  const shown = () => withoutIsolates(pickerNamed("Catch up missed runs").textContent);
  const save = () => buttonNamed(page(container)!, "Save");
  expect(shown()).toContain("6 hours");
  expect(isDisabled(save())).toBe(true);
  await choose("Catch up missed runs", "3 days");
  expect(isDisabled(save())).toBe(false);
  await press(buttonNamed(page(container)!, "Revert"));
  expect(shown()).toContain("6 hours");
  expect(isDisabled(save())).toBe(true);

  await choose("Catch up missed runs", "Off");
  await press(save());
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: REPORT.id, catch_up_hours: 0 });
  expect(lastSent("set_scheduled_task_enabled")).toBeUndefined();
  expect(shown()).toContain("Off");
  expect(isDisabled(save())).toBe(true);

  // Another part edited leaves the window out of the save.
  type(prompt(container), "Summarise last week");
  await press(save());
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: REPORT.id, prompt: "Summarise last week" });
});

it("hides the catch-up window for a manual-only task, and for a schedule of a kind this client does not know, showing it for every other kind", async () => {
  held = [{ ...REPORT, schedule: { kind: "manual" }, catch_up_hours: 24 }];
  const { container } = await mount();
  expect(labelsOf(container)).not.toContain(format("en", "scheduledTasks.form.catchUp"));
  for (const kind of ["Once", "Every hour", "Every day", "Weekdays", "Every week", "Every month", "Every year"]) {
    await choose("Runs", kind);
    expect(labelsOf(container), kind).toContain(format("en", "scheduledTasks.form.catchUp"));
  }
  await choose("Runs", "Manual only");
  expect(labelsOf(container)).not.toContain(format("en", "scheduledTasks.form.catchUp"));

  held = [FUTURE];
  const other = await mount();
  expect(labelsOf(other.container)).not.toContain(format("en", "scheduledTasks.form.catchUp"));
});

it("opens a task that carries no catch-up window clean, with it off", async () => {
  const { catch_up_hours: _none, ...older } = REPORT;
  held = [older as ScheduledTask];
  const { container } = await mount();
  expect(withoutIsolates(pickerNamed("Catch up missed runs").textContent)).toContain("Off");
  expect(isDisabled(saveButton(container))).toBe(true);
});

it("offers neither the Script group, automatic archiving nor the catch-up window against a daemon that does not send the script step's notification switch", async () => {
  unsentSettings = ["notify_scheduled_task_condition_not_met"];
  const { container } = await mount();
  const offered = () => ({
    script: pickerNamed("Source") !== undefined,
    archive: page(container)!.textContent!.includes("Archive sessions automatically"),
    catchUp: labelsOf(container).includes("Catch up missed runs"),
  });
  expect(offered()).toEqual({ script: false, archive: false, catchUp: false });
  expect(isDisabled(saveButton(container))).toBe(true);
  await press(named(sidebar(container), "New scheduled task"));
  expect(offered()).toEqual({ script: false, archive: false, catchUp: false });
  type(prompt(container), "Tidy the backlog");
  await press(buttonNamed(page(container)!, "Save"));
  const created = lastSent("create_scheduled_task");
  expect(created).toMatchObject({ prompt: "Tidy the backlog" });
  expect(created).not.toHaveProperty("script");
  expect(created).not.toHaveProperty("auto_archive");
  expect(created).not.toHaveProperty("catch_up_hours");
});

it.each([
  ["the Script group", (container: HTMLElement) => fieldNamed(container, "File path")],
  ["Archive sessions automatically", (container: HTMLElement) => page(container)!.querySelector<HTMLElement>("[data-task-offered=archive] input")!],
  ["Catch up missed runs", () => pickerNamed("Catch up missed runs")],
] as const)("hands focus in %s to the Name field when settings without the script step arrive", async (_control, focused) => {
  held = [{ ...REPORT, script: FILE_SCRIPT }];
  const { container, daemon } = await mount();
  act(() => focused(container).focus());
  expect(document.activeElement).toBe(focused(container));
  await act(async () => daemon.store.setState({ unsentSettings: ["notify_scheduled_task_condition_not_met"] }));
  expect(document.activeElement).toBe(nameField(container));
});

it("offers a new task the catch-up window from the daemon's settings, with no task listed", async () => {
  held = [];
  const { container } = await mount();
  await press(named(sidebar(container), "New scheduled task"));
  expect(labelsOf(container)).toContain(format("en", "scheduledTasks.form.catchUp"));
});

it("offers the Script group, automatic archiving and the catch-up window against a daemon that sends the script step's notification switch", async () => {
  unsentSettings = ["notify_scheduled_task_started"];
  const { container } = await mount();
  expect(pickerNamed("Source")).toBeDefined();
  expect(page(container)!.textContent).toContain(format("en", "scheduledTasks.form.autoArchive"));
  expect(labelsOf(container)).toContain(format("en", "scheduledTasks.form.catchUp"));
});

it("shows no value for a script condition or source kind this client does not know, keeps the condition in a save until one is picked, and never sends an unknown source", async () => {
  held = [{ ...REPORT, script: { ...INLINE_SCRIPT, condition: "from_a_newer_daemon" } }];
  const { container } = await mount();
  expect(pickerNamed("Start a session")!.textContent).not.toContain("Always");
  expect(isDisabled(saveButton(container))).toBe(true);
  type(prompt(container), "Changed");
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: REPORT.id, prompt: "Changed" });
  await choose("Start a session", "Never, only run the script");
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toMatchObject({ script: { condition: "never" } });

  held = [{ ...REPORT, script: { source: { kind: "from_a_newer_daemon" } as never, condition: "always", timeout_seconds: 600 } }];
  const other = await mount();
  expect(isDisabled(saveButton(other.container))).toBe(true);
  expect(page(other.container)!.textContent).not.toContain("Timeout");
});

it("has a placeholder for a file script's empty arguments", async () => {
  const { container } = await mount();
  await press(named(sidebar(container), "New scheduled task"));
  await choose("Source", "File");
  expect(fieldNamed(container, "Arguments").placeholder).toBe("No arguments");
  // The path's direction follows whether it holds a value (`ltrValue`, held by the primitive's test), so its
  // placeholder carries no fixed direction.
  expect(fieldNamed(container, "File path").getAttribute("dir")).toBeNull();
});

/** The account picker, named after whichever agent is chosen. */
const accountPicker = () => buttons().find((button) => [button.getAttribute("aria-label"), ...(button.getAttribute("aria-labelledby")?.split(" ") ?? []).map((id) => document.getElementById(id)?.textContent ?? "")].some((name) => withoutIsolates(name)?.endsWith(" account")))!;
const accountShown = () => withoutIsolates(accountPicker().textContent);
const pickAccount = async (option: string) => {
  await press(accountPicker());
  await press(optionElements().find((one) => withoutIsolates(one.textContent)?.includes(option)));
};
const launchSent = () => (lastSent("update_scheduled_task") as Extract<ClientRequestBody, { type: "update_scheduled_task" }>).launch;
const agentOnlyTask = (extra: Partial<ScheduledTask["launch"]> = {}) => taskOf("t-agent", { launch: { title: "Morning report", agent: "codex", compatibility: {}, ...extra } });

it("shows Automatic first and by default for a task that names an agent alone, also with one account", async () => {
  held = [agentOnlyTask()];
  const { container } = await mount();
  expect(accountShown()).toContain("Automatic");
  expect(page(container)!.textContent).toContain(t("scheduledTasks.form.account.automaticDescription"));
  expect(isDisabled(saveButton(container))).toBe(true);
  await press(accountPicker());
  expect(optionElements().map((one) => withoutIsolates(one.textContent))).toEqual([expect.stringContaining("Automatic"), expect.stringContaining("Default")]);
  // The description is for assistive technology alone, as the option's own.
  const description = document.getElementById(optionElements()[0]!.getAttribute("aria-describedby")!)!;
  expect(description.textContent).toBe(t("scheduledTasks.form.account.automaticDescription"));
  expect(description.classList.contains("sr-only")).toBe(true);
  await press(optionElements()[0]);
  type(nameField(container), "Renamed");
  await press(saveButton(container));
  expect(launchSent()).toEqual({ title: "Renamed", agent: "codex", compatibility: {} });
});

it.each([["the default account", null], ["an account", "work"]])("shows %s a task names, sends no launch for an edit of the prompt, and saves it unchanged with a new name", async (_, account) => {
  held = [agentOnlyTask({ account })];
  heldAccounts = [WORK];
  const { container } = await mount();
  expect(accountShown()).toContain(account === null ? "Default" : "Work");
  expect(page(container)!.textContent).not.toContain(t("scheduledTasks.form.account.automaticDescription"));
  type(prompt(container), "Another prompt");
  await press(saveButton(container));
  expect(lastSent("update_scheduled_task")).toEqual({ type: "update_scheduled_task", task: "t-agent", prompt: "Another prompt" });
  type(nameField(container), "Renamed");
  await press(saveButton(container));
  expect(launchSent()).toEqual({ title: "Renamed", agent: "codex", account, compatibility: {} });
});

it("saves the account picked over Automatic, the default one included, and none once Automatic is picked again", async () => {
  held = [agentOnlyTask()];
  const { container } = await mount();
  await pickAccount("Default");
  await press(saveButton(container));
  expect(launchSent()).toEqual({ title: "Morning report", agent: "codex", account: null, compatibility: {} });
  await pickAccount("Automatic");
  await press(saveButton(container));
  expect(launchSent()).toEqual({ title: "Morning report", agent: "codex", compatibility: {} });
});

it("restores the saved account after the agent goes to Automatic and back, and starts another agent on Automatic", async () => {
  held = [agentOnlyTask({ account: "work" })];
  heldAccounts = [WORK];
  const { container } = await mount();
  await choose("Agent", "Automatic");
  await choose("Agent", "Codex");
  expect(accountShown()).toContain("Work");
  expect(isDisabled(saveButton(container))).toBe(true);
  await choose("Agent", "Claude");
  expect(accountShown()).toContain("Automatic");
  await press(saveButton(container));
  expect(launchSent()).toEqual({ title: "Morning report", agent: "claude", compatibility: {} });
});

it("keeps the model editable on the account Automatic, without naming an account with it", async () => {
  held = [agentOnlyTask({ agent: "claude" })];
  const { container } = await mount();
  await press(buttonNamed(page(container)!, "Advanced"));
  await choose("Model", "Sonnet");
  await press(saveButton(container));
  expect(launchSent()).toEqual({ title: "Morning report", agent: "claude", model: "sonnet", compatibility: {} });
});

it("writes nothing stale back when Automatic is picked again after a save that named an agent", async () => {
  held = [taskOf("t-auto", { launch: { title: "Report", model: "sonnet", compatibility: {} } })];
  const { container } = await mount();
  await choose("Agent", "Codex");
  await press(saveButton(container));
  const saved = launchSent()!;
  expect(saved).toMatchObject({ agent: "codex" });
  await choose("Agent", "Automatic");
  await press(saveButton(container));
  expect(launchSent()).toEqual({ title: "Report", compatibility: {} });
});

it("hands focus to the agent picker when picking Automatic removes the Advanced section holding it", async () => {
  held = [agentOnlyTask()];
  const { container } = await mount();
  const advanced = buttonNamed(page(container)!, "Advanced")!;
  act(() => advanced.focus());
  expect(document.activeElement).toBe(advanced);
  held = [];
  await act(async () => pickerNamed("Agent").dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await press(optionElements().find((one) => withoutIsolates(one.textContent) === "Automatic"));
  expect(advanced.isConnected).toBe(false);
  expect(document.activeElement).toBe(pickerNamed("Agent"));
});

it("gives a failed run's Details the recovery and the way to manage accounts", async () => {
  heldRuns = { [REPORT.id]: [runOf("r-1", { kind: "failed", code: "no_usable_account", params: { accounts: JSON.stringify([{ agent: "Codex", account: "Work", cause: "disabled" }]) }, message: "raw" })] };
  const open = vi.fn();
  onTestFinished(registerSettingsLauncher(open));
  const { container } = await mount();
  await showRuns(container);
  await press(buttonNamed(runEntries(container)[0], "Details"));
  const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Details"]')!;
  expect(dialog.querySelector("[role=listitem]")!.textContent).toContain("Work");
  await press(buttonNamed(dialog, "Manage accounts"));
  expect(open).toHaveBeenCalledWith("accounts", { addAgent: undefined });
});

it("goes back to the account Automatic when the account picked and not saved is removed", async () => {
  held = [agentOnlyTask({ account: null })];
  heldAccounts = [WORK];
  const { container, daemon } = await mount();
  await pickAccount("Work");
  await act(async () => daemon.store.setState((state) => ({ settings: { ...state.settings, accounts: [] } })));
  expect(accountShown()).toContain("Automatic");
  await press(saveButton(container));
  expect(launchSent()).toEqual({ title: "Morning report", agent: "codex", compatibility: {} });
});

it("marks the agent Automatic with the robot and the account Automatic with the accounts' key", async () => {
  held = [agentOnlyTask()];
  await mount();
  expect(accountPicker().querySelector(".lucide-key-round")).not.toBeNull();
  await press(accountPicker());
  expect(optionElements()[0]!.querySelector(".lucide-key-round")).not.toBeNull();
  await press(optionElements()[0]!);
  await press(pickerNamed("Agent"));
  expect(optionElements()[0]!.querySelector(".lucide-bot")).not.toBeNull();
});

it("keeps the room of an icon in the list alone where the agent's accounts draw no usage bar", async () => {
  held = [agentOnlyTask({ account: null })];
  const { daemon } = await mount();
  await act(async () => daemon.store.setState((state) => ({ providers: state.providers.map((one) => (one.id === "codex" ? { ...one, quota_windows: { ...one.quota_windows, kinds: [] } } : one)) })));
  expect(accountPicker().querySelector("[data-icon-room]")).toBeNull();
  await press(accountPicker());
  expect(optionElements()[1]!.querySelector("[data-icon-room]")).not.toBeNull();
});
