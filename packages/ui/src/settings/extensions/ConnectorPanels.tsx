import React, { useState } from "react";

import { HelpTip } from "../../components/hint/HelpTip";
import { useT } from "../../i18n/react";
import { Tabs, TabPanel } from "../../primitives";
import { ValuesHelpBody } from "./connectorFields";
import { PluginServerTabStrip } from "./PluginServerTabStrip";
import { ConnectorEntries, secretUnset } from "./pluginServerRows";

const TAB_VARIABLES = "variables";
const TAB_ENTRIES = "entries";
const TAB_SIGN_IN = "sign-in";
/** The panels sit in one grid cell and an unselected one (inert) stays laid out, invisible, so the tallest sets the dialog's height. */
const PANEL_CLASS = "col-start-1 row-start-2 mt-0 p-0 block! [&[inert]]:invisible";

/** Keep the selected panel across edits, but reveal invalid fields on every rejected submit. */
export function useConnectorValidation() {
  const [selectedTab, setSelectedTab] = useState<string>();
  const [refusals, setRefusals] = useState(0);
  const content = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (refusals > 0) content.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [refusals]);
  return {
    content, selectedTab, setSelectedTab,
    revealErrors: (entriesInvalid: boolean) => {
      if (entriesInvalid) setSelectedTab(TAB_ENTRIES);
      setRefusals((count) => count + 1);
    },
  };
}

type PanelProps = React.ComponentProps<typeof ConnectorEntries> & {
  selectedTab: string | undefined;
  setSelectedTab: (key: string) => void;
  variables?: { panel: React.ReactNode; help: React.ReactNode; attention: boolean };
  oauth?: React.ReactNode;
  oauthAttention?: boolean;
  note?: React.ReactNode;
};

export function ConnectorPanels({ selectedTab, setSelectedTab, variables, oauth, oauthAttention, note, ...entries }: PanelProps): React.ReactElement {
  const t = useT();
  const { local, cards, errors } = entries;
  const attention: Record<string, boolean> = {
    [TAB_VARIABLES]: !!variables?.attention,
    [TAB_ENTRIES]: errors.some(Boolean) || cards.some(secretUnset) || !!note,
    [TAB_SIGN_IN]: !!oauthAttention,
  };
  const tabs = [
    ...(variables ? [{ id: TAB_VARIABLES, label: t("settings.extensions.pluginServer.tab.variables") }] : []),
    { id: TAB_ENTRIES, label: t(local ? "settings.extensions.pluginServer.tab.env" : "settings.extensions.pluginServer.tab.headers") },
    ...(local ? [] : [{ id: TAB_SIGN_IN, label: t("settings.extensions.pluginServer.tab.signIn") }]),
  ].map((tab) => ({ ...tab, attention: attention[tab.id]! }));
  // The tab the dialog opened on stays until another is chosen, however the attention changes under edits.
  const [openedOn] = useState(() => tabs.find((tab) => attention[tab.id])?.id ?? tabs[0]!.id);
  const activeTab = tabs.some((tab) => tab.id === selectedTab) ? selectedTab! : tabs.some((tab) => tab.id === openedOn) ? openedOn : TAB_ENTRIES;
  const entriesHelp = (
    <HelpTip label={t(local ? "settings.extensions.pluginServer.envHelpLabel" : "settings.extensions.pluginServer.headersHelpLabel")}>
      <ValuesHelpBody kind={local ? "variable" : "header"} before={cards.some((card) => !card.added) ? <p>{t("settings.extensions.pluginServer.entriesNote")}</p> : undefined} />
    </HelpTip>
  );
  const entriesPanel = (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-app-muted">{t(local ? "settings.extensions.connector.envIntro" : "settings.extensions.connector.headersIntro")}</p>
      {note}
      <ConnectorEntries {...entries} />
    </div>
  );
  return tabs.length === 1 ? (
    // One part only (a local server whose plugin names no variables): no strip of a single tab, but the part under a
    // heading that carries its "?".
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-1">
        <h3 className="text-sm font-semibold text-foreground">{tabs[0]!.label}</h3>
        {entriesHelp}
      </div>
      {entriesPanel}
    </div>
  ) : (
    <Tabs variant="underline" selectedKey={activeTab} onSelectionChange={setSelectedTab} className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <PluginServerTabStrip
        selectedKey={activeTab}
        trailing={activeTab === TAB_VARIABLES ? variables?.help : activeTab === TAB_ENTRIES ? entriesHelp : undefined}
        label={t("settings.extensions.pluginServer.tabs")}
        tabs={tabs}
      />
      {variables && <TabPanel id={TAB_VARIABLES} keepMounted className={PANEL_CLASS}>{variables.panel}</TabPanel>}
      <TabPanel id={TAB_ENTRIES} keepMounted className={PANEL_CLASS}>{entriesPanel}</TabPanel>
      {!local && (
        <TabPanel id={TAB_SIGN_IN} keepMounted className={PANEL_CLASS}>
          {oauth}
        </TabPanel>
      )}
    </Tabs>
  );
}
