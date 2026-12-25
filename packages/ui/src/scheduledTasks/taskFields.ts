import { applyCompatibility } from "../agents/launchCompatibility";
import type { LaunchOverrides } from "../agents/agentLaunchSettings";
import type { LaunchPreset } from "../dialogs/useLaunchChoice";
import type { Account, Agent, Schedule, ScheduledTask, ScheduledTaskLaunch, ScheduledTaskScript, Weekday } from "../protocol";
import { display, expandHome, type HostPaths, isHomeRelative } from "../format/hostPath";
import { sameValue } from "../values/sameValue";
import { isKnownScheduleKind, type ScheduleKind } from "../values/scheduleKind";
import { isKnownScriptSourceKind } from "../values/scriptCondition";
import { dayOfMonthAt, instantInputValue, maxDayOfMonth, monthAt, parseInstantInput, parseTimeInput, timeInputValue, WEEKDAYS } from "./scheduleText";
import { TIMEOUT_UNITS, timeoutParts, type TimeoutUnit } from "../format/duration";
import { argsOf, DEFAULT_TIMEOUT_SECONDS } from "./scriptText";

/** `OptionSelect`'s value for Report to's "None"; a session id is never this. */
export const NO_OWNER = "none";

/** `OptionSelect`'s value for Project's "None", which starts a console session; a project id is never this. */
export const NO_PROJECT = "none";

/** What the task form edits besides the agent and its launch settings, which the session dialog's launch choice holds
 * (`useLaunchChoice`). Each field is held as its control holds it, so a time being typed is kept as typed. */
export interface TaskFields {
  /** The console the task starts a session in. */
  consoleId: string;
  /** The project it starts a session in, or `NO_PROJECT` for a console session. */
  projectId: string;
  name: string;
  /** The console session a project task's session reports to, or `NO_OWNER`. */
  boundTo: string;
  prompt: string;
  /** The schedule's kind; `undefined` for a saved task whose kind this client does not know (a newer daemon's), which
   * the form shows as none picked and saves no schedule for until one is. */
  kind: ScheduleKind | undefined;
  /** A one-off's date and time, as a local date-and-time input holds it. */
  runAt: string;
  /** An hourly schedule's minute past the hour. */
  minute: number;
  /** A yearly schedule's month, 1 to 12. */
  month: number;
  /** A monthly or yearly schedule's day of the month, 1 to 31 (to the month's last day, for a yearly one). */
  day: number;
  /** The time of day of a daily, weekdays, weekly, monthly or yearly schedule, as a time input holds it. */
  time: string;
  /** A weekly schedule's days, in week order. */
  days: Weekday[];
  enabled: boolean;
  /** Whether the sessions a run starts are archived once their first turn ends. */
  autoArchive: boolean;
  /** How many hours old a missed run may be and still be made up; 0 for none. */
  catchUpHours: number;
  /** The script step: none, an inline script's text, or a file with arguments. The text, the path and the arguments are
   * each kept while another form is picked, so switching back finds what was typed. */
  scriptKind: ScriptKind;
  scriptText: string;
  scriptPath: string;
  /** A file script's arguments, one to a line, as the field holds them. */
  scriptArgs: string;
  /** The condition as the task holds it, which may be one this client does not know (a newer daemon's): the form shows
   * none picked and a save keeps it until one is picked. */
  scriptCondition: ScheduledTaskScript["condition"];
  /** The script's timeout as a number of `scriptTimeoutUnit`s. */
  scriptTimeout: number;
  scriptTimeoutUnit: TimeoutUnit;
}

/** The forms of script step the form offers; `none` is a task whose runs start the session at once. A saved task whose
 * script's source is of a kind this client does not know (a newer daemon's) is `unknown`: shown as none picked, and not
 * changed or sent until a known kind is picked. */
export type ScriptKind = "none" | "inline" | "file" | "unknown";

/** The catch-up windows the daemon takes, in hours (`CATCH_UP_HOURS` of the daemon's protocol), 0 for none. */
export const CATCH_UP_HOURS: readonly number[] = [0, 1, 6, 12, 24, 72, 168];

