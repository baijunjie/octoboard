import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { bundle, options } from "../deployment/harness.mjs";
import { Log, Miniflare } from "miniflare";
import { day, hour, replayQuarantine } from "../src/budget.mjs";
import { admission, canonical, encode, utf8 } from "../src/wire.mjs";

// contracts/direct/v1/vectors.json is also exercised by the Direct contract tests and the daemon.
const vectors = JSON.parse(readFileSync(new URL("../../../contracts/direct/v1/vectors.json", import.meta.url)));
const { pair, reconnect } = vectors;
const { origin } = pair.admission[0];
const target = origin.replace("wss:", "https:") + "/v1";
const script = await bundle("test/runtime.mjs");

async function runtime(t, bindings = {}, initial = pair.now, resourcePersistencePath) {
  const logs = [];
  class Capture extends Log {
    log(message) { logs.push(String(message)); }
  }
  const mf = new Miniflare(options(script, {
    DIRECT_MODE: "on", DIRECT_ORIGIN: origin, DIRECT_RATE_KEY: "a".repeat(64), ...bindings,
  }, {
    resourcePersistencePath, unsafeInspectDurableObjects: true, log: new Capture(),
    handleStructuredLogs: (record) => logs.push(record),
  }));
  t.after(() => mf.dispose());
  const worker = await mf.getWorker();
  const clock = async (time, mode = bindings.DIRECT_MODE ?? "on") => {
    const r = await worker.fetch("https://test.invalid/clock", { headers: { time: String(time), mode } });
    assert.equal(r.status, 200);
  };
  const join = async (a, url = target, headers = {}) => worker.fetch(url, {
    headers: { Upgrade: "websocket", Authorization: "Direct " + encode(utf8(canonical(a))), "CF-Connecting-IP": "192.0.2.123", ...headers },
    redirect: "manual",
  });
  const open = async (...args) => {
    const r = await join(...args);
    if (r.status !== 101) assert.fail(r.status + " " + await r.text());
    r.webSocket.accept();
    return r.webSocket;
  };
  const evict = () => mf.unsafeEvictDurableObject("direct", "Rendezvous", { name: "v1", webSockets: "hibernate" });
  await clock(initial);
  const transfer = async (command, value) => {
    const { reply, error } = await worker.testTransfer(command, value);
    if (error) throw new Error(error);
    return reply;
  };
  return { worker, join, open, clock, evict, mf, logs, transfer, alarm: async () => (await worker.fetch("https://test.invalid/alarm")).json() };
}

async function refused(result, status, error) {
  const r = await result;
  assert.equal(r.status, status);
  assert.deepEqual(await r.json(), { v: 1, error });
}

function event(ws, name) {
  return new Promise((resolve) => ws.addEventListener(name, resolve, { once: true }));
}

async function forward(from, to, record) {
  const text = JSON.stringify(record);
  const received = event(to, "message");
  from.send(text);
  assert.equal((await received).data, text);
}

for (const vector of vectors.worker_refusals) {
  test("worker_refusals / " + vector.reason, async (t) => {
    const { reason, at, http, error } = vector;
    const { open, join, clock, evict } = await runtime(t, {
      DIRECT_MODE: reason === "disabled" ? "off" : "on", DIRECT_DAILY: reason === "rate" ? "1" : "1500",
    });
    const [host, client] = pair.admission;
    if (!["disabled", "offline", "version"].includes(reason)) {
      await open(reason === "cross_room" ? signed({ ...host, room: vector.registered }, "reconnect computer") : host);
    }
    if (reason === "spent_nonce") {
      const socket = await open(client);
      const closed = event(socket, "close");
      socket.close();
      await closed;
      await clock(at);
      await evict();
    }
    if (reason === "occupied") await open(signed({ ...client, nonce: host.nonce }, "pair client"));
    await clock(at);
    await refused(join(client, reason === "version" ? target.replace("/v1", "/v2") : target), http, error);
  });
}

function signed({ signature: _, ...record }, label, purpose = "admission") {
  const seed = sha256(utf8("fixture/" + label));
  return { ...record, signature: encode(ed25519.sign(utf8("octoboard-direct/v1/" + purpose + "\0" + canonical(record)), seed)) };
}

const lanProofCase = vectors.lan_cases.find((entry) => entry.valid);

function signSignal(record) {
  return signed(record, record.context.mode + " " + record.role, "signal");
}

