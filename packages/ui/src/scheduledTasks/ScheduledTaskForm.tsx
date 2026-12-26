import React, { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Bot } from "lucide-react";

import { AccountsIcon } from "../accounts/AccountsIcon";
import { FormCard } from "../components/card/FormCard";
import { useHandoffAfterRemoval } from "../components/focus/HandoffOnUnmount";
import { useFocusLeavingWhenDisabled } from "../components/dialog/dialogHooks";
import { DateTimeInput } from "../components/form/DateTimeInput";
import { LabelledGroup } from "../components/form/LabelledGroup";
import { type Option, OptionSelect } from "../components/form/OptionSelect";
import { TextAreaInput } from "../components/form/TextAreaInput";
import { TextInput } from "../components/form/TextInput";
import { TimeOfDayInput } from "../components/form/TimeOfDayInput";
import { useFocusFirstInvalid } from "../components/form/useValidationMarks";
import { HelpTip } from "../components/hint/HelpTip";
import { BindingBadge } from "../components/status/BindingBadge";
import { AgentAccountField } from "../dialogs/AgentAccountField";
import { LaunchSettingsFields } from "../dialogs/LaunchSettingsFields";
import type { PlainMessageKey } from "../i18n/catalog";
import { useCurrentLanguage, useT } from "../i18n/react";
import type { Workspace, Project, ScriptCondition } from "../protocol";
import { Button, Checkbox, NumberField, partSelector, Switch } from "../primitives";
import { liveHubSessions } from "../sessions/order";
import { sessionChoiceTitle, sessionDisplayTitle } from "../sessions/sessionLabel";
import { SettingRow } from "../settings/SettingRow";
import { useHubSessions, useDaemonStore } from "../store";
import { SCHEDULE_KINDS, type ScheduleKind } from "../values/scheduleKind";
import { formatMonthDay, maxDayOfMonth, monthName, SCHEDULE_KIND_LABELS, weekdayName, WEEKDAYS } from "./scheduleText";
import { catchUpWindowWords, type TimeoutUnit } from "../format/duration";
import { isKnownScriptCondition, SCRIPT_CONDITIONS } from "../values/scriptCondition";
import { maxTimeout, MIN_TIMEOUT_SECONDS, SCRIPT_CONDITION_LABELS } from "./scriptText";
import { CATCH_UP_HOURS, NO_OWNER, NO_PROJECT, type ScriptKind } from "./taskFields";
import type { useTaskDraft } from "./useTaskDraft";

type TaskDraft = ReturnType<typeof useTaskDraft>;

/** The agent and account pickers' value for Automatic, which no provider's or account's id is. */
const AUTOMATIC = "automatic";

/** An agent's account options behind Automatic, which is told from an account of that name by its place and its icon,
 * the accounts' own, and is described by `detail`. The icon takes the width of the accounts' usage bars, and where they
 * draw none they keep the icon's room in the list, so the names stay in line. */
function withAutomaticAccount(label: string, detail: string, accounts: Option<string>[]): Option<string>[] {
  const bars = accounts.some((option) => option.icon);
  const icon = <AccountsIcon className="size-4 shrink-0" />;
  return [
    { value: AUTOMATIC, label, detail, icon: bars ? <span className="flex w-8 justify-center">{icon}</span> : icon },
    ...accounts.map((option) => (bars ? option : { ...option, iconRoom: true })),
  ];
}

/** A row of fields in equal columns that stacks where the card is narrow, its fields at the top whatever their
 * descriptions and errors. */
const ROW = "grid grid-cols-1 gap-5 @md:grid-cols-2 @md:items-start";

