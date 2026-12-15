import React from "react";

import { AttentionTab } from "../../components/tabs/AttentionTab";
import { useTabIndicatorPosition } from "../../components/tabs/useTabIndicatorPosition";
import { TabList, TabListContainer } from "../../primitives";

/** The dialog body can scroll as its tabs change. HeroUI's shared indicator uses viewport rectangles, so that scroll can
 * add vertical motion to the underline. This strip draws one underline and measures the tabs within their own list. */
export function PluginServerTabStrip({ label, tabs, selectedKey, trailing }: {
  label: string;
  tabs: readonly { id: string; label: string; attention: boolean }[];
  selectedKey: string;
  trailing?: React.ReactNode;
}): React.ReactElement {
  const indicatorRef = useTabIndicatorPosition(selectedKey);

  return (
    <TabListContainer
      data-trailing-control={trailing ? "" : undefined}
      style={trailing ? { "--tab-trailing-width": "var(--row-control-size)" } as React.CSSProperties : undefined}
      className="hairline-b h-10 w-full min-w-0 max-w-full"
      after={trailing ? <div className="absolute inset-y-0 end-0 z-3 flex items-center">{trailing}</div> : undefined}
    >
      <TabList label={label} fit="content" ref={indicatorRef} className="relative plugin-server-tab-list">
        {tabs.map(({ id, label, attention }) => (
          <AttentionTab key={id} id={id} label={label} attention={attention} size="content" className="gap-1" data-tab-indicator-key={id} indicator={false} />
        ))}
      </TabList>
    </TabListContainer>
  );
}