function lanExchange(exchange, nonce) {
  const [host, client] = exchange.admission;
  return {
    host,
    client: signed({ ...client, nonce }, client.mode + " client"),
    signals: exchange.signals.map((record) => signSignal({ ...record, context: { ...record.context, attempt: nonce } })),
  };
}

for (const exchange of [pair, reconnect]) {
  test(exchange.admission[0].mode + " advertises LAN support and forwards the sealed endpoint as the last proof", async (t) => {
    const { join, evict, mf, logs } = await runtime(t, {}, exchange.now);
    const { attempt, lan, phase } = lanProofCase;
    const { host, client, signals } = lanExchange(exchange, attempt);
    const openWithLan = async (record) => {
      const response = await join(record);
      assert.equal(response.status, 101);
      assert.equal(response.headers.get("Direct-LAN"), "1");
      response.webSocket.accept();
      return response.webSocket;
    };
    const computer = await openWithLan(host);
    const device = await openWithLan(client);
    const complete = event(device, "close");
    await forward(device, computer, signals[0]);
    await forward(computer, device, signals[1]);
    await forward(device, computer, signals[2]);
    await evict();
    await forward(computer, device, signSignal({ ...signals[phase], body: { ...signals[phase].body, lan } }));
    assert.equal((await complete).code, 1000);
    const storage = await mf.unsafeGetDurableObjectStorage("direct", "Rendezvous", { name: "v1" });
    const emitted = JSON.stringify([logs, await storage.exec("SELECT * FROM windows")]);
    assert.equal(emitted.includes(lan), false);
  });
}

async function refuseLan(t, { phase, attempt, lan }, substitution) {
  const { open } = await runtime(t);
  const { host, client, signals } = lanExchange(pair, attempt);
  const sockets = [await open(host), await open(client)];
  for (let index = 0; index < phase; index++) {
    await forward(sockets[1 - index % 2], sockets[index % 2], signals[index]);
  }
  const original = signals[phase];
  const record = signSignal({ ...original, body: { ...original.body, lan } });
  if (substitution !== undefined) record.body.lan = substitution;
  const sender = sockets[1 - phase % 2];
  const message = event(sender, "message");
  const closed = event(sender, "close");
  sender.send(JSON.stringify(record));
  assert.deepEqual(JSON.parse((await message).data), { v: 1, error: "invalid" });
  assert.equal((await closed).code, 1008);
}

for (const entry of vectors.lan_cases.filter(({ valid }) => !valid)) {
  test("rejects LAN endpoint on " + entry.name, (t) => refuseLan(t, entry));
}

test("rejects a sealed LAN endpoint replaced after signing", (t) =>
  refuseLan(t, lanProofCase, encode(new Uint8Array(22).fill(0x5a))));

for (const exchange of [pair, reconnect]) {
  test(exchange.admission[0].mode + " delivers exactly four records across hibernation", { timeout: 20000 }, async (t) => {
    const { open, join, clock, evict, logs, mf } = await runtime(t);
    await clock(exchange.now);
    const [host, client] = exchange.admission;
    const computer = await open(host);
    const device = await open(client);
    const complete = event(device, "close");
    const retired = event(computer, "close");
    for (const [i, record] of exchange.signals.entries()) {
      if (i === 1) await evict();
      await forward(i % 2 ? computer : device, i % 2 ? device : computer, record);
    }
    assert.equal((await complete).code, 1000);
    const next = signed({ ...client, nonce: host.nonce }, client.mode + " client");
    if (exchange === pair) {
      assert.equal((await retired).code, 1000);
      await refused(join(next), 409, "offline");
    } else {
      await open(next);
    }
    const storage = await mf.unsafeGetDurableObjectStorage("direct", "Rendezvous", { name: "v1" });
    const rows = await storage.exec("SELECT * FROM windows");
    assert.ok(rows.length > 0);
    const emitted = JSON.stringify([logs, rows]);
    for (const forbidden of [client.nonce, host.signature, host.room, client.client, "192.0.2.123", vectors.uri, "Authorization", "candidates", exchange.signals[0].body.candidates[0].ip]) {
      assert.equal(emitted.includes(forbidden), false);
    }
  });
}

