import { useState } from "react";

/** How long a Refresh icon spins at least, so a refresh that settles at once still reads as having happened: half a turn
 * of the slow spin (2 s per turn). The icon looks the same every half turn, so stopping there does not visibly jump. */
export const MIN_SPIN_MS = 1000;

/**
 * The spin of a Refresh icon: `spinning` is true while a refresh the button started is out and for at least
 * `MIN_SPIN_MS` after each press (the caller gives the icon `motion-safe:animate-spin-slow` while it is). Only the
 * button's own refreshes are handed to `spin`, so the periodic ones do not keep it turning. Pressing again while it
 * spins starts another, and the icon spins until the last settles. `spin` does not catch a refusal: the caller handles
 * its own.
 */
export function useMinimumSpin(): { spinning: boolean; spin: (refresh: Promise<unknown>) => void } {
  const [out, setOut] = useState(0);
  return {
    spinning: out > 0,
    spin: (refresh) => {
      setOut((n) => n + 1);
      void Promise.all([refresh, new Promise((resolve) => setTimeout(resolve, MIN_SPIN_MS))]).finally(() => setOut((n) => n - 1));
    },
  };
}
