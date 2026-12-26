import { AlarmClock, AlarmClockOff, CircleAlert, Clock, ClockPlus, Play, Plus, Power, PowerOff, Trash2 } from "lucide-react";
import React, { useId, useRef } from "react";

import { useHandoffAfterRemoval } from "../components/focus/HandoffOnUnmount";
import { FOCUSABLE } from "../components/focus/selectors";
import { RowControls, RowIconGroup, RowIconLine } from "../components/controls/RowControls";
import { ActionMenu } from "../components/menus/ActionMenu";
import { useListMotion } from "../components/motion/useListMotion";
import { EmptyPanel } from "../components/panel/EmptyPanel";
import { PANE_HEADER_FRAME_CLASS } from "../components/panel/paneHeaderFrame";
import { RowIconButton } from "../components/rows/RowIconButton";
import { RowLabel, TreeRow } from "../components/rows/TreeRow";
import { StatusSlot } from "../components/status/statusGlyphs";
import { FadedScroller } from "../components/scroll/scrollFade";
import { useHostPathsOrEmpty } from "../components/hooks/useHostPaths";
import { useNow } from "../format/useNow";
import { isolate } from "../i18n/isolate";
import type { PlainMessageKey } from "../i18n/catalog";
import { useCurrentLanguage, useT } from "../i18n/react";
import { retryCanHelp } from "../errors/errorRecovery";
import { Button, Spinner, Tooltip } from "../primitives";
import type { ScheduledTask } from "../protocol";
import { useScheduledTasks } from "./ScheduledTasks";
import { countdownWords, formatInstant, scheduleShort, scheduleWords } from "./scheduleText";
import { taskName } from "./taskName";
import { useTaskAtWork } from "./taskAtWork";
import { useTarget } from "./useTarget";
import { useTaskZone } from "./useTaskZone";

/** The sidebar's content while the Scheduled tasks page shows: a header with the page's title and New scheduled task,
 * and below it the tasks, oldest first, one row each: a glyph showing the task's state (`TaskStateIcon`), its name on one
 * line whatever the state, and under the name one quiet line with its schedule in
 * a few words, then the name of the workspace or project it starts a session in (the part that fades where the row is
 * too narrow), and at the line's end how long until it next runs, or that it is off. The row's accessible name includes
 * the state the glyph shows. The countdown's tooltip is the time of the next run, and the line's own is its whole text where it is cut
 * short; the long wording, with that time, is the row's description for assistive technology.
 * The row's menu (Run now, unavailable while that task's own run is being asked for; Enable or Disable; Delete) opens
 * from its ⋮ and on a right-click. The selected row is marked as the current item. With none, one compact
 * empty row stands in the list's place, whose press starts New scheduled task; with no workspace to start a session in,
 * New scheduled task is unavailable with that as its reason, and the row is no button. Nothing is listed until the
 * tasks have been read, and a failure to read them is a compact row with Try again in the list's place. */
