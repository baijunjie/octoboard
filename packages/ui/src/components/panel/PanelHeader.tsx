import { Maximize2, Minimize2, X, type LucideIcon } from "lucide-react";
import React, { createContext, useContext } from "react";

import { FadeOverflow } from "../text/FadeOverflow";
import { ROW_ICON_BUTTON_CLASS, RowIconGroup } from "../controls/RowControls";
import { FadedScroller } from "../scroll/scrollFade";
import { useT } from "../../i18n/react";
import { Button } from "../../primitives";

/** What a panel's card tells its header about the panel's place in the stack. */
export interface PanelFrame {
  /** Whether the header offers maximize / restore: a maximizable kind, docked. */
  canMaximize: boolean;
  /** The card is narrow: header content gives way to frame controls. */
  compact?: boolean;
  maximized: boolean;
  onToggleMaximized: () => void;
  onClose: () => void;
  /** What the close button is called where it does not close the panel (the Questions card collapses), and its glyph. */
  closeLabel?: string;
  CloseIcon?: LucideIcon;
}

const PanelFrameContext = createContext<PanelFrame | undefined>(undefined);
export const PanelFrameProvider = PanelFrameContext.Provider;

/** A header slot that scrolls: it fades its edges, and the padding and negative margin keep a focus ring inside the
 * clip; the slot drops its fade while a control inside it shows a focus ring. */
const SCROLLING_SLOT_CLASS = "min-w-0 p-1.5 -m-1.5 has-ui-keyboard-focus:mask-none";

/**
 * The header every panel's content starts with, laid out as the header of the sidebar's floating
 * card is (the same height, `--pane-header-height-floating`, inset, gap, title size and weight, and
 * icon controls): the title, whatever the kind puts beside it (`children`, such as a tab list) and
 * its own actions at the end, then the stack's maximize / restore, for a kind that offers it, and
 * close, which every kind has. When the pane is too narrow for all of it the children give way (a tab list scrolls),
 * never the title or the controls at the end. A header outside a stack (a test)
 * has neither of the stack's controls. `prioritizeChildren` keeps a mode switch whole instead:
 * the title gives way first, then the kind's actions scroll, with close always outside the clip.
 */
export function PanelHeader({
  title,
  titleMark,
  actions,
  children,
  prioritizeChildren = false,
  growChildren = false,
}: {
  title: string;
  /** A mark (`StatusMark`) about what the panel shows, right after the title; it stays whole when the title clips. */
  titleMark?: React.ReactNode;
  /** The kind's own icon controls. */
  actions?: React.ReactNode;
  children?: React.ReactNode;
  /** Keep the mode switch and close visible, giving up the title before the scrollable actions. */
  prioritizeChildren?: boolean;
  /** Let a narrow card's children slot take the room the title and the controls leave free, for children that stretch
   * to fill it (a label that shortens before anything else does) and so have no width of their own to claim it with. */
  growChildren?: boolean;
}): React.ReactElement {
  const t = useT();
  const frame = useContext(PanelFrameContext);
  const compact = frame?.compact === true;
  const layout = compact
    ? prioritizeChildren
      ? "grid min-w-0 grid-cols-[minmax(48px,1fr)_minmax(0,max-content)]"
      : "grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,max-content)]"
    : prioritizeChildren
      ? "grid min-w-0 grid-cols-[minmax(min-content,1fr)_minmax(0,max-content)]"
      : "flex";

  const headingOnly = (
    <h2 className={`flex min-w-0 max-w-40 ${prioritizeChildren || compact ? "overflow-hidden" : "shrink-0"} text-base font-semibold`}>
      <FadeOverflow as="span" dir="auto" className="min-w-0 flex-1" titleWhenClipped={title}>{title}</FadeOverflow>
    </h2>
  );
  const heading = titleMark ? (
    <div className="flex min-w-0 items-center gap-1">
      {headingOnly}
      {titleMark}
    </div>
  ) : headingOnly;
  return (
    <div className={`${layout} h-(--pane-header-height-floating) shrink-0 items-center gap-2 groove-b bg-panel-sidebar px-(--pane-inset)`}>
      {prioritizeChildren ? (
        <div className={compact ? "grid min-w-0 grid-cols-[minmax(0,max-content)_minmax(0,max-content)] items-center gap-2" : "grid grid-cols-[minmax(0,max-content)_max-content] items-center gap-2"}>
          {heading}
          <FadedScroller orientation="horizontal" fade={compact} className={compact ? SCROLLING_SLOT_CLASS : "contents"}>{children}</FadedScroller>
        </div>
      ) : (
        <div className={compact ? "flex min-w-0 items-center gap-2" : "contents"}>
          {heading}
          {children && <FadedScroller orientation="horizontal" fade={compact} className={compact ? (growChildren ? `${SCROLLING_SLOT_CLASS} flex-1` : SCROLLING_SLOT_CLASS) : "contents"}>{children}</FadedScroller>}
        </div>
      )}
      {/* One group, so the kind's actions and the frame controls are spaced alike. */}
      <RowIconGroup className={prioritizeChildren || compact ? "min-w-0" : "ms-auto"}>
        {actions && (
          <FadedScroller orientation="horizontal" fade={prioritizeChildren || compact} className={prioritizeChildren || compact ? SCROLLING_SLOT_CLASS : "contents"}>
            <RowIconGroup className={prioritizeChildren || compact ? "w-max" : ""}>{actions}</RowIconGroup>
          </FadedScroller>
        )}
        {/* Positioned, to stay above the scrolling slot, whose focus-ring padding reaches over the gap. */}
        <RowIconGroup className="relative">
          {frame?.canMaximize && (
            <Button tooltip={t(frame.maximized ? "panel.restore" : "panel.maximize")} iconOnly size="xs" variant="ghost" className={ROW_ICON_BUTTON_CLASS} label={t(frame.maximized ? "panel.restore" : "panel.maximize")} focusOnPress={false} onPress={frame.onToggleMaximized}>
              {frame.maximized ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
            </Button>
          )}
          {frame && (
            <Button tooltip={frame.closeLabel ?? t("panel.close")} iconOnly size="xs" variant="ghost" className={ROW_ICON_BUTTON_CLASS} label={frame.closeLabel ?? t("panel.close")} focusOnPress={false} onPress={frame.onClose}>
              {frame.CloseIcon ? <frame.CloseIcon className="size-4" /> : <X className="size-4" />}
            </Button>
          )}
        </RowIconGroup>
      </RowIconGroup>
    </div>
  );
}
