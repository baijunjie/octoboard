import { CLIENT_SETTING_SCOPE, createPersistedPreference } from "../preferences/persistedPreference";
import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";

export const MIN_TERMINAL_SCROLL_SPEED = 0.25;
export const MAX_TERMINAL_SCROLL_SPEED = 3;
export const TERMINAL_SCROLL_SPEED_STEP = 0.25;

/** At this speed a program that takes the wheel is sent one line for each line height of travel, about the pace of the
 * terminal's own scrollback (see `programWheel.ts`). */
export const DEFAULT_TERMINAL_SCROLL_SPEED = 1;

/** The step within the range that `speed` stands for; the default for a value that is not a number. */
export function clampTerminalScrollSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return DEFAULT_TERMINAL_SCROLL_SPEED;
  const stepped = Math.round(speed / TERMINAL_SCROLL_SPEED_STEP) * TERMINAL_SCROLL_SPEED_STEP;
  return Math.min(MAX_TERMINAL_SCROLL_SPEED, Math.max(MIN_TERMINAL_SCROLL_SPEED, stepped));
}

/** The speed a stored text names; the default for no text or one that is not a number. */
export function parseTerminalScrollSpeed(raw: string | null): number {
  return raw === null || raw.trim() === "" ? DEFAULT_TERMINAL_SCROLL_SPEED : clampTerminalScrollSpeed(Number(raw));
}

/** How fast the wheel and the trackpad scroll every terminal, as a multiplier: the user's choice in Settings, kept in
 * this window's `localStorage`, under its daemon (`CLIENT_SETTING_SCOPE`), and applied to every open terminal at once,
 * both to the scrollback and to what a program that takes the wheel (a fullscreen agent view, `less`, `vim`) is sent. */
export const terminalScrollSpeed = createPersistedPreference<number>(
  PREFERENCE_KEYS.terminalScrollSpeed,
  parseTerminalScrollSpeed,
  (value) => (value === DEFAULT_TERMINAL_SCROLL_SPEED ? null : String(value)),
  CLIENT_SETTING_SCOPE,
);
