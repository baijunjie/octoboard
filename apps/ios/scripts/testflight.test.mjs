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
  mkdirSync(path.join(root, "scripts"));
  copyFileSync(source("push-origin.mjs"), path.join(root, "scripts/push-origin.mjs"));
  copyFileSync(source("testflight.sh"), path.join(root, "scripts/testflight.sh"));
  const origin = "https://relay.example.org";
  const run = (args, env) => {
    const result = spawnSync("bash", ["scripts/testflight.sh", ...args], {
      cwd: root,
      env: { PATH: process.env.PATH, IOS_VERSION: "0.3.0", IOS_BUILD: "1", ...env },
      encoding: "utf8",
    });
    assert.equal(result.status, 2, result.stderr);
    return result.stderr;
  };
  assert.match(run(["upload"], {}), /--confirm-upload/);
  assert.match(run(["archive"], {}), /requires push/);
  assert.match(run(["archive"], { IOS_VERSION: "0.3.0-beta.1" }), /Invalid version/);
  const enabled = { OCTOBOARD_PUSH_ENABLED: "YES", OCTOBOARD_APS_ENVIRONMENT: "production" };
  assert.match(run(["archive"], enabled), /unapproved/);
  assert.match(run(["archive"], { ...enabled, OCTOBOARD_APS_ENVIRONMENT: "development" }), /production APNs/);
  assert.match(run(["export"], { ...enabled, OCTOBOARD_PUSH_ORIGIN: origin }), /unapproved/);
  for (const address of [
    origin, "http://relay.example.dev", "https://localhost", "https://sandbox.example.dev",
    "https://relay.example.dev/path", "https://relay.example.dev:0",
    `https://${"a".repeat(64)}.example.dev`, `https://${"x.".repeat(125)}example.dev`,
  ]) {
    assert.match(run(["archive"], { ...enabled, OCTOBOARD_PUSH_ORIGIN: address, IOS_PRODUCTION_PUSH_ORIGIN: address }), /canonical production/);
  }
  const dir = path.join(root, "build/testflight/0.3.0-1");
  mkdirSync(path.join(dir, "export"), { recursive: true });
  writeFileSync(path.join(dir, "export.sha256"), "old digest");
  writeFileSync(path.join(dir, "export/Octoboard.ipa"), "changed");
  const approved = "https://relay.example.dev";
  assert.match(run(["upload", "--confirm-upload"], { ...enabled, OCTOBOARD_PUSH_ORIGIN: approved, IOS_PRODUCTION_PUSH_ORIGIN: approved }), /Export missing or changed/);
});

test("the distribution notices identify each Swift package pin", () => {
  const notices = readFileSync(source("../App/Acknowledgements.txt"), "utf8");
  const { pins } = JSON.parse(readFileSync(source("../Packages/OctoboardKit/Package.resolved"), "utf8"));
  for (const { location, state } of pins) {
    assert.ok(notices.split("\n").includes(`${location} ${state.version ?? state.revision}`), location);
  }
});
