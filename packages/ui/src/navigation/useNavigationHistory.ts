import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { refocusIfLost } from "../components/focus/refocusIfLost";
import { useStableHandler } from "../components/hooks/useLatest";
import { onWindowFocusLoss } from "../components/hooks/windowFocus";
import type { HostFacts } from "../platform/host";
import { usePlatform } from "../platform/react";
import type { Session } from "../protocol";
import { commandExists } from "../shortcuts/commands";
import { matchesCommand } from "../shortcuts/store";
import { useDaemon, useDaemonStore } from "../store";
import { useWindowShortcut } from "../shortcuts/useWindowShortcut";
import { canGo, EMPTY_HISTORY, go, type Location, locationKey, push, replaceCurrent } from "./history";
import { setKeyboardModality } from "../primitives";

/** Back and Forward, ⌘[ and ⌘] unless rebound, matched on the physical key so a keyboard layout does not move
 * them. Alt+arrow is not used, being the word motions in a terminal. */
function shortcutDirection(event: KeyboardEvent, host: HostFacts): -1 | 1 | undefined {
  if (matchesCommand("back", event, host)) return -1;
  return matchesCommand("forward", event, host) ? 1 : undefined;
}

const runAtOnce = (move: () => void): void => move();

export interface Navigation {
  canGoBack: boolean;
  canGoForward: boolean;
  back: () => void;
  forward: () => void;
  /** The workspace is about to change because a press inside the previewing sidebar committed it, and
   * that press may go on to select something in it: the visit the workspace change makes and the one
   * the selection makes are then recorded as one, so Back does not stop between them. Only a change
   * before the pointer is released joins it. `beforeEnd` runs once the press has ended, just before
   * the join does, so a change it makes (rendered at once) is still part of the visit. */
  joinPressVisits: (beforeEnd?: () => void) => void;
}

/**
 * Back and Forward through the locations the content area has shown. `location` is what it shows
 * now, derived from the UI's own state each render: every change of it that Back and Forward did not
 * cause is recorded as a visit, so each way of navigating (the sidebar, the rail, the archive view,
 * focus mode, the waiting-count button) lands in the history without any of them knowing about it.
 * The history starts once `ready`, when the first snapshot has given the location its meaning.
 *
 * A change the user did not make takes the place of the entry on screen instead of adding one: when
 * what that entry names has gone (the selected session deleted, the workspace shown deleted, a focus
 * mode that can no longer be shown), the UI falls back by itself and the fallback is what the entry
 * now stands for. `isLive` says, given the store's sessions, whether an entry still names things
 * that exist; those that do not are passed over when moving. Whether Back and Forward have
 * somewhere to go is selected from the store with it, so it follows a session's removal without a
 * render of the caller.
 *
 * Moving calls `apply` with the location to show, which sets the UI's state to it without
 * selecting anything the way a click would (an interrupted session is not resumed by going back to
 * it). It is rendered at once, and the entry then takes the place the UI ended up at, which is not
 * the asked one when `apply` cannot express it or the UI settles elsewhere; that never counts as a
 * visit, so Forward stays available. That render is the only one that is a move's: `apply` has to
 * reach the final location in it (the state it sets, and anything derived from it, in that one
 * render), since a corrective change in a later effect arrives after the move has ended and is
 * recorded as a visit. Focus that the move left on nothing (or on a Back or Forward button that
 * has just become disabled) goes to the terminal, through `focusTerminal`. The history is in
 * memory only.
 *
 * The keys for Back and Forward (⌘[ and ⌘] unless rebound) work where those commands exist, the macOS application
 * (`commandExists`, `useWindowShortcut`).
 *
 * A move that has somewhere to go goes through `confirm` first, which runs it at once or, while the window holds changes
 * that are not saved, after the user has answered the question about them: a move declined is simply not made, and
 * nothing is recorded.
 */
