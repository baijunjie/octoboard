import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { TABLE, format, regenerate } from "./session-mark-cases.mjs";

const REGENERATE = "regenerate with pnpm --filter @octoboard/ios generate:session-mark-cases";

test("the iOS session mark case table matches the desktop model and effort rules", async () => {
  const committed = readFileSync(TABLE, "utf8");
  const table = JSON.parse(committed);
  const current = await regenerate(table);
  for (const [index, entry] of current.cases.entries()) {
    assert.deepEqual(table.cases[index], entry, `${entry.name}: ${REGENERATE} and follow the change in iOS`);
  }
  assert.equal(committed, format(current), REGENERATE);
});
