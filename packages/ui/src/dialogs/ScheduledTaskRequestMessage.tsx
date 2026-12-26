import React from "react";
import { useShallow } from "zustand/react/shallow";

import { joinValues } from "../i18n/joinPhrases";
import { Message, useCurrentLanguage, useT } from "../i18n/react";
import { catchUpWindowWords, timeoutWords } from "../format/duration";
import { scheduleWords } from "../scheduledTasks/scheduleText";
import { isAutomaticLaunch } from "../scheduledTasks/taskFields";
import { SCRIPT_CONDITION_LABELS } from "../scheduledTasks/scriptText";
import { display, hostPathsOf } from "../format/hostPath";
import { taskName } from "../scheduledTasks/taskName";
import { useTaskZone } from "../scheduledTasks/useTaskZone";
import { useDaemonStore, type ScheduledTaskRequest } from "../store";
import { ScheduledTaskLaunchRows } from "./ScheduledTaskLaunchRows";
import { recordReference, requesterOf } from "./sessionRequestReferences";

/** The sentence of each request for a scheduled task, which names the requesting session, the task and where it starts
 * its sessions. */
const QUESTIONS = {
  create_scheduled_task: "dialog.sessionRequest.question.createTask",
  update_scheduled_task: "dialog.sessionRequest.question.updateTask",
  delete_scheduled_task: "dialog.sessionRequest.question.deleteTask",
  run_scheduled_task: "dialog.sessionRequest.question.runTask",
} as const;

/** What a request for a scheduled task says: the sentence (the requesting session as the `start` dialog names it, the
 * action, the task, and the project and workspace, or the workspace alone, it starts its sessions in), under it, for a
 * delete, what is not affected, for an update, which parts change, and, for a create and for an update for what it
 * changes, the new values as a list: the schedule in the page's own words (in the daemon's time zone), the automatic-archiving
 * switch where the request carries it, the catch-up window where the request carries it and the task's schedule (requested,
 * else the existing task's) is not manual-only, the script step where it carries one (its condition and timeout, the file and its
 * arguments of a file script, in full, or that it is removed; an inline script's text is the dialog's disclosure,
 * `RequestScript`), and the launch
 * settings the task names, each as the page and the session dialogs show it, a setting left open left out but the agent,
 * which is Automatic then, and each
 * compatibility switch its launch holds (`ScheduledTaskLaunchRows`), with a note under the list, where the agent is
 * Automatic and the launch holds a model, effort or switch, that they are the default agent's alone. A name is the page's (`taskName`): of an existing task
 * the window holds, from its list, else its id; of a task to create, from its launch settings, prompt and script. The task's
 * name (a create's, an update's Name row) is the one thing here the requesting session wrote, a short title or the first
 * line of its prompt, shown as the page shows a name; the prompt itself is the dialog's disclosure (`RequestPrompt`). The
 * task's own target is the request's workspace and project, and the request's agent means nothing. */
