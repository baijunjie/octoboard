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

// The system draws a prominent button's label white whatever its fill, which light fills make unreadable.
test("primary buttons come from the shared style", () => {
  // In code: a comment may name the system's style.
  assert.deepEqual(filesWith(/^(?:(?!\/\/).)*(?:\.(?:bordered|glass)Prominent|(?:Bordered|Glass)ProminentButtonStyle)\b/m), [
    features + "PrimaryButtonStyle.swift",
  ]);
});