test("only one competitor can reserve a client slot", async (t) => {
  const { join, open } = await runtime(t);
  const [host, client] = pair.admission;
  await open(host);
  const results = await Promise.all([join(client), join(signed({ ...client, nonce: host.nonce }, "pair client"))]);
  assert.equal(results.filter((r) => r.status === 101).length, 1);
  await refused(results.find((r) => r.status !== 101), 409, "busy");
  await refused(join(host), 409, "replay");
});

test("per-source burst is bounded before verification", async (t) => {
  const { join } = await runtime(t);
  for (let i = 0; i < 5; i++) await refused(join(pair.admission[1]), 409, "offline");
  await refused(join(pair.admission[0]), 429, "limited");
});

test("attempt and registration leases expire and the hourly state is purged", async (t) => {
  const { clock, open, mf, evict } = await runtime(t);
  const host = await open(pair.admission[0]);
  const device = await open(pair.admission[1]);
  const timeout = event(device, "message");
  const expired = event(host, "message");
  await evict();
  await clock(pair.now + 12000);
  assert.equal(JSON.parse((await timeout).data).error, "expired");
  await clock(pair.now + 120000);
  assert.equal(JSON.parse((await expired).data).error, "expired");
  await clock(pair.now + 90000000);
  const storage = await mf.unsafeGetDurableObjectStorage("direct", "Rendezvous", { name: "v1" });
  assert.deepEqual(await storage.exec("SELECT * FROM windows"), []);
});

for (const [name, data, reason, code] of [
  ["binary", new Uint8Array([1]), "invalid", 1008],
  ["UTF-8 byte overflow", "é".repeat(2049), "limited", 1009],
  ["arbitrary payload", '{"stream":"data"}', "invalid", 1008],
  ["duplicate key", JSON.stringify(pair.signals[0]).replace('{"context"', '{"role":"client","context"'), "invalid", 1008],
  ["wrong order", JSON.stringify(pair.signals[2]), "invalid", 1008],
  ["wrong room", JSON.stringify(pair.signals[0]).replace(pair.admission[0].room, reconnect.admission[0].room), "invalid", 1008],
  ["bad signature", JSON.stringify({ ...pair.signals[0], signature: pair.admission[0].signature }), "invalid", 1008],
]) {
  test("refuse " + name, async (t) => {
    const { open } = await runtime(t);
    await open(pair.admission[0]);
    const client = await open(pair.admission[1]);
    const message = event(client, "message");
    const closed = event(client, "close");
    client.send(data);
    assert.deepEqual(JSON.parse((await message).data), { v: 1, error: reason });
    assert.equal((await closed).code, code);
  });
}

test("restart with admission off, drain and on fails closed and preserves spent nonces", async (t) => {
  const { open, join, clock } = await runtime(t);
  const host = await open(pair.admission[0]);
  await clock(pair.now, "drain");
  await refused(join(pair.admission[0]), 503, "disabled");
  await open(pair.admission[1]);
  const stopped = event(host, "message");
  await clock(pair.now, "off");
  assert.equal(JSON.parse((await stopped).data).error, "disabled");
  await refused(join(pair.admission[0]), 503, "disabled");
  await clock(pair.now, "on");
  await refused(join(pair.admission[0]), 409, "replay");
  await open(signed({ ...pair.admission[0], nonce: pair.admission[1].nonce }, "pair computer"));
});

test("an empty store quarantines new admissions for the full replay window", async (t) => {
  const { open, join, clock } = await runtime(t, {}, pair.now - 1);
  await refused(join(pair.admission[0]), 429, "limited");
  await clock(pair.now);
  await open(pair.admission[0]);
});

test("enforce origin, cookie, path, encoding and signature before opening a room", async (t) => {
  const { join } = await runtime(t);
  const host = pair.admission[0];
  await refused(join(host, target.replace("direct.", "private.")), 403, "invalid");
  await refused(join(host, target + "?secret=value"), 400, "invalid");
  await refused(join(host, target, { Cookie: "unexpected" }), 400, "invalid");
  await refused(join(host, target, { Authorization: "Direct " + "A".repeat(1025) }), 400, "invalid");
  await refused(join({ ...host, signature: pair.admission[1].signature }), 403, "invalid");
  await refused(join({ ...host, origin: "wss://private.example.org" }), 403, "invalid");
  await refused(join(pair.admission[1]), 409, "offline");
});

