import type { LucideIcon } from "lucide-react";
import React from "react";

import { Button } from "../../primitives";
import { ICON_TRIGGER_CLASS } from "./iconTrigger";

/** An icon-only ghost button for the end of a row or a strip, named by `label`, which is also its tooltip unless
 * `tooltip` says it shorter (a row's Refresh is named for its row, and says only Refresh): the strip carries no room for
 * words. `spinning` turns the icon, for a Refresh that is working. */
export function IconAction({ label, tooltip = label, icon: Icon, onPress, buttonRef, spinning = false }: {
  label: string;
  tooltip?: string;
  icon: LucideIcon;
  onPress: () => void;
  buttonRef?: React.Ref<HTMLButtonElement>;
  spinning?: boolean;
}): React.ReactElement {
  return (
    <Button tooltip={tooltip} ref={buttonRef} variant="ghost" focusOnPress={false} label={label} className={ICON_TRIGGER_CLASS} onPress={onPress}>
      <Icon className={spinning ? "size-4 motion-safe:animate-spin-slow" : "size-4"} />
    </Button>
  );
}
