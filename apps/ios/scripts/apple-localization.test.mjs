// The app's copy of the mapping from the UI's language tags to Apple's localization identifiers
// (`Localizer.appleLocalization` in `OctoboardFeatures/Localizer.swift`) against the desktop scripts' own
// (`apps/desktop/scripts/native-localizations.mjs`), which the generator names the String Catalog's languages with: a
// language the two map differently would make the app look its strings up under a localization the catalog does not
// have.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { appleLocalization } from "../../desktop/scripts/native-localizations.mjs";

const localizer = readFileSync(new URL("../Packages/OctoboardKit/Sources/OctoboardFeatures/Localizer.swift", import.meta.url), "utf8");
const languagesModule = fileURLToPath(new URL("../../../packages/ui/src/i18n/languages.ts", import.meta.url));

/** The app's mapping, read from the `switch` of `appleLocalization`: each `case "<tag>": "<identifier>"`, every other
 * tag left as it is. */
function appMapping() {
  const body = localizer.match(/static func appleLocalization\(_ tag: String\) -> String \{([\s\S]*?)\n {2}\}/);
  assert.ok(body, "Localizer.swift has no appleLocalization");
  const cases = [...body[1].matchAll(/case "([^"]+)": "([^"]+)"/g)].map(([, tag, identifier]) => [tag, identifier]);
  assert.match(body[1], /default: tag/, "appleLocalization leaves other tags as they are");
  return new Map(cases);
}

test("the app maps every UI language as the desktop scripts do", async () => {
  const { runnerImport } = await import("vite");
  const { module } = await runnerImport(languagesModule, {
    configFile: false,
    root: path.resolve(path.dirname(languagesModule), "../.."),
    mode: "production",
    logLevel: "error",
  });
  const mapping = appMapping();
  for (const language of module.LANGUAGES) {
    assert.equal(mapping.get(language) ?? language, appleLocalization(language), language);
  }
  for (const tag of mapping.keys()) assert.ok(module.LANGUAGES.includes(tag), `${tag} is no UI language`);
});
