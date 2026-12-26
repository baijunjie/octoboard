import React, { useMemo, useState } from "react";

import { RowIconGroup } from "../components/controls/RowControls";
import { Dialog } from "../components/dialog/Dialog";
import { useIsNarrow } from "../components/hooks/breakpoint";
import { ControlsSlot, type Controls } from "./controlsSlot";
import { ViewerDetails } from "./headerParts";
import { NavigationPager } from "./NavigationPager";
import type { useNavigationFocus } from "./useNavigationFocus";

/** The viewer stays mounted across steps. Its content owns the controls it draws into the header. */
export function ViewerDialog({
  title, subtitle, resetKey, onClose,
  focus: { headerRef, previousRef, nextRef, focusNavigation, blurNavigation },
  pager, precedingDetails, leadingDetails, details,
  actions, claimWrap, wrap, trailingActions, overlay, contentRef, children,
}: Pick<React.ComponentProps<typeof Dialog>, "title" | "subtitle" | "resetKey" | "onClose"> & {
  focus: ReturnType<typeof useNavigationFocus>;
  pager?: Pick<React.ComponentProps<typeof NavigationPager>, "navigation" | "previousLabel" | "nextLabel">;
  precedingDetails?: React.ReactNode;
  leadingDetails?: React.ReactNode;
  details: React.ReactNode;
  actions?: React.ReactNode;
  claimWrap?: Controls["claimWrap"];
  wrap?: React.ReactNode;
  trailingActions?: React.ReactNode;
  overlay?: React.ReactElement | null;
  contentRef?: React.Ref<HTMLDivElement>;
  children: React.ReactNode;
}): React.ReactElement {
  const fullScreen = useIsNarrow();
  const [sourceView, setSourceView] = useState<HTMLElement | null>(null);
  const [layout, setLayout] = useState<HTMLElement | null>(null);
  const controls = useMemo(() => claimWrap ? { sourceView, layout, claimWrap } : null, [sourceView, layout, claimWrap]);
  return (
    <Dialog
      size="viewer"
      fullScreen={fullScreen}
      title={title}
      subtitle={subtitle}
      headerLeading={pager && <NavigationPager {...pager} previousRef={previousRef} nextRef={nextRef} focusNavigation={focusNavigation} blurNavigation={blurNavigation} />}
      onClose={onClose}
      resetKey={resetKey}
      keyboardDismissHeld={!!overlay}
      footer={null}
    >
      <ViewerDetails ref={headerRef}>
        {precedingDetails && <div className="pt-1.5">{precedingDetails}</div>}
        <div className="flex min-w-0 flex-wrap items-end gap-x-4">
          {leadingDetails}
          <div data-viewer-last-details="" className={`min-w-0 flex-auto pb-1.5 ${precedingDetails ? "pt-1" : "pt-1.5"}`}>
            {details}
          </div>
          {/* Keep the source choice after the controls that appear when switching views.
              The negative margin lets a 30px rename row hold the controls without growing. */}
          {(actions || controls || trailingActions) && (
            <RowIconGroup className="ms-auto -mt-0.5 h-8">
              {actions}
              {controls && <div ref={setLayout} className="contents" />}
              {wrap}
              {controls && <div ref={setSourceView} className="contents" />}
              {trailingActions}
            </RowIconGroup>
          )}
        </div>
      </ViewerDetails>
      {/* Keep the overlay outside the observed content so it cannot trigger a new search. */}
      <div className="relative flex min-h-0 flex-1 flex-col bg-overlay" data-find-open={overlay ? "" : undefined}>
        {overlay}
        <div ref={contentRef} data-find-content="" className="flex min-h-0 flex-1 flex-col gap-3">
          <ControlsSlot value={controls}>{children}</ControlsSlot>
        </div>
      </div>
    </Dialog>
  );
}
