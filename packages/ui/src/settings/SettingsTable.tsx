import React, { useLayoutEffect, useRef, useState } from "react";

import { useListMotion } from "../components/motion/useListMotion";
import { FadedScroller, useFadeRegion } from "../components/scroll/scrollFade";
import { useT } from "../i18n/react";

/** The pinned cell's start edge while the table scrolls: the hairline the rows' dividers take, as a shadow since a
 * cell's border is the row divider's. */
const PINNED_EDGE = "group-data-[overflowing]/settings-table:shadow-[inset_var(--hairline-width)_0_0_var(--panel-hairline)] group-data-[overflowing]/settings-table:rtl:shadow-[inset_calc(-1*var(--hairline-width))_0_0_var(--panel-hairline)]";

export const HEADER = "px-2 py-2 align-middle text-start text-xs font-medium whitespace-nowrap text-app-muted hairline-b";

export const CELL = "px-2 py-3 align-middle hairline-b group-[:not(:has(~[data-list-motion]))]/row:border-b-0";
export const ACTIONS_CELL = `${CELL} ${PINNED_EDGE} sticky end-0 z-1 bg-overlay`;

/** Settings lists share a focusable horizontal scroller. Measure the action column so focus
 * scrolling keeps the other columns clear of it, even when its translated label grows. */
export function SettingsTable({ label, scrollLabel = label, minWidth, head, actions = true, children }: {
  label: string;
  scrollLabel?: string;
  minWidth: string;
  head: React.ReactNode;
  actions?: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  const t = useT();
  const region = useFadeRegion({ label: scrollLabel });
  const motion = useListMotion<HTMLTableSectionElement>();
  const pinned = useRef<HTMLTableCellElement>(null);
  const [pinnedWidth, setPinnedWidth] = useState(0);
  useLayoutEffect(() => {
    const cell = pinned.current;
    if (!cell) return;
    const measure = () => setPinnedWidth(cell.offsetWidth);
    const resize = new ResizeObserver(measure);
    resize.observe(cell);
    measure();
    return () => resize.disconnect();
  }, [actions]);
  return (
    <div className={`group/settings-table rounded-lg ${region.ring}`} data-overflowing={region.overflows ? "" : undefined}>
      <FadedScroller orientation="horizontal" region={region} fade={false} endInset={actions ? pinnedWidth : 0}>
        <table aria-label={label} className={`w-full ${minWidth} border-separate border-spacing-0 text-sm`}>
          <thead>
            <tr>
              {head}
              {actions && <th ref={pinned} scope="col" className={`${HEADER} ${PINNED_EDGE} sticky end-0 z-1 bg-overlay`}>
                <span className="sr-only">{t("settings.accounts.table.actions")}</span>
              </th>}
            </tr>
          </thead>
          <tbody ref={motion}>{children}</tbody>
        </table>
      </FadedScroller>
    </div>
  );
}
