// The case tables of the failure classification and the issue report (`error-classification-cases.json`,
// `issue-report-cases.json`) against the desktop window's own functions, which their generator (`error-cases.mjs`) runs
// them through. The app's ports run the same tables in Swift tests (`ErrorClassificationCaseTests`,
// `IssueReportCaseTests`), so the two cannot drift: a change to the desktop fails here until the tables are written
// again (`pnpm --filter @octoboard/ios generate:error-cases`), and with them the app follows.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CLASSIFICATION_TABLE, ISSUE_REPORT_TABLE, generate, loadPorts } from "./error-cases.mjs";

const reportModule = fileURLToPath(new URL("../../../packages/ui/src/errors/issueReport.ts", import.meta.url));
const cleaningSource = new URL("../Packages/OctoboardKit/Sources/OctoboardClient/IssueReportCleaning.swift", import.meta.url);
const regenerate = "write them again with `pnpm --filter @octoboard/ios generate:error-cases`";

test("the committed tables are what the desktop's functions answer now", async () => {
  const fresh = await generate();
  assert.equal(readFileSync(CLASSIFICATION_TABLE, "utf8"), fresh.classification, `the classification table is stale; ${regenerate}`);
  assert.equal(readFileSync(ISSUE_REPORT_TABLE, "utf8"), fresh.issueReport, `the issue report table is stale; ${regenerate}`);
});

test("the classification table has cases for every code the desktop knows", async () => {
  const { codes: { CODES } } = await loadPorts();
  const table = JSON.parse(readFileSync(CLASSIFICATION_TABLE, "utf8"));
  const covered = new Set(table.classify.map((entry) => entry.code));
  for (const code of Object.keys(CODES)) assert.ok(covered.has(code), `${code} has no case; ${regenerate}`);
});

test("the pinned cleaning patterns are the desktop's and the app's as they stand", () => {
  const table = JSON.parse(readFileSync(ISSUE_REPORT_TABLE, "utf8"));
  const desktop = readFileSync(reportModule, "utf8");
  const app = readFileSync(cleaningSource, "utf8");
  assert.ok(table.patterns.length > 0);
  for (const pattern of table.patterns) {
    assert.ok(desktop.includes(pattern.desktop), `the desktop changed: ${pattern.desktop.split("\n")[0]}; port the change and pin both again`);
    assert.ok(app.includes(pattern.ios), `the app changed: ${pattern.ios.split("\n")[0]}; hold it to the desktop and pin both again`);
  }
});
