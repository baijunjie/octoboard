import { useSyncExternalStore } from "react";

import { createPersistedPreference, LAYOUT_SCOPE } from "../preferences/persistedPreference";
import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";

/** The height of an editor `rows` lines tall, frame included: 28px a line, and 8px of padding and 1px of border above and
 * below. */
export function editorHeightOfRows(rows: number): number {
  return rows * 28 + 18;
}

/** The editor's smallest height: one line of text in the field (28px a line, 8px of padding and 1px of border above
 * and below). */
export const COMPOSER_MIN_HEIGHT = editorHeightOfRows(1);

/** The editor's height before the user drags it: three lines. */
export const COMPOSER_DEFAULT_HEIGHT = 102;

/** The editor's height the user chose, kept by this client for itself as the sidebar's width is, and never rewritten by the
 * clamp to the window: a window made short and tall again gives the chosen height back. `undefined` means the default. */
const chosenHeight = createPersistedPreference<number | undefined>(
  PREFERENCE_KEYS.composerHeight,
  (raw) => {
    const height = Number(raw);
    return raw !== null && Number.isFinite(height) && height > 0 ? Math.max(COMPOSER_MIN_HEIGHT, height) : undefined;
  },
  (height) => (height === undefined ? null : String(height)),
  LAYOUT_SCOPE,
);

/** Forgets the chosen height, returning to the default, which the next window of a test starts from. */
export function resetComposerHeight(): void {
  chosenHeight.set(undefined);
}

/** The editor's largest height in a window `windowHeight` px tall: half of it, and never below the smallest. */
export function composerMaxHeight(windowHeight: number): number {
  return Math.max(COMPOSER_MIN_HEIGHT, Math.floor(windowHeight / 2));
}

/** `height` held within the smallest height and the largest one the window allows. */
export function clampComposerHeight(height: number, windowHeight: number): number {
  return Math.min(Math.max(height, COMPOSER_MIN_HEIGHT), composerMaxHeight(windowHeight));
}

function subscribeToWindow(listener: () => void): () => void {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
}

export interface ComposerHeight {
  /** The height to render the editor at: the chosen height held within the bounds the window allows. */
  height: number;
  min: number;
  /** The largest height the window allows now, which a window resize changes. */
  max: number;
  /** Chooses a height (clamped to the bounds); it is stored unless `persist` is false, for a drag that calls this on every
   * move and then `persist()` once. */
  setHeight: (height: number, options?: { persist?: boolean }) => void;
  persist: () => void;
  /** Forgets the chosen height, returning to the default. */
  reset: () => void;
}

/** The editor's height, shared by every composer in the window and re-clamped as the window is resized. */
export function useComposerHeight(): ComposerHeight {
  const chosen = chosenHeight.useValue();
  // Subscribing to the answer rather than to the window is what keeps a resize from re-rendering the caller while the
  // answer is unchanged.
  const max = useSyncExternalStore(subscribeToWindow, () => composerMaxHeight(window.innerHeight));
  return {
    height: Math.min(Math.max(chosen ?? COMPOSER_DEFAULT_HEIGHT, COMPOSER_MIN_HEIGHT), max),
    min: COMPOSER_MIN_HEIGHT,
    max,
    setHeight: (height, options) => {
      const next = Math.round(clampComposerHeight(height, window.innerHeight));
      if (next !== chosenHeight.get()) chosenHeight.set(next, options);
      else if (options?.persist !== false) chosenHeight.persist();
    },
    persist: chosenHeight.persist,
    reset: resetComposerHeight,
  };
}