export function useNavigationHistory({
  location,
  ready,
  isLive,
  apply,
  focusTerminal,
  confirm = runAtOnce,
}: {
  location: Location;
  ready: boolean;
  isLive: (location: Location, sessions: Map<string, Session>) => boolean;
  apply: (location: Location) => void;
  focusTerminal: () => void;
  /** Runs a move that leaves the page as it is, after asking where the window needs to. */
  confirm?: (move: () => void) => void;
}): Navigation {
  const platform = usePlatform();
  const { host } = platform;
  const shortcutExists = commandExists("back", platform);
  const { store } = useDaemon();
  const [history, setHistory] = useState(EMPTY_HISTORY);
  // Set while a move is being applied, so that the location it arrives at is not a visit.
  const moving = useRef(false);
  const recorded = useRef<string>(undefined);
  // `joinPressVisits` was called and the visit it announced has not been recorded yet / has been
  // recorded, and the next one is to take its place.
  const announced = useRef(false);
  const joining = useRef(false);

  // After every render, so that the render a move causes is also the one that ends it, whether or
  // not the location changed.
  const key = locationKey(location);
  useEffect(() => {
    const moved = moving.current;
    moving.current = false;
    if (!ready || (key === recorded.current && !moved)) return;
    recorded.current = key;
    const replacesJoined = joining.current && !moved;
    joining.current = announced.current && !moved && !replacesJoined;
    if (joining.current) announced.current = false;
    setHistory((h) => {
      const current = h.entries[h.index];
      if (moved) return current && locationKey(current) === key ? h : replaceCurrent(h, location);
      return replacesJoined || (current && !isLive(current, store.getState().sessions)) ? replaceCurrent(h, location) : push(h, location);
    });
  });

  // What runs once the move is confirmed, from the latest render: the history it moves through may have changed while the
  // question was open.
  const perform = useStableHandler((direction: -1 | 1, byKey: boolean) => {
    const target = go(history, direction, (target) => isLive(target, store.getState().sessions));
    if (!target) return;
    if (byKey) setKeyboardModality();
    moving.current = true;
    flushSync(() => {
      setHistory(target.history);
      apply(target.location);
    });
    refocusIfLost(focusTerminal);
  });
  const move = (direction: -1 | 1, byKey = false) => {
    if (!go(history, direction, (target) => isLive(target, store.getState().sessions))) return;
    confirm(() => perform(direction, byKey));
  };

  const endJoin = useRef<(() => void) | undefined>(undefined);
  const joinTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const joinPressVisits = (beforeEnd?: () => void) => {
    endJoin.current?.();
    clearTimeout(joinTimer.current);
    announced.current = true;
    // The press ends with its release, or is taken away from the page (a cancelled pointer, the
    // window losing focus), which no release follows.
    const stop = () => {
      for (const type of ["pointerup", "pointercancel"]) window.removeEventListener(type, release, true);
      undoFocusLoss();
      endJoin.current = undefined;
    };
    const release = () => {
      stop();
      // After the press's own handlers have run, which is where a selection is made.
      joinTimer.current = setTimeout(() => {
        beforeEnd?.();
        announced.current = joining.current = false;
      }, 50);
    };
    for (const type of ["pointerup", "pointercancel"]) window.addEventListener(type, release, true);
    const undoFocusLoss = onWindowFocusLoss(release);
    endJoin.current = stop;
  };

  // react-aria does not count a ⌘ chord as a keyboard interaction, so a move the shortcut makes sets the
  // modality itself, for focus it hands on to show its ring; one with nowhere to go leaves it alone.
  useWindowShortcut((event) => shortcutDirection(event, host), (direction) => move(direction, true), shortcutExists);

  const canGoBack = useDaemonStore((s) => canGo(history, -1, (target) => isLive(target, s.sessions)));
  const canGoForward = useDaemonStore((s) => canGo(history, 1, (target) => isLive(target, s.sessions)));

  return {
    canGoBack,
    canGoForward,
    back: () => move(-1),
    forward: () => move(1),
    joinPressVisits,
  };
}