test("six attempts per minute survive client close and room hibernation", async (t) => {
  const { open, join, evict } = await runtime(t);
  await open(pair.admission[0]);
  for (let i = 0; i < 7; i++) {
    const a = signed({ ...pair.admission[1], nonce: encode(sha256(utf8(String(i)))) }, "pair client");
    const source = { "CF-Connecting-IP": "192.0.2." + (i + 1) };
    if (i === 6) {
      await evict();
      await refused(join(a, target, source), 429, "limited");
    } else {
      const socket = await open(a, target, source);
      const closed = event(socket, "close");
      socket.close();
      await closed;
    }
  }
});

test("reject invalid keys even when the computer signature covers the substituted key", () => {
  for (const { key, reason } of vectors.invalid_keys) {
    const record = signed({ ...pair.admission[0], client: key }, "pair computer");
    const header = "Direct " + encode(utf8(canonical(record)));
    assert.throws(() => admission(header, origin, pair.now), undefined, reason);
  }
});

test("a signed context change is refused and never reaches the other room", async (t) => {
  const { open } = await runtime(t);
  const host = await open(pair.admission[0]);
  const client = await open(pair.admission[1]);
  await forward(client, host, pair.signals[0]);
  const reply = pair.signals[1];
  const altered = signed({ ...reply, context: { ...reply.context, deadline: reply.context.deadline - 1 } }, "pair computer", "signal");
  const rejected = event(client, "message");
  host.send(JSON.stringify(altered));
  assert.deepEqual(JSON.parse((await rejected).data), { v: 1, error: "invalid" });
});

test("a private deployment accepts only its own signed registration", async (t) => {
  const privateOrigin = "wss://private.example.org:8443";
  const url = "https://private.example.org:8443/v1";
  const { open, join } = await runtime(t, { DIRECT_ORIGIN: privateOrigin });
  await refused(join(pair.admission[0], url), 403, "invalid");
  await open(signed({ ...pair.admission[0], origin: privateOrigin }, "pair computer"), url);
  await refused(join(pair.admission[1]), 403, "invalid");
});

test("a second active room receives only its own signed offer", async (t) => {
  const { open } = await runtime(t);
  const host = await open(pair.admission[0]);
  const client = await open(pair.admission[1]);
  const [computer, device] = ["computer", "client"].map((role, i) => signed({
    ...reconnect.admission[i], expires_at: pair.now + 30000,
  }, "reconnect " + role));
  const secondHost = await open(computer);
  const secondClient = await open(device);
  const received = event(secondHost, "message");
  await forward(client, host, pair.signals[0]);
  const offer = reconnect.signals[0];
  const message = signed({ ...offer, context: { ...offer.context, deadline: pair.now + 12000 } }, "reconnect client", "signal");
  secondClient.send(JSON.stringify(message));
  assert.deepEqual(JSON.parse((await received).data), message);
});

test("lost replay storage closes hibernating sockets and quarantines the namespace", async (t) => {
  const { open, join, evict, worker } = await runtime(t);
  const host = await open(pair.admission[0]);
  // workerd can defer the close event until idle eviction. Force it after
  // observing the refusal so the test does not depend on the idle timer.
  const notice = event(host, "message");
  const closed = event(host, "close");
  await worker.fetch("https://test.invalid/loss");
  await evict();
  await refused(join(pair.admission[0]), 429, "limited");
  assert.equal(JSON.parse((await notice).data).error, "limited");
  await evict();
  assert.equal((await closed).code, 1008);
});

for (const scenario of ["disconnect", "timeout", "new client"]) {
  test("preserve the registration after a late computer reply / " + scenario, async (t) => {
    const { open, clock, evict } = await runtime(t);
    const host = await open(pair.admission[0]);
    const first = await open(pair.admission[1]);
    await forward(first, host, pair.signals[0]);
    const closed = event(first, "close");
    if (scenario === "timeout") await clock(pair.now + 12000);
    else first.close();
    await closed;
    const attempt = pair.admission[0].nonce;
    const join = () => open(signed({ ...pair.admission[1], nonce: attempt }, "pair client"));
    const next = scenario === "new client" ? await join() : null;
    await evict();
    host.send(JSON.stringify(pair.signals[1]));
    const offer = pair.signals[0];
    const message = signed({ ...offer, context: { ...offer.context, attempt, deadline: pair.now + 24000 } }, "pair client", "signal");
    await forward(next ?? await join(), host, message);
    const invalid = event(host, "message");
    host.send(JSON.stringify(pair.signals[1]));
    assert.equal(JSON.parse((await invalid).data).error, "invalid");
  });
}

