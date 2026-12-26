import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { readConfig } from "../src/config.mjs";
import { createDeployment } from "./support.mjs";

afterEach(() => mock.reset());
afterEach(() => mock.timers.reset());

test("the shipped worker stays off with a complete configuration and touches nothing", async () => {
  const outbound = mock.method(globalThis, "fetch", async () => { throw new Error("contacted the network"); });
  const deployment = await createDeployment({ released: false });
  assert.equal(readConfig(deployment.env).mode, "on");
  for (const path of ["/v1/pair", "/v1/enroll", "/v1/refresh", "/v1/send", "/v1/revoke", "/v1/status", "/"]) {
    assert.deepEqual(await deployment.call(deployment.daemons[0], path, {}), { status: 503, error: "disabled" }, path);
  }
  assert.deepEqual(deployment.calls, { state: 0, limiter: 0 });
  assert.equal(outbound.mock.callCount(), 0);
});

test("without an explicit mode the service is off", async () => {
  const { env } = await createDeployment();
  for (const mode of [undefined, "", "true", "ON"]) assert.equal(readConfig({ ...env, PUSH_MODE: mode }).mode, "off", String(mode));
});

test("any missing or malformed setting keeps the service off and is named without its value", async () => {
  const logged = mock.method(console, "error", () => {});
  const deployment = await createDeployment();
  const malformed = {
    DAEMON_ADMISSION: "automatic", PUSH_ORIGIN: "http://push.example.test", DAEMON_KEYS: "not-a-key", TOKEN_KEY: "short-secret", APNS_ENVIRONMENT: "staging", APNS_TOPIC: "a topic",
    APNS_TEAM_ID: "team", APNS_KEY_ID: "key", APNS_KEY: "private-material", PUSH_STATE: {}, RATE_LIMITER: {},
  };
  const complete = { ...deployment.env };
  for (const [name, value] of Object.entries(malformed)) {
    for (const wrong of [undefined, value]) {
      deployment.env = { ...complete, [name]: wrong };
      assert.deepEqual(await deployment.call(deployment.daemons[0], "/v1/status", { binding: "x".repeat(22) }), { status: 503, error: "disabled" }, name);
      const line = logged.mock.calls.at(-1).arguments.join(" ");
      assert.match(line, new RegExp(`: ${name}$`));
      if (typeof wrong === "string") assert.ok(!line.includes(wrong), name);
    }
  }
  assert.deepEqual(deployment.calls, { state: 0, limiter: 0 });
});

test("a draining deployment confirms revocations without any of Apple's settings and does nothing else", async () => {
  const deployment = await createDeployment();
  const [daemon] = deployment.daemons;
  const [phone] = deployment.phones;
  const binding = await deployment.enrolled(daemon, phone);
  Object.assign(deployment.env, { PUSH_MODE: "drain", APNS_KEY: undefined, APNS_KEY_ID: undefined, TOKEN_KEY: undefined });
  deployment.restart();

  assert.deepEqual(await deployment.send(daemon, binding), { status: 503, error: "disabled" });
  assert.equal(await deployment.pair(daemon, phone), undefined);
  assert.equal((await deployment.call(phone, "/v1/status", { binding })).state, "active");
  assert.equal((await deployment.call(phone, "/v1/revoke", { binding })).state, "revoked");
  assert.equal(deployment.alerts.length, 0);
});
