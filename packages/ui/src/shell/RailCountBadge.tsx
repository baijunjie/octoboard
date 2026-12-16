import React from "react";

import { textDirection } from "../i18n/languages";
import { useCurrentLanguage } from "../i18n/react";
import { Badge } from "../primitives";

/** A decorative count on the window chrome. A zero keeps the anchor mounted for keyboard focus.
 * Counts past 99 use the localized overflow label. */
export function RailCountBadge({ count, overflowLabel, color }: {
  count: number;
  overflowLabel: string;
  color: "warning" | "success";
}): React.ReactElement | null {
  const rtl = textDirection(useCurrentLanguage()) === "rtl";
  if (count === 0) return null;
  const overflow = count > 99;
  return (
    <Badge
      color={color}
      placement={rtl ? "top-left" : "top-right"}
      // The overflow label is a number followed by a sign, which reads in that order in
      // any language; left to the surrounding direction it would come out as "+99".
      dir="ltr"
    >
      {overflow ? overflowLabel : count}
    </Badge>
  );
}
