import { Buffer } from "node:buffer";
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { KINDS } from "../src/fields.mjs";
import { fromBase64Url, utf8 } from "../src/encoding.mjs";
import { BINDING_SENDS, DEPLOYMENT_SENDS, HALT_COOLDOWN, PROVIDER_TOKEN_LIFETIME, RETRY_SERVER_ERROR, RETRY_THROTTLED } from "../src/limits.mjs";
import { apnsAnswer, createDeployment, OTHER_TOKEN, seconds, TOKEN, TOPIC } from "./support.mjs";

// TODO(stages E1 and E2 of docs/plans/20261222-ios-remote-notifications): the answers scripted here are written from
// Apple's documentation. Hold them to the recorded ones.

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

const providerToken = (alert) => alert.headers.authorization.replace("bearer ", "");

test("an alert says its kind and two opaque IDs, to the fixed host, under a token APNs can verify", async () => {
  for (const kind of KINDS) {
    const occurrence = crypto.randomUUID();
    const expiresAt = seconds() + 600;
    assert.deepEqual(await deployment.send(daemon, binding, { occurrence, kind, expires_at: expiresAt }), { status: 200, result: "accepted" });
    const { url, headers, payload, redirect } = deployment.alerts.at(-1);
    assert.equal(url, `https://api.sandbox.push.apple.com/3/device/${TOKEN}`);
    assert.equal(redirect, "manual");
    const { authorization, ...rest } = headers;
    assert.ok(authorization);
    assert.deepEqual(rest, { "apns-topic": TOPIC, "apns-push-type": "alert", "apns-priority": "10", "apns-expiration": String(expiresAt), "apns-collapse-id": occurrence });
    assert.deepEqual(payload, { aps: { alert: { "loc-key": `remote_notification.${kind}` }, sound: "default" }, octoboard: { v: 1, binding, occurrence, kind } });
  }
  const [head, claims, signature] = providerToken(deployment.alerts[0]).split(".");
  const decode = (part) => JSON.parse(Buffer.from(part, "base64url").toString());
  assert.deepEqual(decode(head), { alg: "ES256", kid: "FAKEKEY001" });
  assert.deepEqual(decode(claims), { iss: "FAKETEAM01", iat: seconds() });
  assert.ok(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, deployment.apple.publicKey, fromBase64Url(signature, 64), utf8(`${head}.${claims}`)));
});

test("the provider token is shared, outlives a restart and is replaced in time", async () => {
  await Promise.all([deployment.send(daemon, binding), deployment.send(daemon, binding)]);
  deployment.restart();
  deployment.advance(PROVIDER_TOKEN_LIFETIME - 1);
  await deployment.send(daemon, binding);
  assert.equal(new Set(deployment.alerts.map(providerToken)).size, 1);
  deployment.advance(1);
  await deployment.send(daemon, binding);
  assert.equal(new Set(deployment.alerts.map(providerToken)).size, 2);
});

test("an occurrence reaches APNs once however often it is asked for", async () => {
  const event = { occurrence: crypto.randomUUID() };
  // The second request arrives while the first still waits for APNs.
  let respond;
  const reached = new Promise((resolve) => {
    deployment.answers.push(() => {
      resolve();
      return new Promise((answer) => { respond = () => answer(apnsAnswer(200)); });
    });
  });
  const first = deployment.send(daemon, binding, event);
  await reached;
  assert.equal((await deployment.send(daemon, binding, event)).result, "unknown");
  respond();
  assert.equal((await first).result, "accepted");
  deployment.restart();
  assert.equal((await deployment.send(daemon, binding, event)).result, "accepted");
  assert.equal(deployment.alerts.length, 1);
});

test("an answer that may hide a delivery is never followed by another submission", async () => {
  const cases = {
    "no answer": () => { throw new TypeError("connection lost"); },
    "a gateway's error": new Response("<html>", { status: 503 }),
    "a success APNs did not sign with its ID": new Response(null, { status: 200 }),
    "a redirect": new Response(null, { status: 302, headers: { location: "https://other.example.test/" } }),
  };
  for (const [name, answer] of Object.entries(cases)) {
    const event = { occurrence: crypto.randomUUID() };
    const before = deployment.alerts.length;
    deployment.answers.push(answer);
    assert.deepEqual(await deployment.send(daemon, binding, event), { status: 200, result: "unknown" }, name);
    assert.equal((await deployment.send(daemon, binding, event)).result, "unknown", name);
    assert.equal(deployment.alerts.length, before + 1, name);
  }
});

