// The case table of the web addresses in a terminal (`terminal-link-cases.json`) against the desktop window's own
// functions (`packages/ui/src/terminal/links/terminalLinks.ts`), which its generator (`terminal-link-cases.mjs`) runs it
// through. The app's port runs the same table in a Swift test (`WebLinksCaseTests`), so the two cannot drift. What each case
// should give is held where the desktop's own tests name it (`terminalLinks.test.ts`).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { TABLE, format, regenerate } from "./terminal-link-cases.mjs";

const REGENERATE = "regenerate it with `pnpm --filter @octoboard/ios generate:terminal-link-cases`, and follow it in the app";

test("the committed table is what the desktop finds", async () => {
  const committed = readFileSync(TABLE, "utf8");
  const table = JSON.parse(committed);
  const fresh = await regenerate();
  for (const [index, entry] of fresh.cases.entries()) {
    assert.deepEqual(table.cases[index], entry, `${entry.rule}: reads otherwise on the desktop now; ${REGENERATE}`);
  }
  assert.equal(committed, format(fresh), `the table is not as the generator writes it; ${REGENERATE}`);
});

test("the table covers soft wraps, padded columns, addresses over several rows and ones beside others", () => {
  const { cases } = JSON.parse(readFileSync(TABLE, "utf8"));
  assert.ok(cases.some(({ rows }) => rows.some((row) => row.wrapped)));
  assert.ok(cases.some(({ rows }) => rows.some((row) => row.padded)));
  assert.ok(cases.some(({ addresses }) => addresses.some(({ cells }) => cells.length > 2)));
  assert.ok(cases.some(({ addresses }) => addresses.length > 1));
  assert.ok(cases.some(({ addresses }) => addresses.length === 0));
});

// An app result the desktop now gives too is stale: the difference it records is gone.
test("every case the app reads otherwise says why, and differs from the desktop", () => {
  for (const { rule, addresses, ios, difference } of JSON.parse(readFileSync(TABLE, "utf8")).cases) {
    if (ios === undefined) continue;
    assert.ok(difference, `${rule} gives the app's result without its reason (\`difference\`)`);
    assert.notDeepEqual(ios, addresses, `${rule}: the app's result is the desktop's; remove \`ios\` and \`difference\``);
  }
});
