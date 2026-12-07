import React from "react";

import { Tab, TabList, TabListContainer } from "../../primitives";
import { AttentionTab } from "./AttentionTab";

/** The strip of text-only tabs for the `Tabs` it sits in, one per entry of `tabs`, from the strip's start at their
 * content's width; it scrolls with its edge labels when they do not fit. `label` is the tab list's accessible name.
 *
 * With `underline`, for the `Tabs` of `variant="underline"`, it is an underline strip, as on a page of Settings, whose
 * own sections are the filled strip: a row `h-10` with a divider drawn under it across the whole row, the tabs at their
 * content width from the start, the selected one marked by an underline over the divider. `underline` names the kind
 * of divider, the one the surface under the strip divides with: `"hairline"` over a flat surface's rows (a Settings
 * page), `"groove"` in a pane.
 *
 * The underline look is HeroUI's `.tabs--secondary > .tabs__list-container`, so the strip has to be a direct child of
 * the `Tabs`, with nothing (a wrapper, a block around it) between them; what belongs on the strip's row goes in
 * `trailing`, which is a control at the end of the row, flush with it (as `AgentTabList`'s): `trailingWidth`, a CSS
 * length, is the room it takes, which the tabs and their scroll-forward chevron leave clear.
 */
export function TextTabStrip({ label, tabs, underline, trailing, trailingWidth = "var(--row-control-size)" }: {
  label: string;
  /** A tab with `attention` (a string label then) shows a warning glyph and says so while its panel needs it (`AttentionTab`). */
  tabs: readonly ({ id: string; label: React.ReactNode } | { id: string; label: string; attention: boolean })[];
  underline?: "hairline" | "groove";
  trailing?: React.ReactNode;
  trailingWidth?: string;
}): React.ReactElement {
  return (
    <TabListContainer
      fit={underline ? undefined : "content"}
      data-trailing-control={trailing ? "" : undefined}
      style={trailing ? { "--tab-trailing-width": trailingWidth } as React.CSSProperties : undefined}
      className={underline ? `h-10 w-full min-w-0 max-w-full ${underline === "groove" ? "groove-b" : "hairline-b"}` : undefined}
      after={trailing ? <div className="absolute inset-y-0 end-0 z-3 flex items-center">{trailing}</div> : undefined}
    >
      <TabList label={label} fit="content" className={underline ? "relative" : undefined}>
        {tabs.map((tab) => "attention" in tab ? (
          <AttentionTab key={tab.id} id={tab.id} label={tab.label} attention={tab.attention} size="content" className="gap-1" indicatorClassName={underline ? "-bottom-1" : undefined} />
        ) : (
          <Tab key={tab.id} id={tab.id} size="content" indicatorClassName={underline ? "-bottom-1" : undefined}>
            {tab.label}
          </Tab>
        ))}
      </TabList>
    </TabListContainer>
  );
}
