import React, { useId, useRef, useState } from "react";

import type { LaunchFieldEdit } from "../agents/agentFields";
import { CompatibilityPicker } from "./AgentCompatibilityField";
import { compatibilitySettings } from "../agents/launchCompatibility";
import { storedAccount } from "../accounts/accountInheritance";
import { useHandoffAfterRemoval } from "../components/focus/HandoffOnUnmount";
import { Description, partSelector } from "../primitives";
import { useT } from "../i18n/react";
import type { Agent, Launch, PerAgent, SettingDescriptor } from "../protocol";
import { useDaemonStore, useProviders } from "../store";
import { SettingHelp, useSettingCopy } from "../settings/accounts/providerSettingCopy";
import { AgentLaunchSection } from "./AgentLaunchSection";
import { EffortPicker, type LaunchModels, ModelPicker, ModelsFailureMark } from "./LaunchSettingsFields";

/** What the section holds for each agent, the way the workspace dialog does: its account, and what its hub
 * sessions and its project sessions are launched with. */
export interface WorkspaceAgentSettings {
  accounts: PerAgent<string | null>;
  launch: PerAgent<Launch>;
  project_session_launch: PerAgent<Launch>;
}

/**
 * The workspace dialog's Advanced section: the model and reasoning effort of the workspace's hub
 * sessions and of its project sessions, for one agent at a time, chosen on a row of tabs above them.
 * Each agent's panel is a table, the kinds of session as columns and the settings as rows, which
 * stacks at the tablet boundary and below (see `LaunchMatrix`).
 * Until a tab is picked it follows `defaultAgent`, the hub session agent, as the user changes
 * it; a picked tab stays. Every agent's values are kept in `values` whichever tab is showing. The tabs
 * are the added agents, in the order they were added; an agent known to be missing or not added has no
 * tab, unless the workspace still stores a value for it, which stays, marked, until every one of its
 * values is cleared. `children` are the section's further fields, which hold
 * for every agent: they sit below a frame around the tabs and their panels, so they do not read as
 * part of the agent shown.
 *
 * The list of models is the shown agent's, asked for the account the workspace is set to for it
 * (`values` holds the accounts too) and only once the section is open.
 */
export function WorkspaceLaunchFields({
  defaultAgent,
  values,
  onChange,
  children,
}: {
  defaultAgent: Agent;
  values: WorkspaceAgentSettings;
  onChange: (kind: "launch" | "project_session_launch", agent: Agent, ...edit: LaunchFieldEdit) => void;
  children?: React.ReactNode;
}): React.ReactElement {
  const accounts = useDaemonStore((s) => s.settings.accounts);
  const [expanded, setExpanded] = useState(false);
  const stores = (agent: Agent) =>
    !!(
      Object.keys(values.launch[agent].compatibility).length ||
      Object.keys(values.project_session_launch[agent].compatibility).length ||
      values.launch[agent].model ||
      values.launch[agent].effort ||
      values.project_session_launch[agent].model ||
      values.project_session_launch[agent].effort
    );
  return (
    <AgentLaunchSection
      defaultAgent={defaultAgent}
      expanded={expanded}
      onExpandedChange={setExpanded}
      stores={stores}
      accountFor={(agent) => storedAccount(values.accounts[agent], agent, accounts)}
      renderFields={(launch) => (
        <LaunchMatrix
          launch={launch}
          hubSessions={values.launch[launch.agent]}
          projectSessions={values.project_session_launch[launch.agent]}
          onWorkspaceChange={(...edit) => onChange("launch", launch.agent, ...edit)}
          onProjectChange={(...edit) => onChange("project_session_launch", launch.agent, ...edit)}
        />
      )}
    >
      {children}
    </AgentLaunchSection>
  );
}

function CompatibilityName({ agent, descriptor, id }: { agent: Agent; descriptor: SettingDescriptor; id?: string }): React.ReactElement | null {
  const copy = useSettingCopy(agent, descriptor.id);
  const heading = copy.text("heading");
  if (!heading) return null;
  return <><span id={id} aria-hidden="true">{heading}</span><SettingHelp copy={copy} /></>;
}

/**
 * One agent's two pairs of settings as a table above the tablet boundary: a column for each kind
 * of session, a row for each setting, so a row is as tall as the taller of its two pickers. Below
 * it the cells stack under a heading for each kind, and each picker shows the name of its setting
 * above it. The headers are for the eye alone, hidden from assistive technology: each picker is
 * named by the two it sits under, its kind first. The project pickers are also described by their
 * override note below the table. The pickers show their loading state inside their triggers;
 * why there is no model list is a warning mark after the Model setting's name, in the row header
 * (stacked, above each picker).
 */