export function ScheduledTasksSidebar(): React.ReactElement {
  const t = useT();
  const { tasks, failure, retrying, retry, canAdd, selectedId, select, startAdd, setEnabled, askDelete, running, runNow } = useScheduledTasks();
  const listRef = useListMotion<HTMLDivElement>();
  // The failure goes, with the Try again that was pressed, when a retry succeeds: focus held on it goes to the first
  // control of the list that takes its place (the first task, or the empty row's New scheduled task), and with none (an
  // empty list and no workspace, whose row has no action) to the header's New scheduled task, which keeps focus while it is
  // unavailable; the ring follows the last input.
  const scroller = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLDivElement>(null);
  const handoffFrom = useHandoffAfterRemoval(() => scroller.current?.querySelector<HTMLElement>(FOCUSABLE) ?? header.current?.querySelector<HTMLElement>("button"));
  const noWorkspace = t("scheduledTasks.noWorkspaces");
  return (
    <>
      <div ref={header} className={`${PANE_HEADER_FRAME_CLASS} gap-2 px-(--pane-inset)`}>
        <h2 className="min-w-0 flex-1 text-base font-semibold">
          <RowLabel title={t("scheduledTasks.label")} className="block">{t("scheduledTasks.label")}</RowLabel>
        </h2>
        <RowIconGroup>
          <RowIconButton icon={Plus} label={t("scheduledTasks.new")} unavailable={canAdd ? undefined : noWorkspace} onPress={startAdd} />
        </RowIconGroup>
      </div>
      <FadedScroller ref={scroller} className="min-h-0 flex-1 px-(--row-fill-inset) pt-2 pb-2">
        {!tasks && failure && (
          // The sentence is a plain compact row with the danger glyph, and Try again a button of its own beside it, each
          // with its own name: a row that is one button runs its sentence and its action together, and shows only the
          // sentence. A failure that asking again cannot mend has no button.
          <div data-listing-failure="" className="flex items-center gap-2">
            {handoffFrom("[data-listing-failure]")}
            <div className="min-w-0 flex-1">
              <EmptyPanel compact tone="danger" icon={CircleAlert} message={t("scheduledTasks.listFailedTitle")} />
            </div>
            {retryCanHelp(failure.message) && (
              <Button size="sm" variant="secondary" focusOnPress={false} pending={retrying} className="me-1 shrink-0" onPress={retry}>
                {t("error.tryAgain")}
              </Button>
            )}
          </div>
        )}
        {tasks && tasks.length === 0 && (
          // One compact row in the list's place, whose press starts what fills it; with no workspace there is nothing to
          // start, and the row is plain.
          <EmptyPanel compact icon={canAdd ? ClockPlus : Clock} message={t("scheduledTasks.empty")} action={canAdd ? { label: t("scheduledTasks.new"), onPress: startAdd } : undefined} />
        )}
        {tasks && tasks.length > 0 && (
          <div ref={listRef} className="relative flex flex-col gap-0.5">
            {tasks.map((task) => (
              <div key={task.id} data-list-motion={task.id}>
                <TaskRow task={task} selected={task.id === selectedId} running={running.has(task.id)} onSelect={select} onRunNow={runNow} onSetEnabled={setEnabled} onDelete={askDelete} />
              </div>
            ))}
          </div>
        )}
      </FadedScroller>
    </>
  );
}

