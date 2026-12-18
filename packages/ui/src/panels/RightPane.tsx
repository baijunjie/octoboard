import React, { useEffect, useRef } from "react";

import { useLatest } from "../components/hooks/useLatest";
import { PANE_EDGE_DWELL_MS, PANE_ID } from "../layout/paneOverlay";
import { AsidePane, type AsideLayout } from "../layout/AsidePane";
import type { AsideOwner } from "../layout/asideOwner";
import type { Project } from "../protocol";
import type { PanelContentProps } from "./panelRegistry";
import { PanelStack } from "./PanelStack";
import type { ShellTerminalScope } from "../terminal/shell/shellTerminalScope";
import type { PanelKind } from "../layout/panelKind";

/**
 * The right pane: the pane's frame (`layout/AsidePane.tsx`) around the stack of its owner's panels.
 * The frame paints nothing, as the cards carry their own surface and edge. It is shared by every
 * owner; the panels' contents are keyed by owner (the Terminal panel's by its scope, `PanelStack.tsx`'s
 * `contentKey`), so nothing read for one project or console session can land in another's.
 */
export function RightPane({
  owner,
  project,
  terminalScope,
  terminalConsoleName,
  layout,
  active,
  selectedSessionId,
  reportSessionId,
  questionSet,
  focusTerminal,
  peekKind,
  flashes,
  onViewFile,
  onDismiss,
  onPanelClose,
  maximizeArea,
  areaEasing,
  float,
  floating,
  overlay,
  resizeHandle,
  onHoverChange,
}: {
  owner: AsideOwner;
  project: Project | undefined;
  /** Whose terminals the Terminal panel holds (`PanelContentProps`). */
  terminalScope?: ShellTerminalScope;
  /** The name of the console whose terminals the Terminal panel holds, when it holds a console's rather than a project's. */
  terminalConsoleName?: string;
  layout: AsideLayout;
  /** Whether the pane is on screen, docked or floating in. */
  active: boolean;
  selectedSessionId: string | undefined;
  /** The session whose pages the Report panel shows (`PanelContentProps`). */
  reportSessionId?: string;
  /** The question set the Questions panel is offered for (`PanelStack`). */
  questionSet?: string;
  focusTerminal: () => void;
  /** The kind whose toggle the pointer is on, shown while the pane floats in with no panel open. */
  peekKind: PanelKind | undefined;
  /** The kinds whose cards announce themselves, with a token that is new at each (`PanelStack`). */
  flashes?: React.ComponentProps<typeof PanelStack>["flashes"];
  /** Shows a project file in the file viewer (`PanelContentProps`' `onViewFile`). */
  onViewFile: PanelContentProps["onViewFile"];
  /** Closing a panel that was only floating in dismisses the floating pane. */
  onDismiss: () => void;
  /** An explicit header close, independently of hover, resizing and owner changes. */
  onPanelClose?: (kind: PanelKind) => void;
  /** The agent terminal's area, which a maximized panel covers. */
  maximizeArea: React.RefObject<HTMLElement | null>;
  /** The sidebar's dock is easing, which resizes the area frame by frame. */
  areaEasing?: boolean;
  /** The hover reveal of a panel that is not open, while the pane's column is folded away
   * (`layout.folded`, its one open panel maximized): the panel floats in a pane of its own, the
   * folded one holding the maximized card, which has to stay where it is. */
  float?: AsideLayout["peek"];
  /** In a window too narrow to dock the pane, the one panel floating over the agent terminal
   * (`PanelStack`'s `floating`). */
  floating?: React.ComponentProps<typeof PanelStack>["floating"];
  overlay?: boolean;
  resizeHandle?: React.ReactNode;
  onHoverChange?: (hovered: boolean) => void;
}): React.ReactElement {
  const edgeDwell = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hover = useLatest(onHoverChange);
  useEffect(() => { if (!overlay) clearTimeout(edgeDwell.current); }, [overlay]);
  useEffect(() => () => clearTimeout(edgeDwell.current), []);
  const shared = { owner, project, terminalScope, terminalConsoleName, selectedSessionId, reportSessionId, questionSet, focusTerminal, peekKind, onViewFile, onDismiss, onPanelClose, maximizeArea, areaEasing };
  return (
    <>
      {overlay && (
        <div
          aria-hidden="true"
          data-aside-reveal-edge
          data-pane-toggle={PANE_ID.aside}
          className="fixed end-0 top-(--top-chrome-height) bottom-(--bottom-chrome-height) z-30 w-(--rail-width)"
          onPointerEnter={(event) => {
            if (event.pointerType !== "mouse") return;
            clearTimeout(edgeDwell.current);
            edgeDwell.current = setTimeout(() => hover.current?.(true), PANE_EDGE_DWELL_MS);
          }}
          onPointerLeave={(event) => {
            if (event.pointerType !== "mouse") return;
            clearTimeout(edgeDwell.current);
            hover.current?.(false);
          }}
        />
      )}
      <AsidePane layout={layout} resizeHandle={resizeHandle}>
        {(peek) => <PanelStack {...shared} active={active} peek={peek} floating={floating} overlay={overlay} flashes={flashes} />}
      </AsidePane>
      {float && (
        <AsidePane layout={{ width: layout.width, peek: float }}>
          <PanelStack {...shared} active={float.active} peek={float} floatOnly />
        </AsidePane>
      )}
    </>
  );
}
