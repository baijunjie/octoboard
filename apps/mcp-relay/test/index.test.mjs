import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { test } from "node:test";
import { CHUNK, CLOSE, CREDIT, DATA, MAX_CONTROL, MAX_STREAMS, OPEN, WINDOW, frame } from "../src/protocol.mjs";
import {
  authorityKey, binding, closeStream, expectFrame, expectIngressClose, forward, ingressKey, labelA, labelB, origin, register, registration, startRelay, stream, usageDay,
} from "./relayTestSupport.mjs";

const fixture = "test/relayRuntime.mjs";

test("two devices forward interleaved bytes across hibernation and retain no application data", async (t) => {
  const relay = await startRelay(t, { fixture });
  const authority = await relay.authority();
  const a = await register(relay, authority, labelA);
  const b = await register(relay, authority, labelB);
  const aFirst = await stream(relay, authority, a, labelA);
  const aSecond = await stream(relay, authority, a, labelA);
  const bFirst = await stream(relay, authority, b, labelB);
  const ids = new Set([aFirst.id, aSecond.id, bFirst.id]);
  assert.equal(ids.size, 3);

  const marker = "private-test-mcp-payload";
  const bytes = Buffer.concat([Buffer.from(marker), Buffer.from([0, 255, 7])]);
  await forward(aFirst, a, aFirst.id, bytes);
  await relay.evict();
  const bDown = Buffer.from([255, 0]);
  await forward(b, bFirst, bFirst.id, bDown);
  await forward(a, aSecond, aSecond.id, bytes);
  await forward(a, aFirst, aFirst.id, undefined, CREDIT);
  await forward(aSecond, a, aSecond.id, undefined, CREDIT);
  await forward(bFirst, b, bFirst.id, undefined, CREDIT);

  await closeStream(aFirst, a);
  const aDown = Buffer.from("same computer");
  const bUp = Buffer.from("other computer");
  await forward(a, aSecond, aSecond.id, aDown);
  await forward(bFirst, b, bFirst.id, bUp);
  const storage = await (await relay.worker.fetch(origin + "/__test/storage")).json();
  const aUp = bytes.length;
  const aReceived = bytes.length + aDown.length;
  assert.deepEqual(storage.rows, [
    ["relay.month", [usageDay, aUp + bUp.length, aReceived + bDown.length]],
    ["relay.usage/" + labelA, [usageDay, aUp, aReceived, aUp, aReceived]],
    ["relay.usage/" + labelB, [usageDay, bUp.length, bDown.length, bUp.length, bDown.length]],
  ]);
  const sql = await relay.storage();
  assert.deepEqual(await sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('__miniflare_do_name', '_cf_METADATA', '_cf_KV')"), []);
  const emitted = JSON.stringify([relay.logs, storage]);
  for (const forbidden of [marker, [...bytes].join(","), Buffer.from(marker).toString("base64"), authorityKey, ingressKey, "192.0.2.1"]) {
    assert.ok(!emitted.includes(forbidden), forbidden);
  }
});

test("quota exhaustion closes just the offending stream and publishes private aggregate usage", async (t) => {
  const relay = await startRelay(t, { fixture, bindings: {
    RELAY_DEVICE_DAY_BYTES: "6", RELAY_MONTH_WARN_BYTES: "12", RELAY_MONTH_MAX_BYTES: "18",
  } });
  const authority = await relay.authority();
  const a = await register(relay, authority, labelA);
  const b = await register(relay, authority, labelB);
  const first = await stream(relay, authority, a, labelA);
  const sibling = await stream(relay, authority, a, labelA);
  const unrelated = await stream(relay, authority, b, labelB);
  const metrics = async () => JSON.parse(await relay.object().testMetrics());

  await forward(first, a, first.id, Buffer.of(1, 2, 3, 4));
  await forward(a, first, first.id, Buffer.of(5, 6));
  await relay.evict();
  assert.deepEqual(await metrics(), {
    serving: true, tunnels: 2, streams: 3, month: "2026-01",
    upstream: 4, downstream: 2, charged: 12, warning: true, remaining: 6,
  });
  assert.equal((await relay.request("/metrics")).status, 404);

  // The same device cannot open another stream to evade its daily limit.
  sibling.send(frame(DATA, sibling.id, Buffer.of(7)));
  await expectIngressClose(sibling);
  await expectFrame(a, CLOSE, sibling.id);
  await forward(unrelated, b, unrelated.id, Buffer.of(8, 9));
  await forward(b, unrelated, unrelated.id, Buffer.of(10));
  b.send(frame(DATA, unrelated.id, Buffer.of(11)));
  await expectIngressClose(unrelated);
  await expectFrame(b, CLOSE, unrelated.id);
  assert.deepEqual(await metrics(), {
    serving: true, tunnels: 2, streams: 1, month: "2026-01",
    upstream: 6, downstream: 3, charged: 18, warning: true, remaining: 0,
  });

  await relay.object().testUsageTime(Date.UTC(2026, 1, 1));
  await forward(a, first, first.id, Buffer.of(12));
  assert.deepEqual(await metrics(), {
    serving: true, tunnels: 2, streams: 1, month: "2026-02",
    upstream: 0, downstream: 1, charged: 2, warning: false, remaining: 16,
  });
});

test("registration must finish for the exact host and each ingress needs its own authorization", async (t) => {
  const relay = await startRelay(t);
  const authority = await relay.authority();
  assert.equal((await relay.request("/v1/ingress/" + labelA, { Authorization: "Bearer " + ingressKey })).status, 404);

  const wrong = await relay.device(labelA);
  wrong.reply(binding(labelB));
  await wrong.closed;
  assert.equal((await authority.json()).op, "forget");

  const malformed = await relay.device(labelA);
  malformed.reply({ ...binding(labelA), public_key: ["not a byte"] });
  await malformed.closed;
  assert.equal((await authority.json()).op, "forget");

  const candidate = await relay.device(labelA);
  const route = binding(labelA);
  candidate.reply(route);
  const begin = await authority.json();
  assert.equal(begin.op, "begin");
  assert.deepEqual(begin.binding, route);
  assert.equal((await relay.request("/v1/ingress/" + labelA, { Authorization: "Bearer " + ingressKey })).status, 404);
  candidate.reply({ op: "ready", id: begin.id, hostname: route.hostname });
  await candidate.closed;
  assert.deepEqual(await authority.json(), { op: "forget", id: begin.id });

  const device = await register(relay, authority, labelA);
  const one = await stream(relay, authority, device, labelA);
  const waiting = await relay.ingress(labelA);
  const { id, stream: next, op } = await authority.json();
  assert.equal(op, "open");
  assert.equal(id, device.id);
  assert.notEqual(next, one.id);
  // A queued byte before the authority's decision must not reach the device.
  waiting.send(frame(DATA, next, Uint8Array.of(17)));
  await expectIngressClose(waiting, next);
  authority.reply({ op: "allow", id, stream: next });
  device.send(frame(DATA, one.id, Buffer.from("unrelated")));
  await expectFrame(one, DATA, one.id, Buffer.from("unrelated"));
  const another = await stream(relay, authority, device, labelA);
  await forward(another, device, another.id, Buffer.from("fresh stream"));
});

test("one computer's replacement cancels its old streams and leaves the other computer online", async (t) => {
  const relay = await startRelay(t);
  const authority = await relay.authority();
  const old = await register(relay, authority, labelA);
  const b = await register(relay, authority, labelB);
  const oldStream = await stream(relay, authority, old, labelA);
  const bStream = await stream(relay, authority, b, labelB);
  await forward(oldStream, old, oldStream.id, Buffer.from("discard with old connection"));
  const replacement = await register(relay, authority, labelA);
  await expectIngressClose(oldStream);
  assert.equal(await old.closed, 4001);
  assert.deepEqual(await authority.json(), { op: "forget", id: old.id });
  authority.reply({ op: "revoke", id: old.id });
  const fresh = await stream(relay, authority, replacement, labelA);
  assert.notEqual(fresh.id, oldStream.id);
  await forward(fresh, replacement, fresh.id, Buffer.from("first new payload"));
  await forward(b, bStream, bStream.id, Buffer.from("other computer still online"));
});

test("a newer verified device survives an older concurrent registration's delayed approval", async (t) => {
  const relay = await startRelay(t);
  const authority = await relay.authority();
  const first = await register(relay, authority, labelA);
  const before = await stream(relay, authority, first, labelA);
  const delayed = await registration(relay, authority, labelA);
  await delayed.prove();
  const newer = await registration(relay, authority, labelA);
  await relay.evict();
  await newer.prove();
  await forward(first, before, before.id, Buffer.from("active while registration is pending"));

  await newer.approve();
  assert.deepEqual(await Promise.all([first.closed, delayed.closed]), [4001, 4001]);
  await expectIngressClose(before);
  const retired = [await authority.json(), await authority.json()];
  assert.deepEqual(retired.map(({ op }) => op), ["forget", "forget"]);
  assert.deepEqual(new Set(retired.map(({ id }) => id)), new Set([first.id, delayed.id]));

  authority.reply({ op: "ready", id: delayed.id, hostname: binding(labelA).hostname });
  const latest = await stream(relay, authority, newer, labelA);
  await forward(latest, newer, latest.id, Buffer.from("only verified current device"));
});

test("revocation closes active and pending streams while new registration requires approval", async (t) => {
  const relay = await startRelay(t);
  const authority = await relay.authority();
  const a = await register(relay, authority, labelA);
  const b = await register(relay, authority, labelB);
  const aStream = await stream(relay, authority, a, labelA);
  const bStream = await stream(relay, authority, b, labelB);
  const pending = await relay.ingress(labelA);
  const request = await authority.json();
  assert.equal(request.op, "open");
  assert.equal(request.id, a.id);
  const bytes = Buffer.from("active at revocation");
  await forward(aStream, a, aStream.id, bytes);
  authority.reply({ op: "revoke", id: a.id });
  assert.equal(await a.closed, 4003);
  await Promise.all([expectIngressClose(aStream), expectIngressClose(pending, request.stream)]);
  assert.deepEqual(await authority.json(), { op: "forget", id: a.id });
  authority.reply({ op: "allow", id: a.id, stream: request.stream });
  assert.equal((await relay.request("/v1/ingress/" + labelA, { Authorization: "Bearer " + ingressKey })).status, 404);
  await register(relay, authority, labelA, false);
  await forward(b, bStream, bStream.id, Buffer.from("remaining"));
});

test("disconnect and replacement of the authority immediately invalidate dependent sockets", async (t) => {
  const relay = await startRelay(t);
  const authority = await relay.authority();
  const a = await register(relay, authority, labelA);
  const b = await register(relay, authority, labelB);
  const first = await stream(relay, authority, a, labelA);
  const second = await stream(relay, authority, b, labelB);
  const replacement = await relay.authority();
  assert.equal(await authority.closed, 4001);
  await Promise.all([a.closed, b.closed, expectIngressClose(first), expectIngressClose(second)]);
  const fresh = await register(relay, replacement, labelA);
  const active = await stream(relay, replacement, fresh, labelA);
  replacement.close();
  await Promise.all([expectIngressClose(active), fresh.closed]);
  assert.equal((await relay.request("/v1/device/" + labelA)).status, 503);
});

test("directional credits and peer windows survive eviction and overflowing a stream leaves others running", async (t) => {
  const relay = await startRelay(t);
  const authority = await relay.authority();
  const device = await register(relay, authority, labelA);
  const up = await stream(relay, authority, device, labelA);
  const down = await stream(relay, authority, device, labelA);
  const sibling = await stream(relay, authority, device, labelA);
  for (let index = 0; index < WINDOW; index++) {
    await forward(up, device, up.id, Buffer.alloc(CHUNK, index));
    await forward(device, down, down.id, Buffer.alloc(CHUNK, index + 32));
  }
  await relay.evict();
  await forward(sibling, device, sibling.id, Buffer.from("sibling progress"));
  await forward(device, up, up.id, undefined, CREDIT);
  await forward(up, device, up.id, Buffer.alloc(CHUNK, 0xea));
  up.send(frame(DATA, up.id, Uint8Array.of(99)));
  await expectIngressClose(up);
  await expectFrame(device, CLOSE, up.id);
  device.send(frame(DATA, down.id, Uint8Array.of(111)));
  await expectIngressClose(down);
  await expectFrame(device, CLOSE, down.id);
  await forward(device, sibling, sibling.id, Buffer.from("survivor"));
});

test("stream exhaustion affects only its device and capacity returns after closure", async (t) => {
  const relay = await startRelay(t);
  const authority = await relay.authority();
  const a = await register(relay, authority, labelA);
  const b = await register(relay, authority, labelB);
  const active = [];
  for (let index = 0; index < MAX_STREAMS; index++) active.push(await stream(relay, authority, a, labelA));
  const authorization = { Authorization: "Bearer " + ingressKey };
  assert.equal((await relay.request("/v1/ingress/" + labelA, authorization)).status, 429);
  const other = await stream(relay, authority, b, labelB);
  await forward(other, b, other.id, Buffer.from("available"));
  await closeStream(active[0], a);
  const freed = await stream(relay, authority, a, labelA);
  await forward(freed, a, freed.id, Buffer.from("freed slot"));
});

test("an invalid frame or excess credit cannot interfere with an independent stream", async (t) => {
  const relay = await startRelay(t);
  const authority = await relay.authority();
  const device = await register(relay, authority, labelA);
  const excess = await stream(relay, authority, device, labelA);
  const healthy = await stream(relay, authority, device, labelA);
  excess.send(frame(CREDIT, excess.id));
  await expectFrame(excess, CLOSE, excess.id);
  assert.equal(await excess.closed, 4000);
  await expectFrame(device, CLOSE, excess.id);

  const invalid = await stream(relay, authority, device, labelA);
  invalid.send(frame(DATA, healthy.id, Uint8Array.of(7)));
  await expectIngressClose(invalid);
  await expectFrame(device, CLOSE, invalid.id);

  const tooLarge = await stream(relay, authority, device, labelA);
  tooLarge.send(frame(DATA, tooLarge.id, new Uint8Array(CHUNK + 1)));
  await expectIngressClose(tooLarge);
  await expectFrame(device, CLOSE, tooLarge.id);

  const malformed = await relay.device(labelB);
  malformed.send("x".repeat(MAX_CONTROL + 1));
  await malformed.closed;
  assert.equal((await authority.json()).op, "forget");
  await forward(healthy, device, healthy.id, Buffer.from("still available"));
});

test("pending admission expires on its alarm and leaves established streams usable without another alarm", async (t) => {
  const relay = await startRelay(t, { fixture });
  const authority = await relay.authority();
  const device = await register(relay, authority, labelA);
  const active = await stream(relay, authority, device, labelA);
  // Drain the alarm left by successful setup before arranging a pending stream.
  const expire = async () => assert.equal((await relay.worker.fetch(origin + "/__test/expire")).status, 204);
  await expire();
  const pending = await relay.ingress(labelA);
  const { op, id, stream: late } = await authority.json();
  assert.equal(op, "open");
  assert.equal(id, device.id);
  await relay.evict();
  await expire();
  await expectIngressClose(pending, late);
  authority.reply({ op: "allow", id, stream: late });
  await forward(active, device, active.id, Buffer.from("live after pending expired"));
  const state = await (await relay.worker.fetch(origin + "/__test/storage")).json();
  assert.equal(state.alarm, null);
});

test("a pending stream never receives device data until its own OPEN acknowledgement", async (t) => {
  const relay = await startRelay(t);
  const authority = await relay.authority();
  const device = await register(relay, authority, labelA);
  const pending = await relay.ingress(labelA);
  const { stream: id } = await authority.json();
  authority.reply({ op: "allow", id: device.id, stream: id });
  await expectFrame(device, OPEN, id);
  device.send(frame(DATA, id, Uint8Array.of(99)));
  await expectIngressClose(pending, id);
  await expectFrame(device, CLOSE, id);
  const next = await stream(relay, authority, device, labelA);
  await forward(device, next, next.id, Buffer.from("new session"));
});
