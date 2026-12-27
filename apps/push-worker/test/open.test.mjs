import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { readConfig } from "../src/config.mjs";
import { DEPLOYMENT_PAIRS, IP_PAIRS, MAX_BINDINGS_PER_PHONE, NEW_REQUESTS, NEW_SENDS, RETRY_THROTTLED } from "../src/limits.mjs";
import { apnsAnswer, createDeployment, createSigner, OTHER_TOKEN, seconds, signedRequest, TOKEN, TOPIC } from "./support.mjs";

afterEach(() => mock.timers.reset());

const open = (env) => createDeployment({ env: { DAEMON_ADMISSION: "open", DAEMON_KEYS: undefined, ...env } });
const midnight = () => seconds() - seconds() % 86400 + 86400;

test("open registration requires explicit settings, authentication and an enrolled phone", async () => {
  const d = await open();
  for (const settings of [{ DAEMON_ADMISSION: undefined }, { DAEMON_KEYS: d.daemons[0].key }, { BLOCKED_KEYS: "bad" },
    { REGISTRATION: "maybe" }, { PHONE_DAILY_SENDS: "0" }, { DAEMON_DAILY_SENDS: "1.5" }]) {
    assert.equal(readConfig({ ...d.env, ...settings }).mode, "off");
  }
  const daemon = await createSigner();
  const [phone] = d.phones;
  assert.equal((await d.request("/v1/pair", { method: "POST", headers: { "Content-Length": "4097" } })).status, 413);
  assert.equal((await d.request("/v1/pair", { method: "POST", body: "{}" })).status, 401);
  assert.equal(d.calls.state, 0);
  const binding = await d.pair(daemon, phone);
  assert.equal((await d.send(daemon, binding)).reason, "pending");
  assert.equal(d.alerts.length, 0);
  await d.call(phone, "/v1/enroll", { binding, device_token: TOKEN });
  d.env.REGISTRATION = "off";
  d.restart();
  assert.equal(await d.pair(daemon, phone), undefined);
  assert.equal((await d.send(daemon, binding)).result, "accepted");
  for (const key of [phone.key, daemon.key]) {
    d.env.BLOCKED_KEYS = key;
    d.restart();
    assert.equal((await d.send(daemon, binding)).status, 403);
  }
  assert.equal((await d.call(phone, "/v1/revoke", { binding })).state, "revoked");
});

test("new identities cannot drain established traffic or bypass source and global pairing limits", async () => {
  const d = await open();
  const [daemon] = d.daemons;
  const [phone] = d.phones;
  const established = await d.enrolled(daemon, phone);
  d.advance(86400);
  const pair = async (address) => {
    const init = await signedRequest(await createSigner(), "/v1/pair", { installation: phone.key, topic: TOPIC, environment: "sandbox" });
    init.headers["cf-connecting-ip"] = address;
    return d.request("/v1/pair", init);
  };
  for (let i = 0; i < IP_PAIRS.max; i++) assert.equal((await pair("192.0.2.1")).status, 200);
  assert.equal((await pair("192.0.2.1")).status, 429);
  assert.equal((await pair("192.0.2.2")).status, 200);
  assert.ok(!d.storage.dump().includes("192.0.2."));
  const recent = await d.enrolled(daemon, d.phones[1], OTHER_TOKEN);
  for (const [scope, limit] of [["pairs", DEPLOYMENT_PAIRS], ["new sends", NEW_SENDS], ["new requests", NEW_REQUESTS]]) {
    d.storage.db.prepare("INSERT OR REPLACE INTO counters VALUES (?, ?, ?)").run(scope, midnight() - limit.window, limit.max);
    if (scope === "pairs") assert.equal((await pair("192.0.2.3")).status, 429);
    else {
      const denied = await d.send(daemon, recent);
      assert.deepEqual(denied, { status: 429, error: "daily_limit", scope: "new", reset_at: midnight(), retry_after: midnight() - seconds() });
    }
    d.storage.db.prepare("DELETE FROM counters WHERE scope = ?").run(scope);
    assert.equal((await d.send(daemon, established)).result, "accepted");
  }
});

