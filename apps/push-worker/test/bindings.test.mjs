import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { BINDING_LIFETIME, DEPLOYMENT_CHANGES, ENDED_BINDING_KEPT, GRANT_LIFETIME, MAX_BINDINGS_PER_DAEMON, OCCURRENCE_KEPT } from "../src/limits.mjs";
import { createDeployment, createSigner, OTHER_TOKEN, seconds, TOKEN, TOPIC } from "./support.mjs";

let deployment;
let daemon;
let phone;
beforeEach(async () => {
  deployment = await createDeployment();
  [daemon] = deployment.daemons;
  [phone] = deployment.phones;
});
afterEach(() => mock.timers.reset());

const status = (signer, binding) => deployment.call(signer, "/v1/status", { binding });
const deviceOf = ({ url }) => url.split("/").at(-1);

test("two phones and two daemons are routed, replaced and revoked independently", async () => {
  const [first, second] = deployment.phones;
  const other = deployment.daemons[1];
  const a = await deployment.enrolled(daemon, first, TOKEN);
  const b = await deployment.enrolled(daemon, second, OTHER_TOKEN);
  const c = await deployment.enrolled(other, first, TOKEN);

  // One occurrence ID on two bindings is two alerts.
  const occurrence = crypto.randomUUID();
  await deployment.send(daemon, a, { occurrence });
  await deployment.send(daemon, b, { occurrence });
  await deployment.send(other, c, { occurrence });
  assert.deepEqual(deployment.alerts.map((alert) => [deviceOf(alert), alert.payload.octoboard.binding]), [[TOKEN, a], [OTHER_TOKEN, b], [TOKEN, c]]);

  assert.equal((await deployment.call(first, "/v1/revoke", { binding: a })).state, "revoked");
  assert.deepEqual(await deployment.send(daemon, a), { status: 200, result: "inactive", reason: "revoked" });
  assert.equal((await deployment.send(daemon, b)).result, "accepted");
  assert.equal((await deployment.send(other, c)).result, "accepted");
  assert.equal(deployment.alerts.length, 5);

  // Enrolling the same pair again ends the binding it had, and only that one.
  const replacement = await deployment.enrolled(other, first, TOKEN);
  assert.equal((await status(other, c)).state, "revoked");
  assert.equal((await status(other, replacement)).state, "active");
  assert.equal((await status(daemon, b)).state, "active");
});

test("a pairing serves one installation, once, for a limited time and this deployment's app only", async () => {
  for (const [fields, error] of [[{ topic: "dev.example.other" }, "wrong_topic"], [{ environment: "production" }, "wrong_environment"]]) {
    assert.deepEqual(await deployment.call(daemon, "/v1/pair", { installation: phone.key, topic: TOPIC, environment: "sandbox", ...fields }), { status: 422, error });
  }
  const binding = await deployment.pair(daemon, phone);
  assert.deepEqual(await deployment.send(daemon, binding), { status: 200, result: "inactive", reason: "pending" });
  assert.deepEqual(await deployment.call(deployment.phones[1], "/v1/enroll", { binding, device_token: OTHER_TOKEN }), { status: 404, error: "unknown_binding" });

  // Two at once, as after a lost answer: one enrollment, one answer.
  const enroll = () => deployment.call(phone, "/v1/enroll", { binding, device_token: TOKEN });
  const answers = await Promise.all([enroll(), enroll()]);
  assert.deepEqual(answers[0], { status: 200, binding, generation: 1, expires_at: seconds() + BINDING_LIFETIME });
  assert.deepEqual(answers[1], answers[0]);
  assert.deepEqual(await deployment.call(phone, "/v1/enroll", { binding, device_token: OTHER_TOKEN }), { status: 409, error: "already_enrolled" });

  const late = await deployment.pair(daemon, phone);
  deployment.advance(GRANT_LIFETIME);
  assert.deepEqual(await deployment.call(phone, "/v1/enroll", { binding: late, device_token: TOKEN }), { status: 410, error: "expired" });
  assert.equal((await status(daemon, binding)).state, "active");
});

test("a new device token advances the generation, the same one only renews, and a late one is refused", async () => {
  const binding = await deployment.enrolled(daemon, phone);
  const refresh = (generation, token) => deployment.call(phone, "/v1/refresh", { binding, generation, device_token: token });
  deployment.advance(3600);
  assert.deepEqual(await refresh(1, TOKEN), { status: 200, binding, generation: 1, expires_at: seconds() + BINDING_LIFETIME });
  assert.equal((await refresh(1, OTHER_TOKEN)).generation, 2);
  assert.equal((await refresh(1, OTHER_TOKEN)).generation, 2, "the repeat after a lost answer");
  assert.deepEqual(await refresh(1, TOKEN), { status: 409, error: "stale_generation" });
  await deployment.send(daemon, binding);
  assert.equal(deviceOf(deployment.alerts[0]), OTHER_TOKEN);
});

