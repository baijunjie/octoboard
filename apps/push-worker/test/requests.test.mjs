import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, mock, test } from "node:test";
import { DAEMON_REQUESTS, DEPLOYMENT_REQUESTS, INSTALLATION_REQUESTS, MAX_BODY_BYTES, REVOCATIONS } from "../src/limits.mjs";
import { authenticate, signedBytes } from "../src/request.mjs";
import { utf8 } from "../src/encoding.mjs";
import { createDeployment, createSigner, ORIGIN, seconds, signedRequest, TOKEN, TOPIC } from "./support.mjs";

// The signing vectors every end is held to: the daemon, the iOS app and this service.
const VECTORS = JSON.parse(readFileSync(new URL("../../../contracts/push/v1-vectors.json", import.meta.url), "utf8"));

let deployment;
let daemon;
let phone;
let binding;
beforeEach(async () => {
  deployment = await createDeployment();
  [daemon] = deployment.daemons;
  [phone] = deployment.phones;
  binding = await deployment.enrolled(daemon, phone);
});
afterEach(() => mock.timers.reset());

test("the shared vectors' signed bytes and signatures are this service's too", async () => {
  assert.ok(VECTORS.requests.length > 0);
  for (const { name, signed_by: signer, path, timestamp, nonce, body, signed, signature } of VECTORS.requests) {
    assert.deepEqual(await signedBytes({ origin: VECTORS.origin, path, timestamp: String(timestamp), nonce, body: utf8(body) }), utf8(signed), name);
    const key = VECTORS.keys[signer].public_key;
    const headers = { "octoboard-key": key, "octoboard-timestamp": String(timestamp), "octoboard-nonce": nonce, "octoboard-signature": signature };
    const checked = await authenticate(new Request(`${VECTORS.origin}${path}`, { method: "POST", headers, body }), { origin: VECTORS.origin, path, now: timestamp });
    assert.deepEqual(checked.signer, { key, nonce, timestamp }, name);
  }
});

test("the shared vectors' requests are understood whole: only their binding is unknown here", async () => {
  assert.equal(VECTORS.origin, ORIGIN);
  deployment.env.DAEMON_KEYS = VECTORS.keys.daemon.public_key;
  deployment.restart();
  for (const { name, signed_by: signer, path, timestamp, nonce, body, signature } of VECTORS.requests) {
    mock.timers.setTime(timestamp * 1000);
    const headers = { "octoboard-key": VECTORS.keys[signer].public_key, "octoboard-timestamp": String(timestamp), "octoboard-nonce": nonce, "octoboard-signature": signature };
    const { status, error } = await deployment.request(path, { method: "POST", headers, body });
    assert.deepEqual({ status, error }, path === "/v1/pair" ? { status: 200, error: undefined } : { status: 404, error: "unknown_binding" }, name);
  }
});

test("a request that is not exactly what its signer signed is refused, sends nothing and changes nothing", async () => {
  const occurrence = crypto.randomUUID();
  const fields = { binding, occurrence, kind: "waiting", expires_at: seconds() + 60 };
  const good = await signedRequest(daemon, "/v1/send", fields);
  const altered = (headers) => ({ ...good, headers: { ...good.headers, ...headers } });
  const stranger = await createSigner();
  const before = deployment.storage.dump();
  const cases = {
    "altered body": { ...good, body: good.body.replace("waiting", "run_failed") },
    "another key's signature": altered({ "octoboard-key": deployment.daemons[1].key }),
    "altered timestamp": altered({ "octoboard-timestamp": String(seconds() + 1) }),
    "altered nonce": altered({ "octoboard-nonce": "A".repeat(22) }),
    "no signature": altered({ "octoboard-signature": "" }),
    "a key that is no key": altered({ "octoboard-key": "_".repeat(43) }),
    "another origin": await signedRequest(daemon, "/v1/send", fields, { origin: "https://other.example.test" }),
  };
  for (const [name, init] of Object.entries(cases)) assert.deepEqual(await deployment.request("/v1/send", init), { status: 401, error: "unauthorized" }, name);
  assert.deepEqual(await deployment.request("/v1/status", good), { status: 401, error: "unauthorized" }, "another path");
  for (const timestamp of [seconds() - 301, seconds() + 301]) {
    assert.deepEqual(await deployment.send(daemon, binding, {}, { timestamp }), { status: 401, error: "stale_timestamp" });
  }
  // Rightly signed, by someone the binding does not belong to or for the wrong operation.
  for (const signer of [stranger, phone, deployment.daemons[1]]) assert.deepEqual(await deployment.send(signer, binding), { status: 404, error: "unknown_binding" });
  assert.deepEqual(await deployment.call(daemon, "/v1/refresh", { binding, generation: 1, device_token: TOKEN }), { status: 404, error: "unknown_binding" });
  assert.deepEqual(await deployment.call(stranger, "/v1/revoke", { binding }), { status: 404, error: "unknown_binding" });
  assert.deepEqual(await deployment.call(stranger, "/v1/pair", { installation: phone.key, topic: TOPIC, environment: "sandbox" }), { status: 403, error: "daemon_not_authorized" });

  assert.equal(deployment.alerts.length, 0);
  assert.equal(deployment.storage.dump(), before);
});

