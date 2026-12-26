// The per-agent settings of a workspace or a project as its dialog holds them: one `PerAgent` value
// per kind of setting, strings `null` while unset and compatibility maps holding only explicit values. The rules for
// putting an edit on the wire are the same for both and live here. A project's accounts are the exception, three-state
// rather than a string, and are held and diffed apart.

import type { Agent, ClientRequestBody, Launch, LaunchChange, PerAgent, ProjectAccount } from "../protocol";
import { changedCompatibility, withCompatibility } from "./launchCompatibility";

/** One agent's model and reasoning effort in a new record: a field left out, or blank, is the agent's own default. */
type LaunchSetting = NonNullable<NonNullable<Extract<ClientRequestBody, { type: "create_workspace" }>["launch"]>[Agent]>;

/** `value` for each of the `served` agents. */
function everyAgent<T>(served: readonly Agent[], value: (agent: Agent) => T): PerAgent<T> {
  return Object.fromEntries(served.map((agent) => [agent, value(agent)]));
}

/** What a dialog holds for each agent's account, taken from the stored record's `source`: `null`
 * where it holds none. */
export function readAccounts(source: PerAgent<string | null> | undefined, served: readonly Agent[]): PerAgent<string | null> {
  return everyAgent(served, (agent) => source?.[agent] ?? null);
}

/** What a dialog holds for each agent's model and effort, taken from the stored record's `source`,
 * with empty compatibility maps and `null` strings where it holds none. */
export function readLaunch(source: PerAgent<Launch> | undefined, served: readonly Agent[]): PerAgent<Launch> {
  return everyAgent(served, (agent) => ({ model: source?.[agent]?.model ?? null, effort: source?.[agent]?.effort ?? null, compatibility: source?.[agent]?.compatibility ?? {} }));
}

/** `values` with `agent`'s entry set to `value`: how a dialog puts one agent's account back to what the record holds. */
export function withAgent<T>(values: PerAgent<T>, agent: Agent, value: T): PerAgent<T> {
  return { ...values, [agent]: value };
}

/** A launch field edit, keeping each key paired with its permitted value. */
export type LaunchFieldEdit = [key: "model" | "effort", value: string | null] | [key: `compatibility.${string}`, value: boolean | null];

/** `values` with one agent's launch field changed, leaving its other fields intact. */
export function withLaunchField(values: PerAgent<Launch>, agent: Agent, ...[key, value]: LaunchFieldEdit): PerAgent<Launch> {
  const own = values[agent]!;
  if (key.startsWith("compatibility.")) {
    return withAgent(values, agent, { ...own, compatibility: withCompatibility(own.compatibility, key.slice("compatibility.".length), typeof value === "boolean" ? value : null) });
  }
  return withAgent(values, agent, { ...own, [key]: value });
}

/** Restore the launch field named by a record-version path from the latest stored launch. */
export function restoreLaunchField(values: PerAgent<Launch>, agent: Agent, source: Launch | undefined, key: string, setting: string): PerAgent<Launch> {
  if (key === "compatibility") return withLaunchField(values, agent, `compatibility.${setting}`, source?.compatibility[setting] ?? null);
  if (key === "model" || key === "effort") return withLaunchField(values, agent, key, source?.[key] ?? null);
  return values;
}

/** The agents' entries of `current` that differ from `initial`, what the dialog opened with, as
 * `change` makes them; `undefined` when none does. Every agent is compared, so an edit to an agent
 * no longer in view is kept, and an entry is sent only when it was touched, which leaves a stored
 * account reference that was since removed (shown as the default) alone until another account is
 * chosen. */
function changedPerAgent<T, C>(
  current: PerAgent<T>,
  initial: PerAgent<T>,
  change: (current: T, initial: T) => C | undefined,
): Partial<PerAgent<C>> | undefined {
  const changes: Partial<PerAgent<C>> = {};
  for (const agent of Object.keys(current)) {
    const changed = change(current[agent]!, initial[agent]!);
    if (changed !== undefined) changes[agent] = changed;
  }
  return Object.keys(changes).length > 0 ? changes : undefined;
}

