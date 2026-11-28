// The case table of the messages that wait to be written into a session (`queue-cases.json`) against the desktop window's
// own functions, which its generator (`queue-cases.mjs`) runs it through. The app's ports run the same table in a Swift
// test (`QueueCaseTests`), so the two cannot drift.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { format } from "./error-cases.mjs";
import { TABLE, regenerate } from "./queue-cases.mjs";

const REGENERATE = "regenerate it with `pnpm --filter @octoboard/ios generate:queue-cases`";

test("the committed table is what the desktop's functions answer now", async () => {
  const fresh = await regenerate();
  const committed = readFileSync(TABLE, "utf8");
  const table = JSON.parse(committed);
  for (const field of ["queues", "times"]) {
    for (const [index, entry] of fresh[field].entries()) {
      assert.deepEqual(table[field]?.[index], entry, `${entry.name}: reads otherwise on the desktop now; ${REGENERATE}, and follow it in the app`);
    }
  }
  assert.equal(committed, format(fresh), `the table is not as the generator writes it; ${REGENERATE}`);
});