export function ScheduledTaskRequestMessage({ request }: { request: ScheduledTaskRequest }): React.ReactElement {
  const t = useT();
  const language = useCurrentLanguage();
  const zone = useTaskZone();
  const requesting = useDaemonStore((s) => s.sessions.get(request.session));
  const workspaces = useDaemonStore((s) => s.workspaces);
  const hostPaths = hostPathsOf(useDaemonStore(useShallow((s) => ({ homeDir: s.homeDir, host: s.host }))));
  const projects = useDaemonStore((s) => s.projects);
  const existing = useDaemonStore((s) => ("task" in request ? s.scheduledTasks?.get(request.task) : undefined));
  const launch = request.action === "create_scheduled_task" || request.action === "update_scheduled_task" ? request.launch : undefined;
  const requester = requesterOf(t, request, requesting, workspaces, projects);
  const workspace_ = recordReference(workspaces.get(request.workspace)?.name, request.workspace);
  const target = request.project
    ? <Message id="dialog.sessionRequest.task.target.project" params={{ project: recordReference(projects.get(request.project)?.name, request.project), workspace: workspace_ }} />
    : <Message id="dialog.sessionRequest.task.target.hub" params={{ workspace: workspace_ }} />;
  const name = request.action === "create_scheduled_task"
    ? taskName({ launch: request.launch, prompt: request.prompt, script: request.script }, hostPaths.style)
    : existing && taskName(existing, hostPaths.style);
  const task = "task" in request ? recordReference(name, request.task) : recordReference(name, "");
  const params = { requester, task, target };

  let question: React.ReactNode;
  if (request.action === "set_scheduled_task_enabled") {
    question = <Message id={request.enabled ? "dialog.sessionRequest.question.enableTask" : "dialog.sessionRequest.question.disableTask"} params={params} />;
  } else {
    question = <Message id={QUESTIONS[request.action]} params={params} />;
  }

  const schedule = request.action === "create_scheduled_task" || request.action === "update_scheduled_task" ? request.schedule : undefined;
  // A manual-only task has nothing to catch up, as the form shows no window for it.
  const catchUpApplies = (schedule ?? existing?.schedule)?.kind !== "manual";
  // The parts of an existing task an update changes. Its target is told only where the window knows the task it is
  // now, to compare with.
  let changes: string | undefined;
  if (request.action === "update_scheduled_task") {
    const parts = [
      request.prompt !== undefined && t("dialog.sessionRequest.task.change.prompt"),
      request.schedule !== undefined && t("dialog.sessionRequest.task.change.schedule"),
      request.launch !== undefined && t("dialog.sessionRequest.task.change.launch"),
      request.autoArchive !== undefined && t("dialog.sessionRequest.task.change.autoArchive"),
      request.catchUpHours !== undefined && catchUpApplies && t("dialog.sessionRequest.task.change.catchUp"),
      request.script !== undefined && t("dialog.sessionRequest.task.change.script"),
      existing !== undefined && (existing.workspace_id !== request.workspace || existing.project_id !== request.project) && t("dialog.sessionRequest.task.change.target"),
    ].filter((part) => part !== false);
    if (parts.length > 0) changes = t("dialog.sessionRequest.task.changes", { changes: joinValues(language, parts) });
  }

  const rows: { label: string; value: React.ReactNode }[] = [];
  if (request.action === "update_scheduled_task" && launch?.title?.trim()) rows.push({ label: t("common.name"), value: <span dir="auto">{launch.title.trim()}</span> });
  const when = schedule && scheduleWords(t, language, schedule, zone);
  if (when) rows.push({ label: t("scheduledTasks.form.schedule"), value: when });
  if (request.action === "create_scheduled_task") rows.push({ label: t("scheduledTasks.form.enabled"), value: t(request.enabled ? "dialog.sessionRequest.task.enabled.on" : "dialog.sessionRequest.task.enabled.off") });
  const autoArchive = request.action === "create_scheduled_task" || request.action === "update_scheduled_task" ? request.autoArchive : undefined;
  if (autoArchive !== undefined) rows.push({ label: t("scheduledTasks.form.autoArchive"), value: t(autoArchive ? "dialog.sessionRequest.task.enabled.on" : "dialog.sessionRequest.task.enabled.off") });
  const catchUpHours = request.action === "create_scheduled_task" || request.action === "update_scheduled_task" ? request.catchUpHours : undefined;
  if (catchUpHours !== undefined && catchUpApplies) rows.push({ label: t("scheduledTasks.form.catchUp"), value: catchUpHours === 0 ? t("scheduledTasks.form.catchUp.off") : catchUpWindowWords(language, catchUpHours) });
  // A prompt an update clears is told here, since there is no text for the dialog's disclosure.
  if (request.action === "update_scheduled_task" && request.prompt === "") rows.push({ label: t("scheduledTasks.form.prompt"), value: t("dialog.sessionRequest.task.removed") });
  const script = request.action === "create_scheduled_task" || request.action === "update_scheduled_task" ? request.script : undefined;
  if (script === null) rows.push({ label: t("scheduledTasks.form.section.script"), value: t("dialog.sessionRequest.task.removed") });
  if (script) {
    const { source } = script;
    if (source.kind === "file") {
      rows.push({ label: t("scheduledTasks.form.script.path"), value: <span dir="ltr" className="font-mono">{display(source.path, hostPaths)}</span> });
      if (source.args.length > 0) {
        rows.push({
          label: t("scheduledTasks.form.script.args"),
          value: <ul>{source.args.map((arg, index) => <li key={index} dir="ltr" className="font-mono whitespace-pre-wrap">{arg}</li>)}</ul>,
        });
      }
    }
    rows.push({ label: t("scheduledTasks.form.script.condition"), value: t(SCRIPT_CONDITION_LABELS[script.condition]) });
    rows.push({ label: t("scheduledTasks.form.script.timeout"), value: timeoutWords(language, script.timeout_seconds) });
  }
  const projectTask = request.project !== null;
  // What an Automatic launch holds is for the agent a run starts on; another one it moves to inherits its own.
  const defaultAgentOnly = launch !== undefined && isAutomaticLaunch(launch)
    && (launch.model !== undefined || launch.effort !== undefined || Object.keys(launch.compatibility).length > 0);
  return (
    <div className="flex flex-col gap-3 [overflow-wrap:anywhere]">
      <p>{question}</p>
      {request.action === "delete_scheduled_task" && <p>{t("scheduledTasks.deleteMessage")}</p>}
      {changes && <p>{changes}</p>}
      {(rows.length > 0 || launch) && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
          {rows.map(({ label, value }) => (
            <React.Fragment key={label}>
              <dt className="text-app-muted">{label}</dt>
              <dd className="min-w-0">{value}</dd>
            </React.Fragment>
          ))}
          {launch && <ScheduledTaskLaunchRows launch={launch} projectTask={projectTask} />}
        </dl>
      )}
      {defaultAgentOnly && <p className="text-app-muted">{t("scheduledTasks.launch.defaultAgentOnly")}</p>}
    </div>
  );
}

