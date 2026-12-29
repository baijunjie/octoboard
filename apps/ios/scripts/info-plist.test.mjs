// The sources of the app's Info.plist: `App/Info.plist`, the `INFOPLIST_KEY_…` settings of `project.yml` the build
// merges into it, and what `App/InfoPlist.xcstrings` localizes: the purpose strings and the launch screen. The merged file is checked in
// the built app by `AppTests/InfoPlistTests.swift`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { appleLocalization } from "../../desktop/scripts/native-localizations.mjs";
import { launchStoryboardName } from "./launch-logo.mjs";
import { LANGUAGES } from "../../../packages/ui/src/i18n/languages.ts";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const manifest = read("project.yml");
/** The build settings of `project.yml`, comments left out. No target but the app sets an `INFOPLIST_…` one. */
const settings = new Map([...manifest.matchAll(/^ +(\w+): (.+)$/gm)].map(([, key, value]) => [key, value.replace(/^"(.*)"$/, "$1")]));

test("the app allows one window, which still resizes and rotates", () => {
  assert.equal(settings.get("INFOPLIST_FILE"), "App/Info.plist");
  assert.match(read("App/Info.plist"), /<key>UIApplicationSupportsMultipleScenes<\/key>\s*<false\/>\s*<key>UISceneConfigurations<\/key>\s*<dict\/>/);
  // Generating the scene manifest writes one that allows several windows, over the file's.
  assert.ok(!settings.has("INFOPLIST_KEY_UIApplicationSceneManifest_Generation"));
  assert.doesNotMatch(manifest + read("App/Info.plist"), /UIRequiresFullScreen/);
  assert.equal(settings.get("INFOPLIST_KEY_UISupportedInterfaceOrientations_iPad")?.split(" ").length, 4);
});

test("the launch screen is the storyboard alone", () => {
  assert.equal(settings.get("INFOPLIST_KEY_UILaunchStoryboardName"), "LaunchScreen");
  assert.match(read("Launch/LaunchScreen.storyboard"), /launchScreen="YES"/);
  assert.ok(!settings.has("INFOPLIST_KEY_UILaunchScreen_Generation"));
  assert.doesNotMatch(read("App/Info.plist"), /UILaunchScreen/);
  // Each language names the storyboard generated with its tagline.
  const { localizations } = JSON.parse(read("App/InfoPlist.xcstrings")).strings.UILaunchStoryboardName;
  assert.deepEqual(
    Object.fromEntries(Object.entries(localizations).map(([language, { stringUnit }]) => [language, stringUnit.value])),
    Object.fromEntries(Object.keys(JSON.parse(read("Launch/taglines.json"))).map((language) => [appleLocalization(language), launchStoryboardName(language)])),
  );
});

test("every purpose string is translated into every language, its English the one the project sets", () => {
  const { strings } = JSON.parse(read("App/InfoPlist.xcstrings"));
  const purposes = [...settings].filter(([key]) => /^INFOPLIST_KEY_NS\w+UsageDescription$/.test(key)).map(([key, value]) => [key.slice("INFOPLIST_KEY_".length), value]);
  assert.deepEqual(purposes.map(([key]) => key).sort(), ["NSCameraUsageDescription", "NSFaceIDUsageDescription", "NSLocalNetworkUsageDescription"]);
  assert.deepEqual(Object.keys(strings).filter((key) => key !== "UILaunchStoryboardName").sort(), purposes.map(([key]) => key).sort());
  for (const [key, english] of purposes) {
    const { localizations } = strings[key];
    assert.deepEqual(Object.keys(localizations).sort(), LANGUAGES.map(appleLocalization).sort(), key);
    for (const [language, { stringUnit }] of Object.entries(localizations)) {
      assert.ok(stringUnit.state === "translated" && stringUnit.value.trim(), `${key} in ${language}`);
    }
    assert.equal(localizations.en.stringUnit.value, english, key);
  }
});

test("Bonjour can resolve the Direct service advertised by paired computers", () => {
  assert.match(read("App/Info.plist"), /<key>NSBonjourServices<\/key>\s*<array>\s*<string>_octoboard\._tcp<\/string>\s*<\/array>/);
});
