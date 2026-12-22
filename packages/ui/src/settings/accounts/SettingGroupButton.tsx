import React, { useId, useRef, useState } from "react";

import { providerLabel } from "../../agents/providers";
import { AttendedStatusAnnouncer } from "../../components/announce/AttendedStatusAnnouncer";
import { StatusAnnouncer } from "../../components/announce/StatusAnnouncer";
import { alertAppDataFailure } from "../../components/alerts/raiseError";
import { Dialog } from "../../components/dialog/Dialog";
import { useHandoffAfterRemoval } from "../../components/focus/HandoffOnUnmount";
import { RetryStatusMark } from "../../components/status/RetryStatusMark";
import { ProviderName } from "../../components/text/ProviderName";
import { failureSummaryText } from "../../errors/errorText";
import { isolate } from "../../i18n/isolate";
import { Message, useCurrentLanguage, useT } from "../../i18n/react";
import { Button, partSelector } from "../../primitives";
import type { Agent, SettingDescriptor } from "../../protocol";
import { useDaemon, useDaemonStore, useProviders } from "../../store";
import { SettingRow } from "../SettingRow";
import { ChoiceSelect } from "./ChoiceSelect";
import { ModelFamilySelect } from "./ModelFamilySelect";
import { useSettingCopy } from "./providerSettingCopy";
import { type ModelFamilies, useModelFamilies } from "./useModelFamilies";

interface GroupProps {
  agent: Agent;
  /** The group's id, under which the provider's presentation module words it. */
  group: string;
  /** The group's settings to choose a value for (`isGroupMember`) that the daemon serves, in the group's order. */
  members: SettingDescriptor[];
}

/** Whether a setting is of a kind a group shows: one with a value to choose. */
export function isGroupMember({ kind }: SettingDescriptor): boolean {
  return kind.type === "choice" || kind.type === "model_family";
}

/** The settings of `members` whose value is not their default. */
function useCustomized(agent: Agent, members: SettingDescriptor[]): SettingDescriptor[] {
  const stored = useDaemonStore((s) => s.settings.provider_settings[agent]);
  return members.filter(({ id, kind }) => typeof stored?.[id] === "string" && !(kind.type !== "switch" && kind.default === stored[id]));
}

/** The Edit button of settings a provider has edited as one (`ProviderPresentation.settingGroups`), named by the action and
 * the group, which opens them in a dialog of their own. */
export function SettingGroupButton({ agent, group, members }: GroupProps): React.ReactElement | null {
  const t = useT();
  const id = useId();
  const [open, setOpen] = useState(false);
  const heading = useSettingCopy(agent, group).text("heading");
  if (!heading) return null;
  return (
    <>
      <Button size="sm" variant="outline" labelledBy={`${id}-action ${id}-group`} onPress={() => setOpen(true)}>
        <span id={`${id}-action`}>{t("common.edit")}</span>
        <span id={`${id}-group`} hidden>{heading}</span>
      </Button>
      {open && <SettingGroupDialog agent={agent} group={group} members={members} title={heading} onClose={() => setOpen(false)} />}
    </>
  );
}

/** A row of the group's own, for a daemon that does not serve the switch the button belongs beside. */
export function SettingGroupRow(props: GroupProps): React.ReactElement | null {
  const heading = useSettingCopy(props.agent, props.group).text("heading");
  return heading ? <SettingRow compact label={heading}><SettingGroupButton {...props} /></SettingRow> : null;
}

/** A group's settings as one mapping, over the agent's settings: what the mapping is for, then a list of two columns, each
 * setting's name with its select. The families of models some settings choose from are asked for as it opens; where they
 * cannot be read, a mark after the column's name says why. A choice is saved when picked, as in a row of its own, so the footer holds only Restore
 * defaults, which is unavailable while there is nothing to restore; the header's close button, Escape and a click outside
 * close the dialog. */
