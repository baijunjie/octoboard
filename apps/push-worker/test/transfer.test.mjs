import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { toBase64Url } from "../src/encoding.mjs";
import { BINDING_LIFETIME, DEPLOYMENT_SENDS, GRANT_LIFETIME, HALT_COOLDOWN, RETRY_THROTTLED } from "../src/limits.mjs";
import { apnsAnswer, createAppleKey, createDeployment, OTHER_TOKEN, seconds, signedRequest, TOKEN, TOPIC } from "./support.mjs";

afterEach(() => mock.timers.reset());

const transferRefused = /State transfer refused/;
const unavailable = { status: 503, error: "unavailable" };
const transfer = ({ env }, command, value) => env.PUSH_STATE.get(env.PUSH_STATE.idFromName("deployment")).transfer(command, value);
const status = (deployment, signer, binding) => deployment.call(signer, "/v1/status", { binding });
const refresh = (deployment, phone, binding, generation, token) => deployment.call(phone, "/v1/refresh", { binding, generation, device_token: token });
const revoke = (deployment, signer, binding) => deployment.call(signer, "/v1/revoke", { binding });
const providerToken = (deployment) => deployment.alerts.at(-1).headers.authorization;
const nextEvent = () => ({ occurrence: crypto.randomUUID() });

async function replicas(t, shared = {}, vpsOverrides = {}) {
  const secret = "a".repeat(64);
  const cloud = await createDeployment({ env: { ...shared, TRANSFER_SITE: "cloud", TRANSFER_KEY: secret } });
  t.after(() => cloud.storage.db.close());
  const vps = await createDeployment({ peer: cloud, env: { ...shared, TRANSFER_SITE: "vps", TRANSFER_KEY: secret, ...vpsOverrides } });
  t.after(() => vps.storage.db.close());
  await transfer(cloud, "provision", "active");
  await transfer(vps, "provision", "standby");
  return { cloud, vps, daemon: cloud.daemons[0], phone: cloud.phones[0] };
}

async function drain(source, destination) {
  const { id, packet } = await transfer(destination, "prepare");
  await transfer(source, "drain", packet);
  return id;
}

async function cutover(source, destination, id) {
  const snapshot = await transfer(source, "freeze", id);
  await transfer(destination, "stage", snapshot);
  await transfer(source, "finish", await transfer(destination, "activate", id));
  return snapshot;
}

test("null VPS transfer bindings preserve an unprovisioned single-site Push deployment", async (t) => {
  const deployment = await createDeployment({ env: { TRANSFER_SITE: null, TRANSFER_KEY: null } });
  t.after(() => deployment.storage.db.close());
  const [daemon] = deployment.daemons;
  const [phone] = deployment.phones;
  const paired = await deployment.call(daemon, "/v1/pair", { installation: phone.key, topic: TOPIC, environment: "sandbox" });
  assert.equal(paired.status, 200, paired.error);
  const { binding } = paired;
  assert.equal((await deployment.call(phone, "/v1/enroll", { binding, device_token: TOKEN })).generation, 1);
  assert.equal((await status(deployment, daemon, binding)).state, "active");
});

