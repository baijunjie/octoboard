import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildDocument, collectCargoCrates, withoutText } from "../../ui/scripts/generate-licenses.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const build = path.join(root, "target", "direct-ios");
const name = "liboctoboard_direct.a";
const bundle = "OctoboardDirect.xcframework";
const project = readFileSync(path.join(root, "apps/ios/project.yml"), "utf8");
const deployment = /^ {2}deploymentTarget:\s*\n {4}iOS: ["']?(\d+\.\d+)["']?\s*$/m.exec(project)?.[1];
if (!deployment) throw new Error("Missing iOS deployment target in apps/ios/project.yml");
const env = { ...process.env, IPHONEOS_DEPLOYMENT_TARGET: deployment, ZERO_AR_DATE: "1" };
const run = (program, args) => execFileSync(program, args, { cwd: root, env, stdio: "inherit" });
const targets = [];

function slice(target, sdk, stage) {
  const args = ["--locked", "-p", "octoboard-direct", "--target", target];
  run("cargo", ["rustc", ...args, "-j", "4", "--lib", "--profile", "direct-ios", "--crate-type", "staticlib", "--target-dir", path.join(root, "target")]);
  const archive = path.join(root, "target", target, "direct-ios", name);
  const output = path.join(stage, target, name);
  mkdirSync(path.dirname(output));
  run("xcrun", ["--sdk", sdk, "strip", "-S", "-x", "-o", output, archive]);
  // Apple's nm tries to decode newer LLVM bitcode in the Rust standard
  // library. Inspect just the bridge's native object in the stripped slice.
  const members = execFileSync("xcrun", ["ar", "-t", output], { encoding: "utf8" }).split("\n");
  const member = members.find((file) => /^octoboard_direct-.*\.octoboard_direct\..*rcgu\.o$/.test(file));
  if (!member) throw new Error("Missing Direct object in " + target);
  const object = path.join(stage, target, "bridge.o");
  writeFileSync(object, execFileSync("xcrun", ["ar", "-p", output, member], { maxBuffer: 32 * 1024 * 1024 }));
  const symbols = execFileSync("xcrun", ["nm", "-gU", "-j", object], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  const header = readFileSync(path.join(root, "packages/direct/include/octoboard_direct.h"), "utf8");
  const expected = [...header.matchAll(/\b(od_v1_\w+)\(/g)].map((match) => "_" + match[1]).sort();
  const actual = symbols.split("\n").filter((symbol) => symbol.startsWith("_od_v1_")).sort();
  if (expected.length !== 13 || expected.join() !== actual.join()) throw new Error(`Direct ABI mismatch in ${target}`);
  console.log(`${target}: ${statSync(output).size} bytes`);
  targets.push(target);
  return output;
}

mkdirSync(build, { recursive: true });
const stage = mkdtempSync(path.join(build, "xcframework-"));
try {
  const device = slice("aarch64-apple-ios", "iphoneos", stage);
  const arm = slice("aarch64-apple-ios-sim", "iphonesimulator", stage);
  const intel = slice("x86_64-apple-ios", "iphonesimulator", stage);
  const simulator = path.join(stage, name);
  run("xcrun", ["lipo", "-create", arm, intel, "-output", simulator]);
  const output = path.join(stage, bundle);
  const libraries = [
    { LibraryIdentifier: "ios-arm64", SupportedArchitectures: ["arm64"] },
    { LibraryIdentifier: "ios-arm64_x86_64-simulator", SupportedArchitectures: ["arm64", "x86_64"], SupportedPlatformVariant: "simulator" },
  ];
  for (const library of libraries) {
    const archive = library.SupportedPlatformVariant ? simulator : device;
    run("xcrun", ["lipo", archive, "-verify_arch", ...library.SupportedArchitectures]);
    const directory = path.join(output, library.LibraryIdentifier);
    const headers = path.join(directory, "Headers");
    mkdirSync(headers, { recursive: true });
    for (const file of ["octoboard_direct.h", "module.modulemap"]) {
      copyFileSync(path.join(root, "packages/direct/include", file), path.join(headers, file));
    }
    renameSync(archive, path.join(directory, name));
  }
  const metadata = {
    CFBundlePackageType: "XFWK",
    XCFrameworkFormatVersion: "1.0",
    AvailableLibraries: libraries.map((library) => ({ ...library, LibraryPath: name, HeadersPath: "Headers", SupportedPlatform: "ios" })),
  };
  const plist = path.join(output, "Info.plist");
  writeFileSync(plist, JSON.stringify(metadata));
  run("plutil", ["-convert", "xml1", plist]);
  const licenses = buildDocument(collectCargoCrates(root, { targets, member: "octoboard-direct" }));
  const missing = withoutText(licenses);
  if (missing.length) console.warn("Missing license files", missing.map((entry) => entry.name));
  const rows = licenses.packages.map((entry) => `${entry.name} v${entry.version}\t${entry.license}`);
  writeFileSync(path.join(build, "licenses.json"), JSON.stringify(licenses));
  writeFileSync(path.join(build, "licenses.tsv"), ["Package\tLicense", ...rows, ""].join("\n"));
  const destination = path.join(build, bundle);
  rmSync(destination, { recursive: true, force: true });
  renameSync(output, destination);
  console.log(destination);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
