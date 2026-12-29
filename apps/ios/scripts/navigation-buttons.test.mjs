import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { swiftFiles } from "./swift-format.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const features = "Packages/OctoboardKit/Sources/OctoboardFeatures/";

function filesWith(pattern) {
  return swiftFiles(root, ["App", "Packages/OctoboardKit/Sources"])
    .filter((file) => pattern.test(readFileSync(file, "utf8")))
    .map((file) => relative(root, file))
    .sort();
}

test("close and back buttons come from the shared controls", () => {
  assert.deepEqual(filesWith(/"common\.close"/), [
    features + "NavigationButtons.swift",
    // Its label spans the bar's height as the hit area, around the shared glyph.
    features + "Terminal/TerminalShortcutBar.swift",
  ]);
  assert.deepEqual(filesWith(/"titleBar\.back"/), [features + "NavigationButtons.swift"]);
  assert.deepEqual(filesWith(/"xmark|"chevron\.(?:backward|left)/), [features + "NavigationButtons.swift"]);
});

test("Cancel in a navigation bar is a close button", () => {
  assert.deepEqual(filesWith(/placement: \.cancellationAction\) \{\s*Button\([^{]*"common\.cancel"/), []);
});

test("only a system before iOS 26 gives its Back an item, for the system's blue", () => {
  assert.deepEqual(filesWith(/backBarButtonItem|UINavigationBar\.appearance/), [features + "NavigationButtons.swift"]);
  assert.deepEqual(filesWith(/SystemBackTint\(\)/), [features + "DeviceScreen.swift"]);
  const source = readFileSync(root + features + "DeviceScreen.swift", "utf8");
  const [current, earlier] = source.split("func transparentNavigationBar()")[1].split("#else")[0].split("} else {");
  assert.match(current, /#available\(iOS 26, \*\)/);
  assert.doesNotMatch(current, /SystemBackTint/);
  assert.match(earlier, /SystemBackTint\(\)/);
});

test("the close button of a toast takes its target in the label", () => {
  assert.match(readFileSync(root + features + "ToastHost.swift", "utf8"), /CloseButton\(inContent: true, action: close\)/);
});

test("no close button takes the prominent confirmation placement", () => {
  assert.deepEqual(filesWith(/placement: \.confirmationAction\) \{\s*CloseButton\b/), []);
});

test("single-view sheets put Close at the leading cancellation placement", () => {
  for (const file of [
    "Activity/ProcessesOverviewScreen.swift",
    "CommandFailureSheet.swift",
    "Questions/QuestionContent.swift",
    "Report/ReportBlocks.swift",
    "Settings/SettingRows.swift",
  ]) {
    const source = readFileSync(root + features + file, "utf8");
    assert.match(source, /placement: \.cancellationAction\) \{\s*CloseButton\b/, file);
    assert.doesNotMatch(source, /placement: \.topBarTrailingCompat\) \{\s*CloseButton\b/, file);
  }
  const diagnostics = readFileSync(root + features + "CommandFailureSheet.swift", "utf8");
  assert.match(diagnostics, /placement: \.topBarTrailingCompat\) \{\s*Button\(l\.shared\("common\.copy"\)/);
});
