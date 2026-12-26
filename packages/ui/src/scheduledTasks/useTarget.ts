import { isolate } from "../i18n/isolate";
import { useT } from "../i18n/react";
import { useDaemonStore } from "../store";

/** What a task starts a session in: `name` is its project's where it has one, else its workspace's, and `words` says it as
 * a sentence part, a hub session of its hub or a project session of its project, by their current names. A task
 * never outlives its workspace or project, but one can briefly be held before its record is. */
export function useTarget(workspaceId: string, projectId: string | null): { name: string; words: string } {
  const t = useT();
  const workspaceName = useDaemonStore((s) => s.workspaces.get(workspaceId)?.name) ?? "";
  const projectName = useDaemonStore((s) => (projectId ? s.projects.get(projectId)?.name : undefined)) ?? "";
  return {
    name: projectId ? projectName : workspaceName,
    words: projectId
      ? t("scheduledTasks.form.target.project", { project: isolate(projectName) })
      : t("scheduledTasks.form.target.hub", { workspace: isolate(workspaceName) }),
  };
}
