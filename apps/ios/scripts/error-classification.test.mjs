// The case table of the failure classification (`error-classification-cases.json`) against the desktop window's own
// functions (`packages/ui/src/errors/errorRecovery.ts`). The app's port runs the same table in a Swift test
// (`ErrorClassificationCaseTests`), so the two cannot drift: a change to the desktop's classification fails here until
// the table, and with it the app, follows.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const table = JSON.parse(readFileSync(new URL("./error-classification-cases.json", import.meta.url), "utf8"));
// Run as one module graph with every module they import, which the verify scope derives from them (`IOS_ERROR_PORTS`).
const entry = fileURLToPath(new URL("./error-ports.ts", import.meta.url));
const uiDir = fileURLToPath(new URL("../../../packages/ui", import.meta.url));

let loaded;
async function load() {
  const { runnerImport } = await import("vite");
  loaded ??= runnerImport(entry, { configFile: false, root: uiDir, mode: "production", logLevel: "error" }).then(({ module }) => module);
  return loaded;
}

const classified = (classification) =>
  classification.kind === "unexpected" ? { kind: "unexpected" } : { kind: "actionable", recovery: classification.recovery };

test("the desktop classifies every failure as the table says", async () => {
  const { recovery, coded: { CodedError } } = await load();
  for (const entry of table.classify) {
    const error = new CodedError(entry.message, entry.code, entry.params);
    const name = `${entry.code} ${JSON.stringify(entry.params)} ${entry.recovery ?? ""}`;
    assert.deepEqual(classified(recovery.classifyError(error, entry.recovery)), entry.expected, `${name}: classification`);
    assert.equal(recovery.additionalRecovery(error) ?? null, entry.additional, `${name}: additional remedy`);
    assert.equal(recovery.namedSystemCause(error) ?? null, entry.systemCause, `${name}: system cause`);
  }
});

test("the desktop's call-site remedies give every failure the remedy the table says", async () => {
  const { recovery, coded: { CodedError } } = await load();
  for (const entry of table.helpers) {
    const error = new CodedError(entry.message, entry.code, entry.params);
    const actual = {};
    for (const helper of ["appDataRecovery", "modelChangeRecovery", "hostPathRecovery", "pathLinkRecovery"]) {
      const value = recovery[helper](error);
      actual[helper] = value ?? null;
      actual[`${helper}Classified`] = classified(recovery.classifyError(error, value));
    }
    assert.deepEqual(actual, entry.expected, `${entry.code} ${JSON.stringify(entry.params)}`);
  }
});
