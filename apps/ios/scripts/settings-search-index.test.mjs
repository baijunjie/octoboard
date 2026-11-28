// The iOS app's settings search index against the desktop window's (`packages/ui/src/settings/settingsSearch.ts`).
// `settings-search-index.json` lists the app's entries and their groups, which a Swift test
// (`SettingsIndexParityTests`) checks against `SettingsSearch.index`; this test checks the same list against the
// desktop's own index, so an entry the desktop adds, drops or regroups fails here until the app follows or the list
// says why it leaves the entry out.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const iosIndex = JSON.parse(readFileSync(new URL("./settings-search-index.json", import.meta.url), "utf8"));
// Run with every module it imports, which the verify scope derives from it (`IOS_SETTINGS_SEARCH`).
const settingsSearch = fileURLToPath(new URL("../../../packages/ui/src/settings/settingsSearch.ts", import.meta.url));
const uiDir = path.resolve(path.dirname(settingsSearch), "../..");

async function desktopIndex() {
  const { runnerImport } = await import("vite");
  const { module } = await runnerImport(settingsSearch, {
    configFile: false,
    root: uiDir,
    mode: "production",
    logLevel: "error",
  });
  return module.SETTINGS_SEARCH_INDEX;
}

test("every desktop entry is in the app, in the same group, or left out with a reason", async () => {
  const desktop = await desktopIndex();
  const mapped = new Map(Object.entries(iosIndex.sections).filter(([, id]) => id !== null).map(([ios, id]) => [id, ios]));
  for (const [section, entries] of Object.entries(desktop)) {
    if (section in iosIndex.omittedSections) {
      assert.ok(!mapped.has(section), `${section} is left out but mapped to an app section`);
      continue;
    }
    const ios = mapped.get(section);
    assert.ok(ios, `the desktop's section ${section} has no app section and no reason to leave it out`);
    const held = iosIndex.entries[ios];
    for (const entry of entries) {
      if (entry.id in iosIndex.omitted) {
        assert.ok(!(entry.id in held), `${entry.id} is left out but the app has it`);
        continue;
      }
      assert.ok(entry.id in held, `${section}: the app has no ${entry.id}`);
      assert.equal(held[entry.id], entry.group ?? null, `${section} ${entry.id}: group`);
    }
  }
});

test("every app entry is the desktop's, or one only the app has", async () => {
  const desktop = await desktopIndex();
  const ids = new Set(Object.values(desktop).flatMap((entries) => entries.map((entry) => entry.id)));
  for (const [section, entries] of Object.entries(iosIndex.entries)) {
    for (const id of Object.keys(entries)) {
      assert.ok(ids.has(id) !== id in iosIndex.appOnly, `${section}: ${id} is ${ids.has(id) ? "the desktop's, yet listed as the app's own" : "neither the desktop's nor listed as the app's own"}`);
    }
  }
  for (const id of Object.keys(iosIndex.omitted)) assert.ok(ids.has(id), `${id} is left out but the desktop has no such entry`);
  for (const section of Object.keys(iosIndex.omittedSections)) assert.ok(section in desktop, `the desktop has no section ${section}`);
});
