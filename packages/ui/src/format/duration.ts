import type { Language } from "../i18n/languages";

/** The units a timeout is entered in, with the seconds each holds. */
export const TIMEOUT_UNITS = { seconds: 1, minutes: 60, hours: 3600 } as const;

export type TimeoutUnit = keyof typeof TIMEOUT_UNITS;

/** A duration in seconds as the number and unit that hold it in whole numbers, the largest unit that does. */
export function timeoutParts(seconds: number): { value: number; unit: TimeoutUnit } {
  const unit: TimeoutUnit = seconds % TIMEOUT_UNITS.hours === 0 ? "hours" : seconds % TIMEOUT_UNITS.minutes === 0 ? "minutes" : "seconds";
  return { value: seconds / TIMEOUT_UNITS[unit], unit };
}

const INTL_UNITS = { seconds: "second", minutes: "minute", hours: "hour" } as const;

/** `value` of `unit` in words in `language` ("10 minutes", "3 days"). */
function unitWords(language: Language, unit: "second" | "minute" | "hour" | "day", value: number): string {
  return new Intl.NumberFormat(language, { style: "unit", unit, unitDisplay: "long" }).format(value);
}

/** A duration in seconds in words ("10 minutes"), in the largest unit that holds it in whole numbers. */
export function timeoutWords(language: Language, seconds: number): string {
  const { value, unit } = timeoutParts(seconds);
  return unitWords(language, INTL_UNITS[unit], value);
}

/** The hours of a catch-up window in words ("1 hour", "24 hours", "3 days"): whole days only above 24 hours, hours
 * otherwise. */
export function catchUpWindowWords(language: Language, hours: number): string {
  const days = hours > 24 && hours % 24 === 0;
  return days ? unitWords(language, "day", hours / 24) : unitWords(language, "hour", hours);
}
