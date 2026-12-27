import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const source = (file) => new URL(file, import.meta.url);

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), "testflight-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ios = path.join(root, "apps/ios");
  const copy = (file) => copyFileSync(source(`../../../${file}`), path.join(root, file));
  for (const dir of ["apps/ios/scripts", "scripts/lib", "config"]) mkdirSync(path.join(root, dir), { recursive: true });
  for (const file of ["config/app.json", "apps/ios/scripts/testflight.sh", "apps/ios/scripts/push-config.mjs", "apps/ios/project.yml", "scripts/lib/env.mjs", "scripts/lib/git.mjs"]) copy(file);
  return { root, ios, copy };
}

test("distribution refuses missing, nonproduction or inconsistent push configuration before invoking Xcode", (t) => {
  const { root, ios, copy } = fixture(t);
  const origin = "https://relay.example.org";
  const run = (args, env) => {
    const result = spawnSync("bash", ["scripts/testflight.sh", ...args], {
      cwd: ios,
      env: { PATH: process.env.PATH, IOS_VERSION: "0.3.0", IOS_BUILD: "1", ...env },
      encoding: "utf8",
    });
    assert.equal(result.status, 2, result.stderr);
    return result.stderr;
  };
  assert.match(run(["upload"], {}), /--confirm-upload/);
  assert.match(run(["archive"], {}), /ENOENT.*\.env\.production/);
  assert.match(run(["archive"], { IOS_VERSION: "0.3.0-beta.1" }), /Invalid version/);
  const stopBeforeBuild = { IOS_JOBS: "0" };
  assert.match(run(["check"], stopBeforeBuild), /Set IOS_JOBS/);
  assert.match(run(["check"], { ...stopBeforeBuild, OCTOBOARD_PUSH_ENABLED: "", OCTOBOARD_APS_ENVIRONMENT: "", OCTOBOARD_PUSH_ORIGIN: "" }), /Set IOS_JOBS/);
  copy(".env.production");
  const file = path.join(root, ".env.production");
  const settings = readFileSync(file, "utf8");
  assert.match(run(["archive"], stopBeforeBuild), /Set IOS_JOBS/);
  assert.match(run(["archive"], { OCTOBOARD_APS_ENVIRONMENT: "development" }), /OCTOBOARD_APS_ENVIRONMENT.*development.*production/);
  assert.match(run(["export"], { OCTOBOARD_PUSH_TOPIC: "other" }), /bundle ID/);
  assert.match(run(["archive"], {}), /Set ASC_KEY_ID/);
  assert.match(run(["export"], { ASC_KEY_ID: "id", ASC_ISSUER_ID: "issuer", ASC_KEY_PATH: "relative.p8" }), /Check ASC_KEY_PATH/);
  for (const address of [
    origin, "http://relay.example.dev", "https://localhost", "https://sandbox.example.dev",
    "https://relay.example.dev/path", "https://relay.example.dev:0",
    `https://${"a".repeat(64)}.example.dev`, `https://${"x.".repeat(125)}example.dev`,
  ]) {
    writeFileSync(file, settings.replace(/^OCTOBOARD_PUSH_ORIGIN=.*/m, `OCTOBOARD_PUSH_ORIGIN=${address}`));
    assert.match(run(["archive"], {}), /canonical production/);
  }
  copy(".env.production");
  const dir = path.join(ios, "build/testflight/0.3.0-1");
  mkdirSync(path.join(dir, "export"), { recursive: true });
  writeFileSync(path.join(dir, "export.sha256"), "old digest");
  writeFileSync(path.join(dir, "export/Octoboard.ipa"), "changed");
  assert.match(run(["upload", "--confirm-upload"], {}), /Export missing or changed/);
  writeFileSync(file, "OCTOBOARD_PUSH_ENABLED=YES\n");
  assert.match(run(["archive"], { ...stopBeforeBuild, OCTOBOARD_APS_ENVIRONMENT: "production", OCTOBOARD_PUSH_ORIGIN: "https://relay.example.dev" }), /requires push/);
  assert.match(run(["check"], stopBeforeBuild), /Set IOS_JOBS/);
});

test("the distribution notices identify each Swift package pin", () => {
  const notices = readFileSync(source("../App/Acknowledgements.txt"), "utf8");
  const { pins } = JSON.parse(readFileSync(source("../Packages/OctoboardKit/Package.resolved"), "utf8"));
  for (const { location, state } of pins) {
    assert.ok(notices.split("\n").includes(`${location} ${state.version ?? state.revision}`), location);
  }
});

