import type { ScheduledTask } from "../protocol";
import type { PathStyle } from "../format/hostPath";
import { scriptName } from "./scriptText";

/** What a task is called in the list, the page's heading and the confirmations: its name, else the first line of its
 * prompt, else (a prompt may be blank where the script's condition is Never) what names its script, the first line of
 * its text or its file's name (as the daemon host (`style`) writes paths); so it is never blank. A task still to be created, which a request carries as its launch
 * settings, prompt and script, is named the same. */
export function taskName(task: Pick<ScheduledTask, "launch" | "prompt"> & { script?: ScheduledTask["script"] }, style: PathStyle): string {
  const title = task.launch.title?.trim();
  if (title) return title;
  return task.prompt.trim().split(/\r?\n/, 1)[0]!.trim() || scriptName(task.script, style);
}
