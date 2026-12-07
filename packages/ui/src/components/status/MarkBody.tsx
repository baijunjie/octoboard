import React from "react";

import { FadedScroller, useFadeRegion } from "../scroll/scrollFade";

/** The popover's content, which scrolls with the fade when it is taller than the room the popover has. It is
 * a tab stop only while it overflows, named like the popover (`popupId`), with the focus ring on the wrapper
 * around it. The scroller's padding is the room the focus rings of the controls inside it need, inside the
 * clip, and the wrapper's negative margin takes it back, so the layout is as it would be without it. */
export function MarkBody({ popupId, children }: { popupId: string; children: React.ReactNode }): React.ReactElement {
  const region = useFadeRegion({ labelledBy: popupId });
  return (
    <div className={`-m-0.5 flex min-h-0 flex-col rounded-sm ${region.ring}`}>
      <FadedScroller region={region} className="flex min-h-0 flex-col gap-2 p-0.5 [overflow-wrap:anywhere]">
        {children}
      </FadedScroller>
    </div>
  );
}
