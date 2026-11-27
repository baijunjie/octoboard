import { expect, it } from "vitest";

import { timeoutParts, timeoutWords } from "./duration";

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
