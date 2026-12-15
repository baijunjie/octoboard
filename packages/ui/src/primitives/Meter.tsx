import { Meter as HeroMeter } from "@heroui/react";
import React from "react";

/** HeroUI's meter: a bar of how much of a known amount is used, `value` per cent, named by `label`; `valueLabel` is
 * the value as it is read, where the bare percentage would say too little. `trackClassName` sizes its track.
 * `trackOverlay` is drawn over the track, in a box exactly the track's size that does not clip what stands proud of
 * it (the track itself clips to its rounded ends), for a decoration of the caller's own, such as a tick; it is hidden
 * from assistive technology, so whatever it shows belongs in `valueLabel`. The layer only places it: how the track is
 * laid out is HeroUI's, and what is drawn there is the caller's. */
export function Meter({ label, value, valueLabel, className, style, trackClassName, trackOverlay }: {
  label: string;
  value: number;
  valueLabel?: string;
  className?: string;
  style?: React.CSSProperties;
  trackClassName?: string;
  trackOverlay?: React.ReactElement | false | null;
}): React.ReactElement {
  return (
    <HeroMeter aria-label={label} value={value} valueLabel={valueLabel} className={className} style={style}>
      <HeroMeter.Track className={trackClassName}>
        <HeroMeter.Fill />
      </HeroMeter.Track>
      {trackOverlay && (
        // The track's own grid area, over the track.
        <span aria-hidden="true" className="pointer-events-none relative [grid-area:track]">
          {trackOverlay}
        </span>
      )}
    </HeroMeter>
  );
}