test("the phone cap applies to active bindings across computers, including a reused token", async () => {
  const d = await open();
  for (let i = 0; i < MAX_BINDINGS_PER_PHONE; i++) {
    const daemon = await createSigner();
    const binding = await d.enrolled(daemon, d.phones[0]);
    assert.equal((await d.call(daemon, "/v1/status", { binding })).state, "active");
  }
  for (const [phone, token] of [[d.phones[0], OTHER_TOKEN], [d.phones[1], TOKEN]]) {
    const binding = await d.pair(await createSigner(), phone);
    assert.equal((await d.call(phone, "/v1/enroll", { binding, device_token: token })).status, 429);
  }
});

for (const scope of ["phone", "daemon"]) {
  test(`the 100th ${scope} alert wins a race, re-pairing keeps the count and UTC midnight clears it`, async () => {
    const d = await open();
    const [daemon, other] = d.daemons;
    const [phone, second] = d.phones;
    const sender = scope === "phone" ? other : daemon;
    const recipient = scope === "phone" ? phone : second;
    const token = scope === "phone" ? TOKEN : OTHER_TOKEN;
    const a = await d.enrolled(daemon, phone);
    const b = await d.enrolled(sender, recipient, token);
    for (let i = 0; i < 99; i++) {
      const answer = i % 2 ? await d.send(daemon, a) : await d.send(sender, b);
      assert.equal(answer.result, "accepted");
    }
    const answers = await Promise.all([d.send(daemon, a), d.send(sender, b)]);
    assert.deepEqual(answers.map((answer) => answer.status).sort(), [200, 429]);
    assert.deepEqual(answers.find((answer) => answer.result), { status: 200, result: "accepted", scope, reset_at: midnight() });
    const denied = answers.find((answer) => answer.error);
    // The losing request can arrive while the winner still holds a refundable reservation.
    assert.ok(["rate_limited", "daily_limit"].includes(denied.error));
    assert.deepEqual(await d.send(sender, b), { status: 429, error: "daily_limit", scope, reset_at: midnight(), retry_after: midnight() - seconds() });
    await d.call(recipient, "/v1/revoke", { binding: b });
    const replacement = await d.enrolled(sender, recipient, token);
    assert.equal((await d.send(sender, replacement)).error, "daily_limit");
    assert.equal(d.alerts.length, 100);
    d.advance(midnight() - seconds());
    assert.equal((await d.send(sender, replacement)).result, "accepted");
  });
}

test("only certain refusals refund user quota and a repeated occurrence consumes one slot", async () => {
  const d = await open({ PHONE_DAILY_SENDS: "2", DAEMON_DAILY_SENDS: "2" });
  const [daemon] = d.daemons;
  const binding = await d.enrolled(daemon, d.phones[0]);
  const occurrence = crypto.randomUUID();
  d.answers.push(apnsAnswer(429));
  assert.equal((await d.send(daemon, binding, { occurrence })).result, "retry");
  d.advance(RETRY_THROTTLED);
  for (let i = 0; i < 2; i++) assert.equal((await d.send(daemon, binding, { occurrence })).result, "accepted");
  d.answers.push(() => { throw new Error("lost"); });
  assert.equal((await d.send(daemon, binding)).result, "unknown");
  assert.equal((await d.send(daemon, binding)).error, "daily_limit");
  assert.equal(d.alerts.length, 3);
});

test("none and the legacy empty block list are explicit, missing or mixed values fail closed", async () => {
  const { env, phones } = await open();
  for (const PUSH_MODE of ["on", "drain"]) {
    for (const BLOCKED_KEYS of ["none", "  none\r\n", "\tnone  ", ""]) {
      const config = readConfig({ ...env, PUSH_MODE, BLOCKED_KEYS });
      assert.equal(config.mode, PUSH_MODE);
      assert.equal(config.blocked.size, 0);
    }
    for (const BLOCKED_KEYS of [undefined, null, 1, "NONE", " none " + phones[0].key + " "]) {
      assert.equal(readConfig({ ...env, PUSH_MODE, BLOCKED_KEYS }).mode, "off");
    }
    assert.equal(readConfig({ ...env, PUSH_MODE, DAEMON_ADMISSION: "allowlist", DAEMON_KEYS: "none" }).mode, "off");
  }
});