test("Push moves grants, token generations and claims in both directions without a second APNs submission", async (t) => {
  const { cloud, vps, daemon, phone } = await replicas(t);
  const expired = await cloud.pair(cloud.daemons[1], phone);
  cloud.advance(GRANT_LIFETIME);
  assert.equal((await status(cloud, cloud.daemons[1], expired)).state, "expired");

  const live = await cloud.enrolled(daemon, phone);
  const revoked = await cloud.enrolled(daemon, cloud.phones[1], OTHER_TOKEN);
  assert.equal((await refresh(cloud, phone, live, 1, OTHER_TOKEN)).generation, 2);
  const already = nextEvent();
  assert.equal((await cloud.send(daemon, live, already)).result, "accepted");
  const sharedToken = providerToken(cloud);
  const uncertain = nextEvent();
  cloud.answers.push(() => { throw new TypeError("synthetic APNs connection lost"); });
  assert.equal((await cloud.send(daemon, live, uncertain)).result, "unknown");
  const signed = await signedRequest(daemon, "/v1/status", { binding: live });
  assert.equal((await cloud.request("/v1/status", signed)).status, 200);

  const outbound = await drain(cloud, vps);
  assert.equal((await status(cloud, daemon, live)).generation, 2);
  assert.equal((await revoke(cloud, daemon, revoked)).state, "revoked");
  assert.deepEqual(await refresh(cloud, phone, live, 2, TOKEN), unavailable);
  assert.deepEqual(await cloud.send(daemon, live), unavailable);
  assert.deepEqual(await status(vps, daemon, live), unavailable);
  const snapshot = await cutover(cloud, vps, outbound);
  assert.ok(!new TextDecoder().decode(snapshot).includes(OTHER_TOKEN));
  assert.equal((await status(vps, daemon, live)).generation, 2);
  assert.equal((await status(vps, daemon, revoked)).state, "revoked");
  assert.equal((await status(vps, cloud.daemons[1], expired)).state, "expired");
  assert.deepEqual(await vps.request("/v1/status", signed), { status: 409, error: "replayed" });
  assert.equal((await vps.send(daemon, live, already)).result, "accepted");
  assert.equal((await vps.send(daemon, live, uncertain)).result, "unknown");
  assert.equal(vps.alerts.length, 0);

  vps.restart();
  const afterMove = nextEvent();
  assert.equal((await vps.send(daemon, live, afterMove)).result, "accepted");
  assert.equal(providerToken(vps), sharedToken);
  assert.equal(vps.alerts.at(-1).url.split("/").at(-1), OTHER_TOKEN);
  assert.equal((await refresh(vps, phone, live, 2, TOKEN)).generation, 3);
  cloud.restart();
  assert.deepEqual(await revoke(cloud, daemon, live), unavailable);
  const previous = cloud.env;
  const { TRANSFER_KEY: _key, TRANSFER_SITE: _site, ...unbound } = previous;
  for (const missing of [unbound, { ...unbound, TRANSFER_KEY: null, TRANSFER_SITE: null }]) {
    cloud.env = missing;
    cloud.restart();
    assert.deepEqual(await cloud.send(daemon, live), unavailable);
  }
  cloud.env = previous;
  cloud.restart();
  assert.deepEqual(await cloud.send(daemon, live), unavailable);
  assert.equal(cloud.alerts.length, 2);

  await cutover(vps, cloud, await drain(vps, cloud));
  assert.equal((await status(cloud, daemon, live)).generation, 3);
  assert.equal((await status(cloud, daemon, revoked)).state, "revoked");
  assert.equal((await cloud.send(daemon, live, afterMove)).result, "accepted");
  assert.equal((await cloud.send(daemon, live, uncertain)).result, "unknown");
  assert.equal(cloud.alerts.length, 2);
  assert.equal((await cloud.send(daemon, live)).result, "accepted");
  assert.equal(cloud.alerts.at(-1).url.split("/").at(-1), TOKEN);
  assert.equal(providerToken(cloud), sharedToken);
  assert.deepEqual(await vps.send(daemon, live), unavailable);
  assert.equal(vps.alerts.length, 1);
});

