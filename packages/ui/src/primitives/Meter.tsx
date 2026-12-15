import { Meter as HeroMeter } from "@heroui/react";
import React from "react";

/** HeroUI's meter: a bar of how much of a known amount is used, `value` per cent, named by `label`; `valueLabel` is
 * the value as it is read, where the bare percentage would say too little. `trackClassName` sizes its track.
 * `marker` draws a tick across the track at that per cent of its length from the reading direction's start, kept within
 * the track's ends and standing a little proud of it above and below; it is decorative, so whatever it means belongs in
 * `valueLabel`. Under forced colours it takes `CanvasText`: a meter that opts out of forcing to draw its own system
 * colours (the tray flyout's) passes the opt-out on to the tick, whose foreground token could vanish on the track. */
export function Meter({ label, value, valueLabel, className, style, trackClassName, marker }: {
  label: string;
  value: number;
  valueLabel?: string;
  className?: string;
  style?: React.CSSProperties;
  trackClassName?: string;
  marker?: number;
}): React.ReactElement {
  return (
    <HeroMeter aria-label={label} value={value} valueLabel={valueLabel} className={className} style={style}>
      <HeroMeter.Track className={trackClassName}>
        <HeroMeter.Fill />
      </HeroMeter.Track>
      {marker !== undefined && (
        // Over the track's own grid area rather than inside the track, whose overflow is clipped to its rounded ends.
        <span aria-hidden="true" className="pointer-events-none relative [grid-area:track]">
          <span data-slot="meter-marker" className="absolute -inset-y-0.5 w-0.5 rounded-full bg-foreground forced-colors:bg-[CanvasText] forced-colors:forced-color-adjust-none" style={{ insetInlineStart: `clamp(0px, calc(${marker}% - 1px), calc(100% - 2px))` }} />
        </span>
      )}
    </HeroMeter>
  );
}
