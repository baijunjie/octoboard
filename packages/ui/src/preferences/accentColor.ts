import { CLIENT_SETTING_SCOPE, createPersistedPreference } from "./persistedPreference";
import { PREFERENCE_KEYS } from "./preferenceKeys";

/** The picker and the solid controls share one shade per hue in both appearances. Blue is the
 * sRGB swatch for HeroUI's original accent, which the page keeps in its native colour space. */
export const ACCENT_COLORS = {
  red: "#d63242",
  orange: "#bd5200",
  green: "#00834e",
  blue: "#0485f7",
  purple: "#8953e2",
  black: "#111111",
} as const;
export type AccentColor = keyof typeof ACCENT_COLORS;

export function isAccentColor(value: unknown): value is AccentColor {
  return typeof value === "string" && Object.hasOwn(ACCENT_COLORS, value);
}

export const accentColor = createPersistedPreference<AccentColor>(
  PREFERENCE_KEYS.accentColor,
  (raw) => isAccentColor(raw) ? raw : "blue",
  (value) => value === "blue" ? null : value,
  CLIENT_SETTING_SCOPE,
);