function signingFixture(t) {
  const { ios, copy } = fixture(t);
  copy(".env.production");
  copy("apps/ios/scripts/TestFlightExport.plist");
  const key = path.join(ios, "API key.p8");
  writeFileSync(key, "");
  writeFileSync(path.join(ios, "scripts/generate.mjs"), "");
  const stub = (name, body) => writeFileSync(path.join(ios, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub("df", "echo 'disk size used 20000000'");
  stub("sysctl", "echo 1");
  stub("xcrun", 'test "$1" = lipo && test "$3" = -verify_arch && test "$4" = arm64');
  stub("xcodebuild", 'printf "%s\\n" "$@"; exit 42');
  const credentials = { ASC_KEY_PATH: key, ASC_KEY_ID: "id", ASC_ISSUER_ID: "issuer" };
  const invoke = (action, env = {}) => spawnSync("/bin/bash", ["scripts/testflight.sh", action, ...(action === "upload" ? ["--confirm-upload"] : [])], {
    cwd: ios,
    env: { PATH: `${ios}:${process.env.PATH}`, IOS_VERSION: "0.3.0", IOS_BUILD: "1", ...(action === "check" ? {} : credentials), ...env },
    encoding: "utf8",
  });
  const prepareApp = () => {
    const app = path.join(ios, "build/testflight/0.3.0-1/Octoboard.xcarchive/Products/Applications/Octoboard.app");
    mkdirSync(app, { recursive: true });
    for (const file of ["Acknowledgements.txt", "lucide-icons.txt", "DirectLicenses.txt"]) writeFileSync(path.join(app, file), "notice");
    writeFileSync(path.join(app, "PrivacyInfo.xcprivacy"), "manifest");
    stub("plutil", `if [ "$1" = -lint ]; then test -s "$2"; exit $?; fi
    if [ "$2" = "$BAD_FIELD" ]; then echo wrong; exit 0; fi
    case "$2" in
      CFBundleIdentifier) echo dev.octoboard.ios ;;
      CFBundleShortVersionString) echo 0.3.0 ;;
      CFBundleVersion) echo 1 ;;
      OctoboardPushEnabled) echo YES ;;
      OctoboardPushEnvironment) echo production ;;
      OctoboardPushOrigin) sed -n 's/^OCTOBOARD_PUSH_ORIGIN=//p' ../../.env.production ;;
    esac`);
    return app;
  };
  return { ios, key, invoke, prepareApp, stub };
}

test("only signed builds request provisioning and export stays local", (t) => {
  const { ios, key, invoke, prepareApp } = signingFixture(t);
  const run = (action) => {
    const result = invoke(action);
    assert.equal(result.status, 42, result.stderr);
    return result.stdout.trim().split("\n");
  };
  const unsigned = run("check");
  assert.ok(unsigned.includes("CODE_SIGNING_ALLOWED=NO"));
  assert.ok(!unsigned.some((arg) => arg.startsWith("-authentication") || arg === "-allowProvisioningUpdates"));
  const archive = run("archive");
  assert.ok(archive.includes("archive") && archive.includes("CODE_SIGNING_ALLOWED=YES"));
  prepareApp();
  const exported = run("export");
  assert.ok(exported.includes("-exportArchive"));
  const options = exported[exported.indexOf("-exportOptionsPlist") + 1];
  assert.match(readFileSync(path.join(ios, options), "utf8"), /<key>destination<\/key>\s*<string>export<\/string>/);
  for (const args of [archive, exported]) {
    assert.ok(args.includes("-quiet"));
    assert.ok(args.includes("-allowProvisioningUpdates"));
    for (const [flag, value] of [["-jobs", "4"], ["-authenticationKeyPath", key], ["-authenticationKeyID", "id"], ["-authenticationKeyIssuerID", "issuer"]]) {
      assert.equal(args[args.indexOf(flag) + 1], value);
    }
  }
});

test("invalid app metadata or missing notices stop both export and upload before contacting Apple", (t) => {
  const { ios, invoke, prepareApp, stub } = signingFixture(t);
  const app = prepareApp();
  const dir = path.join(ios, "build/testflight/0.3.0-1");
  for (const tool of ["xcodebuild", "xcrun", "altool"]) stub(tool, "touch contacted; exit 42");
  stub("shasum", "echo digest");
  stub("ditto", 'mkdir -p "$4/Payload"; ln -s "$APP" "$4/Payload/Octoboard.app"');
  const refuse = (message, field = "") => {
    for (const action of ["export", "upload"]) {
      if (action === "upload") writeFileSync(path.join(dir, "export.sha256"), "digest");
      const result = invoke(action, { BAD_FIELD: field, APP: app });
      assert.equal(existsSync(path.join(ios, "contacted")), false, message);
      assert.equal(result.status, 2, result.stderr);
      assert.equal(result.stderr.trim(), message);
    }
  };
  for (const field of ["CFBundleIdentifier", "CFBundleShortVersionString", "CFBundleVersion", "OctoboardPushEnabled", "OctoboardPushOrigin", "OctoboardPushEnvironment"]) {
    refuse(`${field} mismatch.`, field);
  }
  for (const file of ["Acknowledgements.txt", "lucide-icons.txt", "DirectLicenses.txt", "PrivacyInfo.xcprivacy"]) {
    rmSync(path.join(app, file));
    refuse(file === "PrivacyInfo.xcprivacy" ? "Missing or invalid PrivacyInfo.xcprivacy." : `Missing or empty ${file}.`);
    writeFileSync(path.join(app, file), "restored");
  }
  stub("xcrun", 'if [ "$1" = lipo ]; then exit 1; fi; touch contacted; exit 42');
  refuse("Missing arm64 executable.");
});
