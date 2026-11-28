import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { lintArgs, SWIFT_SOURCES, swiftFiles } from "./swift-format.mjs";
import { toolchainProblems } from "./toolchain.mjs";
import { authenticationArgs, pickSimulator, xcodebuildArgs } from "./xcode.mjs";

const iosDir = fileURLToPath(new URL("..", import.meta.url));

test("a machine without the tools gets every missing piece named, and anything but macOS is refused", () => {
  const problems = toolchainProblems(["xcodebuild", "xcodegen", "swift-format"], { platform: "darwin", check: () => false });
  assert.equal(problems.length, 3);
  assert.match(problems.join("\n"), /install Xcode/);
  assert.match(problems.join("\n"), /brew install xcodegen/);
  assert.deepEqual(toolchainProblems(["xcodegen"], { platform: "darwin", check: () => true }), []);
  assert.match(toolchainProblems(["xcodegen"], { platform: "linux", check: () => true })[0], /only on macOS/);
});

test("the newest iOS runtime's first available iPhone is the test destination", () => {
  const listing = JSON.stringify({ devices: {
    "com.apple.CoreSimulator.SimRuntime.iOS-18-6": [{ name: "iPhone 16", udid: "old", isAvailable: true }],
    "com.apple.CoreSimulator.SimRuntime.iOS-26-5": [{ name: "iPad Air", udid: "ipad", isAvailable: true }, { name: "iPhone 17", udid: "new", isAvailable: true }],
    "com.apple.CoreSimulator.SimRuntime.watchOS-26-0": [{ name: "iPhone-like", udid: "watch", isAvailable: true }],
  } });
  assert.equal(pickSimulator(listing), "new");
  assert.equal(pickSimulator(listing, "iPad Air"), "ipad");
  assert.equal(pickSimulator(listing, "old"), "old");
  assert.equal(pickSimulator(listing, "missing"), null);
  assert.equal(pickSimulator(JSON.stringify({ devices: {} })), null);
});

test("a simulator named by OCTOBOARD_IOS_SIMULATOR is the test destination, by name or UDID", () => {
  const listing = JSON.stringify({ devices: {
    "com.apple.CoreSimulator.SimRuntime.iOS-26-5": [{ name: "iPhone 17", udid: "new", isAvailable: true }, { name: "ios-m08b", udid: "mine", isAvailable: true }],
  } });
  assert.equal(pickSimulator(listing, "ios-m08b"), "mine");
  assert.equal(pickSimulator(listing, "mine"), "mine");
  assert.equal(pickSimulator(listing, "missing"), null);
});

test("a device build signs through the API key only when all three of its variables are set", () => {
  const env = { ASC_KEY_ID: "id", ASC_ISSUER_ID: "issuer", ASC_KEY_PATH: "/key.p8" };
  assert.deepEqual(authenticationArgs(env), ["-authenticationKeyPath", "/key.p8", "-authenticationKeyID", "id", "-authenticationKeyIssuerID", "issuer"]);
  assert.deepEqual(authenticationArgs({ ASC_KEY_ID: "id" }), []);
  const device = xcodebuildArgs("build", ["--device"], { env });
  assert.ok(device.includes("generic/platform=iOS") && device.includes("-allowProvisioningUpdates") && device.includes("-authenticationKeyID"));
  assert.ok(xcodebuildArgs("build", [], { env }).includes("generic/platform=iOS Simulator"));
  const tests = xcodebuildArgs("test", ["--", "-only-testing:OctoboardTests"], { simulator: "abc" });
  assert.deepEqual(tests.slice(-3), ["id=abc", "-only-testing:OctoboardTests", "test"]);
  assert.equal(tests[tests.indexOf("-scheme") + 1], "Octoboard");
  const ui = xcodebuildArgs("test:ui", ["--"], { simulator: "abc" });
  assert.equal(ui[ui.indexOf("-scheme") + 1], "OctoboardUITests");
  assert.deepEqual(ui.slice(-2), ["id=abc", "test"]);
  assert.throws(() => xcodebuildArgs("archive", []), /Unknown command/);
});

test("the Swift lint checks the hand-written sources strictly, not the generated ones", () => {
  const tree = {
    "/ios/App": [["A.swift", false], ["Brand.generated.swift", false]],
    "/ios/Packages": [["Kit", true], [".build", true]],
    "/ios/Packages/Kit": [["Wire.generated.swift", false], ["Support.swift", false], ["README.md", false]],
  };
  const list = (dir) => (tree[dir] ?? []).map(([name, directory]) => ({ name, isDirectory: () => directory }));
  const files = swiftFiles("/ios", ["App", "Packages"], list);
  assert.deepEqual(files, ["/ios/App/A.swift", "/ios/Packages/Kit/Support.swift"]);
  const args = lintArgs(files, "/ios");
  assert.deepEqual(args.slice(0, 3), ["swift-format", "lint", "--strict"]);
  assert.deepEqual(args.slice(-2), files);
});

test("every directory of the app that holds committed Swift sources is linted", () => {
  const tracked = execFileSync("git", ["ls-files", "--", "*.swift"], { cwd: iosDir, encoding: "utf8" })
    .split("\n")
    .filter((file) => file !== "" && !file.endsWith(".generated.swift"));
  const directories = new Set(tracked.map((file) => file.split("/")[0]));
  assert.ok(directories.size >= 4, `Swift sources were not found: ${[...directories].join(", ")}`);
  for (const directory of directories) {
    assert.ok(SWIFT_SOURCES.includes(directory), `${directory}/ holds Swift sources that the lint does not check`);
  }
});
