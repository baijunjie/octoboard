import { useState } from "react";

import type { AsideLayout } from "../layout/AsidePane";
import type { DockPhase } from "../layout/paneDockMotion";
import { usePaneWidth } from "../layout/paneWidth";
import type { PaneToggles } from "../layout/usePaneToggles";
import { MIN_PANEL_COLUMN_WIDTH, MIN_SINGLE_COLUMN_ASIDE_WIDTH, MIN_TWO_COLUMN_ASIDE_WIDTH, PANEL_ASIDE_INSET, PANEL_COLUMN_GAP } from "../layout/panelColumnWidth";
import { columnSplit, panelColumns } from "../panels/panelColumns";
import type { PanelKind } from "../layout/panelKind";

interface RetainedColumn {
  width: number;
  kinds: readonly string[];
}

/**
 * The widths of the sidebar's column and of the right pane, and how the right pane is laid out:
 * docked, folded with a panel floating in a pane of its own, or floating over the agent terminal.
 * The sidebar column's dock phase is set by the sidebar as its ease runs (`setSidebarColumnPhase`).
 */
export function usePaneWidths({
  noSidebar,
  isNarrow,
  sidebarDocked,
  stackedPanelCount,
  stackedPanelKinds,
  columnShare,
  panelWidthKey,
  maximized = false,
  asideOverlay,
  asideDocked,
  paneShown,
  columnShown,
  asideFloats,
  asidePeek,
  floatingKind,
}: {
  /** There is no sidebar to give room to: no workspace, and no devices page standing in for its sessions. */
  noSidebar: boolean;
  isNarrow: boolean;
  sidebarDocked: boolean;
  stackedPanelCount: number;
  stackedPanelKinds?: readonly string[];
  columnShare?: number;
  panelWidthKey?: string;
  maximized?: boolean;
  asideOverlay: boolean;
  asideDocked: boolean;
  paneShown: boolean;
  columnShown: boolean;
  asideFloats: boolean;
  asidePeek: PaneToggles["asidePeek"];
  floatingKind: PanelKind | undefined;
}) {
  // The sidebar's handle sits at its column's settled edge. During the ease that edge is still
  // moving, and the handle's own position is the settled width, so it stays off until the ease has
  // finished. The aside does not ease.
  const [sidebarColumnPhase, setSidebarColumnPhase] = useState<DockPhase>(sidebarDocked ? "open" : "closed");
  // A closing sidebar column keeps its width clamp until it leaves the row, so its content cannot
  // widen and reflow on the first frame. A sidebar that cannot fit floats and takes no room from the aside beside it.
  const asideMin = !asideFloats && stackedPanelCount > 2 ? MIN_TWO_COLUMN_ASIDE_WIDTH : MIN_SINGLE_COLUMN_ASIDE_WIDTH;
  const sidebarWidth = usePaneWidth("sidebar", {
    sidebar: !noSidebar && !isNarrow && (sidebarDocked || sidebarColumnPhase !== "closed"),
    aside: asideDocked,
  }, asideMin);
  const [allocation, setAllocation] = useState<{
    kinds: readonly string[];
    columns: string[][];
    width: number;
    preferredWidth: number;
    adjustment: number;
    share: number | undefined;
    mobile: boolean;
    key: string | undefined;
    maximized: boolean;
    retainedColumn?: RetainedColumn;
    keepPairColumns: boolean;
    stackedPair?: readonly string[];
    pair: { width: number; kinds: string } | undefined;
  }>();
  const asideWidth = usePaneWidth("aside", {
    sidebar: !noSidebar && !isNarrow && sidebarDocked,
    aside: asideDocked,
  }, asideMin, allocation?.adjustment ?? 0);
  const kinds = stackedPanelKinds ?? Array.from({ length: stackedPanelCount }, (_, index) => String(index));
  const contentWidth = asideWidth.width - PANEL_ASIDE_INSET;
  const preferredChanged = allocation !== undefined && allocation.preferredWidth !== asideWidth.preferredWidth;
  const changed = allocation !== undefined && allocation.kinds.join("\0") !== kinds.join("\0");
  // A complete surviving column takes precedence over how its cards were arranged before
  // the third card opened. Even a wide column stays stacked until the user resizes it.
  const survivingPair = kinds.length === 2 && allocation?.kinds.length === 3
    && allocation.columns[1]?.join("\0") === kinds.join("\0");
  const closedMaximized = allocation?.maximized && !maximized && !changed && !asideFloats && !asideOverlay
    && allocation.key === panelWidthKey && allocation.retainedColumn !== undefined;
  let stackedPair = allocation?.stackedPair;
  if (preferredChanged) stackedPair = undefined;
  else if (!asideFloats) {
    if (!maximized && kinds.length === 2 && (survivingPair || closedMaximized)) stackedPair = kinds;
    else if (allocation?.key !== panelWidthKey || kinds.length === 0 || !kinds.every((kind) => stackedPair?.includes(kind))) stackedPair = undefined;
  }
  const keepStacked = !asideFloats && stackedPair !== undefined && kinds.length === 2;
  const columns = keepStacked ? [[...kinds]] : panelColumns(kinds, contentWidth, PANEL_COLUMN_GAP);
  const keepPairColumns = allocation?.key !== panelWidthKey ? false : allocation && changed && !maximized && !allocation.maximized && allocation.key === panelWidthKey && !asideFloats && !allocation.mobile && allocation.kinds.length === 2 && kinds.length !== 2
    ? allocation.columns.length === 2
    : allocation?.keepPairColumns ?? false;
  // A saved split may be clamped at the column minimum; its total width restores that exact
  // pair until the remaining card is resized. Inverting the saved proportion would widen it.
  const pair = allocation?.key !== panelWidthKey || preferredChanged || kinds.length === 0 ? undefined
    : allocation && changed && !maximized && !allocation.maximized && !asideFloats && !allocation.mobile && allocation.kinds.length === 2
      ? kinds.length === 1 && allocation.columns.length === 2 ? { width: allocation.width, kinds: allocation.kinds.join("\0") } : undefined
      : allocation?.pair;
  let adjustment = preferredChanged ? 0 : allocation?.adjustment ?? 0;
  if (!preferredChanged && closedMaximized && allocation.retainedColumn) {
    adjustment = allocation.retainedColumn.width - asideWidth.preferredWidth;
  }
  // Changing the visible cards adds or removes width, including when a new owner has no report.
  // A viewport clamp, a hover preview and maximizing a card leave the chosen allocation
  // available when the full group returns.
  const restoringStack = allocation?.maximized && allocation.stackedPair && kinds.length === 3;
  if (allocation && changed && !preferredChanged && !asideFloats && !allocation.mobile && !maximized && (!allocation.maximized || restoringStack) && kinds.length > 0 && allocation.kinds.length > 0) {
    const oldCount = allocation.columns.length;
    const nextCount = kinds.length > 2 || (kinds.length === 2 && keepPairColumns && !keepStacked) ? 2 : kinds.length === 1 || allocation.kinds.length > 2 ? 1 : columns.length;
    if (oldCount !== nextCount) {
      const retained = kinds.find((kind) => allocation.kinds.includes(kind));
      if (retained !== undefined) {
        const oldColumn = allocation.columns.findIndex((column) => column.includes(retained));
        const oldSplit = columnSplit(allocation.width - PANEL_ASIDE_INSET, PANEL_COLUMN_GAP, allocation.share);
        const oldWidth = oldCount === 1 ? allocation.width - PANEL_ASIDE_INSET : oldColumn === 0 ? oldSplit.leading : oldSplit.available - oldSplit.leading;
        const nextColumns = panelColumns(kinds, MIN_TWO_COLUMN_ASIDE_WIDTH - PANEL_ASIDE_INSET, PANEL_COLUMN_GAP);
        const nextColumn = nextColumns.findIndex((column) => column.includes(retained));
        const share = columnShare !== undefined && Number.isFinite(columnShare) && columnShare > 0 && columnShare < 1 ? columnShare : 0.5;
        // At the column floor, two minimum columns preserve the card despite any saved split.
        const desired = nextCount === 1 ? oldWidth + PANEL_ASIDE_INSET : kinds.length === 2 && allocation.kinds.length === 1 && pair !== undefined && pair.kinds === kinds.join("\0") ? pair.width : oldWidth === MIN_PANEL_COLUMN_WIDTH ? MIN_TWO_COLUMN_ASIDE_WIDTH : Math.max(oldWidth + MIN_PANEL_COLUMN_WIDTH, oldWidth / (nextColumn === 0 ? share : 1 - share)) + PANEL_COLUMN_GAP + PANEL_ASIDE_INSET;
        adjustment = desired - asideWidth.preferredWidth;
      }
    }
  }
  // A column can disappear on Maximize or when its last card closes beside an already
  // maximized panel. Keep its neighbour intact and the full allocation available for Restore.
  let retainedColumn: RetainedColumn | undefined;
  if (!allocation || preferredChanged || allocation.key !== panelWidthKey || (!maximized && !asideFloats && !asideOverlay)) {
    retainedColumn = undefined;
  } else if (!maximized) {
    // Floating layouts suspend maximization without changing the remembered docked stack.
    retainedColumn = allocation.retainedColumn;
  } else if (allocation.retainedColumn) {
    if (kinds.length > 0 && kinds.every((kind) => allocation.retainedColumn?.kinds.includes(kind))) retainedColumn = allocation.retainedColumn;
  } else if (!allocation.mobile && allocation.columns.length === 2 && allocation.kinds.length === kinds.length + 1) {
    const retained = allocation.columns.findIndex((column) => column.join("\0") === kinds.join("\0"));
    if (retained !== -1) {
      const split = columnSplit(allocation.width - PANEL_ASIDE_INSET, PANEL_COLUMN_GAP, allocation.share);
      retainedColumn = { width: (retained === 0 ? split.leading : split.available - split.leading) + PANEL_ASIDE_INSET, kinds };
    }
  }
  const width = !maximized || retainedColumn === undefined ? asideWidth.width : Math.min(retainedColumn.width, asideWidth.max);
  // Closing an ordinary single column leaves no width or column history to update. Avoid a
  // render just to record its absence; a saved pair still needs clearing when every card closes.
  const canSkipEmpty = kinds.length === 0 && allocation && allocation.pair === undefined && !allocation.stackedPair && !allocation.keepPairColumns && allocation.columns.length <= 1
    && allocation.key === panelWidthKey && allocation.mobile === asideFloats && allocation.maximized === maximized && allocation.share === columnShare
    && allocation.preferredWidth === asideWidth.preferredWidth && allocation.width === asideWidth.width && allocation.adjustment === adjustment;
  if (!canSkipEmpty && (!allocation || changed || preferredChanged || allocation.stackedPair !== stackedPair || allocation.columns.length !== columns.length || allocation.width !== asideWidth.width || allocation.share !== columnShare || allocation.mobile !== asideFloats || allocation.key !== panelWidthKey || allocation.maximized !== maximized || allocation.adjustment !== adjustment)) {
    setAllocation({ kinds, columns, width: asideWidth.width, preferredWidth: asideWidth.preferredWidth, adjustment, share: columnShare, mobile: asideFloats, key: panelWidthKey, maximized, retainedColumn, keepPairColumns, stackedPair, pair });
  }
  function clearColumnHistory() {
    setAllocation((current) => {
      if (!current || (!current.adjustment && !current.pair && !current.retainedColumn && !current.stackedPair)) return current;
      return { ...current, adjustment: 0, pair: undefined, retainedColumn: undefined, stackedPair: undefined };
    });
  }
  const asideLayout: AsideLayout = {
    width,
    keepStacked: keepStacked || (maximized && retainedColumn !== undefined && kinds.length === 2),
    minWidth: asideWidth.min,
    keepMounted: asideOverlay && paneShown,
    peek: paneShown && !asideOverlay ? undefined : asidePeek,
    folded: paneShown && !columnShown && !asideOverlay,
    overlay: asideFloats,
    floatingKind,
  };
  // While the column is folded, a panel floats in a pane of its own (`RightPane`).
  const asideFloat = asideLayout.folded ? asidePeek : undefined;
  return {
    sidebarColumnPhase, setSidebarColumnPhase, sidebarWidth,
    asideWidth: {
      ...asideWidth,
      width,
      setWidth: (width: number, options?: { persist?: boolean }) => {
        clearColumnHistory();
        asideWidth.setWidth(width, options);
      },
      reset: () => {
        clearColumnHistory();
        asideWidth.reset();
      },
    },
    asideLayout, asideFloat,
  };
}
