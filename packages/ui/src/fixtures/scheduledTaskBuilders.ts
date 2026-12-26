// Scheduled task records for a scenario's `scheduledTasks`, built as the daemon sends them.
import type { ScheduledRunOutcome, ScheduledTask, ScheduledTaskRun } from "../protocol";
import { minutesAgo } from "./builders";
import { nextRun } from "./scheduledTaskNextRun";

/** A workspace task of `workspaceId`, enabled, that runs every day at 9:00 and has never run, with a prompt that names it;
 * its `run_sessions` is empty: the fixture daemon derives it from the scenario's runs and sessions when it sends the task,
 * as the daemon does, so what a scenario gives here is replaced;
 * `extra` sets what a scenario shows otherwise (the project, the schedule, the launch settings, that it is off). Its next
 * run is the one the daemon computes for its schedule, in `zone` (the window's own where `undefined`), unless `extra`
 * gives one. */
export function scheduledTaskOf(id: string, workspaceId: string, extra: Partial<ScheduledTask> = {}, zone?: string): ScheduledTask {
  const task = {
    id,
    workspace_id: workspaceId,
    project_id: null,
    launch: { compatibility: {} },
    prompt: "Summarise yesterday's commits",
    schedule: { kind: "daily", time: { hour: 9, minute: 0 } },
    enabled: true,
    auto_archive: false,
    catch_up_hours: 0,
    script: null,
    script_running: false,
    created_at: minutesAgo(60 * 24 * 7),
    updated_at: minutesAgo(60 * 24 * 7),
    last_run_at: null,
    run_sessions: [],
    ...extra,
  } satisfies Omit<ScheduledTask, "next_run_at"> & Partial<ScheduledTask>;
  return { ...task, next_run_at: extra.next_run_at !== undefined ? extra.next_run_at : task.enabled ? nextRun(task.schedule, Date.now(), zone) : null };
}

/** A run of the task `taskId` by Run now, `minutes` before the page loaded, with `outcome`; `extra` sets what a scenario
 * shows otherwise (what started it, the occurrence it stands for). */
export function scheduledRunOf(id: string, taskId: string, minutes: number, outcome: ScheduledRunOutcome, extra: Partial<ScheduledTaskRun> = {}): ScheduledTaskRun {
  return { id, task_id: taskId, ran_at: minutesAgo(minutes), due_at: null, trigger: "run_now", outcome, ...extra };
}

/** The latest moment at or before `now` that is `hour:minute` on a day `onDay` accepts (a weekday number, Sunday 0), in the
 * window's own time zone, which is the zone the fixture daemon reads schedules in; `earlier` more such moments back. */
export function lastOccurrence(now: number, hour: number, minute: number, onDay: (weekday: number) => boolean, earlier = 0): number {
  const at = new Date(now);
  at.setHours(hour, minute, 0, 0);
  let skipped = 0;
  // Stepping back by calendar days, so a change of daylight saving time moves no run to another hour.
  for (let candidate = at.getTime(); ; candidate = new Date(new Date(candidate).setDate(new Date(candidate).getDate() - 1)).getTime()) {
    if (candidate <= now && onDay(new Date(candidate).getDay()) && skipped++ === earlier) return candidate;
  }
}
