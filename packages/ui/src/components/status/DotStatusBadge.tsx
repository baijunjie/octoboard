import React from "react";

import { StatusBadge, type StatusBadgeColor } from "./StatusBadge";

/** A soft `StatusBadge` for a state, with a dot before its words so the state is not carried by colour alone. `color`
 * and `separated` are `StatusBadge`'s; `fades` is its `overflow="fade"`: the badge shrinks to the room its row leaves, and
 * the caller puts the words in a `FadeOverflow` (as a span, `min-w-0`), which fades them once they no longer fit. */
export function DotStatusBadge({ color, separated, fades, children }: { color?: StatusBadgeColor; separated?: boolean; fades?: boolean; children: React.ReactNode }): React.ReactElement {
  return (
    <StatusBadge variant="soft" color={color} separated={separated} overflow={fades ? "fade" : undefined} className="inline-flex items-center gap-1.5">
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
      {children}
    </StatusBadge>
  );
}