test("a definite refusal lets the same occurrence be sent again, but not before its time", async () => {
  for (const [status, reason, after] of [[500, "InternalServerError", RETRY_SERVER_ERROR], [503, "ServiceUnavailable", RETRY_SERVER_ERROR], [429, "TooManyRequests", RETRY_THROTTLED]]) {
    const event = { occurrence: crypto.randomUUID(), expires_at: seconds() + 3600 };
    const before = deployment.alerts.length;
    deployment.answers.push(apnsAnswer(status, { reason }));
    assert.deepEqual(await deployment.send(daemon, binding, event), { status: 200, result: "retry", retry_after: after }, reason);
    deployment.advance(after - 1);
    assert.deepEqual(await deployment.send(daemon, binding, event), { status: 200, result: "retry", retry_after: 1 }, reason);
    assert.equal(deployment.alerts.length, before + 1, reason);
    deployment.advance(1);
    assert.equal((await deployment.send(daemon, binding, event)).result, "accepted", reason);
  }
});

test("a malformed or expired alert is dropped for good", async () => {
  const event = { occurrence: crypto.randomUUID() };
  deployment.answers.push(apnsAnswer(400, { reason: "BadCollapseId" }));
  for (let attempt = 0; attempt < 2; attempt += 1) assert.deepEqual(await deployment.send(daemon, binding, event), { status: 200, result: "dropped", reason: "rejected" });
  assert.deepEqual(await deployment.send(daemon, binding, { expires_at: seconds() }), { status: 200, result: "dropped", reason: "expired" });
  assert.equal(deployment.alerts.length, 1);
});

test("a refused device token stops its generation only, until the phone sends one again", async () => {
  for (const [status, body] of [[410, { reason: "Unregistered", timestamp: Date.now() + 1000 }], [400, { reason: "BadDeviceToken" }], [400, { reason: "DeviceTokenNotForTopic" }]]) {
    const { generation } = await deployment.call(phone, "/v1/status", { binding });
    const inactive = { status: 200, result: "inactive", reason: "token_invalid", generation };
    const before = deployment.alerts.length;
    deployment.answers.push(apnsAnswer(status, body));
    assert.deepEqual(await deployment.send(daemon, binding), inactive, body.reason);
    assert.deepEqual(await deployment.send(daemon, binding), inactive, body.reason);
    assert.equal(deployment.alerts.length, before + 1, body.reason);
    assert.equal((await deployment.call(phone, "/v1/status", { binding })).needs_token, true);
    // The same token counts as a new generation here, or the daemon would never resume.
    assert.equal((await deployment.call(phone, "/v1/refresh", { binding, generation, device_token: TOKEN })).generation, generation + 1);
    assert.equal((await deployment.send(daemon, binding)).result, "accepted", body.reason);
  }
});

test("a late refusal of a token does not retire the one registered since", async () => {
  // Registered again before APNs answered about the old token.
  deployment.answers.push(async () => {
    await deployment.call(phone, "/v1/refresh", { binding, generation: 1, device_token: OTHER_TOKEN });
    return apnsAnswer(410, { reason: "Unregistered", timestamp: Date.now() });
  });
  assert.equal((await deployment.send(daemon, binding)).result, "retry");
  // Invalid since before it was registered: APNs means an earlier life of the same token.
  deployment.answers.push(apnsAnswer(410, { reason: "Unregistered", timestamp: Date.now() - 1 }));
  assert.equal((await deployment.send(daemon, binding)).result, "retry");
  assert.deepEqual((({ generation, needs_token }) => ({ generation, needs_token }))(await deployment.call(phone, "/v1/status", { binding })), { generation: 2, needs_token: false });
});

test("a refused provider identity halts every send, until the operator changes a setting", async () => {
  const event = { occurrence: crypto.randomUUID() };
  const other = await deployment.enrolled(daemon, deployment.phones[1], OTHER_TOKEN);
  for (const [status, reason, keyId] of [[403, "InvalidProviderToken", "NEWKEY0001"], [400, "TopicDisallowed", "NEWKEY0002"]]) {
    const before = deployment.alerts.length;
    deployment.answers.push(apnsAnswer(status, { reason }));
    assert.deepEqual(await deployment.send(daemon, binding, event), { status: 200, result: "retry", retry_after: HALT_COOLDOWN });
    deployment.advance(60);
    assert.deepEqual(await deployment.send(daemon, other), { status: 503, error: "unavailable", retry_after: HALT_COOLDOWN - 60 });
    assert.equal(deployment.alerts.length, before + 1);
    deployment.env.APNS_KEY_ID = keyId;
    deployment.restart();
    assert.equal((await deployment.send(daemon, other)).result, "accepted", reason);
    deployment.advance(HALT_COOLDOWN);
  }
});

