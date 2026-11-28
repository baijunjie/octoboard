// The interface language list of the app's General settings is a copy of the desktop window's `LANGUAGES` and
// `LANGUAGE_NAMES` (`packages/ui/src/i18n/languages.ts`), small enough to hold in Swift; this pins the two together, so a
// language added to or renamed in the desktop's list fails here until the app's follows.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const DESKTOP = new URL("../../../packages/ui/src/i18n/languages.ts", import.meta.url);
const APP = new URL(
  "../Packages/OctoboardKit/Sources/OctoboardFeatures/Settings/DaemonSettingsSections.swift",
  import.meta.url,
);

/** The desktop's languages in their order, each with its name. */
function desktopLanguages() {
  const source = readFileSync(DESKTOP, "utf8");
  const order = [.../export const LANGUAGES = \[([\s\S]*?)\]/.exec(source)[1].matchAll(/"([^"]+)"/g)].map(([, tag]) => tag);
  const block = /export const LANGUAGE_NAMES[^{]*\{([\s\S]*?)\};/.exec(source)[1];
  const names = Object.fromEntries([...block.matchAll(/"?([\w-]+)"?:\s*"([^"]+)"/g)].map(([, tag, name]) => [tag, name]));
  return order.map((tag) => [tag, names[tag]]);
}

/** The app's `GeneralSettings.languages`, in its order. */
function appLanguages() {
  const source = readFileSync(APP, "utf8");
  const block = /static let languages[^=]*=\s*\[([\s\S]*?)\n\s*\]/.exec(source)[1];
  return [...block.matchAll(/\("([^"]+)",\s*"([^"]+)"\)/g)].map(([, tag, name]) => [tag, name]);
}

test("the app lists the desktop's interface languages, in its order and named as it names them", () => {
  const desktop = desktopLanguages();
  assert.ok(desktop.length > 10);
  assert.ok(desktop.every(([, name]) => name));
  assert.deepEqual(appLanguages(), desktop);
});
