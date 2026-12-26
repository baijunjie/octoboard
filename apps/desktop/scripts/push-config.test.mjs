import assert from "node:assert/strict";
import { test } from "node:test";
import { pushConfig } from "./push-config.mjs";

const origin = "https://relay.example";
const settings = {
  OCTOBOARD_PUSH_ORIGIN: origin,
  IOS_PRODUCTION_PUSH_ORIGIN: origin,
  OCTOBOARD_PUSH_TOPIC: "dev.octoboard.ios",
  OCTOBOARD_APS_ENVIRONMENT: "production",
  OCTOBOARD_PUSH_ENABLED: "YES",
};

test("desktop push is off unless all public TestFlight settings agree", () => {
  assert.equal(pushConfig({}), "");
  assert.equal(pushConfig(Object.fromEntries(Object.keys(settings).map((key) => [key, ""]))), "");
  assert.deepEqual(JSON.parse(pushConfig(settings)), { origin, topic: "dev.octoboard.ios", environment: "production" });
  for (const key of Object.keys(settings)) {
    assert.throws(() => pushConfig({ ...settings, [key]: "" }), /Incomplete/);
    assert.throws(() => pushConfig({ ...settings, [key]: "other" }), /mismatch/);
  }
  for (const value of ["http://relay.example", origin + "/", "https://sandbox.example", "https://user@relay.example"]) {
    assert.throws(() => pushConfig({ ...settings, OCTOBOARD_PUSH_ORIGIN: value, IOS_PRODUCTION_PUSH_ORIGIN: value }), /canonical/);
  }
});