test("with no setting changed, one probe goes out per rest, and an accepted one ends the halt", async () => {
  const other = await deployment.enrolled(daemon, deployment.phones[1], OTHER_TOKEN);
  const refused = () => apnsAnswer(403, { reason: "InvalidProviderToken" });
  deployment.answers.push(refused);
  await deployment.send(daemon, binding);
  // A refusal, no answer at all, and an answer that says nothing of the identity each leave the halt in place.
  for (const [name, answer] of Object.entries({ refused, lost: () => { throw new TypeError("connection lost"); }, throttled: () => apnsAnswer(429, { reason: "TooManyRequests" }) })) {
    deployment.advance(HALT_COOLDOWN - 1);
    assert.deepEqual(await deployment.send(daemon, binding), { status: 503, error: "unavailable", retry_after: 1 }, name);
    deployment.advance(1);
    const before = deployment.alerts.length;
    deployment.answers.push(answer);
    const answers = await Promise.all([binding, other, binding, other].map((target) => deployment.send(daemon, target)));
    assert.equal(answers.filter(({ error }) => error === "unavailable").length, 3, name);
    assert.equal(deployment.alerts.length, before + 1, name);
  }
  deployment.restart();
  deployment.advance(HALT_COOLDOWN);
  assert.equal((await deployment.send(daemon, binding)).result, "accepted");
  assert.equal((await deployment.send(daemon, other)).result, "accepted");
  assert.notEqual(providerToken(deployment.alerts[0]), providerToken(deployment.alerts.at(-1)), "the probe's provider token is a new one");
});

test("an alert accepted after the halt began does not end it, and a probe over budget is not spent", async () => {
  let respond;
  const reached = new Promise((resolve) => {
    deployment.answers.push(() => {
      resolve();
      return new Promise((answer) => { respond = () => answer(apnsAnswer(200)); });
    });
  });
  const early = deployment.send(daemon, binding);
  await reached;
  deployment.answers.push(apnsAnswer(403, { reason: "InvalidProviderToken" }));
  await deployment.send(daemon, binding);
  respond();
  assert.equal((await early).result, "accepted");
  assert.equal((await deployment.send(daemon, binding)).error, "unavailable");

  deployment.advance(HALT_COOLDOWN);
  deployment.storage.db.prepare("INSERT OR REPLACE INTO counters (scope, window_start, count) VALUES (?, ?, ?)").run(`binding ${binding}`, seconds(), BINDING_SENDS.max);
  assert.equal((await deployment.send(daemon, binding)).error, "rate_limited");
  const other = await deployment.enrolled(daemon, deployment.phones[1], OTHER_TOKEN);
  assert.equal((await deployment.send(daemon, other)).result, "accepted");
});

test("an expired provider token is signed again for the retry", async () => {
  const event = { occurrence: crypto.randomUUID() };
  deployment.answers.push(apnsAnswer(403, { reason: "ExpiredProviderToken" }));
  assert.equal((await deployment.send(daemon, binding, event)).result, "retry");
  deployment.advance(RETRY_THROTTLED);
  assert.equal((await deployment.send(daemon, binding, event)).result, "accepted");
  assert.notEqual(providerToken(deployment.alerts[0]), providerToken(deployment.alerts[1]));
});

test("a signing key that cannot sign sends nothing", async () => {
  deployment.env.APNS_KEY = "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----";
  deployment.restart();
  assert.equal((await deployment.send(daemon, binding)).result, "retry");
  assert.equal((await deployment.send(daemon, binding)).error, "unavailable");
  assert.equal(deployment.alerts.length, 0);
});

test("a device token sealed under another key is asked for again, not sent", async () => {
  deployment.env.TOKEN_KEY = "A".repeat(43);
  assert.equal((await deployment.send(daemon, binding)).reason, "token_invalid");
  assert.equal(deployment.alerts.length, 0);
});

test("a store that fails before the claim sends nothing, and after it never invites a resend", async () => {
  deployment.storage.fail = true;
  assert.deepEqual(await deployment.send(daemon, binding), { status: 503, error: "unavailable" });
  assert.equal(deployment.alerts.length, 0);
  deployment.storage.fail = false;

  for (const [answer, result] of [[apnsAnswer(200), "accepted"], [apnsAnswer(503, { reason: "ServiceUnavailable" }), "unknown"]]) {
    const event = { occurrence: crypto.randomUUID() };
    const before = deployment.alerts.length;
    deployment.answers.push(() => {
      deployment.storage.fail = true;
      return answer;
    });
    assert.equal((await deployment.send(daemon, binding, event)).result, result);
    deployment.storage.fail = false;
    assert.equal((await deployment.send(daemon, binding, event)).result, "unknown");
    assert.equal(deployment.alerts.length, before + 1);
  }
});

test("sends stop at the budget of the binding and of the deployment", async () => {
  await deployment.send(daemon, binding);
  for (const [scope, limit] of [[`binding ${binding}`, BINDING_SENDS], ["sends", DEPLOYMENT_SENDS]]) {
    const { count } = deployment.storage.db.prepare("SELECT count FROM counters WHERE scope = ?").get(scope);
    const setCount = (value) => deployment.storage.db.prepare("UPDATE counters SET count = ? WHERE scope = ?").run(value, scope);
    setCount(limit.max);
    const event = { occurrence: crypto.randomUUID() };
    assert.equal((await deployment.send(daemon, binding, event)).error, scope === "sends" ? "daily_limit" : "rate_limited", scope);
    setCount(count);
    assert.equal((await deployment.send(daemon, binding, event)).result, "accepted", scope);
  }
});
