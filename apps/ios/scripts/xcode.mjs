#!/usr/bin/env node
// `pnpm --filter @octoboard/ios build`, `test` and `test:ui`: generates the project (`generate.mjs`), then builds the
// app or runs its tests or its UI tests with `xcodebuild`, into `build/DerivedData`. Each reaches this through
// `scripts/verify/heavy.mjs`, which waits for the machine-wide heavy-step slot first.
//
//   node scripts/xcode.mjs build [--device] [xcodebuild arguments]
//   node scripts/xcode.mjs test [xcodebuild arguments]
//   node scripts/xcode.mjs test:ui [xcodebuild arguments]
//
// `build` builds for the simulator; `--device` builds for a device instead, signed with the team of
// `project.local.yml`, letting Xcode create provisioning profiles, through the App Store Connect API key named by
// `ASC_KEY_ID`, `ASC_ISSUER_ID` and `ASC_KEY_PATH` when all three are set. `test` runs the scheme's tests (the app's and
// the local packages') on the newest available iPhone simulator, or on the one `OCTOBOARD_IOS_SIMULATOR` names (by name
// or UDID), so a session can test on a simulator of its own while others use theirs. `test:ui` runs the UI tests (the
// `OctoboardUITests` scheme, XCUITest driving the app's demo mode) on the same simulator. Further arguments go to
// `xcodebuild` (`-only-testing:...`).
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runResult } from "../../../scripts/lib/git.mjs";
import { generate } from "./generate.mjs";
import { requireTools, run } from "./toolchain.mjs";

const iosDir = fileURLToPath(new URL("..", import.meta.url));
// SwiftTerm, the terminal engine, runs a build tool plugin of its own (it writes the engine's build information and
// terminfo table); xcodebuild would otherwise stop until someone trusts it in Xcode. Its version is pinned exactly.
const project = (scheme = "Octoboard") => ["-project", path.join(iosDir, "Octoboard.xcodeproj"), "-scheme", scheme, "-derivedDataPath", path.join(iosDir, "build/DerivedData"), "-skipPackagePluginValidation"];

/** The `-authenticationKey…` arguments for the App Store Connect API key in `env`, or none unless all three are set. */
export function authenticationArgs(env = process.env) {
  const { ASC_KEY_ID: id, ASC_ISSUER_ID: issuer, ASC_KEY_PATH: key } = env;
  if (!id || !issuer || !key) return [];
  return ["-authenticationKeyPath", key, "-authenticationKeyID", id, "-authenticationKeyIssuerID", issuer];
}

/** The newest available iPhone simulator in `simctl list -j devices available` output, or null; with `wanted`, the
 * available device of that name or UDID, or null when there is none. */
export function pickSimulator(listing, wanted) {
  if (wanted) {
    const all = Object.values(JSON.parse(listing).devices).flat();
    const device = all.find((candidate) => candidate.isAvailable !== false && (candidate.udid === wanted || candidate.name === wanted));
    return device ? device.udid : null;
  }
  const runtimes = Object.entries(JSON.parse(listing).devices)
    .filter(([runtime]) => runtime.includes(".SimRuntime.iOS-"))
    .sort(([a], [b]) => b.localeCompare(a, "en", { numeric: true }));
  for (const [, devices] of runtimes) {
    const device = devices.find((candidate) => candidate.isAvailable !== false && candidate.name.startsWith("iPhone"));
    if (device) return device.udid;
  }
  return null;
}

/** The `xcodebuild` arguments for `command` (`build`, `test` or `test:ui`) and the caller's further arguments. */
export function xcodebuildArgs(command, args, { simulator, env = process.env } = {}) {
  const device = args.includes("--device");
  // `pnpm --filter @octoboard/ios test -- <arguments>` passes the `--` on.
  const rest = args.filter((arg) => arg !== "--device" && arg !== "--");
  if (command === "build") {
    const destination = device ? ["-destination", "generic/platform=iOS", "-allowProvisioningUpdates", ...authenticationArgs(env)] : ["-destination", "generic/platform=iOS Simulator"];
    return [...project(), ...destination, ...rest, "build"];
  }
  if (command === "test") return [...project(), "-destination", `id=${simulator}`, ...rest, "test"];
  if (command === "test:ui") return [...project("OctoboardUITests"), "-destination", `id=${simulator}`, ...rest, "test"];
  throw new Error(`Unknown command: ${command} (expected build, test or test:ui)`);
}

async function main([command, ...args]) {
  requireTools(["xcodebuild", "xcodegen"]);
  await generate();
  let simulator;
  if (command === "test" || command === "test:ui") {
    const listing = runResult("xcrun", ["simctl", "list", "-j", "devices", "available"]);
    const wanted = process.env.OCTOBOARD_IOS_SIMULATOR;
    simulator = listing.status === 0 ? pickSimulator(listing.stdout, wanted) : null;
    if (!simulator && wanted) throw new Error(`No available simulator is named ${wanted} (OCTOBOARD_IOS_SIMULATOR): create it with \`xcrun simctl create\`.`);
    if (!simulator) throw new Error("No iPhone simulator is available: run `xcodebuild -downloadPlatform iOS` to install the iOS simulator runtime.");
  }
  run("xcodebuild", xcodebuildArgs(command, args, { simulator }), { cwd: iosDir });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
