import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { swiftFiles } from "./swift-format.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const features = "Packages/OctoboardKit/Sources/OctoboardFeatures/";

test("only the shared modifier makes a view a popover's content", () => {
  const owners = [];
  for (const file of swiftFiles(root, ["App", "Packages/OctoboardKit/Sources"])) {
    const code = readFileSync(file, "utf8").replace(/\/\/[^\n]*/g, "");
    if (/\.presentationCompactAdaptation\s*\(/.test(code)) owners.push(relative(root, file));
  }
  assert.deepEqual(owners, [features + "PopoverContent.swift"]);
});