test("freeze records expiry before a slower destination can use an old grant or token", async (t) => {
  const { cloud, vps, daemon, phone } = await replicas(t);
  const active = await cloud.enrolled(daemon, phone);
  const expiresAt = seconds() + BINDING_LIFETIME;
  cloud.advance(BINDING_LIFETIME - GRANT_LIFETIME);
  const pending = await cloud.pair(daemon, cloud.phones[1]);
  cloud.advance(GRANT_LIFETIME);
  assert.equal(seconds(), expiresAt);

  const id = await drain(cloud, vps);
  const snapshot = await transfer(cloud, "freeze", id);
  const verifyRecords = (deployment) => {
    const rows = deployment.storage.db.prepare("SELECT state, expires_at, ended_at, token, token_digest FROM bindings WHERE binding IN (?, ?)").all(active, pending);
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.deepEqual({ ...row }, { state: "expired", expires_at: expiresAt, ended_at: expiresAt, token: null, token_digest: null });
    }
  };
  verifyRecords(cloud);

  // Both replicas use the same controllable clock. Move it before handing the snapshot to the slower replica.
  vps.advance(-1);
  assert.equal(seconds(), expiresAt - 1);
  await transfer(vps, "stage", snapshot);
  await transfer(cloud, "finish", await transfer(vps, "activate", id));
  const verifyExpired = async (deployment) => {
    verifyRecords(deployment);
    for (const binding of [active, pending]) {
      assert.equal((await status(deployment, daemon, binding)).state, "expired");
      assert.deepEqual(await deployment.send(daemon, binding), { status: 200, result: "inactive", reason: "expired" });
    }
    assert.deepEqual(await refresh(deployment, phone, active, 1, TOKEN), { status: 410, error: "expired" });
    const enrollment = await deployment.call(cloud.phones[1], "/v1/enroll", { binding: pending, device_token: OTHER_TOKEN });
    assert.deepEqual(enrollment, { status: 410, error: "expired" });
    assert.equal(deployment.alerts.length, 0);
  };
  await verifyExpired(vps);
  await cutover(vps, cloud, await drain(vps, cloud));
  assert.equal(seconds(), expiresAt - 1);
  await verifyExpired(cloud);
});

function heldDelivery(deployment, daemon, binding, event) {
  const reached = Promise.withResolvers();
  const answer = Promise.withResolvers();
  deployment.answers.push(() => {
    reached.resolve();
    return answer.promise;
  });
  return {
    reached: reached.promise,
    release: (response) => answer.resolve(response),
    request: deployment.send(daemon, binding, event),
  };
}

test("freeze waits out a live APNs submission and transfers the outcome recorded during drain", { timeout: 10000 }, async (t) => {
  const { cloud, vps, daemon, phone } = await replicas(t);
  const binding = await cloud.enrolled(daemon, phone);
  const event = nextEvent();
  const waiting = heldDelivery(cloud, daemon, binding, event);
  try {
    await waiting.reached;
    const id = await drain(cloud, vps);
    await assert.rejects(transfer(cloud, "freeze", id), transferRefused);
    assert.deepEqual(await cloud.send(daemon, binding), unavailable);
    assert.equal((await status(cloud, daemon, binding)).state, "active");
    waiting.release(apnsAnswer(200));
    assert.equal((await waiting.request).result, "accepted");
    await cutover(cloud, vps, id);
    assert.equal((await vps.send(daemon, binding, event)).result, "accepted");
    assert.equal(vps.alerts.length, 0);
  } finally {
    waiting.release(apnsAnswer(200));
    await waiting.request;
  }
});

test("a late APNs refusal after reversing a transfer cannot refund or retry an orphaned submission", { timeout: 10000 }, async (t) => {
  const { cloud, vps, daemon, phone } = await replicas(t, { DAEMON_DAILY_SENDS: "1" });
  const binding = await cloud.enrolled(daemon, phone);
  const event = nextEvent();
  const waiting = heldDelivery(cloud, daemon, binding, event);
  try {
    await waiting.reached;
    cloud.restart();
    await cutover(cloud, vps, await drain(cloud, vps));
    assert.equal((await vps.send(daemon, binding, event)).result, "unknown");
    assert.equal(vps.alerts.length, 0);
    await cutover(vps, cloud, await drain(vps, cloud));
    assert.equal((await transfer(cloud, "status")).phase, "active");
    waiting.release(apnsAnswer(429, { reason: "TooManyRequests" }));
    assert.equal((await waiting.request).result, "unknown");
    cloud.advance(RETRY_THROTTLED + 1);
    assert.equal((await cloud.send(daemon, binding, event)).result, "unknown");
    const fresh = await cloud.send(daemon, binding);
    assert.equal(fresh.status, 429);
    assert.equal(fresh.error, "daily_limit");
    assert.equal(fresh.scope, "daemon");
    assert.equal(cloud.alerts.length, 1);
  } finally {
    waiting.release(new Response(null, { status: 503 }));
    await waiting.request;
  }
});