test("fresh room proof replaces the host, replay cannot and a copied client key cannot squat", async (t) => {
  const { open, join, evict } = await runtime(t);
  const [host, client] = pair.admission;
  await open(signed({ ...host, room: reconnect.admission[0].room }, "reconnect computer"));
  const old = await open(host);
  await refused(join(host), 409, "replay");
  const busy = event(old, "message");
  const close = event(old, "close");
  const fresh = await open(signed({ ...host, nonce: client.nonce }, "pair computer"));
  assert.equal(JSON.parse((await busy).data).error, "busy");
  await evict();
  assert.equal((await close).reason, "Registration replaced");
  await forward(await open(client), fresh, pair.signals[0]);
});

test("real alarm tracks earliest lease and exchange despite subsecond clock rollback", async (t) => {
  const { open, clock, alarm } = await runtime(t);
  const host = await open(pair.admission[0]);
  assert.equal(await alarm(), pair.now + 120000);
  await clock(pair.now - 999);
  const client = await open(pair.admission[1]);
  assert.equal(await alarm(), pair.now + 12000);
  await forward(client, host, pair.signals[0]);
});

test("daily host cap resets at midnight, matching clients retain their own budget and lease ends at 24h", async (t) => {
  const { open, join, clock } = await runtime(t, { DIRECT_DAILY: "3" });
  await clock(reconnect.now);
  const [host, client] = reconnect.admission;
  const computer = await open(host);
  const closed = event(computer, "message");
  const replacement = signed({ ...host, nonce: client.nonce }, "reconnect computer");
  const limited = await join(replacement);
  const midnight = (Math.floor(reconnect.now / day) + 1) * day;
  assert.ok(Number(limited.headers.get("Retry-After")) > (midnight - reconnect.now) / 1000);
  await refused(limited, 429, "limited");
  await open(client);
  await clock(midnight);
  await open(signed({ ...pair.admission[0], expires_at: midnight + 30000 }, "pair computer"));
  await clock(reconnect.now + day - 1);
  assert.equal(computer.readyState, 1);
  await clock(reconnect.now + day);
  assert.equal(JSON.parse((await closed).data).error, "expired");
});

test("IPv6 privacy addresses share a burst and unsigned garbage spends no daily slot", async (t) => {
  const { join, open } = await runtime(t, { DIRECT_DAILY: "3" });
  const [host, client] = pair.admission;
  for (let i = 0; i < 5; i++) {
    await refused(join({ ...host, signature: client.signature }, target, { "CF-Connecting-IP": "2001:db8::" + i }), 403, "invalid");
  }
  await refused(join(host, target, { "CF-Connecting-IP": "2001:db8:0:0:1::1" }), 429, "limited");
  await open(host);
  await open(client);
});

test("offline attempts share a client and prefix window without consuming a registration", async (t) => {
  const { join, open, clock } = await runtime(t, { TEST_OBJECT_WINDOW: true });
  const [host, client] = pair.admission;
  for (let i = 0; i < 6; i++) {
    if (i === 5) await clock(pair.now + 11000);
    await refused(join(client), 409, "offline");
  }
  const result = await join(client);
  assert.ok(Number(result.headers.get("Retry-After")) > 60);
  await refused(result, 409, "offline");
  await open(host);
  await open(client);
});

test("expired upgrade proofs ask a skewed computer to back off", async (t) => {
  const host = pair.admission[0];
  const { join, clock } = await runtime(t);
  for (const time of [host.expires_at + 30000, host.expires_at - 60001]) {
    await clock(time);
    const result = await join(host);
    assert.ok(Number(result.headers.get("Retry-After")) > 60);
    await refused(result, 401, "expired");
  }
});

test("only deliberate shutdown returns disabled with at least one hour of backoff", async (t) => {
  const { join, clock } = await runtime(t, { DIRECT_RATE_KEY: "" });
  await refused(join(pair.admission[0]), 429, "limited");
  await clock(pair.now, "off");
  const result = await join(pair.admission[0]);
  assert.ok(Number(result.headers.get("Retry-After")) > 3600);
  await refused(result, 503, "disabled");
});