/**
 * The form that creates a scheduled task or edits one, in the content area of the Scheduled tasks page: the view over
 * a draft (`useTaskDraft`), which the page holds above its tabs so that unsaved edits survive a look at Run history.
 * A saved task whose agent or account can no longer be picked shows both pickers empty with the reason, as the session
 * dialog's handoff does, and is saved as it is until one is picked.
 * The agent picker offers Automatic ahead of the agents, which leaves the agent to each run and shows neither the
 * account nor the launch settings, all of them being inherited then.
 * The Script card holds the optional script step each run executes first: its source (none, script text in a monospace
 * field, or a file path with its arguments one to a line), when it starts the session (the condition), and the timeout as
 * a number and a unit, bounded so that it stays within a day. The Prompt is optional while the condition is Never.
 * A daemon of the same generation released before them is offered neither the Script card and Archive sessions
 * automatically, nor Catch up missed runs, since it would drop them from the save.
 * Save is available while the form would save something other than the task holds (always, for a new task); Revert
 * drops every change (Cancel, for a new task, leaves it: `onCancel`); neither asks, each being the user's own discard, and
 * both wait while a save is in flight. Save and Revert, which disable themselves as
 * the draft comes to equal the task, hand focus to the Name field then. A Save pressed with something wrong moves focus
 * to the first invalid field.
 */
