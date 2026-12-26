import type { Settings } from "../protocol";
import { DEFAULT_SETTINGS } from "./defaultSettings";
import type { State } from "./state";

/** Every field of the daemon's settings, as `DEFAULT_SETTINGS` lists them. */
const SETTINGS_FIELDS = Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[];

/** The fields of `settings` as a daemon sent them that it left out: a daemon of the same generation released before a
 * setting sends none of it. */
export function unsentSettingsOf(settings: Settings): (keyof Settings)[] {
  return SETTINGS_FIELDS.filter((field) => !(field in settings));
}

/** Whether the daemon has the setting `field`, which it says by sending it. A control that writes a setting the daemon
 * does not send is not offered, since a daemon released before it would drop the write without a word (see "Versions
 * and compatibility" in docs/standards/protocol-and-contracts.md). */
export function offersSetting(state: Pick<State, "unsentSettings">, field: keyof Settings): boolean {
  return !state.unsentSettings.includes(field);
}

/** Whether the daemon has a scheduled task's script step and automatic archiving, which came with the notification
 * switches: it says so by sending `notify_scheduled_task_condition_not_met`. A daemon released before them drops a
 * task's `script` and `auto_archive` from a request, so a task saved as gated on a script would start its session at
 * every run. */
export function offersScriptStep(state: Pick<State, "unsentSettings">): boolean {
  return offersSetting(state, "notify_scheduled_task_condition_not_met");
}

/** Whether the daemon has the catch-up window, which it says as it says it has the script step
 * (`notify_scheduled_task_condition_not_met`): both came after desktop-v0.1.0-beta.9 and ship together in the next
 * release, so no released daemon has one without the other (an unreleased build between them is not covered). A daemon
 * without the window makes up any missed run up to a day old, and drops a window sent to it. */
export function offersCatchUp(state: Pick<State, "unsentSettings">): boolean {
  return offersSetting(state, "notify_scheduled_task_condition_not_met");
}

/** Whether the daemon exports only the projects a one-workspace export lists (`export_configuration`'s `projects`), which
 * it says by sending `host.export_projects` as true. A daemon released before it does not send it, and exports every
 * project of the workspace whatever the request lists, so the choice of projects is not offered there. */
export function offersExportProjects(state: Pick<State, "host">): boolean {
  return state.host?.export_projects === true;
}
