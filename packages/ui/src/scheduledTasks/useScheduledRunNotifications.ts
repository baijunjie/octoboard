import { useEffect } from "react";

import { useStableHandler } from "../components/hooks/useLatest";
import { codeRecord } from "../errors/codes";
import { daemonMessage } from "../errors/daemonMessage";
import { hostPathsOf } from "../format/hostPath";
import type { PlainMessageKey } from "../i18n/catalog";
import { isolate } from "../i18n/isolate";
import { currentLanguage, t } from "../i18n/language";
import type { NotificationCapability } from "../platform";
import { usePlatform } from "../platform/react";
import { sessionDisplayTitle } from "../sessions/sessionLabel";
import { type Daemon, type State, useDaemon } from "../store";
import { taskName } from "./taskName";

/** The target a run's notification carries, by which choosing it opens the page on that task. */
const TARGET_PREFIX = "scheduled-task:";

/**
 * Raises a system notification for the outcome of each run of a scheduled task, as the daemon records it
 * (`scheduled_task_run_added`), for the outcomes whose switch in Settings' Notifications section is on: a run that
 * failed (on by default), one whose script ended with its condition not met so that no session started, and one that
 * started its session (both off by default). The switches are the daemon's, read as each run arrives, so a change
 * applies from the next run. The notification names the task and the outcome, in the language and with the names of
 * the moment it arrives; a failure is worded from its code, without the list it may end in (`itemsApart`). Choosing it brings the window forward and opens the
 * Scheduled tasks page on that task (`onOpen`), where the platform hears the choice.
 *
 * Best-effort, as the waiting notifications are (`useWaitingNotifications`): with no notifications on the platform, the
 * permission declined or a call failing, nothing is shown and nothing is reported, since the run is recorded on the page.
 */
export function useScheduledRunNotifications(onOpen: (taskId: string) => void): void {
  const { notifications } = usePlatform();
  const daemon = useDaemon();
  const open = useStableHandler(onOpen);

  useEffect(() => {
    if (!notifications) return;
    return daemon.onScheduledTaskRun((run) => {
      const { settings } = daemon.store.getState();
      const { outcome } = run;
      switch (outcome.kind) {
        case "failed":
          // Off only when the daemon says so; the store takes a missing value from its default already, and this keeps a
          // missing one from turning the notification off should it ever reach here (a second safeguard).
          if (settings.notify_scheduled_task_failed !== false) {
            void notifyRun(notifications, daemon, run.task_id, "scheduledTasks.notification.failedTitle", { detail: (state) => daemonMessage(currentLanguage(), outcome.code, outcome.params, outcome.message, state, codeRecord(outcome.code)?.itemsApart), fallback: "" });
          }
          break;
        case "condition_not_met":
          if (settings.notify_scheduled_task_condition_not_met) {
            void notifyRun(notifications, daemon, run.task_id, "scheduledTasks.notification.conditionNotMetTitle", { fallback: t("scheduledTasks.runs.conditionNotMet") });
          }
          break;
        case "started":
          if (settings.notify_scheduled_task_started) {
            void notifyRun(notifications, daemon, run.task_id, "scheduledTasks.notification.startedTitle", {
              detail: (state) => {
                const session = state.sessions.get(outcome.session);
                return session && isolate(sessionDisplayTitle(t, session));
              },
              fallback: t("scheduledTasks.notification.startedReason"),
            });
          }
          break;
      }
    });
  }, [notifications, daemon]);

  useEffect(() => {
    if (!notifications?.onChosen) return;
    return notifications.onChosen((target) => {
      if (target.startsWith(TARGET_PREFIX)) open(target.slice(TARGET_PREFIX.length));
    });
  }, [notifications]);
}

/** Raises one run's notification. The body is the task's name, followed by `detail` where there is one (a failure's reason,
 * the session a run started); a task this window does not hold gives the detail alone, else `fallback`. Outside the
 * hook, where the compiler does not have to follow its `try`. */
async function notifyRun(notifications: NotificationCapability, daemon: Daemon, taskId: string, title: PlainMessageKey, words: { detail?: (state: State) => string | undefined; fallback: string }): Promise<void> {
  try {
    if (!(await notifications.ensurePermission())) return;
    const state = daemon.store.getState();
    const task = state.scheduledTasks?.get(taskId);
    const detail = words.detail?.(state);
    const name = task && isolate(taskName(task, hostPathsOf(state).style));
    let body = words.fallback;
    if (name !== undefined && detail !== undefined) body = t("scheduledTasks.notification.body", { name, reason: detail });
    else if (name !== undefined) body = name;
    else if (detail !== undefined) body = detail;
    await notifications.notify({ title: t(title), body, target: `${TARGET_PREFIX}${taskId}` });
  } catch {
    // Best-effort — see the hook's doc.
  }
}
