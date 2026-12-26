import React from "react";

import { TabList, TabListContainer, TabPanel, Tabs } from "../primitives";
import { AttentionTab } from "../components/tabs/AttentionTab";
import { useListMotion } from "../components/motion/useListMotion";
import { useTabIndicatorPosition } from "../components/tabs/useTabIndicatorPosition";

export type Region = "workspaces" | "settings" | "accounts" | "connectors";

/** One region of a configuration document, as the import's review and result show it. */
export interface RegionPanel {
  id: Region;
  /** The tab's name. */
  label: string;
  /** The panel holds something that needs attention (a warning or a failure): a glyph follows the label. */
  attention: boolean;
  content: React.ReactNode;
}

const PANEL_CLASS = "mt-0 flex-col gap-4 p-0";

/**
 * The regions of a configuration document as tabs, a panel for each: the workspaces and projects, the application settings,
 * the accounts and the connectors, each present only when the document carries it. With a single region there is no tab bar and
 * the content stands as it is, unless `alwaysTabs` keeps the bar for it (the import's review does, whose tabs follow
 * the checked parts); with none there is nothing. A tab whose panel needs attention carries a warning glyph
 * after its label and says so in its accessible name and in a tooltip beside the tab. Tabs that come and go move with
 * the shared list motion. The selection is the caller's (`selected`), which can then move it to the tab holding a
 * problem; a selection that is not among the regions is the first of them. The review mounts only the selected panel.
 * The result stacks its panels in one grid row so the tallest panel sets the height.
 */
export function RegionTabs({
  label,
  regions,
  selected,
  onSelect,
  alwaysTabs = false,
  resultLayout = false,
}: {
  /** The tab list's accessible name. */
  label: string;
  regions: RegionPanel[];
  selected: Region | undefined;
  onSelect: (region: Region) => void;
  /** Keeps the tab bar for a single region, in place of letting its content stand alone. */
  alwaysTabs?: boolean;
  /** Keeps the result's panels at the height of the tallest and slides its highlight within the tab list. */
  resultLayout?: boolean;
}): React.ReactElement | null {
  const listRef = useListMotion<HTMLDivElement>({ contentWidth: true });
  const current = regions.find((region) => region.id === selected)?.id ?? regions[0]?.id;
  const resultListRef = useTabIndicatorPosition(current);
  if (regions.length === 0) return null;
  if (regions.length === 1 && !alwaysTabs) return <>{regions[0].content}</>;
  return (
    <Tabs selectedKey={current} onSelectionChange={(key) => onSelect(key as Region)} className={resultLayout ? "grid grid-cols-[minmax(0,1fr)] gap-4" : "gap-4"}>
      <TabListContainer fit="content">
        {/* Positioned, so a departing tab's visual stays in the strip's scroll. */}
        <TabList ref={resultLayout ? resultListRef : listRef} label={label} fit="content" className={resultLayout ? "relative import-result-tabs" : "relative"}>
          {regions.map((region) => (
            <RegionTab key={region.id} region={region} indicator={!resultLayout} />
          ))}
        </TabList>
      </TabListContainer>
      {regions.map((region) => (
        <TabPanel
          key={region.id}
          id={region.id}
          keepMounted={resultLayout}
          className={`${PANEL_CLASS} ${resultLayout ? "col-start-1 row-start-2 flex! [&[inert]]:invisible" : "flex"}`}
        >
          {region.content}
        </TabPanel>
      ))}
    </Tabs>
  );
}

/** One region's tab: an `AttentionTab`, which says that its panel needs attention in its name and in a tooltip beside it. */
function RegionTab({ region, indicator }: { region: RegionPanel; indicator: boolean }): React.ReactElement {
  return <AttentionTab id={region.id} data-list-motion={region.id} data-tab-indicator-key={indicator ? undefined : region.id} label={region.label} attention={region.attention} size="content" className="gap-2" indicator={indicator} />;
}