export function ScheduledTaskForm({ draft, workspaces, projects, actionBar, onCancel, autoFocus = false }: {
  draft: TaskDraft;
  workspaces: Workspace[];
  projects: Project[];
  /** The element Save and Revert (Cancel) are drawn in, pinned by the page below the form's scroll; none draws neither. */
  actionBar: HTMLElement | null;
  /** Given for a new task, whose form has no saved state to revert to. */
  onCancel?: () => void;
  /** Puts focus in the form's Name field, its first text field, for a new task's. */
  autoFocus?: boolean;
}): React.ReactElement {
  const t = useT();
  const language = useCurrentLanguage();
  const { fields, change, leave, shownError, target, projectTask, zoneDescription, launchPickers, dirty, busy, submit, revert } = draft;
  const formRef = useRef<HTMLFormElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const revertRef = useRef<HTMLButtonElement>(null);
  useFocusFirstInvalid(formRef, draft.invalidAttempt);
  // Save and Revert disable themselves once the draft equals the task, which is where focus is when they were pressed
  // from the keyboard: it goes to the Name field, the form's first.
  const nameRef = useRef<HTMLElement | null>(null);
  // After every render, since the field is not known until its content is in the page.
  useLayoutEffect(() => {
    nameRef.current = formRef.current?.querySelector<HTMLElement>("[data-task-name] input") ?? null;
  });
  useFocusLeavingWhenDisabled(saveRef, !dirty, nameRef, () => nameRef.current);
  useFocusLeavingWhenDisabled(revertRef, !dirty || busy, nameRef, () => nameRef.current);
  // What the daemon turns out not to have (its settings arrive after the form opened) leaves the form: focus inside it
  // goes to the Name field, which always stays.
  const handoffFrom = useHandoffAfterRemoval(() => nameRef.current);
  // Automatic takes the launch settings away: focus inside them goes to the agent picker, which says why.
  const handoffToAgent = useHandoffAfterRemoval(() => formRef.current?.querySelector<HTMLElement>(`[data-task-agent] ${partSelector.selectTrigger}`));

  const workspaceOptions = workspaces.map((one) => ({ value: one.id, label: one.name }));
  const projectOptions = [
    { value: NO_PROJECT, label: t("scheduledTasks.form.project.none") },
    ...projects.filter((project) => project.workspace_id === target.workspace.id).map((project) => ({ value: project.id, label: project.name })),
  ];
  const kindOptions: Option<ScheduleKind | "">[] = SCHEDULE_KINDS.map((kind) => ({ value: kind, label: t(SCHEDULE_KIND_LABELS[kind]) }));
  const months = Array.from({ length: 12 }, (_, index) => index + 1);
  const monthOptions: Option<string>[] = months.map((month) => ({ value: String(month), label: monthName(language, month) }));
  // A window a newer daemon allows that this client does not list is kept listed while it is the value.
  const catchUpOptions: Option<string>[] = (CATCH_UP_HOURS.includes(fields.catchUpHours) ? CATCH_UP_HOURS : [...CATCH_UP_HOURS, fields.catchUpHours]).map((hours) => ({
    value: String(hours),
    label: hours === 0 ? t("scheduledTasks.form.catchUp.off") : catchUpWindowWords(language, hours),
  }));
  const lastDay = maxDayOfMonth(fields.month);
  const shownDay = Math.min(fields.day, lastDay);
  const scriptKindOptions: Option<ScriptKind | "">[] = [
    { value: "none", label: t("scheduledTasks.form.script.kind.none") },
    { value: "inline", label: t("scheduledTasks.form.script.kind.inline") },
    { value: "file", label: t("scheduledTasks.form.script.kind.file") },
  ];
  const conditionOptions: Option<ScriptCondition | "">[] = SCRIPT_CONDITIONS.map((condition) => ({ value: condition, label: t(SCRIPT_CONDITION_LABELS[condition]) }));
  const unitOptions: Option<TimeoutUnit>[] = [
    { value: "seconds", label: t("scheduledTasks.form.script.unit.seconds") },
    { value: "minutes", label: t("scheduledTasks.form.script.unit.minutes") },
    { value: "hours", label: t("scheduledTasks.form.script.unit.hours") },
  ];

  let automaticDescription: PlainMessageKey | undefined;
  if (launchPickers.automatic) automaticDescription = "scheduledTasks.form.agent.automaticDescription";
  else if (launchPickers.accountAutomatic && !launchPickers.gone) automaticDescription = "scheduledTasks.form.account.automaticDescription";

  return (
    <form
      ref={formRef}
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <FormCard title={t("scheduledTasks.form.section.session")}>
        <div data-task-name="" className="min-w-0">
          <TextInput
            label={t("common.name")}
            value={fields.name}
            onChange={(name) => change({ name })}
            placeholder={t("session.defaultName", { name: target.project?.name ?? target.workspace.name })}
            description={t("scheduledTasks.form.name.description")}
            autoFocus={autoFocus}
          />
        </div>
        <div className={ROW}>
          <div className="min-w-0">
            <OptionSelect
              label={t("scheduledTasks.form.workspace")}
              options={workspaceOptions}
              value={target.workspace.id}
              onChange={(value) => change({ workspaceId: value, projectId: NO_PROJECT, boundTo: NO_OWNER })}
            />
          </div>
          <div className="min-w-0">
            <OptionSelect
              label={t("scheduledTasks.form.project")}
              options={projectOptions}
              value={target.project?.id ?? NO_PROJECT}
              onChange={(value) => change({ projectId: value })}
            />
          </div>
        </div>
        <div data-task-agent="" className="min-w-0"><AgentAccountField
          label={t("dialog.session.agent")}
          options={[{ value: AUTOMATIC, label: t("scheduledTasks.agent.automatic"), icon: <Bot className="size-4 shrink-0" /> }, ...launchPickers.agentOptions]}
          value={launchPickers.automatic ? AUTOMATIC : launchPickers.agent}
          onChange={(agent) => (agent === AUTOMATIC ? launchPickers.pickAutomatic() : launchPickers.pickAgent(agent))}
          account={launchPickers.automatic ? undefined : {
            ...launchPickers.account,
            options: withAutomaticAccount(t("scheduledTasks.account.automatic"), t("scheduledTasks.form.account.automaticDescription"), launchPickers.account.options),
            value: launchPickers.accountAutomatic ? AUTOMATIC : launchPickers.account.value,
            onChange: (key) => (key === AUTOMATIC ? launchPickers.pickAutomaticAccount() : launchPickers.account.onChange(key)),
          }}
          description={automaticDescription && t(automaticDescription)}
          placeholders={launchPickers.gone ? { agent: t("scheduledTasks.form.agent.placeholder"), account: t("scheduledTasks.form.account.placeholder") } : undefined}
          errorMessage={launchPickers.gone ? t("scheduledTasks.form.agent.gone") : draft.accountError}
        /></div>
        {projectTask && <ReportToField workspaceId={target.workspace.id} value={fields.boundTo} onChange={(boundTo) => change({ boundTo })} />}
        <TextAreaInput
          label={t("scheduledTasks.form.prompt")}
          value={fields.prompt}
          onChange={(value) => change({ prompt: value })}
          onBlur={() => leave("prompt")}
          placeholder={t("scheduledTasks.form.prompt.placeholder")}
          description={t(draft.promptOptional ? "scheduledTasks.form.prompt.descriptionOptional" : "scheduledTasks.form.prompt.description")}
          errorMessage={shownError("prompt")}
          rows={5}
        />
        {/* The row's own padding is the card's. */}
        {draft.scriptStepOffered && <>{handoffFrom("[data-task-offered=archive]")}<div className="-my-4" data-task-offered="archive">
          <SettingRow
            label={t("scheduledTasks.form.autoArchive")}
            help={<HelpTip label={t("scheduledTasks.form.autoArchive.helpLabel")}>{t("scheduledTasks.form.autoArchive.help")}</HelpTip>}
            description={t(fields.autoArchive ? "scheduledTasks.form.autoArchive.descriptionOn" : "scheduledTasks.form.autoArchive.descriptionOff")}
            compact
          >
            <Switch label={t("scheduledTasks.form.autoArchive")} selected={fields.autoArchive} onSelectedChange={(autoArchive) => change({ autoArchive })} />
          </SettingRow>
        </div></>}
        {!launchPickers.automatic && <>{handoffToAgent("[data-task-launch]")}<div data-task-launch="">
          <LaunchSettingsFields {...launchPickers.settings} isDisabled={launchPickers.gone} note={t(projectTask ? "dialog.session.launchInheritanceNote" : "dialog.hubSession.launchInheritanceNote")} />
        </div></>}
      </FormCard>
      {/* Kept in a box of no layout of its own, so that focus inside it is handed on when it leaves. */}
      {draft.scriptStepOffered && <>{handoffFrom("[data-task-offered=script]")}<div className="contents" data-task-offered="script"><FormCard title={t("scheduledTasks.form.section.script")}>
        {/* A source of a kind this client does not know shows no value, as a schedule of an unknown kind does. */}
        <OptionSelect<ScriptKind | "">
          label={t("scheduledTasks.form.script")}
          options={scriptKindOptions}
          value={fields.scriptKind === "unknown" ? "" : fields.scriptKind}
          onChange={(scriptKind) => scriptKind !== "" && change({ scriptKind })}
        />
        {fields.scriptKind === "inline" && (
          <TextAreaInput
            label={t("scheduledTasks.form.script.text")}
            value={fields.scriptText}
            onChange={(scriptText) => change({ scriptText })}
            onBlur={() => leave("scriptText")}
            placeholder={t("common.example", { example: t("scheduledTasks.form.script.text.example") })}
            description={t("scheduledTasks.form.script.text.description")}
            errorMessage={shownError("scriptText")}
            rows={6}
            code
          />
        )}
        {fields.scriptKind === "file" && (
          <>
            <TextInput
              label={t("scheduledTasks.form.script.path")}
              value={fields.scriptPath}
              onChange={(scriptPath) => change({ scriptPath })}
              onBlur={() => leave("scriptPath")}
              placeholder={t("common.example", { example: t("scheduledTasks.form.script.path.example") })}
              description={t("scheduledTasks.form.script.path.description")}
              errorMessage={shownError("scriptPath")}
              ltrValue
            />
            <TextAreaInput
              label={t("scheduledTasks.form.script.args")}
              value={fields.scriptArgs}
              onChange={(scriptArgs) => change({ scriptArgs })}
              placeholder={t("scheduledTasks.form.script.args.placeholder")}
              description={t("scheduledTasks.form.script.args.description")}
              rows={3}
              code
            />
          </>
        )}
        {(fields.scriptKind === "inline" || fields.scriptKind === "file") && (
          <>
            {/* A condition this client does not know shows no value and is kept until one is picked. */}
            <OptionSelect<ScriptCondition | "">
              label={t("scheduledTasks.form.script.condition")}
              options={conditionOptions}
              value={isKnownScriptCondition(fields.scriptCondition) ? fields.scriptCondition : ""}
              onChange={(scriptCondition) => scriptCondition !== "" && change({ scriptCondition })}
            />
            <div className={ROW}>
              <div className="min-w-0">
                <NumberField
                  label={t("scheduledTasks.form.script.timeout")}
                  visibleLabel
                  description={t("scheduledTasks.form.script.timeout.description")}
                  value={fields.scriptTimeout}
                  onChange={(scriptTimeout) => change({ scriptTimeout })}
                  min={MIN_TIMEOUT_SECONDS}
                  max={maxTimeout(fields.scriptTimeoutUnit)}
                  incrementLabel={t("scheduledTasks.form.script.timeout.increment")}
                  decrementLabel={t("scheduledTasks.form.script.timeout.decrement")}
                  variant="secondary"
                  className="w-full"
                />
              </div>
              <div className="min-w-0">
                <OptionSelect<TimeoutUnit>
                  label={t("scheduledTasks.form.script.unit")}
                  options={unitOptions}
                  value={fields.scriptTimeoutUnit}
                  onChange={(scriptTimeoutUnit) => change({ scriptTimeoutUnit, scriptTimeout: Math.min(fields.scriptTimeout, maxTimeout(scriptTimeoutUnit)) })}
                />
              </div>
            </div>
          </>
        )}
      </FormCard></div></>}
      <FormCard title={t("scheduledTasks.form.section.schedule")}>
        {/* The kind and its time in one row where the card is wide enough, and stacked where it is not, as the remote
            device form's address is. Every kind keeps the same two tracks: what a weekly, monthly or yearly schedule adds goes
            in a row of its own below. A kind this client does not know shows no value and no further field. */}
        <div className={ROW}>
          <div className="min-w-0">
            <OptionSelect<ScheduleKind | "">
              label={t("scheduledTasks.form.schedule")}
              options={kindOptions}
              value={fields.kind ?? ""}
              onChange={(kind) => kind !== "" && change({ kind })}
            />
          </div>
          {fields.kind === "once" && (
            <div className="min-w-0">
              <DateTimeInput
                label={t("scheduledTasks.form.runAt")}
                value={fields.runAt}
                onChange={(runAt) => change({ runAt })}
                onBlur={() => leave("runAt")}
                description={zoneDescription}
                errorMessage={shownError("runAt")}
              />
            </div>
          )}
          {fields.kind === "hourly" && (
            <div className="min-w-0">
              <NumberField
                label={t("scheduledTasks.form.minute")}
                visibleLabel
                value={fields.minute}
                onChange={(minute) => change({ minute })}
                min={0}
                max={59}
                incrementLabel={t("scheduledTasks.form.minute.increment")}
                decrementLabel={t("scheduledTasks.form.minute.decrement")}
                variant="secondary"
                className="w-full"
              />
            </div>
          )}
          {(fields.kind === "daily" || fields.kind === "weekdays" || fields.kind === "weekly" || fields.kind === "monthly" || fields.kind === "yearly") && (
            <div className="min-w-0">
              <TimeOfDayInput
                label={t("scheduledTasks.form.time")}
                value={fields.time}
                onChange={(time) => change({ time })}
                onBlur={() => leave("time")}
                description={zoneDescription}
                errorMessage={shownError("time")}
              />
            </div>
          )}
        </div>
        {fields.kind === "monthly" && (
          <div className={ROW}>
            <div className="min-w-0">
              <NumberField
                label={t("scheduledTasks.form.day")}
                visibleLabel
                description={fields.day >= 29 ? t("scheduledTasks.form.day.description") : undefined}
                value={fields.day}
                onChange={(day) => change({ day })}
                min={1}
                max={31}
                incrementLabel={t("scheduledTasks.form.day.increment")}
                decrementLabel={t("scheduledTasks.form.day.decrement")}
                variant="secondary"
                className="w-full"
              />
            </div>
          </div>
        )}
        {fields.kind === "yearly" && (
          <div className={ROW}>
            <div className="min-w-0">
              <OptionSelect<string>
                label={t("scheduledTasks.form.month")}
                options={monthOptions}
                value={String(fields.month)}
                onChange={(month) => change({ month: Number(month), day: Math.min(fields.day, maxDayOfMonth(Number(month))) })}
              />
            </div>
            <div className="min-w-0">
              <NumberField
                label={t("scheduledTasks.form.dayYearly")}
                visibleLabel
                description={fields.month === 2 && shownDay === 29 ? t("scheduledTasks.form.day.descriptionLeap", { date: formatMonthDay(language, 2, 29, "long"), fallback: formatMonthDay(language, 2, 28, "long") }) : undefined}
                value={shownDay}
                onChange={(day) => change({ day })}
                min={1}
                max={lastDay}
                incrementLabel={t("scheduledTasks.form.day.increment")}
                decrementLabel={t("scheduledTasks.form.day.decrement")}
                variant="secondary"
                className="w-full"
              />
            </div>
          </div>
        )}
        {fields.kind === "weekly" && (
          <LabelledGroup label={t("scheduledTasks.form.days")} errorMessage={shownError("days")}>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {WEEKDAYS.map((day) => (
                <Checkbox
                  key={day}
                  variant="secondary"
                  selected={fields.days.includes(day)}
                  onSelectedChange={(selected) => {
                    change({ days: WEEKDAYS.filter((one) => (one === day ? selected : fields.days.includes(one))) });
                    draft.leaveDays();
                  }}
                >
                  {weekdayName(language, day, "long")}
                </Checkbox>
              ))}
            </div>
          </LabelledGroup>
        )}
        {/* A manual-only task has no occurrence to miss, a kind this client does not know has no field, and a daemon
            without the window would drop it. */}
        {draft.catchUpOffered && fields.kind !== undefined && fields.kind !== "manual" && (
          <>
            {handoffFrom("[data-task-offered=catch-up]")}
            <div className="contents" data-task-offered="catch-up">
              <OptionSelect<string>
                label={t("scheduledTasks.form.catchUp")}
                options={catchUpOptions}
                value={String(fields.catchUpHours)}
                onChange={(hours) => change({ catchUpHours: Number(hours) })}
                description={t("scheduledTasks.form.catchUp.description")}
              />
            </div>
          </>
        )}
        {/* The row's own padding is the card's. */}
        <div className="-my-4">
          <SettingRow label={t("scheduledTasks.form.enabled")} description={t(fields.enabled ? "scheduledTasks.form.enabled.descriptionOn" : "scheduledTasks.form.enabled.descriptionOff")} compact>
            <Switch label={t("scheduledTasks.form.enabled")} selected={fields.enabled} onSelectedChange={(enabled) => change({ enabled })} />
          </SettingRow>
        </div>
      </FormCard>
      {actionBar && createPortal(
        <div className="flex items-center gap-2">
          <Button ref={saveRef} type="button" size="sm" variant="primary" focusOnPress={false} pending={busy} disabled={!dirty} onPress={submit}>
            {t("common.save")}
          </Button>
          {onCancel ? (
            <Button type="button" size="sm" variant="secondary" focusOnPress={false} disabled={busy} onPress={onCancel}>{t("common.cancel")}</Button>
          ) : (
            <Button ref={revertRef} type="button" size="sm" variant="secondary" focusOnPress={false} disabled={!dirty || busy} onPress={revert}>{t("scheduledTasks.form.revert")}</Button>
          )}
        </div>,
        actionBar,
      )}
    </form>
  );
}

