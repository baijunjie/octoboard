// The case table of the composer's live Markdown (`markdown-cases.json`) against the desktop's editor
// (`packages/ui/src/composer/editor/liveMarkdown.ts`, with `@lezer/markdown` as it configures it). The app's ports run the
// same table in a Swift test (`MarkdownDesktopCaseTests`), so the two cannot drift: a change to the desktop's editor or
// to its parser's version fails here until the table is regenerated (`generate:markdown-cases`), and the app with it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { QUOTE_RULES, TABLE, format, regenerate, swiftQuoteRules } from "./markdown-cases.mjs";

const REGENERATE = "regenerate it with `pnpm --filter @octoboard/ios generate:markdown-cases`";

test("the app uses the desktop quote rules and geometry", async () => {
  assert.equal(readFileSync(QUOTE_RULES, "utf8"), await swiftQuoteRules(), REGENERATE);
});

test("the committed table is the desktop's editor's results", async () => {
  const committed = readFileSync(TABLE, "utf8");
  const table = JSON.parse(committed);
  assert.ok(table.cases.length > 50);
  const fresh = await regenerate(table);
  for (const [index, entry] of fresh.cases.entries()) {
    assert.deepEqual(table.cases[index], entry, `${entry.rule}: ${JSON.stringify(entry.input)} reads otherwise on the desktop now; ${REGENERATE}, and follow it in the app or record its difference`);
  }
  assert.equal(committed, format(fresh), `the table is not as the generator writes it; ${REGENERATE}`);
});

// An app result the desktop now gives too is stale: the difference it records is gone.
test("every case the app reads otherwise says why, and differs from the desktop", () => {
  for (const entry of JSON.parse(readFileSync(TABLE, "utf8")).cases) {
    if (!entry.ios) continue;
    const name = `${entry.rule}: ${JSON.stringify(entry.input)}`;
    assert.ok(entry.difference, `${name} gives the app's result without its reason (\`difference\`)`);
    assert.ok(Object.keys(entry.ios).length > 0, `${name} gives no app result`);
    for (const [field, value] of Object.entries(entry.ios)) {
      // `quoted` is left out where no line is.
      const desktop = field === "quoted" ? (entry.quoted ?? []) : entry[field];
      assert.ok(desktop !== undefined, `${name}: the app's \`${field}\` is no field of the desktop's`);
      assert.notDeepEqual(value, desktop, `${name}: the app's \`${field}\` is the desktop's; remove it from \`ios\` (and the \`difference\` with the last of them)`);
    }
  }
});