/** The accounts of `current` to send, diffed against `initial`.
 *
 * On `"update"` a change back to unset is an explicit `null` (clear), never an omitted agent:
 * omitting it would leave the old value in place while the picker says otherwise. On `"create"`
 * nothing is stored yet, so what is sent is whatever was set, and unset is simply absent. */
export function changedAccounts(
  mode: "create",
  current: PerAgent<string | null>,
  initial: PerAgent<string | null>,
): Partial<PerAgent<string>> | undefined;
export function changedAccounts(
  mode: "update",
  current: PerAgent<string | null>,
  initial: PerAgent<string | null>,
): Partial<PerAgent<string | null>> | undefined;
export function changedAccounts(
  mode: "create" | "update",
  current: PerAgent<string | null>,
  initial: PerAgent<string | null>,
): Partial<PerAgent<string | null>> | undefined {
  return changedPerAgent(current, initial, (now, before) => {
    if (now === before) return undefined;
    return mode === "update" || now ? now : undefined;
  });
}

/** The launch settings of `current` to send, diffed against `initial` on the rules of
 * `changedAccounts`, field by field: only what was touched, with a change back to unset an
 * explicit `null` on `"update"` and simply absent on `"create"`. */
export function changedLaunch(
  mode: "create",
  current: PerAgent<Launch>,
  initial: PerAgent<Launch>,
): Partial<PerAgent<LaunchSetting>> | undefined;
export function changedLaunch(
  mode: "update",
  current: PerAgent<Launch>,
  initial: PerAgent<Launch>,
): Partial<PerAgent<LaunchChange>> | undefined;
export function changedLaunch(
  mode: "create" | "update",
  current: PerAgent<Launch>,
  initial: PerAgent<Launch>,
): Partial<PerAgent<LaunchChange | LaunchSetting>> | undefined {
  return changedPerAgent(current, initial, (now, before) => {
    const change: LaunchChange = {};
    for (const key of ["model", "effort"] as const) {
      if (now[key] === before[key]) continue;
      if (mode === "update" || now[key]) change[key] = now[key];
    }
    const compatibility = changedCompatibility(now.compatibility, before.compatibility);
    if (Object.keys(compatibility).length > 0) change.compatibility = compatibility;
    return Object.keys(change).length > 0 ? change : undefined;
  });
}

/** What a project dialog holds for each agent's account, taken from the stored record's `source`:
 * inheriting where it holds none, as a project about to be created does. */
export function readProjectAccounts(source: PerAgent<ProjectAccount> | undefined, served: readonly Agent[]): PerAgent<ProjectAccount> {
  return everyAgent(served, (agent): ProjectAccount => source?.[agent] ?? { kind: "inherit" });
}

const sameAccount = (a: ProjectAccount, b: ProjectAccount): boolean =>
  a.kind === "account" ? b.kind === "account" && a.id === b.id : a.kind === b.kind;

/** The project accounts of `current` to send, diffed against `initial` on the rules of
 * `changedAccounts`: only what was touched, every agent's, with a change back to inheriting an
 * explicit `null` on `"update"` and simply absent on `"create"`. */
export function changedProjectAccounts(
  mode: "create",
  current: PerAgent<ProjectAccount>,
  initial: PerAgent<ProjectAccount>,
): Partial<PerAgent<ProjectAccount>> | undefined;
export function changedProjectAccounts(
  mode: "update",
  current: PerAgent<ProjectAccount>,
  initial: PerAgent<ProjectAccount>,
): Partial<PerAgent<ProjectAccount | null>> | undefined;
export function changedProjectAccounts(
  mode: "create" | "update",
  current: PerAgent<ProjectAccount>,
  initial: PerAgent<ProjectAccount>,
): Partial<PerAgent<ProjectAccount | null>> | undefined {
  return changedPerAgent<ProjectAccount, ProjectAccount | null>(current, initial, (now, before) => {
    if (sameAccount(now, before)) return undefined;
    if (now.kind !== "inherit") return now;
    return mode === "update" ? null : undefined;
  });
}

/** The scalar held at a launch field-version path. */
export function launchFieldValue(launch: Launch | undefined, key: string, setting?: string): string | boolean | null {
  if (key === "compatibility") return launch?.compatibility[setting ?? ""] ?? null;
  return launch?.[key as "model" | "effort"] ?? null;
}
