#!/usr/bin/env node
// `pnpm --filter @octoboard/ios lint:swift`: checks the committed Swift sources against swift-format (`.swift-format`),
// both its layout and its lint rules, with warnings counted as failures, without rewriting anything. Formatting
// itself happens on staged files in the pre-commit hook (`scripts/hooks/format-staged.mjs`).
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { requireTools, run } from "./toolchain.mjs";

const iosDir = fileURLToPath(new URL("..", import.meta.url));
/** The directories holding committed Swift sources; `Generated/` is left out. */
export const SWIFT_SOURCES = ["App", "AppTests", "UITests", "Packages"];

/** The Swift files written by hand under `dirs`: generated files (`*.generated.swift`, kept as their generator writes
 * them) and SwiftPM's build directories are left out. */
export function swiftFiles(root, dirs = SWIFT_SOURCES, list = (dir) => readdirSync(dir, { withFileTypes: true })) {
  const files = [];
  const walk = (dir) => {
    for (const entry of list(dir)) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".swift") && !entry.name.endsWith(".generated.swift")) files.push(full);
    }
  };
  for (const dir of dirs) walk(path.join(root, dir));
  return files.sort();
}

export function lintArgs(files, root = iosDir) {
  return ["swift-format", "lint", "--strict", "--parallel", "--configuration", path.join(root, ".swift-format"), ...files];
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    if (process.argv[2] !== "lint") throw new Error("Usage: node scripts/swift-format.mjs lint");
    requireTools(["swift-format"]);
    run("xcrun", lintArgs(swiftFiles(iosDir)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
