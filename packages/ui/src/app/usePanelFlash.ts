import { useCallback, useEffect, useRef, useState } from "react";

import { PANEL_FLASH_MS } from "../components/panel/PanelFlash";

type Flashes = Readonly<Record<string, number>>;

const NONE: Flashes = {};

interface Seen {
  ready: boolean;
  epoch: string;
  /** The open kinds (`kinds`), joined by commas. */
  open: string;
  serial: number;
  flashes: Flashes;
}

/**
 * Which open panels announce themselves (`PanelFlash`). A panel flashes in two cases only: its kind comes on screen (it
 * is among `kinds`, the open panels, and was not before; the panels of a floating group that is not shown count as
 * open, so the group floating in plays nothing) and an explicit request to show it (`request`). A change of what a
 * panel already on screen shows (another owner, session, question set) never flashes it, so a request that also moves
 * the pane to another owner flashes the panel asked for and those that come on screen with it, not those that stay. It
 * returns the kinds to flash, each with a token that is new at every flash, so a card keyed by it plays the frame from
 * the start; each kind drops out `PANEL_FLASH_MS` after its own flash, so a card that mounts later (the pane floating
 * in again) plays nothing.
 *
 * What is open when the window starts, and what the first snapshot of the daemon brings in, is taken as the baseline
 * and never flashes (`ready` is false until the window has what it needs to know what is open). Neither does what a
 * change of `epoch` brings (the window's layout changing, the panels leaving the floating panel for the docked column
 * and back, is a resize): this only takes a new baseline. The state lives here, in the layout hook, as the pane and its
 * stack unmount while no panel is open, and the first panel opened must still flash. The hover peek is not part of
 * `kinds`, so it never does.
 *
 * `request(kind)` flashes `kind`, whether or not it was already on screen: it is the "the panel comes forward" signal
 * of Open panel and the like. It is a stable function, and does nothing before the window is ready.
 */
export function usePanelFlash(kinds: readonly string[], ready: boolean, epoch = ""): { flashes: Flashes; request: (kind: string) => void } {
  const open = kinds.join(",");
  const [seen, setSeen] = useState<Seen>(() => ({ ready, epoch, open, serial: 0, flashes: NONE }));
  if (seen.ready !== ready || seen.epoch !== epoch || seen.open !== open) {
    const before = new Set(seen.open === "" ? [] : seen.open.split(","));
    const appeared = seen.ready && ready && seen.epoch === epoch ? kinds.filter((kind) => !before.has(kind)) : [];
    const serial = appeared.length > 0 ? seen.serial + 1 : seen.serial;
    setSeen({ ready, epoch, open, serial, flashes: appeared.length > 0 ? { ...seen.flashes, ...Object.fromEntries(appeared.map((kind) => [kind, serial])) } : seen.flashes });
  }
  const request = useCallback((kind: string) => {
    setSeen((current) => current.ready ? { ...current, serial: current.serial + 1, flashes: { ...current.flashes, [kind]: current.serial + 1 } } : current);
  }, []);
  const { serial, flashes } = seen;
  // One timer per flash, so a kind does not outlast its own time because a later one flashed; a timer left by a flash
  // that a newer one replaced finds another token and does nothing. Every token newer than those already timed gets
  // one, not only the latest: a request and a panel coming on screen in one batch commit two tokens in one render.
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const timed = useRef(0);
  useEffect(() => {
    const pending = timers.current;
    return () => {
      pending.forEach(clearTimeout);
      // Torn down and set up again, the effect below times again whatever is still flashing.
      timed.current = 0;
    };
  }, []);
  useEffect(() => {
    for (const [kind, token] of Object.entries(flashes).filter(([, candidate]) => candidate > timed.current)) {
      const timer = setTimeout(() => {
        timers.current.delete(timer);
        setSeen((current) => {
          if (current.flashes[kind] !== token) return current;
          const rest = Object.fromEntries(Object.entries(current.flashes).filter(([flashed]) => flashed !== kind));
          return { ...current, flashes: Object.keys(rest).length > 0 ? rest : NONE };
        });
      }, PANEL_FLASH_MS);
      timers.current.add(timer);
    }
    timed.current = serial;
  }, [serial]);
  return { flashes, request };
}
