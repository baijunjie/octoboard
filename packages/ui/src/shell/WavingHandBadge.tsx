import { Hand } from "lucide-react";
import React from "react";

import { HAND_SHIFT, shiftedViewBox } from "../components/status/opticalCentring";
import { textDirection } from "../i18n/languages";
import { useCurrentLanguage } from "../i18n/react";
import { Badge } from "../primitives";

/** The waving hand on the top end corner of a window chrome control (a console's avatar while a session of it waits
 * for the user, the Questions toggle while questions wait unseen): warning colour, waving only where motion is allowed
 * and still otherwise. Decorative: the control's name carries the meaning. */
export function WavingHandBadge(): React.ReactElement {
  const rtl = textDirection(useCurrentLanguage()) === "rtl";
  return (
    <Badge color="warning" placement={rtl ? "top-left" : "top-right"}>
      <Hand strokeWidth={2.5} viewBox={shiftedViewBox(HAND_SHIFT)} size={10} className="motion-safe:animate-status-wave" />
    </Badge>
  );
}