/** Report to of a project task: None, the default, then the workspace's hub sessions that are not archived, each
 * beside its colour, as the session dialog offers them. A saved choice that is no longer among them (an archived
 * or still starting hub session, which the daemon takes as well) stays listed while it is the value, so an untouched
 * form does not change it; an archived one carries the Archived badge, since a run cannot report to it and starts without. */
function ReportToField({ workspaceId, value, onChange }: { workspaceId: string; value: string; onChange: (value: string) => void }): React.ReactElement {
  const t = useT();
  const sessions = useHubSessions(workspaceId);
  const owners = liveHubSessions(sessions, workspaceId);
  const held = useDaemonStore((s) => (value !== NO_OWNER && !owners.some((one) => one.id === value) ? s.sessions.get(value) : undefined));
  const listed = held ? [...owners, held] : owners;
  return (
    <OptionSelect
      label={t("scheduledTasks.form.reportTo")}
      value={listed.some((one) => one.id === value) ? value : NO_OWNER}
      onChange={onChange}
      options={[
        { value: NO_OWNER, label: t("dialog.session.reportDirectlyToUser") },
        ...listed.map((session) => ({ value: session.id, label: sessionChoiceTitle(t, session), labelContent: sessionDisplayTitle(t, session), badge: session.status === "archived" ? t("session.status.archived") : undefined, icon: <BindingBadge owner={session} decorative /> })),
      ]}
    />
  );
}
