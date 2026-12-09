import React, { useLayoutEffect, useState } from "react";

import { AttentionTab } from "../../components/tabs/AttentionTab";
import { TabList, TabListContainer } from "../../primitives";

/** The dialog body can scroll as its tabs change. HeroUI's shared indicator uses viewport rectangles, so that scroll can
 * add vertical motion to the underline. This strip draws one underline and measures the tabs within their own list. */
export function PluginServerTabStrip({ label, tabs, selectedKey, trailing }: {
  label: string;
  tabs: readonly { id: string; label: string; attention: boolean }[];
  selectedKey: string;
  trailing?: React.ReactNode;
}): React.ReactElement {
  const [list, setList] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!list) return;
    const selector = `[data-plugin-server-tab="${CSS.escape(selectedKey)}"]`;
    const update = () => {
      const selected = list.querySelector<HTMLElement>(selector);
      const left = selected ? `${selected.offsetLeft}px` : "";
      const width = selected ? `${selected.offsetWidth}px` : "";
      if (left !== list.style.getPropertyValue("--tab-underline-left")) list.style.setProperty("--tab-underline-left", left);
      if (width !== list.style.getPropertyValue("--tab-underline-width")) list.style.setProperty("--tab-underline-width", width);
    };
    const resize = new ResizeObserver(update);
    resize.observe(list);
    for (const tab of list.querySelectorAll("[data-plugin-server-tab]")) resize.observe(tab);
    update();
    return () => resize.disconnect();
  });

  return (
    <TabListContainer
      data-trailing-control={trailing ? "" : undefined}
      style={trailing ? { "--tab-trailing-width": "var(--row-control-size)" } as React.CSSProperties : undefined}
      className="hairline-b h-10 w-full min-w-0 max-w-full"
      after={trailing ? <div className="absolute inset-y-0 end-0 z-3 flex items-center">{trailing}</div> : undefined}
    >
      <TabList label={label} fit="content" ref={setList} className="relative plugin-server-tab-list">
        {tabs.map(({ id, label, attention }) => (
          <AttentionTab key={id} id={id} label={label} attention={attention} size="content" className="gap-1" data-plugin-server-tab={id} indicator={false} />
        ))}
      </TabList>
    </TabListContainer>
  );
}