test("a seventh fresh host replacement cannot evict the registered computer", async (t) => {
  const { open, join, clock } = await runtime(t, { TEST_OBJECT_WINDOW: true });
  const [host, client] = pair.admission;
  let active;
  for (let i = 0; i < 7; i++) {
    if (i === 4) await clock(pair.now + 11000);
    const a = signed({ ...host, nonce: encode(sha256(utf8("renew" + i))) }, "pair computer");
    if (i < 6) active = await open(a);
    else await refused(join(a), 429, "limited");
  }
  await forward(await open(client), active, pair.signals[0]);
});

test("persistent local state preserves replay protection across workerd restarts", async (t) => {
  const state = mkdtempSync(joinPath(tmpdir(), "direct-state-"));
  try {
    await t.test("register", async (part) => {
      const first = await runtime(part, {}, pair.now, state);
      await first.open(pair.admission[0]);
    });
    await t.test("restart", async (part) => {
      const second = await runtime(part, { INITIAL_CLOCK: pair.now }, pair.now, state);
      await refused(second.join(pair.admission[0]), 409, "replay");
      await second.open(signed({ ...pair.admission[0], nonce: pair.admission[1].nonce }, "pair computer"));
    });
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

test("failed dial 501 stays offline with short advice and no additional source row", async (t) => {
  const { worker, join, open, mf } = await runtime(t);
  assert.equal(await (await worker.fetch("https://test.invalid/failures")).json(), 500);
  const result = await join(pair.admission[1]);
  const delay = Number(result.headers.get("Retry-After"));
  assert.ok(delay > 60 && delay <= 65);
  await refused(result, 409, "offline");
  const storage = await mf.unsafeGetDurableObjectStorage("direct", "Rendezvous", { name: "v1" });
  assert.equal((await storage.exec("SELECT id FROM windows")).length, 500);
  await open(pair.admission[0]);
  await open(pair.admission[1]);
  const busy = signed({ ...pair.admission[1], nonce: pair.admission[0].nonce }, "pair client");
  await refused(join(busy), 409, "busy");
});

test("idle registrations wake hourly even after all accounting rows expire", async (t) => {
  const { open, clock, alarm } = await runtime(t);
  const midnight = (Math.floor(reconnect.now / day) + 1) * day;
  const start = midnight - 30000;
  await clock(start);
  const host = await open(signed({ ...reconnect.admission[0], expires_at: midnight }, "reconnect computer"));
  await clock(midnight + hour);
  assert.equal(await alarm(), midnight + 2 * hour);
  const notice = event(host, "message");
  await clock(midnight + 2 * hour, "off");
  assert.equal(JSON.parse((await notice).data).error, "disabled");
});


const transferRefused = /State transfer refused/;
const managedBindings = (site) => ({ TRANSFER_SITE: site, TRANSFER_KEY: "b".repeat(64) });

async function managed(t, site, overrides = {}, role = site === "cloud" ? "active" : "standby") {
  const deployment = await runtime(t, { ...managedBindings(site), ...overrides }, pair.now - replayQuarantine);
  await deployment.transfer("provision", role);
  await deployment.clock(pair.now);
  return deployment;
}

function registration(label, at = pair.now, exchange = pair) {
  return signed({
    ...exchange.admission[0], nonce: encode(sha256(utf8("transfer " + label))), expires_at: at + 30000,
  }, exchange.admission[0].mode + " computer");
}

async function drain(source, destination) {
  const { id, packet } = await destination.transfer("prepare");
  await source.transfer("drain", packet);
  return id;
}

async function finishTransfer(source, destination, id) {
  const snapshot = await source.transfer("freeze", id);
  await destination.transfer("stage", snapshot);
  await refused(destination.join(registration("still staged")), 429, "limited");
  const receipt = await destination.transfer("activate", id);
  await source.transfer("finish", receipt);
}

test("Direct closes live registrations and preserves replay protection and quota across a round trip", { timeout: 20000 }, async (t) => {
  const setup = { DIRECT_DAILY: "18", TEST_OBJECT_WINDOW: true };
  const cloud = await managed(t, "cloud", setup);
  const vps = await managed(t, "vps", setup);
  const original = pair.admission[0];
  for (const proof of [original, registration(1), registration(2)]) {
    const prior = await cloud.open(proof);
    const ended = event(prior, "close");
    prior.close();
    await ended;
  }
  const host = await cloud.open(registration(3));
  await cloud.evict();
  const closed = event(host, "close");
  const notice = event(host, "message");
  const outbound = await drain(cloud, vps);
  assert.deepEqual(JSON.parse((await notice).data), { v: 1, error: "limited" });
  await cloud.evict();
  assert.equal((await closed).code, 1008);
  await refused(cloud.join(registration("old active")), 429, "limited");
  await finishTransfer(cloud, vps, outbound);
  await refused(vps.join(original), 409, "replay");
  await refused(vps.join(pair.admission[1], target, { "CF-Connecting-IP": "192.0.2.22" }), 409, "offline");
  const newHost = registration("vps");
  await vps.open(newHost);
  await refused(vps.join(registration("same source burst")), 429, "limited");

  // Driving an alarm on the retired instance past row expiry must leave its frozen data alone.
  const storage = await cloud.mf.unsafeGetDurableObjectStorage("direct", "Rendezvous", { name: "v1" });
  const rows = await storage.exec("SELECT * FROM windows ORDER BY id");
  assert.ok(rows.length > 0);
  await cloud.evict();
  await cloud.clock(pair.now + day + hour);
  assert.deepEqual(await storage.exec("SELECT * FROM windows ORDER BY id"), rows);
  await cloud.clock(pair.now);
  await refused(cloud.join(registration("late after eviction")), 429, "limited");

  const returned = await drain(vps, cloud);
  await finishTransfer(vps, cloud, returned);
  await refused(cloud.join(original), 409, "replay");
  await refused(cloud.join(newHost), 409, "replay");
  await refused(cloud.join(registration("same source after return")), 429, "limited");
  await cloud.open(registration("final allowance"), target, { "CF-Connecting-IP": "192.0.2.20" });
  await refused(cloud.join(registration("daily exhausted", pair.now, reconnect), target, { "CF-Connecting-IP": "192.0.2.21" }), 429, "limited");
  await cloud.open(pair.admission[1], target, { "CF-Connecting-IP": "192.0.2.20" });
  await refused(vps.join(registration("old owner after return")), 429, "limited");
});

test("Direct checks accounting records and keeps unexpired nonce guards across midnight", async (t) => {
  const cloud = await managed(t, "cloud");
  const vps = await managed(t, "vps");
  const midnight = (Math.floor(pair.now / day) + 1) * day;
  const before = registration("before UTC midnight", midnight - 1000);
  const early = registration("after UTC midnight", midnight + 1000);
  const late = registration("same UTC day later", midnight + 2000);
  for (const [time, proof] of [[midnight - 1000, before], [midnight + 1000, early], [midnight + 2000, late]]) {
    await cloud.clock(time);
    const socket = await cloud.open(proof);
    const closed = event(socket, "close");
    socket.close();
    await closed;
  }
  await vps.clock(midnight + 2000);
  const id = await drain(cloud, vps);

  const storage = await cloud.mf.unsafeGetDurableObjectStorage("direct", "Rendezvous", { name: "v1" });
  const [room] = await storage.exec("SELECT * FROM windows WHERE id LIKE 'room/%'");
  const [source] = await storage.exec("SELECT * FROM windows WHERE id LIKE 'source/%'");
  const missing = JSON.parse(room.data);
  assert.equal(missing.recent.length, 3);
  missing.recent.splice(1, 1);

  const variants = [
    ["room expiry", room, room.until + 1, room.data],
    ["source expiry", source, source.until - 1, source.data],
    ["first-hour nonce", room, room.until, JSON.stringify(missing)],
  ];
  const update = (key, until, data) => storage.exec("UPDATE windows SET until=?, data=? WHERE id=?", until, data, key);
  for (const [label, row, expiry, data] of variants) {
    await update(row.id, expiry, data);
    await assert.rejects(cloud.transfer("freeze", id), transferRefused, label);
    assert.equal((await cloud.transfer("status")).phase, "draining", label);
    assert.equal((await vps.transfer("status")).phase, "prepared", label);
    await update(row.id, row.until, row.data);
  }

  const snapshot = await cloud.transfer("freeze", id);
  await vps.transfer("stage", snapshot);
  await cloud.transfer("finish", await vps.transfer("activate", id));
  await refused(vps.join(before), 409, "replay");
  await refused(vps.join(early), 409, "replay");
  await vps.open(registration("fresh after midnight transfer", midnight + 2000));
});

for (const [caseName, override, phase] of [
  ["transfer key", { TRANSFER_KEY: "c".repeat(64) }, "drain"],
  ["rate key", { DIRECT_RATE_KEY: "c".repeat(64) }, "drain"],
  ["signed origin", { DIRECT_ORIGIN: "wss://other.example.test" }, "drain"],
  ["operating mode", { DIRECT_MODE: "drain" }, "stage"],
  ["daily allowance", { DIRECT_DAILY: "21" }, "stage"],
]) {
  test("the handoff rejects an incompatible " + caseName, async (t) => {
    const owner = await managed(t, "cloud");
    const standby = await managed(t, "vps", override);
    await owner.open(pair.admission[0]);
    const { id, packet } = await standby.transfer("prepare");
    if (phase === "drain") {
      await assert.rejects(owner.transfer("drain", packet), transferRefused);
      assert.equal((await owner.transfer("status")).phase, "active");
    } else {
      await owner.transfer("drain", packet);
      const snapshot = await owner.transfer("freeze", id);
      await assert.rejects(standby.transfer("stage", snapshot), transferRefused);
      const cancel = await standby.transfer("cancel", id);
      await standby.transfer("confirmCancel", await owner.transfer("finish", cancel));
    }
    await assert.rejects(standby.transfer("activate", id), transferRefused);
    await refused(owner.join(pair.admission[0]), 409, "replay");
  });
}

test("the old owner stays fenced across restart with or without the transfer bindings", async (t) => {
  const state = mkdtempSync(joinPath(tmpdir(), "direct-fence-"));
  try {
    await t.test("complete a handoff from a persistent store", async (part) => {
      const owner = await runtime(part, managedBindings("cloud"), pair.now - replayQuarantine, state);
      const standby = await managed(part, "vps");
      await owner.transfer("provision", "active");
      await owner.clock(pair.now);
      await owner.open(pair.admission[0]);
      await finishTransfer(owner, standby, await drain(owner, standby));
    });
    for (const bindings of [managedBindings("cloud"), { TRANSFER_SITE: "cloud" }, {}]) {
      await t.test("restart the retired store with " + Object.keys(bindings).length + " transfer bindings", async (part) => {
        const previous = await runtime(part, bindings, pair.now, state);
        await refused(previous.join(registration("old owner after restart")), 429, "limited");
        if (bindings.TRANSFER_KEY) assert.equal((await previous.transfer("status")).phase, "standby");
        else await assert.rejects(previous.transfer("status"), transferRefused);
      });
    }
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

test("a newly provisioned Direct store waits out the replay window", async (t) => {
  const owner = await runtime(t, managedBindings("cloud"), pair.now - replayQuarantine);
  await owner.transfer("provision", "active");
  await owner.clock(pair.now - 1);
  await refused(owner.join(pair.admission[0]), 429, "limited");
  await owner.clock(pair.now);
  await owner.open(pair.admission[0]);
});

test("replay storage loss with used quota waits for the UTC and rolling limits, even after a clock rollback", async (t) => {
  const midnight = (Math.floor(pair.now / day) + 1) * day;
  const lostAt = midnight - hour / 2;
  const owner = await runtime(t, { DIRECT_DAILY: "6" }, lostAt);
  await owner.open(registration("before loss", lostAt));
  await owner.worker.fetch("https://test.invalid/loss");
  await owner.evict();
  await refused(owner.join(registration("loss", lostAt)), 429, "limited");

  await owner.clock(lostAt - 2000);
  await owner.clock(lostAt + replayQuarantine);
  await refused(owner.join(registration("initial quarantine ended", lostAt + replayQuarantine)), 429, "limited");

  await owner.clock(midnight);
  await refused(owner.join(registration("UTC reset only", midnight)), 429, "limited");
  const bothExpired = lostAt + hour;
  await owner.clock(bothExpired);
  await owner.open(registration("all windows expired", bothExpired));
});

test("removing the mode disables both existing registrations and new admissions", async (t) => {
  const { worker, open, join } = await runtime(t);
  const host = await open(pair.admission[0]);
  const notice = event(host, "message");
  await worker.fetch("https://test.invalid/clock", { headers: { time: String(pair.now + 1) } });
  assert.equal(JSON.parse((await notice).data).error, "disabled");
  await refused(join(pair.admission[1]), 503, "disabled");
});
