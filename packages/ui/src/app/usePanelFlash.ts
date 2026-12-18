import { useCallback, useEffect, useRef, useState } from "react";

import { PANEL_FLASH_MS } from "../components/panel/PanelFlash";
import { sameValue } from "../values/sameValue";

type Flashes = Readonly<Record<string, number>>;

const NONE: Flashes = {};

interface Seen {
  ready: boolean;
  epoch: string;
  keys: Readonly<Record<string, string>>;
  serial: number;
  flashes: Flashes;
}

/**
 * Which open panels announce themselves (`PanelFlash`): `keys` maps each open kind to what its content is of (the owner,
 * the session, the question set; `flashKey`), and a kind flashes when it was not in the last `keys` or its key has
 * changed. It returns the kinds to flash, each with a token that is new at every flash, so a card keyed by it plays the
 * frame from the start; each kind drops out `PANEL_FLASH_MS` after its own flash, so a card that mounts later (the pane
 * floating in again) plays nothing.
 *
 * What is open when the window starts, and what the first snapshot of the daemon brings in, is taken as the baseline
 * and never flashes (`ready` is false until the window has what it needs to know what is open). Neither does what a
 * change of `epoch` brings (the window's layout changing, the panels leaving the floating panel for the docked column
 * and back, is a resize): this only takes a new baseline, and any change of owner flashes what changed. The state lives here, in the layout hook,
 * as the pane and its stack unmount while no panel is open, and the first panel opened must still flash. The hover peek
 * is not part of `keys`, so it never does.
 *
 * `request(kind)` flashes `kind` as it is, for an explicit request to show it that finds it already open on the same
 * content (it is the same "the panel comes forward" signal as a switch). It is a stable function, and does nothing
 * before the window is ready.
 */
export function usePanelFlash(keys: Readonly<Record<string, string>>, ready: boolean, epoch = ""): { flashes: Flashes; request: (kind: string) => void } {
  const [seen, setSeen] = useState<Seen>(() => ({ ready, epoch, keys, serial: 0, flashes: NONE }));
  if (seen.ready !== ready || seen.epoch !== epoch || !sameValue(seen.keys, keys)) {
    const changed = seen.ready && ready && seen.epoch === epoch ? Object.keys(keys).filter((kind) => seen.keys[kind] !== keys[kind]) : [];
    const serial = changed.length > 0 ? seen.serial + 1 : seen.serial;
    setSeen({ ready, epoch, keys, serial, flashes: changed.length > 0 ? { ...seen.flashes, ...Object.fromEntries(changed.map((kind) => [kind, serial])) } : seen.flashes });
  }
  const request = useCallback((kind: string) => {
    setSeen((current) => current.ready ? { ...current, serial: current.serial + 1, flashes: { ...current.flashes, [kind]: current.serial + 1 } } : current);
  }, []);
  const { serial, flashes } = seen;
  // One timer per flash, so a kind does not outlast its own time because a later one flashed; a timer left by a flash
  // that a newer one replaced finds another token and does nothing.
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach(clearTimeout);
  }, []);
  useEffect(() => {
    for (const kind of Object.keys(flashes).filter((candidate) => flashes[candidate] === serial)) {
      const timer = setTimeout(() => {
        timers.current.delete(timer);
        setSeen((current) => {
          if (current.flashes[kind] !== serial) return current;
          const rest = Object.fromEntries(Object.entries(current.flashes).filter(([flashed]) => flashed !== kind));
          return { ...current, flashes: Object.keys(rest).length > 0 ? rest : NONE };
        });
      }, PANEL_FLASH_MS);
      timers.current.add(timer);
    }
  }, [serial]);
  return { flashes, request };
}
