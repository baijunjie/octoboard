import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { vpsConfig } from "../scripts/config.mjs";

const readJSON = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
const fixture = readJSON("../fixture/wrangler.jsonc");
const deployment = readJSON("../fixture/deployment/vps.json");

for (const [caseName, edit, error] of [
  ["an unsupported binding", (config) => { config.kv_namespaces = []; }, /unsupported worker configuration/i],
  ["no limiter", (config) => { config.ratelimits = []; }, /missing rate limits/i],
  ["a zero quota", (config) => { config.ratelimits[0].simple.limit = 0; }, /invalid or shared rate limit/i],
  ["an unsupported period", (config) => { config.ratelimits[0].simple.period = 17; }, /invalid or shared rate limit/i],
  ["a shared limiter namespace", (config) => { config.ratelimits.push({ ...config.ratelimits[0], name: "SECOND" }); }, /invalid or shared rate limit/i],
  ["an ambiguous binding name", (config) => { config.vars.BURST = "test"; }, /invalid or duplicate binding/i],
  ["a non-SQLite object", (config) => { config.migrations[0] = { tag: "v1", new_classes: ["Probe"] }; }, /unsupported worker configuration/i],
  ["duplicate storage classes", (config) => { config.migrations[0].new_sqlite_classes.push("Probe"); }, /unsupported storage migration/i],
  ["new public endpoints", (config) => { config.workers_dev = true; }, /unexpected service metadata or exposure/i],
]) {
  test("packaging refuses " + caseName, () => {
    const config = structuredClone(fixture);
    edit(config);
    assert.throws(() => vpsConfig(config, deployment), error);
  });
}

test("an environment binding list must be an array of names", () => {
  assert.throws(() => vpsConfig(fixture, { environment: "PROBE_KEY" }), /unsupported worker configuration/i);
});

test("a deployment cannot override public settings with environment bindings of the same name", () => {
  assert.throws(() => vpsConfig(fixture, { environment: [...deployment.environment, "RELEASE"] }), /invalid or duplicate binding/i);
});

test("VPS packaging refuses compatibility flags without a portable mapping", () => {
  for (const compatibility_flags of [["nodejs_compat"], ["enable_request_signal"], "enable_request_signal"]) {
    assert.throws(() => vpsConfig({ ...fixture, compatibility_flags }, deployment), /unsupported/i);
  }
});