test("either side revokes for good, and a repeat gets the same answer", async () => {
  for (const signer of [phone, daemon]) {
    const binding = await deployment.enrolled(daemon, phone);
    const at = seconds();
    assert.deepEqual(await deployment.call(signer, "/v1/revoke", { binding }), { status: 200, state: "revoked", at });
    deployment.advance(60);
    assert.deepEqual(await deployment.call(phone, "/v1/revoke", { binding }), { status: 200, state: "revoked", at });
    assert.deepEqual(await deployment.call(phone, "/v1/refresh", { binding, generation: 1, device_token: TOKEN }), { status: 410, error: "revoked" });
    assert.deepEqual(await deployment.call(phone, "/v1/enroll", { binding, device_token: TOKEN }), { status: 410, error: "revoked" });
  }
});

test("a binding nobody renews expires, loses its token, and is forgotten in the end", async () => {
  const binding = await deployment.enrolled(daemon, phone);
  const expiry = seconds() + BINDING_LIFETIME;
  deployment.advance(BINDING_LIFETIME);
  assert.deepEqual(await deployment.send(daemon, binding), { status: 200, result: "inactive", reason: "expired" });
  assert.deepEqual(await deployment.call(phone, "/v1/revoke", { binding }), { status: 200, state: "expired", at: expiry });
  assert.deepEqual(await deployment.call(phone, "/v1/refresh", { binding, generation: 1, device_token: TOKEN }), { status: 410, error: "expired" });
  await deployment.runAlarm();
  assert.deepEqual({ ...deployment.storage.db.prepare("SELECT token, token_digest FROM bindings").get() }, { token: null, token_digest: null });

  deployment.advance(ENDED_BINDING_KEPT);
  await deployment.runAlarm();
  for (const table of ["bindings", "nonces", "counters"]) assert.equal(deployment.storage.count(table), 0, table);
  assert.equal(await deployment.storage.getAlarm(), null, "no alarm is left once nothing is");
  assert.deepEqual(await deployment.call(phone, "/v1/revoke", { binding }), { status: 404, error: "unknown_binding" });
});

test("a daemon the operator took off the list can do nothing, and its phones can still revoke", async () => {
  const binding = await deployment.enrolled(daemon, phone);
  const pending = await deployment.pair(daemon, deployment.phones[1]);
  deployment.env.DAEMON_KEYS = deployment.daemons[1].key;
  deployment.restart();
  const refused = { status: 403, error: "daemon_not_authorized" };
  assert.deepEqual(await deployment.send(daemon, binding), refused);
  assert.deepEqual(await deployment.call(deployment.phones[1], "/v1/enroll", { binding: pending, device_token: OTHER_TOKEN }), refused);
  assert.equal((await deployment.call(phone, "/v1/revoke", { binding })).state, "revoked");
  assert.equal(deployment.alerts.length, 0);
});

test("with the day's changes used up, enrolling waits and revoking does not", async () => {
  const binding = await deployment.enrolled(daemon, phone);
  deployment.storage.db.prepare("UPDATE counters SET count = ? WHERE scope = 'changes'").run(DEPLOYMENT_CHANGES.max);
  assert.equal((await deployment.call(daemon, "/v1/pair", { installation: phone.key, topic: TOPIC, environment: "sandbox" })).error, "rate_limited");
  assert.equal((await deployment.call(phone, "/v1/refresh", { binding, generation: 1, device_token: TOKEN })).error, "rate_limited");
  assert.equal((await deployment.call(phone, "/v1/revoke", { binding })).state, "revoked");
});

test("a daemon holds a bounded number of bindings", async () => {
  for (let count = 0; count < MAX_BINDINGS_PER_DAEMON; count += 1) assert.ok(await deployment.pair(daemon, await createSigner()));
  assert.equal(await deployment.pair(daemon, phone), undefined);
  assert.ok(await deployment.pair(deployment.daemons[1], phone));
});

test("neither the store nor a log ever holds a device token or a key in the clear, and revoking erases the token", async () => {
  const logs = ["log", "info", "warn", "error"].map((level) => mock.method(console, level, () => {}));
  const binding = await deployment.enrolled(daemon, phone);
  await deployment.send(daemon, binding);
  const stored = deployment.storage.dump();
  assert.ok(stored.includes(binding));
  for (const secret of [TOKEN, deployment.env.TOKEN_KEY, deployment.env.APNS_KEY.split("\n")[1]]) assert.ok(!stored.includes(secret));
  const [{ token }] = deployment.storage.db.prepare("SELECT token FROM bindings").all();
  await deployment.call(phone, "/v1/revoke", { binding });
  assert.ok(!deployment.storage.dump().includes(token));
  deployment.advance(OCCURRENCE_KEPT + 3600);
  await deployment.runAlarm();
  assert.equal(deployment.storage.count("occurrences"), 0);
  assert.equal(deployment.storage.count("provider"), 0, "the signed provider token is not kept past its use");
  for (const log of logs) assert.equal(log.mock.callCount(), 0);
  mock.restoreAll();
});