/** The time a new schedule starts at, until one is picked. */
const DEFAULT_TIME = { hour: 9, minute: 0 };

/** The fields as `task` holds them, or as a new task's start: a daily schedule at 9:00, a one-off at the next full hour
 * after `now`, a monthly or yearly schedule on the day (and month) `now` falls on, and a console session of `consoleId`. A schedule's other kinds start at their defaults, so switching to
 * one shows sensible values. A one-off's date and time and a new monthly or yearly schedule's day are read in `zone`, the daemon's (the window's own where
 * `undefined`). A saved task whose schedule is of a kind this client does not know has no kind, and the defaults. */
export function fieldsOf(task: ScheduledTask | undefined, consoleId: string | undefined, now: number, zone?: string, paths?: HostPaths): TaskFields {
  const nextHour = Math.ceil((now + 1) / 3_600_000) * 3_600_000;
  const schedule = task && isKnownScheduleKind(task.schedule.kind) ? task.schedule : undefined;
  const time = schedule && "time" in schedule ? schedule.time : DEFAULT_TIME;
  const script = task?.script;
  const timeout = timeoutParts(script?.timeout_seconds ?? DEFAULT_TIMEOUT_SECONDS);
  return {
    consoleId: task?.console_id ?? consoleId ?? "",
    projectId: task?.project_id ?? NO_PROJECT,
    name: task?.launch.title ?? "",
    boundTo: task?.project_id ? (task.launch.bound_to ?? NO_OWNER) : NO_OWNER,
    prompt: task?.prompt ?? "",
    kind: task ? schedule?.kind : "daily",
    runAt: instantInputValue(schedule?.kind === "once" ? schedule.run_at : nextHour, zone),
    minute: schedule?.kind === "hourly" ? schedule.minute : 0,
    month: schedule?.kind === "yearly" ? schedule.month : monthAt(now, zone),
    day: schedule?.kind === "monthly" || schedule?.kind === "yearly" ? schedule.day : dayOfMonthAt(now, zone),
    time: timeInputValue(time),
    days: schedule?.kind === "weekly" ? WEEKDAYS.filter((day) => schedule.days.includes(day)) : ["monday"],
    enabled: task?.enabled ?? true,
    autoArchive: task?.auto_archive ?? false,
    catchUpHours: task?.catch_up_hours ?? 0,
    scriptKind: !script ? "none" : isKnownScriptSourceKind(script.source.kind) ? script.source.kind : "unknown",
    scriptText: script?.source.kind === "inline" ? script.source.text : "",
    scriptPath: script?.source.kind === "file" ? shownPath(script.source.path, paths) : "",
    scriptArgs: script?.source.kind === "file" ? script.source.args.join("\n") : "",
    scriptCondition: script?.condition ?? "always",
    scriptTimeout: timeout.value,
    scriptTimeoutUnit: timeout.unit,
  };
}

/** A stored path as the form shows it: as the host's paths are (`display`, the home directory as `~`), but only where
 * `filePath` gives the stored path back from that, so a path stored with a literal `~` is shown as it is. */
function shownPath(stored: string, paths?: HostPaths): string {
  if (!paths) return stored;
  const shown = display(stored, paths);
  return filePath(shown, paths) === stored ? shown : stored;
}

/** A file script's path as it is saved: trimmed, and a leading `~` taken to the host's home directory where it is known, since
 * the daemon starts the file directly, with no shell to expand it. */
function filePath(shown: string, paths?: HostPaths): string {
  const path = shown.trim();
  return paths?.home && isHomeRelative(path, paths.style) ? expandHome(path, paths.home.replace(/[\\/]+$/, ""), paths.style) : path;
}

/** What `scriptOf` reads of a script whose source is of a kind this client does not know. */
export const UNKNOWN_SCRIPT = "unknown";

/** What is wrong with the script step the fields describe, by field; none when it can be saved. The timeout cannot be
 * out of the daemon's range, since its field is bounded by the unit it is in (`maxTimeout`). */
