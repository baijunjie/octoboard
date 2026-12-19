import { Eye, EyeOff } from "lucide-react";
import React from "react";

import { useT } from "../../i18n/react";
import { ToggleButton, Tooltip } from "../../primitives";

/** The toggle beside a secret field that shows or hides what is typed in it, named and drawn for what pressing it does
 * next. A standard filled button at the default size, as tall as a one-line field; `.icon-toggle` keeps its pressed
 * state from taking a fill, since the icon tells it. */
export function RevealToggle({ shown, onShownChange, disabled }: {
  shown: boolean;
  onShownChange: (shown: boolean) => void;
  disabled?: boolean;
}): React.ReactElement {
  const t = useT();
  const label = t(shown ? "common.secret.hide" : "common.secret.show");
  return (
    <Tooltip content={label}>
      <ToggleButton iconOnly variant="default" className="icon-toggle" label={label} selected={shown} onSelectedChange={onShownChange} disabled={disabled} focusOnPress={false}>
        {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </ToggleButton>
    </Tooltip>
  );
}
