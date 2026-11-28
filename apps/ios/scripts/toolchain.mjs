// The tools the iOS scripts need, checked before they start, so a machine without them fails with what to install
// instead of a missing-command error halfway through: Xcode (`xcodebuild`, `xcrun`, and swift-format, which ships
// with it), XcodeGen, and for running tests an iOS simulator runtime. Every missing piece is named at once.
import { runResult } from "../../../scripts/lib/git.mjs";

const probe = (command, args) => runResult(command, args).status === 0;
const quietProbe = (command, args) => {
  try {
    return probe(command, args);
  } catch {
    return false;
  }
};

const XCODE = "Xcode is not installed or not selected: install Xcode from the App Store, then run `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer`.";

/** What each tool needs, as the probe that finds it and the problem to report when it does not. */
export const TOOLS = {
  xcodebuild: { found: (check) => check("xcrun", ["--find", "xcodebuild"]), problem: XCODE },
  "swift-format": { found: (check) => check("xcrun", ["--find", "swift-format"]), problem: "swift-format was not found: it ships with Xcode 16 and later; install or select a newer Xcode." },
  xcodegen: { found: (check) => check("xcodegen", ["--version"]), problem: "XcodeGen is not installed: run `brew install xcodegen`." },
  "hb-view": { found: (check) => check("hb-view", ["--version"]), problem: "HarfBuzz is not installed: run `brew install harfbuzz`." },
};

/** Every problem that keeps `tools` from running here; empty when they can. */
export function toolchainProblems(tools, { platform = process.platform, check = quietProbe } = {}) {
  if (platform !== "darwin") return ["The iOS app is built with Xcode, which runs only on macOS."];
  return [...new Set(tools.map((name) => TOOLS[name]).filter((tool) => !tool.found(check)).map((tool) => tool.problem))];
}

/** Throws, naming every missing piece, unless `tools` can run here. */
export function requireTools(tools, options) {
  const problems = toolchainProblems(tools, options);
  if (problems.length > 0) throw new Error(`The iOS toolchain is incomplete:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
}

/** Runs `command` with the output shown, throwing when it fails. */
export function run(command, args, options = {}) {
  const result = runResult(command, args, { stdio: "inherit", ...options });
  if (result.status !== 0) throw new Error(`${command} ${args[0] ?? ""} failed with exit status ${result.status ?? result.signal}`);
}
