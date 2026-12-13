// The case table of the composer's live Markdown (`markdown-cases.json`) against the desktop's editor
// (`packages/ui/src/composer/editor/liveMarkdown.ts`, with `@lezer/markdown` as it configures it). The app's ports run the
// same table in a Swift test (`MarkdownDesktopCaseTests`), so the two cannot drift: a change to the desktop's editor or
// to its parser's version fails here until the table is regenerated (`generate:markdown-cases`), and the app with it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { TABLE, format, regenerate } from "./markdown-cases.mjs";

test("the committed table is the desktop's editor's results", async () => {
  const committed = readFileSync(TABLE, "utf8");
  const table = JSON.parse(committed);
  assert.ok(table.cases.length > 50);
  const fresh = await regenerate(table);
  for (const [index, entry] of fresh.cases.entries()) assert.deepEqual(table.cases[index], entry, `${entry.rule}: ${JSON.stringify(entry.input)}`);
  assert.equal(committed, format(fresh), "the table as the generator writes it");
});

test("every case the app reads otherwise says why", () => {
  for (const entry of JSON.parse(readFileSync(TABLE, "utf8")).cases) {
    if (entry.ios) assert.ok(entry.difference, `${entry.rule}: ${JSON.stringify(entry.input)}`);
  }
});
