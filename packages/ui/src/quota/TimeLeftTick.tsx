import React from "react";

const TICK_SLOT = "time-left-tick";
/** Finds a `TimeLeftTick` in the DOM. */
export const TIME_LEFT_TICK_SELECTOR = `[data-slot=${TICK_SLOT}]`;

/** The tick across a quota bar that marks how much of its window's time is left until it resets, at `percent` (0 to
 * 100) of the track's length from the reading direction's start, for a `Meter`'s `trackOverlay`: 2px wide in the
 * foreground colour, standing 2px proud of the track above and below, and kept within the track's ends. It is
 * decorative: whatever it means belongs in the meter's value. Under forced colours it takes `CanvasText`: a meter that
 * opts out of forcing to draw its own system colours (the tray flyout's) passes the opt-out on to the tick, whose
 * foreground token could vanish on the track. */
export function TimeLeftTick({ percent }: { percent: number }): React.ReactElement {
  return (
    <span
      data-slot={TICK_SLOT}
      className="absolute -inset-y-0.5 w-0.5 rounded-full bg-foreground forced-colors:bg-[CanvasText] forced-colors:forced-color-adjust-none"
      style={{ insetInlineStart: `clamp(0px, calc(${percent}% - 1px), calc(100% - 2px))` }}
    />
  );
}
