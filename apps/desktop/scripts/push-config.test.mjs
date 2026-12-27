import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

function desktop(env) {
  return spawnSync(process.execPath, ["--input-type=module", "-e", 'import { pushConfig } from "./push-config.mjs"; process.stdout.write(pushConfig())'], {
    cwd: new URL(".", import.meta.url),
    env,
    encoding: "utf8",
  });
}

const release = { OCTOBOARD_RELEASE_PUSH: "1" };
const service = { origin: "https://push.octoboard.dev", topic: "dev.octoboard.ios", environment: "production" };

const manual = {
  OCTOBOARD_PUSH_ENABLED: "YES",
  OCTOBOARD_PUSH_ORIGIN: "https://relay.example.dev",
  OCTOBOARD_APS_ENVIRONMENT: "production",
};

test("desktop defaults to push off and accepts explicit local settings", () => {
  for (const env of [{}, { OCTOBOARD_RELEASE_PUSH: "" }]) {
    const local = desktop(env);
    assert.equal(local.status, 0, local.stderr);
    assert.equal(local.stdout, "");
  }
  const result = desktop(manual);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { ...service, origin: manual.OCTOBOARD_PUSH_ORIGIN });
});

test("desktop releases use only the checked-in service and reject conflicting environment values", () => {
  for (const env of [release, { ...release, OCTOBOARD_PUSH_ORIGIN: service.origin, OCTOBOARD_PUSH_ENABLED: "" }]) {
    const result = desktop(env);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), service);
  }
  for (const [key, value, expected] of [
    ["OCTOBOARD_PUSH_ENABLED", "NO", "YES"],
    ["OCTOBOARD_PUSH_ORIGIN", manual.OCTOBOARD_PUSH_ORIGIN, service.origin],
    ["OCTOBOARD_APS_ENVIRONMENT", "development", service.environment],
    ["OCTOBOARD_PUSH_TOPIC", "other", service.topic],
  ]) {
    const result = desktop({ ...release, [key]: value });
    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.includes(key) && result.stderr.includes(value) && result.stderr.includes(expected), result.stderr);
  }
});

test("desktop refuses incomplete, inconsistent and nonproduction settings", () => {
  for (const [env, message] of [
    [{ OCTOBOARD_PUSH_ENABLED: "YES" }, /requires push/],
    [{ OCTOBOARD_RELEASE_PUSH: "0" }, /OCTOBOARD_RELEASE_PUSH/],
    [{ ...manual, OCTOBOARD_PUSH_TOPIC: "other" }, /bundle ID/],
    [{ ...manual, OCTOBOARD_APS_ENVIRONMENT: "development" }, /production APNs/],
    [{ ...manual, OCTOBOARD_PUSH_ORIGIN: "https://user@relay.example" }, /canonical/],
    [{ ...manual, OCTOBOARD_PUSH_ORIGIN: "https://relay.example/" }, /canonical/],
  ]) {
    const result = desktop(env);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
  }
});