test("an exhausted daily allowance survives cutover", async (t) => {
  const { cloud, vps, daemon, phone } = await replicas(t, { DAEMON_DAILY_SENDS: "1" });
  const binding = await cloud.enrolled(daemon, phone);
  assert.equal((await cloud.send(daemon, binding)).result, "accepted");
  await cutover(cloud, vps, await drain(cloud, vps));
  const result = await vps.send(daemon, binding);
  assert.equal(result.status, 429);
  assert.equal(result.error, "daily_limit");
  assert.equal(result.scope, "daemon");
  assert.equal(vps.alerts.length, 0);
});

test("freeze refuses incomplete or malformed daily charges and a missing accepted claim", async (t) => {
  const { cloud, vps, daemon, phone } = await replicas(t);
  const binding = await cloud.enrolled(daemon, phone);
  const event = nextEvent();
  assert.equal((await cloud.send(daemon, binding, event)).result, "accepted");
  const id = await drain(cloud, vps);

  const db = cloud.storage.db;
  const charges = db.prepare("SELECT * FROM daily ORDER BY subject").all();
  const claim = db.prepare("SELECT * FROM occurrences WHERE binding=? AND occurrence=?").get(binding, event.occurrence);
  assert.equal(charges.length, 3);
  assert.equal(claim.state, "accepted");
  const removeCharge = db.prepare("DELETE FROM daily WHERE subject=?");
  const insertCharge = db.prepare("INSERT INTO daily (subject, day, reserved, settled) VALUES (?,?,?,?)");
  const restoreCharge = ({ subject, day, reserved, settled }) => insertCharge.run(subject, day, reserved, settled);
  const refuseFreeze = async (label) => {
    await assert.rejects(transfer(cloud, "freeze", id), transferRefused, label);
    assert.equal((await transfer(cloud, "status")).phase, "draining", label);
    assert.equal((await transfer(vps, "status")).phase, "prepared", label);
  };

  for (const charge of charges) {
    removeCharge.run(charge.subject);
    await refuseFreeze("a missing " + charge.subject.split(" ")[0] + " charge");
    restoreCharge(charge);
  }
  const charge = charges[0];
  const malformed = { ...charge, subject: charge.subject + " extra" };
  removeCharge.run(charge.subject);
  restoreCharge(malformed);
  await refuseFreeze("malformed charge subject");
  removeCharge.run(malformed.subject);
  restoreCharge(charge);

  db.prepare("DELETE FROM occurrences WHERE binding=? AND occurrence=?").run(binding, event.occurrence);
  await refuseFreeze("missing accepted claim");
  db.prepare("INSERT INTO occurrences (binding, occurrence, state, reason, retry_at, kept_until) VALUES (?,?,?,?,?,?)")
    .run(claim.binding, claim.occurrence, claim.state, claim.reason, claim.retry_at, claim.kept_until);

  await cutover(cloud, vps, id);
  assert.equal((await vps.send(daemon, binding, event)).result, "accepted");
  assert.equal(vps.alerts.length, 0);
});

