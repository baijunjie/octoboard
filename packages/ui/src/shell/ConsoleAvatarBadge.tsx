import { Hand } from "lucide-react";
import React from "react";

import { HAND_SHIFT, shiftedViewBox } from "../components/status/opticalCentring";
import { textDirection } from "../i18n/languages";
import { useCurrentLanguage, useT } from "../i18n/react";
import { Badge } from "../primitives";
import { RailCountBadge } from "./RailCountBadge";

/** A console avatar's decorative badge, on its top end corner as the rail's other counts are: the waving hand while
 * any of the console's sessions waits for the user, otherwise how many of its sessions are not archived; nothing when
 * there are none. The avatar supplies its tooltip and accessible name. */
export function ConsoleAvatarBadge({ waiting, count }: {
  /** Whether a session of the console shows as waiting for the user. */
  waiting: boolean;
  /** The console's unarchived sessions, its console sessions included. */
  count: number;
}): React.ReactElement | null {
  const t = useT();
  const rtl = textDirection(useCurrentLanguage()) === "rtl";
  if (waiting) {
    return (
      <Badge color="warning" placement={rtl ? "top-left" : "top-right"}>
        <Hand strokeWidth={2.5} viewBox={shiftedViewBox(HAND_SHIFT)} size={10} className="motion-safe:animate-status-wave" />
      </Badge>
    );
  }
  if (count === 0) return null;
  return <RailCountBadge count={count} overflowLabel={t("rail.countBadgeOverflow")} color="success" />;
}