export function scriptProblems(fields: TaskFields): { text?: "missing"; path?: "missing" } {
  if (fields.scriptKind === "inline") return fields.scriptText.trim() === "" ? { text: "missing" } : {};
  if (fields.scriptKind === "file") return fields.scriptPath.trim() === "" ? { path: "missing" } : {};
  return {};
}

/** The script step the fields describe: `null` for none, `undefined` while its text or path is blank, and `UNKNOWN_SCRIPT`
 * for a source of a kind this client does not know, which stands for the saved one and is never sent. An inline script is
 * the text as written, a file's path trimmed and its leading `~` expanded to the host's home (`paths`). A file's arguments
 * are read from their field (`argsOf`), except while the field still shows `saved`'s arguments as `fieldsOf` writes them:
 * then they are `saved`'s own, since the field cannot hold an argument with a line break or one of only whitespace, and a
 * change to another part of the script must not rewrite arguments the user left alone. */
export function scriptOf(fields: TaskFields, paths?: HostPaths, saved?: ScheduledTaskScript | null): ScheduledTaskScript | null | typeof UNKNOWN_SCRIPT | undefined {
  if (fields.scriptKind === "none") return null;
  if (fields.scriptKind === "unknown") return UNKNOWN_SCRIPT;
  if (Object.keys(scriptProblems(fields)).length > 0) return undefined;
  return {
    source: fields.scriptKind === "inline" ? { kind: "inline", text: fields.scriptText } : { kind: "file", path: filePath(fields.scriptPath, paths), args: argsShown(fields.scriptArgs, saved) },
    condition: fields.scriptCondition,
    timeout_seconds: fields.scriptTimeout * TIMEOUT_UNITS[fields.scriptTimeoutUnit],
  };
}

/** The arguments the Arguments field's `text` stands for: `saved`'s file arguments where the field shows them unchanged,
 * else the field read one per line. */
function argsShown(text: string, saved: ScheduledTaskScript | null | undefined): string[] {
  const savedArgs = saved?.source.kind === "file" ? saved.source.args : undefined;
  return savedArgs && text === savedArgs.join("\n") ? savedArgs : argsOf(text);
}

/** Whether the script step may leave the prompt blank: its condition is Never, so no session is ever started. */
export function promptOptional(fields: Pick<TaskFields, "scriptKind" | "scriptCondition">): boolean {
  return fields.scriptKind !== "none" && fields.scriptCondition === "never";
}

/** What is wrong with the schedule the fields describe, by field; none when it can be saved. A one-off's time, read in
 * `zone`, must be in the future only while it is being changed (`checkPast`): a saved one-off whose time has passed
 * stays as it is. */
export function scheduleProblems(fields: TaskFields, now: number, checkPast: boolean, zone?: string): { runAt?: "missing" | "past"; time?: "missing"; days?: "missing" } {
  switch (fields.kind) {
    case "once": {
      const at = parseInstantInput(fields.runAt, zone);
      if (at === undefined) return { runAt: "missing" };
      return checkPast && at <= now ? { runAt: "past" } : {};
    }
    case "daily":
    case "weekdays":
    case "monthly":
    case "yearly":
      return parseTimeInput(fields.time) ? {} : { time: "missing" };
    case "weekly":
      return { ...(parseTimeInput(fields.time) ? {} : { time: "missing" as const }), ...(fields.days.length === 0 ? { days: "missing" as const } : {}) };
    default:
      return {};
  }
}

/** The schedule the fields describe, a one-off's date and time read in `zone`, or `undefined` while one of its fields
 * holds no value or no kind is picked. */
export function scheduleOf(fields: TaskFields, zone?: string): Schedule | undefined {
  const time = parseTimeInput(fields.time);
  switch (fields.kind) {
    case "once": {
      const at = parseInstantInput(fields.runAt, zone);
      return at === undefined ? undefined : { kind: "once", run_at: at };
    }
    case "hourly":
      return { kind: "hourly", minute: fields.minute };
    case "daily":
    case "weekdays":
      return time && { kind: fields.kind, time };
    case "monthly":
      return time && { kind: "monthly", day: fields.day, time };
    case "yearly":
      return time && { kind: "yearly", month: fields.month, day: Math.min(fields.day, maxDayOfMonth(fields.month)), time };
    case "weekly":
      return time && fields.days.length > 0 ? { kind: "weekly", time, days: fields.days } : undefined;
    case "manual":
      return { kind: "manual" };
    default:
      return undefined;
  }
}