test("daily charges can roll independently after UTC midnight and survive transfer", async (t) => {
  const { cloud, vps, daemon, phone } = await replicas(t, { DAEMON_DAILY_SENDS: "2", PHONE_DAILY_SENDS: "1" });
  const one = await cloud.enrolled(daemon, phone);
  const two = await cloud.enrolled(daemon, cloud.phones[1], OTHER_TOKEN);
  const day = DEPLOYMENT_SENDS.window;
  const midnight = (Math.floor(seconds() / day) + 1) * day;
  cloud.advance(midnight - seconds() - 1);
  assert.equal((await cloud.send(daemon, one)).result, "accepted");
  const acceptedBeforeMidnight = nextEvent();
  assert.equal((await cloud.send(daemon, two, acceptedBeforeMidnight)).result, "accepted");
  cloud.advance(1);
  assert.equal((await cloud.send(daemon, one)).result, "accepted");

  const id = await drain(cloud, vps);
  const snapshot = await transfer(cloud, "freeze", id);
  vps.advance(-1);
  await transfer(vps, "stage", snapshot);
  await transfer(cloud, "finish", await transfer(vps, "activate", id));

  const days = () => vps.storage.db.prepare("SELECT day, COUNT(*) AS subjects FROM daily GROUP BY day ORDER BY day").all().map((row) => ({ ...row }));
  assert.deepEqual(days(), [{ day: midnight - day, subjects: 2 }, { day: midnight, subjects: 3 }]);
  assert.equal((await vps.send(daemon, two, acceptedBeforeMidnight)).result, "accepted");
  assert.equal(vps.alerts.length, 0);
  assert.equal((await vps.send(daemon, two)).result, "accepted");
  assert.deepEqual(days(), [{ day: midnight, subjects: 5 }]);
  assert.equal(vps.alerts.length, 1);
});

test("the provider halt survives cutover and permits one probe when the cooldown ends", async (t) => {
  const { cloud, vps, daemon, phone } = await replicas(t);
  const binding = await cloud.enrolled(daemon, phone);
  cloud.answers.push(apnsAnswer(403, { reason: "InvalidProviderToken" }));
  assert.deepEqual(await cloud.send(daemon, binding), { status: 200, result: "retry", retry_after: HALT_COOLDOWN });
  await cutover(cloud, vps, await drain(cloud, vps));
  vps.advance(HALT_COOLDOWN - 1);
  assert.deepEqual(await vps.send(daemon, binding), { ...unavailable, retry_after: 1 });
  assert.equal(vps.alerts.length, 0);
  vps.advance(1);
  assert.equal((await vps.send(daemon, binding)).result, "accepted");
  assert.equal(vps.alerts.length, 1);
});

test("damaged and incompatible snapshots cannot stage or change an existing grant", async (t) => {
  const { cloud, vps, daemon, phone } = await replicas(t);
  const binding = await cloud.enrolled(daemon, phone);
  const id = await drain(cloud, vps);
  const packet = await transfer(cloud, "freeze", id);
  const changed = packet.slice();
  changed[changed.length - 1] ^= 1;

  const original = { ...vps.env };
  const cases = [
    [changed, {}, "damaged"],
    [packet, { TRANSFER_KEY: "b".repeat(64) }, "transfer key"],
    [packet, { PUSH_ORIGIN: "https://other-push.example.test" }, "signed origin"],
    [packet, { PUSH_MODE: "drain" }, "operating mode"],
    [packet, { TOKEN_KEY: toBase64Url(new Uint8Array(32).fill(4)) }, "token key"],
    [packet, { APNS_KEY: (await createAppleKey()).pem }, "provider key"],
    [packet, { BLOCKED_KEYS: phone.key }, "blocked installation"],
    [packet, { DAEMON_DAILY_SENDS: "2" }, "daily limits"],
    [packet, { REGISTRATION: "off" }, "registration control"],
  ];
  for (const [snapshot, overrides, label] of cases) {
    vps.env = { ...original, ...overrides };
    vps.restart();
    await assert.rejects(transfer(vps, "stage", snapshot), transferRefused, label);
    vps.env = original;
    vps.restart();
    assert.equal((await transfer(vps, "status")).phase, "prepared", label);
    assert.equal(vps.alerts.length, 0, label);
  }
  await transfer(vps, "stage", packet);
  assert.deepEqual(await status(vps, daemon, binding), unavailable);

  vps.env = { ...original, TOKEN_KEY: toBase64Url(new Uint8Array(32).fill(6)) };
  vps.restart();
  await assert.rejects(transfer(vps, "activate", id), transferRefused);
  assert.equal((await transfer(vps, "status")).phase, "staged");
  assert.deepEqual(await status(vps, daemon, binding), unavailable);

  vps.env = original;
  vps.restart();
  await transfer(cloud, "finish", await transfer(vps, "activate", id));
  assert.equal((await status(vps, daemon, binding)).generation, 1);
});
