import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const source = (file) => new URL(file, import.meta.url);

test("distribution refuses missing, nonproduction or inconsistent push configuration before invoking Xcode", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "testflight-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ios = path.join(root, "apps/ios");
  const copy = (file) => copyFileSync(source(`../../../${file}`), path.join(root, file));
  for (const dir of ["apps/ios/scripts", "scripts/lib"]) mkdirSync(path.join(root, dir), { recursive: true });
  for (const file of ["apps/ios/scripts/testflight.sh", "apps/ios/scripts/push-config.mjs", "apps/ios/project.yml", "scripts/lib/env.mjs", "scripts/lib/git.mjs"]) copy(file);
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
