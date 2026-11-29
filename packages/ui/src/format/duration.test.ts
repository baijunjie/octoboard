import { expect, it } from "vitest";

import { catchUpWindowWords, timeoutParts, timeoutWords } from "./duration";

it.each([
  [600, { value: 10, unit: "minutes" }],
  [7200, { value: 2, unit: "hours" }],
  [86400, { value: 24, unit: "hours" }],
  [90, { value: 90, unit: "seconds" }],
  [1, { value: 1, unit: "seconds" }],
  [3660, { value: 61, unit: "minutes" }],
])("enters a timeout of %i seconds in the largest unit that holds it in whole numbers", (seconds, parts) => {
  expect(timeoutParts(seconds)).toEqual(parts);
});

it("words a timeout in its unit, in the language", () => {
  expect(timeoutWords("en", 600)).toBe("10 minutes");
  expect(timeoutWords("en", 3600)).toBe("1 hour");
  expect(timeoutWords("en", 45)).toBe("45 seconds");
});

it("words a catch-up window in hours, and in days from the second", () => {
  expect([1, 6, 12, 24, 72, 168].map((hours) => catchUpWindowWords("en", hours))).toEqual(["1 hour", "6 hours", "12 hours", "24 hours", "3 days", "7 days"]);
  expect(catchUpWindowWords("de", 72)).toContain("3");
  expect(catchUpWindowWords("de", 72)).not.toBe(catchUpWindowWords("de", 6));
});
