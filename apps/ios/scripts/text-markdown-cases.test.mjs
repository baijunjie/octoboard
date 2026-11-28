// The case table of the Markdown in short texts and descriptions against the desktop's readers
// (`packages/ui/src/format/textMarkdown.ts`, `packages/ui/src/viewer/markdown/documentPlugins.ts`), which the app's port runs too, so the two cannot drift. What each case should give is held where the desktop's own
// tests name it (`textMarkdown.test.ts`, `DescriptionDocument.test.tsx`).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { TABLE, format, regenerate } from "./text-markdown-cases.mjs";

const REGENERATE = "regenerate it with `pnpm --filter @octoboard/ios generate:text-markdown-cases`, and follow it in the app";

test("the committed table is what the desktop reads", async () => {
  const committed = readFileSync(TABLE, "utf8");
  const table = JSON.parse(committed);
  assert.ok(table.cases.length > 50);
  const fresh = await regenerate(table);
  for (const [index, entry] of fresh.cases.entries()) {
    assert.deepEqual(table.cases[index], entry, `${entry.rule}: ${JSON.stringify(entry.input)} reads otherwise on the desktop now; ${REGENERATE}`);
  }
  assert.ok(table.cases.some((entry) => entry.description));
  assert.equal(committed, format(fresh), `the table is not as the generator writes it; ${REGENERATE}`);
});
