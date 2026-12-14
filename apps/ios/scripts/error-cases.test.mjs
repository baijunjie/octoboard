// The case tables of the failure classification and the issue report (`error-classification-cases.json`,
// `issue-report-cases.json`) against the desktop window's own functions, which their generator (`error-cases.mjs`) runs
// them through. The app's ports run the same tables in Swift tests (`ErrorClassificationCaseTests`,
// `IssueReportCaseTests`), so the two cannot drift: a change to the desktop fails here until the tables are regenerated
// (`generate:error-cases`), and the app with them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { CLASSIFICATION_TABLE, ISSUE_REPORT_TABLE, format, loadPorts, regenerate } from "./error-cases.mjs";

const reportModule = fileURLToPath(new URL("../../../packages/ui/src/errors/issueReport.ts", import.meta.url));
const cleaningSource = new URL("../Packages/OctoboardKit/Sources/OctoboardClient/IssueReportCleaning.swift", import.meta.url);
const REGENERATE = "regenerate it with `pnpm --filter @octoboard/ios generate:error-cases`";

test("the committed tables are what the desktop's functions answer now", async () => {
  const fresh = await regenerate();
  for (const [file, table, name] of [
    [CLASSIFICATION_TABLE, fresh.classification, "classification"],
    [ISSUE_REPORT_TABLE, fresh.issueReport, "issue report"],
  ]) {
    const committed = readFileSync(file, "utf8");
    const parsed = JSON.parse(committed);
    for (const [field, value] of Object.entries(table)) {
      if (!Array.isArray(value)) continue;
      for (const [index, entry] of value.entries()) {
        assert.deepEqual(parsed[field]?.[index], entry, `the ${name} table's ${field} case ${index} reads otherwise on the desktop now; ${REGENERATE}, and follow it in the app`);
      }
    }
    assert.equal(committed, format(table), `the ${name} table is not as the generator writes it; ${REGENERATE}`);
  }
});

test("the classification table has cases for every code the desktop knows", async () => {
  const { codes: { CODES } } = await loadPorts();
  const table = JSON.parse(readFileSync(CLASSIFICATION_TABLE, "utf8"));
  const covered = new Set(table.classify.map((entry) => entry.code));
  for (const code of Object.keys(CODES)) assert.ok(covered.has(code), `${code} has no case; ${REGENERATE}`);
});

// The patterns are kept by hand: each must be found in its source as it stands, and the app's spelling must differ from
// the desktop's, or the pin would hold nothing the two could drift on.
test("every pinned cleaning pattern is the desktop's and the app's as they stand, spelled apart", () => {
  const table = JSON.parse(readFileSync(ISSUE_REPORT_TABLE, "utf8"));
  const desktop = readFileSync(reportModule, "utf8");
  const app = readFileSync(cleaningSource, "utf8");
  assert.ok(table.patterns.length > 0);
  for (const pattern of table.patterns) {
    assert.ok(pattern.desktop && pattern.ios, `a pinned pattern gives both spellings (\`desktop\`, \`ios\`): ${JSON.stringify(pattern)}`);
    const name = pattern.desktop.split("\n")[0];
    assert.ok(desktop.includes(pattern.desktop), `the desktop changed: ${name}; port the change and pin both again`);
    assert.ok(app.includes(pattern.ios), `the app changed: ${pattern.ios.split("\n")[0]}; hold it to the desktop and pin both again`);
    assert.notEqual(pattern.ios, pattern.desktop, `${name}: the app's spelling is the desktop's; pin the app's own declaration`);
  }
});