/** One task's row, which the feature views of the website show on their own. */
export function TaskRow({ task, selected, running, onSelect, onRunNow, onSetEnabled, onDelete }: {
  task: ScheduledTask;
  selected: boolean;
  running: boolean;
  onSelect: (id: string) => void;
  onRunNow: (task: ScheduledTask) => void;
  onSetEnabled: (task: ScheduledTask, enabled: boolean) => void;
  onDelete: (task: ScheduledTask) => void;
}): React.ReactElement {
  const t = useT();
  const language = useCurrentLanguage();
  const rowRef = useRef<HTMLDivElement>(null);
  const detailId = useId();
  const now = useNow();
  const hostPaths = useHostPathsOrEmpty();
  const name = taskName(task, hostPaths.style);
  const zone = useTaskZone();
  const target = useTarget(task.workspace_id, task.project_id);
  const schedule = scheduleWords(t, language, task.schedule, zone);
  const next = task.next_run_at;
  // The full wording the row's description carries, one message for each form; the countdown is left out of it so that it
  // does not change under a screen reader as the minutes pass. A schedule of a kind a newer daemon sends has no words, so
  // its part is left out, and Off and the next run stay. The row's name says the state its glyph shows, so Off is said
  // here only for a task that is off while it runs, whose glyph and name say Running.
  const time = next !== null ? formatInstant(language, next, zone) : undefined;
  const executing = useTaskAtWork(task);
  const state: TaskState = executing ? "running" : task.enabled ? "enabled" : "off";
  const full = !task.enabled && executing
    ? schedule === undefined ? t("scheduledTasks.row.detailOffNoSchedule", { target: target.words }) : t("scheduledTasks.row.detailOff", { target: target.words, schedule })
    : task.enabled && time !== undefined
      ? schedule === undefined ? t("scheduledTasks.row.detailNextNoSchedule", { target: target.words, time }) : t("scheduledTasks.row.detailNext", { target: target.words, schedule, time })
      : schedule === undefined ? target.words : t("scheduledTasks.row.detail", { target: target.words, schedule });
  const short = scheduleShort(t, language, task.schedule, zone);
  const meta = short === undefined ? isolate(target.name) : t("scheduledTasks.row.meta", { schedule: short, target: isolate(target.name) });
  const when = !task.enabled ? t("scheduledTasks.row.off") : next !== null ? countdownWords(t, language, next, now, 1) : undefined;
  return (
    <TreeRow
      ref={rowRef}
      ariaLabel={t("session.status.named", { name: isolate(name), status: t(TASK_STATE_WORDS[state]) })}
      describedBy={detailId}
      selected={selected}
      onActivate={() => onSelect(task.id)}
      className="flex-col px-(--row-content-inset) pb-2"
    >
      <RowIconLine icon={<TaskStateIcon state={state} />} className="h-8 [--row-controls-gap:var(--row-control-gap)]">
        <RowLabel title={name} className="min-w-0 flex-1 font-medium">{name}</RowLabel>
        <RowControls>
          <ActionMenu
            label={t("scheduledTasks.actionsLabel", { name: isolate(name) })}
            items={[
              { label: t("scheduledTasks.runNow"), icon: Play, onClick: () => onRunNow(task), disabled: running },
              task.enabled
                ? { label: t("scheduledTasks.disable"), icon: PowerOff, onClick: () => onSetEnabled(task, false) }
                : { label: t("scheduledTasks.enable"), icon: Power, onClick: () => onSetEnabled(task, true) },
              "separator",
              { label: t("common.delete"), icon: Trash2, onClick: () => onDelete(task), destructive: true },
            ]}
            contextTargetRef={rowRef}
          />
        </RowControls>
      </RowIconLine>
      <RowIconLine className="-mt-1">
        <div className="flex min-w-0 flex-1 items-baseline gap-3 text-xs text-app-muted">
          <span aria-hidden="true" data-task-meta className="flex min-w-0 flex-1">
            <RowLabel title={meta} className="min-w-0">{meta}</RowLabel>
          </span>
          {when !== undefined &&
            (task.enabled && next !== null ? (
              // The countdown rounds the wait to one unit, so the time itself is a hover away.
              <Tooltip trigger="mark" content={formatInstant(language, next, zone)} touchPopover={false} className="shrink-0">
                <span aria-hidden="true" data-task-when className="tabular-nums">{when}</span>
              </Tooltip>
            ) : (
              <span aria-hidden="true" data-task-when className="shrink-0">{when}</span>
            ))}
        </div>
      </RowIconLine>
      <span id={detailId} className="sr-only">{full}</span>
    </TreeRow>
  );
}

/** What a row's glyph shows. Running comes before the other two, as an enabled and a disabled task can both be at work. */
type TaskState = "enabled" | "off" | "running";

const TASK_STATE_WORDS = {
  enabled: "scheduledTasks.form.enabled",
  off: "scheduledTasks.row.off",
  running: "scheduledTasks.running",
} as const satisfies Record<TaskState, PlainMessageKey>;

/** A task's state before its name: an alarm clock, the same clock crossed out in grey while the task is off, or the
 * spinner while it runs. Every state takes the same 16px box, so the name never moves. The row's name includes the state,
 * so the glyph is hidden from assistive technology, and a tap on it selects the row rather than opening a popover. */
function TaskStateIcon({ state }: { state: TaskState }): React.ReactElement {
  const t = useT();
  return (
    <Tooltip trigger="mark" content={t(TASK_STATE_WORDS[state])} touchPopover={false} className="inline-flex shrink-0">
      <StatusSlot aria-hidden="true" data-task-state={state}>
        {state === "running" ? <Spinner size="sm" /> : state === "off" ? <AlarmClockOff className="size-4 text-app-muted" /> : <AlarmClock className="size-4" />}
      </StatusSlot>
    </Tooltip>
  );
}
