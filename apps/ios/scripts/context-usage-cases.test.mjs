// The case table of a session's context use (`context-usage-cases.json`) against the desktop's own calculation
// (`packages/ui/src/sessions/contextUsage.ts`). The app's port runs the same table in a Swift test
// (`SessionContextUsageTests`), so the two cannot drift.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { TABLE, format, regenerate } from "./context-usage-cases.mjs";

const REGENERATE = "regenerate it with `pnpm --filter @octoboard/ios generate:context-usage-cases`";

test("the committed table is what the desktop makes of each context", async () => {
  const committed = readFileSync(TABLE, "utf8");
  const table = JSON.parse(committed);
  const fresh = await regenerate(table);
  for (const [index, entry] of fresh.cases.entries()) {
    assert.deepEqual(table.cases[index], entry, `${entry.name} reads otherwise on the desktop now; ${REGENERATE}, and follow it in the app or record its difference`);
  }
  assert.equal(committed, format(fresh), `the table is not as the generator writes it; ${REGENERATE}`);
});

test("the table covers every level, a size with no limit and one that shows nothing", () => {
  const { cases } = JSON.parse(readFileSync(TABLE, "utf8"));
  const levels = new Set(cases.map(({ expected }) => expected?.window?.level));
  for (const level of ["normal", "high", "critical"]) assert.ok(levels.has(level), level);
  assert.ok(cases.some(({ expected }) => expected === null));
  assert.ok(cases.some(({ expected }) => expected?.window === null));
});

// An app result the desktop now gives too is stale: the difference it records is gone.
test("every case the app reads otherwise says why, and differs from the desktop", () => {
  for (const { name, expected, ios, difference } of JSON.parse(readFileSync(TABLE, "utf8")).cases) {
    if (ios === undefined) continue;
    assert.ok(difference, `${name} gives the app's result without its reason (\`difference\`)`);
    assert.notDeepEqual(ios, expected, `${name}: the app's result is the desktop's; remove \`ios\` and \`difference\``);
  }
});
