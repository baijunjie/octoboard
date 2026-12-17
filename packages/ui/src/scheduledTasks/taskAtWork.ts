import type { ScheduledTask, Session } from "../protocol";
import { agentStatus } from "../sessions/sessionStatus";
import { useDaemonStore } from "../store";

/** Whether `task` is at work (shown as Running; not `useScheduledTasks().running`, which is Run now being asked for): a run of it is executing its script (`script_running`), or a session one of its runs started
 * is starting or working. The daemon sends only the first; the second is read from the sessions the task lists
 * (`run_sessions`), which the window holds, one it does not hold counting for nothing. */
export function isTaskAtWork(task: Pick<ScheduledTask, "script_running" | "run_sessions">, sessions: ReadonlyMap<string, Session>): boolean {
  if (task.script_running) return true;
  return task.run_sessions.some((id) => {
    const session = sessions.get(id);
    const status = session && agentStatus(session);
    return status === "starting" || status === "working";
  });
}

/** `isTaskAtWork` for a component: it renders again only when the answer changes, not at every status event. */
export function useTaskAtWork(task: Pick<ScheduledTask, "script_running" | "run_sessions">): boolean {
  return useDaemonStore((s) => isTaskAtWork(task, s.sessions));
}
