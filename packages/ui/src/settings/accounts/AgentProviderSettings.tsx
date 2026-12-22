import React, { useState } from "react";

import { servedProvider, switchValue } from "../../agents/providers";
import { alertAppDataFailure } from "../../components/alerts/raiseError";
import type { Agent, SettingDescriptor } from "../../protocol";
import { settingGroups } from "../../providers/registry";
import { useDaemon, useDaemonStore, useProviders } from "../../store";
import { SettingHelp, useSettingCopy } from "./providerSettingCopy";
import { SettingRow, SettingSwitch } from "../SettingRow";
import { ChoiceSelect, type ChoiceProps } from "./ChoiceSelect";
import { isGroupMember, SettingGroupButton, SettingGroupRow } from "./SettingGroupButton";

/** A choice setting's row: its name with its help tip, and its select at the end. */
function ChoiceSetting(props: ChoiceProps): React.ReactElement | null {
  const copy = useSettingCopy(props.agent, props.descriptor.id);
  const heading = copy.text("heading");
  if (!heading) return null;
  return (
    <SettingRow fill label={heading} help={<SettingHelp copy={copy} />}>
      <div className="w-64 max-w-full"><ChoiceSelect {...props} label={copy.text("label") ?? heading} /></div>
    </SettingRow>
  );
}

/** A switch setting, saved when toggled; the switch stays unavailable while the save is unanswered. It shows the value
 * the daemon carries in `settings.provider_settings`, which is the one in effect (the user's choice, else the setting's
 * default); a provider with no entry reads on unless the schema's default is off. `children` stand before the switch,
 * whatever its state: the buttons of the groups of settings that belong to it. */
function SwitchSetting({ agent, descriptor, children }: { agent: Agent; descriptor: SettingDescriptor; children: React.ReactNode }): React.ReactElement | null {
  const { request } = useDaemon();
  const copy = useSettingCopy(agent, descriptor.id);
  const stored = useDaemonStore((s) => s.settings.provider_settings[agent]?.[descriptor.id]);
  const [busy, setBusy] = useState(false);
  const heading = copy.text("heading");
  if (!heading) return null;
  const change = (value: boolean) => {
    setBusy(true);
    void request({ type: "set_provider_setting", agent, setting: descriptor.id, value })
      .catch(alertAppDataFailure(copy.saveFailedTitle()))
      .finally(() => setBusy(false));
  };
  return (
    <SettingRow
      label={heading}
      help={<SettingHelp copy={copy} />}
      compact
    >
      <div className="flex items-center gap-3">
        {children}
        <SettingSwitch
          label={copy.text("label") ?? heading}
          isSelected={switchValue(descriptor, stored)}
          unavailable={busy}
          onChange={change}
        />
      </div>
    </SettingRow>
  );
}

/** An agent's provider settings, one row for each the daemon serves for it (`ProviderInfo.settings`), in the agent's
 * settings dialog: each applies to every account of the agent, which the dialog says once above its rows (see
 * `docs/product/per-agent-settings.md`).
 * Settings the module has edited as one (`settingGroups`) have no rows: a button on the row of the switch they belong to
 * opens them, or, where that switch is not served, one on a single row in the place of the first of them.
 * A setting the provider's presentation module has no words for is not shown, nor is one of a kind this build does not
 * know, nor a `model_family` one outside a group: its choices are read only as a group's dialog opens. */
export function AgentProviderSettings({ agent }: { agent: Agent }): React.ReactElement {
  const settings = servedProvider(useProviders(), agent)?.settings ?? [];
  const groups = settingGroups(agent).map(([id, { on, settings: ids }]) => ({
    id,
    on: settings.find((descriptor) => descriptor.id === on && descriptor.kind.type === "switch"),
    members: ids.flatMap((member) => settings.filter((descriptor) => descriptor.id === member && isGroupMember(descriptor))),
  }));
  const isFirstOf = (descriptor: SettingDescriptor, members: SettingDescriptor[]) => settings.find((setting) => members.includes(setting)) === descriptor;
  return (
    <>
      {settings.map((descriptor) => {
        const { kind } = descriptor;
        const group = groups.find(({ members }) => members.includes(descriptor));
        if (group) return !group.on && isFirstOf(descriptor, group.members) ? <SettingGroupRow key={group.id} agent={agent} group={group.id} members={group.members} /> : null;
        if (kind.type === "choice") return <ChoiceSetting key={descriptor.id} agent={agent} descriptor={descriptor} choices={kind.choices} defaultValue={kind.default} />;
        if (kind.type === "switch") {
          return (
            <SwitchSetting key={descriptor.id} agent={agent} descriptor={descriptor}>
              {groups.map(({ id, on, members }) => on === descriptor && members.length > 0 && <SettingGroupButton key={id} agent={agent} group={id} members={members} />)}
            </SwitchSetting>
          );
        }
        return null;
      })}
    </>
  );
}