test("a body with anything unexpected in it is refused", async () => {
  const fields = { binding, occurrence: crypto.randomUUID(), kind: "waiting", expires_at: seconds() + 60 };
  const cases = {
    "a field nobody defined": { ...fields, title: "text" },
    "a missing field": { binding, kind: "waiting", expires_at: fields.expires_at },
    "an unknown kind": { ...fields, kind: "toString" },
    "a token in place of a binding": { ...fields, binding: "a1".repeat(40) },
    "an expiry that is no number": { ...fields, expires_at: "soon" },
    "a list": [fields],
    "null": null,
  };
  for (const [name, body] of Object.entries(cases)) assert.deepEqual(await deployment.call(daemon, "/v1/send", body), { status: 400, error: "malformed" }, name);
  assert.deepEqual(await deployment.call(daemon, "/v1/send", null, { body: "{" }), { status: 400, error: "malformed" });
  assert.deepEqual(await deployment.send(daemon, binding, { expires_at: seconds() + 2 * 3600 }), { status: 400, error: "malformed" });
  assert.deepEqual(await deployment.call(daemon, "/v1/send", null, { body: "x".repeat(MAX_BODY_BYTES + 1) }), { status: 413, error: "too_large" });
  assert.equal((await deployment.request("/v1/send", {})).error, "method_not_allowed");
  assert.equal(deployment.alerts.length, 0);
});

test("a request is taken once, also by an object that restarted in between", async () => {
  const init = await signedRequest(daemon, "/v1/send", { binding, occurrence: crypto.randomUUID(), kind: "waiting", expires_at: seconds() + 60 });
  assert.equal((await deployment.request("/v1/send", init)).result, "accepted");
  deployment.restart();
  assert.deepEqual(await deployment.request("/v1/send", init), { status: 409, error: "replayed" });
  assert.equal(deployment.alerts.length, 1);
});

test("a signer past its budget is refused without another row, and another signer is not", async () => {
  for (const [signer, limit] of [[phone, INSTALLATION_REQUESTS], [daemon, DAEMON_REQUESTS]]) {
    deployment.storage.db.prepare("UPDATE counters SET count = ? WHERE scope = ?").run(limit.max, `key ${signer.key}`);
    const before = deployment.storage.dump();
    const refused = await deployment.call(signer, "/v1/status", { binding });
    assert.equal(refused.error, "rate_limited");
    assert.ok(refused.retry_after > 0 && refused.retry_after <= limit.window);
    assert.equal(deployment.storage.dump(), before);
  }
  assert.ok(await deployment.pair(deployment.daemons[1], phone));
  deployment.advance(DAEMON_REQUESTS.window);
  assert.equal((await deployment.call(daemon, "/v1/status", { binding })).state, "active");
});

test("revoking has a bounded share of its own that no other traffic uses up, at every limit", async () => {
  const second = await deployment.enrolled(daemon, deployment.phones[1]);
  const setCount = (scope, count) => deployment.storage.db.prepare("INSERT OR REPLACE INTO counters (scope, window_start, count) VALUES (?, ?, ?)").run(scope, seconds(), count);
  setCount(`key ${daemon.key}`, DAEMON_REQUESTS.max);
  setCount(`key ${phone.key}`, INSTALLATION_REQUESTS.max);
  setCount("requests", DEPLOYMENT_REQUESTS.max);
  // The coarse limiter has refused this address for everything else.
  const asked = [];
  deployment.env.RATE_LIMITER = { limit: async ({ key }) => { asked.push(key); return { success: key.startsWith("revoke ") }; } };
  assert.equal((await deployment.send(daemon, binding)).error, "rate_limited");
  assert.equal((await deployment.call(daemon, "/v1/revoke", { binding })).state, "revoked");
  assert.equal((await deployment.call(phone, "/v1/revoke", { binding })).state, "revoked");
  assert.equal(new Set(asked).size, 2);

  // Past the coarse limiter, the exact budgets refuse the send as well.
  deployment.env.RATE_LIMITER = { limit: async () => ({ success: true }) };
  assert.equal((await deployment.send(daemon, second)).error, "rate_limited");
  setCount(`revoke ${daemon.key}`, REVOCATIONS.max);
  const before = deployment.storage.dump();
  assert.equal((await deployment.call(daemon, "/v1/revoke", { binding: second })).error, "rate_limited");
  assert.equal(deployment.storage.dump(), before);
  deployment.advance(REVOCATIONS.window);
  assert.equal((await deployment.call(daemon, "/v1/revoke", { binding: second })).state, "revoked");
  assert.equal(deployment.alerts.length, 0);
});

test("a signer past its own budget takes nothing from the deployment's", async () => {
  const used = () => deployment.storage.db.prepare("SELECT count FROM counters WHERE scope = 'requests'").get().count;
  deployment.storage.db.prepare("UPDATE counters SET count = ? WHERE scope = ?").run(DAEMON_REQUESTS.max, `key ${daemon.key}`);
  const before = used();
  assert.equal((await deployment.send(daemon, binding)).error, "rate_limited");
  assert.equal(used(), before);
});

test("the platform's limiter refuses before a signature is checked, and fails closed", async () => {
  const stateCalls = deployment.calls.state;
  deployment.env.RATE_LIMITER = { limit: async () => ({ success: false }) };
  assert.equal((await deployment.request("/v1/send", { method: "POST" })).error, "rate_limited");
  deployment.env.RATE_LIMITER = { limit: async () => { throw new Error("no limiter"); } };
  assert.deepEqual(await deployment.send(daemon, binding), { status: 503, error: "unavailable" });
  assert.equal(deployment.calls.state, stateCalls);
});
