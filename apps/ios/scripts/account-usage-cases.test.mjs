// The case table of an account's usage in a picker (`account-usage-cases.json`) against what the desktop draws and says of
// it (`packages/ui/src/quota/accountUsage.tsx`). The app's port runs the same table in Swift tests (`AccountUsageTests`,
// `AccountUsageWordingTests`), so the two cannot drift.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { TABLE, format, regenerate } from "./account-usage-cases.mjs";

const REGENERATE = "regenerate it with `pnpm --filter @octoboard/ios generate:account-usage-cases`";

test("the committed table is what the desktop makes of each reading", async () => {
  const committed = readFileSync(TABLE, "utf8");
  const table = JSON.parse(committed);
  const fresh = await regenerate(table);
  for (const [index, entry] of fresh.cases.entries()) {
    assert.deepEqual(table.cases[index], entry, `${entry.name} reads otherwise on the desktop now; ${REGENERATE}, and follow it in the app`);
  }
  assert.equal(committed, format(fresh), `the table is not as the generator writes it; ${REGENERATE}`);
});

test("the table covers no bar, an empty track, one bar, two, used up and nothing to say", () => {
  const { cases } = JSON.parse(readFileSync(TABLE, "utf8"));
  const drawn = cases.flatMap(({ expected }) => (expected ? [expected] : []));
  assert.ok(drawn.length < cases.length, "no bar at all");
  assert.ok(drawn.some(({ main, thin, usedUp }) => !main && !thin && !usedUp), "an empty track");
  assert.ok(drawn.some(({ main, thin }) => main && !thin), "one bar");
  assert.ok(drawn.some(({ main, thin }) => main && thin), "two bars");
  assert.ok(drawn.some(({ usedUp }) => usedUp), "used up");
  assert.ok(drawn.some(({ hasSummary }) => !hasSummary), "nothing to say");
});