/** The launch settings the form saves: the name, the agent and account (`choice`: the ones picked, or a saved task's own
 * while the user has picked none, which may leave either to the target at each run), the model, effort and
 * compatibility switches the user set (absent ones follow the target at each run), and for a project task the console
 * session it reports to. */
export function launchOf(fields: Pick<TaskFields, "name" | "boundTo">, choice: Pick<ScheduledTaskLaunch, "agent" | "account">, overrides: LaunchOverrides | undefined, projectTask: boolean): ScheduledTaskLaunch {
  const title = fields.name.trim();
  return {
    ...(title && { title }),
    ...(choice.agent !== undefined && { agent: choice.agent }),
    ...(choice.account !== undefined && { account: choice.account }),
    ...(overrides?.model !== undefined && { model: overrides.model }),
    ...(overrides?.effort !== undefined && { effort: overrides.effort }),
    compatibility: applyCompatibility({}, overrides?.compatibility),
    ...(projectTask && fields.boundTo !== NO_OWNER && { bound_to: fields.boundTo }),
  };
}

/** `launch` without the parts the form's other fields hold (the name and the console session to report to), which follow
 * the saved task on their own. */
function launchSettings(launch: ScheduledTaskLaunch): ScheduledTaskLaunch {
  const { title: _title, bound_to: _owner, ...rest } = launch;
  return rest;
}

/** Whether two launches save the same: a blank title is none, and a field left out is the same as one given as
 * `undefined`. */
export function sameLaunch(left: ScheduledTaskLaunch, right: ScheduledTaskLaunch): boolean {
  const plain = (launch: ScheduledTaskLaunch) =>
    Object.fromEntries(Object.entries({ ...launch, title: launch.title?.trim() || undefined }).filter(([, value]) => value !== undefined));
  return sameValue(plain(left), plain(right));
}

/** Whether two launches, either of them none, hold the same agent, account and launch settings, whatever their names and
 * the console sessions they report to. */
export function sameLaunchSettings(left: ScheduledTaskLaunch | undefined, right: ScheduledTaskLaunch | undefined): boolean {
  if (left === undefined || right === undefined) return left === right;
  return sameLaunch(launchSettings(left), launchSettings(right));
}

/** Whether each run of a task with `launch` picks the agent itself, the form's Automatic: the launch names neither an
 * agent nor an account. One that names an account alone keeps to that account's agent. */
export function isAutomaticLaunch(launch: Pick<ScheduledTaskLaunch, "agent" | "account">): boolean {
  return launch.agent === undefined && launch.account === undefined;
}

/** The agent of the account `launch` names, for a launch that names no agent; undefined where the launch names an
 * agent, leaves the agent to each run, names the default account (every agent has one) or an account that is gone. */
export function accountsAgent(launch: Pick<ScheduledTaskLaunch, "agent" | "account">, accounts: readonly Account[]): Agent | undefined {
  return launch.agent === undefined ? accounts.find((account) => account.id === launch.account)?.agent : undefined;
}

/** Where the launch choice of a saved launch starts: the agent and account it names, and the model, effort and switches
 * it holds; none for one that leaves the agent to each run (`isAutomaticLaunch`). One that names an account alone
 * starts on that account's agent, the default account being that of `targetAgent`, the agent its target resolves to.
 * One that names an agent with no account picks none: its account is the form's Automatic (`useTaskLaunch`). */
export function launchPresetOf(launch: ScheduledTaskLaunch | undefined, accounts: readonly Account[], targetAgent: Agent): LaunchPreset | undefined {
  if (!launch || isAutomaticLaunch(launch)) return undefined;
  return {
    choice: { agent: launch.agent ?? accountsAgent(launch, accounts) ?? targetAgent, account: launch.account },
    ...(launch.model !== undefined && { model: launch.model }),
    ...(launch.effort !== undefined && { effort: launch.effort }),
    compatibility: launch.compatibility,
  };
}
