import React, { useRef, useState } from "react";
import { agentChoiceBadge, listedPickerAgents } from "../agents/agents";
import { providerLabel } from "../agents/providers";
import { AgentIcon } from "../components/icons/AgentIcon";
import { StatusBadge } from "../components/status/StatusBadge";
import { Tab, TabList, TabListContainer, TabPanel, Tabs } from "../primitives";
import { useFocusHandoff } from "../components/focus/useFocusHandoff";
import { useListMotion } from "../components/motion/useListMotion";
import { useT } from "../i18n/react";
import type { Agent } from "../protocol";
import { useDaemonStore, useProviders } from "../store";
import { LabelledGroup } from "../components/form/LabelledGroup";
import { AdvancedSection } from "../components/form/AdvancedSection";
import { type LaunchModels, useLaunchModels } from "./LaunchSettingsFields";

/** Both dialogs follow the default agent until a tab is picked. Fields below the frame apply to every agent. */
export function AgentLaunchSection({
  defaultAgent, stores, accountFor, renderFields, expanded, onExpandedChange, children,
}: {
  defaultAgent: Agent;
  stores: (agent: Agent) => boolean;
  accountFor: (agent: Agent) => string | null;
  renderFields: (launch: LaunchModels) => React.ReactNode;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  children?: React.ReactNode;
}): React.ReactElement {
  const t = useT();
  const providers = useProviders();
  const agentAvailability = useDaemonStore((s) => s.agentAvailability);
  const addedAgents = useDaemonStore((s) => s.settings.added_agents);
  const [picked, setPicked] = useState<Agent>();
  const listed = listedPickerAgents(agentAvailability, addedAgents, providers, stores);
  // The agent picked, else the default agent, else the first listed: a tab can go away
  // under the user, when the last value stored for a missing or not added agent is cleared, and one that comes
  // back does not take the view from the one shown meanwhile.
  if (picked && !listed.includes(picked)) setPicked(undefined);
  const agent = [picked, defaultAgent].find((candidate) => candidate && listed.includes(candidate)) ?? listed[0] ?? defaultAgent;
  const rootRef = useRef<HTMLDivElement>(null);
  // Tabs come and go while the section is open, as values for a missing agent are cleared or availability changes.
  const tabsRef = useListMotion<HTMLDivElement>({ contentWidth: true });
  const focusHandoff = useFocusHandoff(() => rootRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus());
  const launch = useLaunchModels(agent, accountFor(agent), expanded && listed.length > 0);

  return (
    <AdvancedSection expanded={expanded} onExpandedChange={onExpandedChange} status={launch.modelText}>
      {listed.length > 0 && (
        <LabelledGroup label={t("dialog.agentSettings.launchTitle")}>
          <div ref={rootRef} {...focusHandoff} className="rounded-xl border border-separator p-4">
            <Tabs selectedKey={agent} onSelectionChange={(key) => setPicked(key as Agent)} className="gap-4">
              <TabListContainer fit="content">
                {/* Positioned, so a departing tab's visual stays in the strip's scroll. */}
                <TabList ref={tabsRef} label={t("dialog.workspace.launchAgent")} fit="content" className="relative">
                  {listed.map((option) => {
                    const badge = agentChoiceBadge(t, agentAvailability, addedAgents, option);
                    return (
                      <Tab key={option} id={option} data-list-motion={option} size="content" className="gap-2">
                        <AgentIcon agent={option} />
                        {providerLabel(t, providers, option)}
                        {badge && <StatusBadge>{badge}</StatusBadge>}
                      </Tab>
                    );
                  })}
                </TabList>
              </TabListContainer>
              {listed.map((option) => (
                <TabPanel key={option} id={option} className="mt-0 p-0">
                  {option === agent && renderFields(launch)}
                </TabPanel>
              ))}
            </Tabs>
          </div>
        </LabelledGroup>
      )}
      {children}
    </AdvancedSection>
  );
}