export function LaunchMatrix({
  launch,
  hubSessions,
  projectSessions,
  onWorkspaceChange,
  onProjectChange,
}: {
  launch: LaunchModels;
  hubSessions: Launch;
  projectSessions: Launch;
  onWorkspaceChange: (...edit: LaunchFieldEdit) => void;
  onProjectChange: (...edit: LaunchFieldEdit) => void;
}): React.ReactElement {
  const t = useT();
  const compatibility = compatibilitySettings(useProviders(), launch.agent);
  const id = useId();
  const [workspaceKindId, projectKindId, modelRowId, effortRowId, projectNoteId] = [
    "workspace-kind",
    "project-kind",
    "model-row",
    "effort-row",
    "project-note",
  ].map((name) => `${id}-${name}`);
  const model = t("dialog.agentSettings.model");
  const effort = t("dialog.agentSettings.effort");
  // Each cell is placed by its own classes, so the source order (a kind's heading and pickers, then
  // the next kind's) is the stacked order and the order of the tab stops. A row header is as high
  // as a picker and at its top, so it stays with the picker when a note makes the cell taller.
  const cell = "flex min-w-0 flex-col gap-1.5";
  const settingName = "text-sm tablet:hidden";
  const kindHeading = "text-sm font-medium tablet:font-normal";
  const rowHeader = "hidden text-sm tablet:col-start-1 tablet:flex tablet:h-9 tablet:items-center tablet:gap-1 tablet:self-start";
  // The mark on the Model setting's name, a button, stands beside the name rather than in it: the name is what
  // the pickers are labelled by, and is hidden from assistive technology, which the mark must not be.
  const modelMarkId = `${id}-model-mark`;
  const modelMark = <ModelsFailureMark launch={launch} markId={modelMarkId} />;
  const workspaceModelCell = useRef<HTMLDivElement>(null);
  // When the mark goes while it holds focus, the workspace's Model picker takes it, as a labelled field's trigger does. The
  // handoff sits before the first of the mark's places, so it runs while the others are still in the document.
  const handoffFrom = useHandoffAfterRemoval(() => workspaceModelCell.current?.querySelector<HTMLElement>(partSelector.selectTrigger));
  const modelMarkHandoff = launch.modelFailure !== undefined && handoffFrom(`[data-status-mark-id="${modelMarkId}"]`);
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-3 tablet:grid-cols-[max-content_repeat(2,minmax(0,1fr))]">
        <div className={`${rowHeader} tablet:row-start-2`}>
          <span id={modelRowId} aria-hidden="true">{model}</span>
          {modelMarkHandoff}
          {modelMark}
        </div>
        <div id={effortRowId} aria-hidden="true" className={`${rowHeader} tablet:row-start-3`}>{effort}</div>
        <div id={workspaceKindId} aria-hidden="true" className={`${kindHeading} tablet:col-start-2 tablet:row-start-1`}>{t("dialog.workspace.launchHub")}</div>
        <div ref={workspaceModelCell} className={`${cell} tablet:col-start-2 tablet:row-start-2`}>
          <span className={`${settingName} flex items-center gap-1`}>
            <span aria-hidden="true">{model}</span>
            {modelMark}
          </span>
          <ModelPicker launch={launch} model={hubSessions.model} onChange={(value) => onWorkspaceChange("model", value)} hideLabel labelledBy={`${workspaceKindId} ${modelRowId}`} />
        </div>
        <div className={`${cell} tablet:col-start-2 tablet:row-start-3`}>
          <span aria-hidden="true" className={settingName}>{effort}</span>
          <EffortPicker launch={launch} model={hubSessions.model} effort={hubSessions.effort} onChange={(value) => onWorkspaceChange("effort", value)} hideLabel labelledBy={`${workspaceKindId} ${effortRowId}`} />
        </div>
        {compatibility.map((descriptor, index) => (
          <React.Fragment key={descriptor.id}>
            <div style={{ "--compatibility-row": index + 4 } as React.CSSProperties} className={`${rowHeader} tablet:row-start-(--compatibility-row)`}>
              <CompatibilityName agent={launch.agent} descriptor={descriptor} id={`${id}-compatibility-${descriptor.id}`} />
            </div>
            <div style={{ "--compatibility-row": index + 4 } as React.CSSProperties} className={`${cell} tablet:col-start-2 tablet:row-start-(--compatibility-row)`}>
              <div className={`${settingName} flex items-center gap-1`}><CompatibilityName agent={launch.agent} descriptor={descriptor} /></div>
              <CompatibilityPicker agent={launch.agent} descriptor={descriptor} labelledBy={`${workspaceKindId} ${id}-compatibility-${descriptor.id}`}
                value={hubSessions.compatibility[descriptor.id] ?? null}
                onChange={(value) => onWorkspaceChange(`compatibility.${descriptor.id}`, value)} />
            </div>
          </React.Fragment>
        ))}
        <div id={projectKindId} aria-hidden="true" className={`mt-1 tablet:mt-0 ${kindHeading} tablet:col-start-3 tablet:row-start-1`}>{t("dialog.workspace.launchProject")}</div>
        <div className={`${cell} tablet:col-start-3 tablet:row-start-2`}>
          <span className={`${settingName} flex items-center gap-1`}>
            <span aria-hidden="true">{model}</span>
            {modelMark}
          </span>
          <ModelPicker launch={launch} model={projectSessions.model} onChange={(value) => onProjectChange("model", value)} hideLabel labelledBy={`${projectKindId} ${modelRowId}`} describedBy={projectNoteId} />
        </div>
        <div className={`${cell} tablet:col-start-3 tablet:row-start-3`}>
          <span aria-hidden="true" className={settingName}>{effort}</span>
          <EffortPicker launch={launch} model={projectSessions.model} effort={projectSessions.effort} onChange={(value) => onProjectChange("effort", value)} hideLabel labelledBy={`${projectKindId} ${effortRowId}`} describedBy={projectNoteId} />
        </div>
        {compatibility.map((descriptor, index) => (
          <div key={descriptor.id} style={{ "--compatibility-row": index + 4 } as React.CSSProperties} className={`${cell} tablet:col-start-3 tablet:row-start-(--compatibility-row)`}>
            <div className={`${settingName} flex items-center gap-1`}><CompatibilityName agent={launch.agent} descriptor={descriptor} /></div>
            <CompatibilityPicker agent={launch.agent} descriptor={descriptor} labelledBy={`${projectKindId} ${id}-compatibility-${descriptor.id}`} describedBy={projectNoteId}
              value={projectSessions.compatibility[descriptor.id] ?? null}
              onChange={(value) => onProjectChange(`compatibility.${descriptor.id}`, value)} />
          </div>
        ))}
      </div>
      <Description id={projectNoteId}>{t("dialog.workspace.projectLaunchOverridesNote")}</Description>
    </div>
  );
}
