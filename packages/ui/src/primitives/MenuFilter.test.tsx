import { expect, it } from "vitest";

import { containsText } from "./MenuFilter";

it.each([
  ["Search API", "arch", true],
  ["Search API", "ch a", true],
  ["Search API", "docs", false],
  ["Search API", "sEaRcH", true],
  ["SEARCH api", "search api", true],
  ["Docs", "  docs ", true],
  ["Search API", " ch a ", true],
  ["SearchAPI", "ch a", false],
  ["Docs", "", true],
  ["Docs", "   ", true],
])("matches %j against trimmed, case-insensitive substring %j: %s", (label, query, expected) => {
  expect(containsText(label, query)).toBe(expected);
});
