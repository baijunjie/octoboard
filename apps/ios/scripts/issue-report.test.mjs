// The case table of the issue report (`issue-report-cases.json`) against the desktop window's own functions
// (`packages/ui/src/errors/issueReport.ts`). The app's port runs the same table in a Swift test
// (`IssueReportCaseTests`), so the two cannot drift. The table also pins the desktop's pattern declarations and cleaning
// functions beside the app's ICU spelling of each: a change to either side fails here until the other, and the table,
// follow.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const table = JSON.parse(readFileSync(new URL("./issue-report-cases.json", import.meta.url), "utf8"));
// Run as one module graph with every module they import, which the verify scope derives from them (`IOS_ERROR_PORTS`).
const entry = fileURLToPath(new URL("./error-ports.ts", import.meta.url));
const reportModule = fileURLToPath(new URL("../../../packages/ui/src/errors/issueReport.ts", import.meta.url));
const cleaningSource = new URL("../Packages/OctoboardKit/Sources/OctoboardClient/IssueReportCleaning.swift", import.meta.url);
const uiDir = fileURLToPath(new URL("../../../packages/ui", import.meta.url));

let loaded;
async function load() {
  const { runnerImport } = await import("vite");
  loaded ??= runnerImport(entry, { configFile: false, root: uiDir, mode: "production", logLevel: "error" }).then(({ module }) => module);
  return loaded;
}

const classified = (classification) =>
  classification.kind === "unexpected" ? { kind: "unexpected" } : { kind: "actionable", recovery: classification.recovery };

test("the desktop cleans every text as the table says", async () => {
  const { report: { sanitizeReportText } } = await load();
  for (const entry of table.sanitize) {
    assert.equal(sanitizeReportText(entry.text, table.contexts[entry.context]), entry.expected, `${entry.context}: ${JSON.stringify(entry.text)}`);
  }
});

test("the desktop prefills every report as the table says", async () => {
  const { report: { issueReportUrl }, recovery: { classifyError }, text: { rawFailureText }, coded: { CodedError } } = await load();
  for (const entry of table.urls) {
    // A daemon failure's stack would only be this window's, which the app has none of.
    const errors = entry.failures.map((failure) => Object.assign(new CodedError(failure.message, failure.code, failure.params), { stack: undefined }));
    const name = `${entry.failures.map((failure) => failure.code).join(",")} ${entry.environment} ${entry.context}`;
    errors.forEach((error, index) => {
      assert.deepEqual(classified(classifyError(error)), entry.failures[index].classification, `${name}: classification`);
      assert.equal(rawFailureText(error) ?? null, entry.failures[index].rawText, `${name}: raw text`);
    });
    const url = issueReportUrl(table.baseUrl, {
      failures: errors.map((error) => ({ error })),
      environment: table.environments[entry.environment],
      context: table.contexts[entry.context],
    });
    assert.equal(url, entry.expected, name);
  }
});

test("the pinned pattern declarations are the desktop's and the app's as they stand", () => {
  const desktop = readFileSync(reportModule, "utf8");
  const app = readFileSync(cleaningSource, "utf8");
  for (const pattern of table.patterns) {
    assert.ok(desktop.includes(pattern.desktop), `the desktop changed: ${pattern.desktop.split("\n")[0]}; port the change and pin both again`);
    assert.ok(app.includes(pattern.ios), `the app changed: ${pattern.ios.split("\n")[0]}; hold it to the desktop and pin both again`);
  }
});