function SettingGroupDialog({ agent, group, members, title, onClose }: GroupProps & { title: string; onClose: () => void }): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  const copy = useSettingCopy(agent, group);
  const customized = useCustomized(agent, members);
  const [restoring, setRestoring] = useState(false);
  const [restored, setRestored] = useState(false);
  const atDefaults = customized.length === 0;
  const hasFamilies = members.some(({ kind }) => kind.type === "model_family");
  const families = useModelFamilies(agent, hasFamilies);
  const language = useCurrentLanguage();
  const familiesFailure = useDaemonStore((s) => (families.failure === undefined ? undefined : failureSummaryText(t, language, families.failure, s)));
  const noFamilies = families.status === "ready" && families.providers.length === 0;
  const providers = useProviders();
  // Every other failure ends in a no-break space, so that one in the same words as the last is said again
  // (`useGitRetryAnnouncement`).
  const failureSaid = familiesFailure && (families.failures % 2 === 0 ? `${familiesFailure}\u00A0` : familiesFailure);
  const familiesStatus = families.status === "loading"
    ? t("dialog.agentSettings.modelsLoading")
    : failureSaid ?? (noFamilies ? t("settings.accounts.modelFamily.none", { agent: isolate(providerLabel(t, providers, agent)) }) : undefined);
  const markId = useId();
  const mapping = useRef<HTMLDivElement>(null);
  // The mark goes as Try again answers with the families, which unlocks the selects in the same commit.
  const handoffFrom = useHandoffAfterRemoval(() =>
    mapping.current?.querySelector<HTMLElement>(`:is(${partSelector.selectTrigger}):not(:disabled)`)
    ?? mapping.current?.closest("[role=dialog]")?.querySelector<HTMLElement>(partSelector.dialogCloseButton));
  const restore = async () => {
    setRestoring(true);
    // Each setting is a save of its own: one that fails leaves the others restored, and one alert says so.
    const saves = await Promise.allSettled(customized.map(({ id }) => request({ type: "set_provider_setting", agent, setting: id, value: null })));
    setRestoring(false);
    const failed = saves.find((save) => save.status === "rejected");
    if (failed) alertAppDataFailure(copy.text("restoreFailedTitle") ?? copy.saveFailedTitle())(failed.reason);
    else setRestored(true);
  };
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <Button variant="secondary" pending={restoring} unavailable={atDefaults && !restoring ? t("settings.accounts.settingGroup.atDefaults") : ""} onPress={() => void restore()}>
          {t("common.restoreDefaults")}
        </Button>
      }
    >
      <StatusAnnouncer text={restored && atDefaults ? t("settings.accounts.settingGroup.atDefaults") : undefined} />
      {/* The reading starts as the dialog takes focus, and can end as a popover gives it back. */}
      <AttendedStatusAnnouncer clearAfterRead text={familiesStatus} />
      <p className="text-sm text-app-muted">{copy.node("explanation")}</p>
      <div ref={mapping} className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-6 gap-y-2">
        <span className="text-xs text-app-muted">{copy.text("column.setting")}</span>
        <span className="flex items-center gap-1 text-xs text-app-muted">
          {copy.text("column.choice")}
          {families.failure !== undefined && (
            <>
              {handoffFrom(`[data-status-mark-id="${markId}"]`)}
              <RetryStatusMark tone="warning" markId={markId} label={t("dialog.agentSettings.modelsFailedMark")} error={families.failure} retrying={families.status === "loading"} onRetry={families.retry} />
            </>
          )}
        </span>
        {members.map((descriptor) => <GroupedSetting key={descriptor.id} agent={agent} descriptor={descriptor} families={families} />)}
      </div>
      {noFamilies && <p className="text-sm text-app-muted"><Message id="settings.accounts.modelFamily.none" params={{ agent: <ProviderName agent={agent} /> }} /></p>}
    </Dialog>
  );
}

/** One setting of a group: its name in the group, and its select in the second column. */
function GroupedSetting({ agent, descriptor, families }: { agent: Agent; descriptor: SettingDescriptor; families: ModelFamilies }): React.ReactElement | null {
  const copy = useSettingCopy(agent, descriptor.id);
  const label = copy.text("inGroup") ?? copy.text("heading") ?? descriptor.id;
  const { kind } = descriptor;
  if (kind.type === "choice") return <ChoiceSelect agent={agent} descriptor={descriptor} choices={kind.choices} defaultValue={kind.default} besideLabel label={label} />;
  if (kind.type === "model_family") return <ModelFamilySelect agent={agent} descriptor={descriptor} kind={kind} families={families} label={label} />;
  return null;
}
