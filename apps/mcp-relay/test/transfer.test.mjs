import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DATA, frame } from "../src/protocol.mjs";
import {
  authorityKey, expectIngressClose, forward, ingressKey, labelA, labelB, origin,
  register, registration, relayVars, startRelay, stream, usageDay,
} from "./relayTestSupport.mjs";

const fixture = "test/relayRuntime.mjs";
const transferKey = "3".repeat(64);
const refused = /State transfer refused/;

async function managed(t, site, bindings = {}, persistence) {
  return startRelay(t, {
    fixture, persistence, bindings: { TRANSFER_SITE: site, TRANSFER_KEY: transferKey, ...bindings },
  });
}

async function phase(relay, expected) {
  assert.equal((await relay.transfer("status")).phase, expected);
}

async function assertRefused(response, status) {
  const result = await response;
  assert.equal(result.status, status);
  assert.equal(result.headers.get("Cache-Control"), "no-store");
  assert.equal(result.headers.get("Location"), null);
}

const authority = (relay) => relay.request("/v1/authority", { Authorization: "Bearer " + authorityKey });
const ingress = (relay, label) => relay.request("/v1/ingress/" + label, { Authorization: "Bearer " + ingressKey });

async function prepare(source, destination) {
  const { id, packet } = await destination.transfer("prepare");
  assert.equal((await destination.transfer("prepare")).id, id);
  await source.transfer("drain", packet);
  await source.transfer("drain", packet);
  return id;
}

async function stage(source, destination, id) {
  await destination.transfer("stage", await source.transfer("freeze", id));
  await destination.transfer("stage", await source.transfer("freeze", id));
  await phase(destination, "staged");
}

async function activate(source, destination, id) {
  await source.transfer("finish", await destination.transfer("activate", id));
  await source.transfer("finish", await destination.transfer("activate", id));
  await phase(source, "standby");
  await phase(destination, "active");
}

async function cancel(source, destination, id) {
  const receipt = await destination.transfer("cancel", id);
  await destination.transfer("confirmCancel", await source.transfer("finish", receipt));
  await phase(source, "active");
  await phase(destination, "standby");
}

async function snapshot(relay) {
  const result = await relay.worker.fetch(origin + "/__test/storage");
  assert.equal(result.status, 200);
  return result.json();
}

function usage(view) {
  return view.rows.filter(([key]) => key === "relay.month" || key.startsWith("relay.usage/"));
}

const month = (up, down) => ["relay.month", [usageDay, up, down]];
const device = (label, up, down) => ["relay.usage/" + label, [usageDay, up, down, up, down]];

test("secure handoff moves usage, ends live and pending routes, and fences the old site after hibernation and rollback", async (t) => {
  const vps = await managed(t, "vps");
  const cloud = await managed(t, "cloud");
  await assertRefused(authority(vps), 503);
  await assert.rejects(vps.transfer("status"), refused);
  await vps.transfer("provision", "active");
  await cloud.transfer("provision", "standby");
  await assert.rejects(cloud.transfer("provision", "active"), refused);
  await assertRefused(authority(cloud), 503);

  const originalAuthority = await vps.authority();
  const a = await register(vps, originalAuthority, labelA);
  const b = await register(vps, originalAuthority, labelB);
  const first = await stream(vps, originalAuthority, a, labelA);
  const second = await stream(vps, originalAuthority, b, labelB);
  await forward(first, a, first.id, Buffer.of(1, 2, 3));
  await forward(a, first, first.id, Buffer.of(4, 5));
  await forward(second, b, second.id, Buffer.of(6, 7, 8, 9));
  await forward(b, second, second.id, Buffer.of(10));
  const late = await registration(vps, originalAuthority, labelA);
  await late.prove();
  await vps.evict();
  const out = await prepare(vps, cloud);
  await Promise.all([originalAuthority.closed, a.closed, b.closed, late.closed, expectIngressClose(first), expectIngressClose(second)]);
  await phase(vps, "draining");
  await assertRefused(authority(vps), 503);
  await stage(vps, cloud, out);
  await assertRefused(authority(cloud), 503);
  await activate(vps, cloud, out);
  await assert.rejects(cloud.transfer("cancel", out), refused);
  const firstUsage = [month(7, 3), device(labelA, 3, 2), device(labelB, 4, 1)];
  assert.deepEqual(usage(await snapshot(cloud)), firstUsage);
  await vps.evict();
  assert.equal(await vps.object().testAlarm(), null);
  assert.deepEqual(usage(await snapshot(vps)), firstUsage);
  await assertRefused(authority(vps), 503);

  const currentAuthority = await cloud.authority();
  const aCloud = await register(cloud, currentAuthority, labelA);
  await assertRefused(ingress(cloud, labelB), 404);
  await register(cloud, currentAuthority, labelB, false);
  const fresh = await stream(cloud, currentAuthority, aCloud, labelA);
  assert.notEqual(fresh.id, first.id);
  // An old stream ID cannot address the new connection.
  aCloud.send(frame(DATA, first.id, Uint8Array.of(99)));
  await forward(aCloud, fresh, fresh.id, Buffer.of(11, 12, 13, 14, 15));
  const back = await prepare(cloud, vps);
  await expectIngressClose(fresh);
  await stage(cloud, vps, back);
  await activate(cloud, vps, back);
  await assertRefused(authority(cloud), 503);
  assert.deepEqual(usage(await snapshot(vps)), [month(7, 8), device(labelA, 3, 7), device(labelB, 4, 1)]);
  const restoredAuthority = await vps.authority();
  await register(vps, restoredAuthority, labelB, false);
  const aVps = await register(vps, restoredAuthority, labelA);
  const returned = await stream(vps, restoredAuthority, aVps, labelA);
  await forward(aVps, returned, returned.id, Buffer.of(16));
});

test("the relay refuses transfer tickets for another origin or transfer key", async (t) => {
  const vps = await managed(t, "vps");
  await vps.transfer("provision", "active");
  for (const bindings of [
    { RELAY_ORIGIN: "wss://other.test" },
    { TRANSFER_KEY: "4".repeat(64) },
  ]) {
    const cloud = await managed(t, "cloud", bindings);
    await cloud.transfer("provision", "standby");
    const { id, packet } = await cloud.transfer("prepare");
    await assert.rejects(vps.transfer("drain", packet), refused);
    await phase(vps, "active");
    await assert.rejects(cloud.transfer("activate", id), refused);
  }
  await vps.authority();
});

test("old HTTPS relay objects cannot provision or receive state transfers", async (t) => {
  const relay = await managed(t, "vps");
  const old = await managed(t, "cloud", { RELAY_MODE: "compatibility", COMPAT_DEVICES: labelA });
  await relay.transfer("provision", "active");
  await assert.rejects(relay.transfer("provision", "active", "compatibility-v1"), refused);
  await assert.rejects(old.transfer("provision", "standby", "compatibility-v1"), refused);
  await assert.rejects(old.transfer("provision", "standby"), refused);
  await assert.rejects(old.transfer("prepare", undefined, "compatibility-v1"), refused);
  await phase(relay, "active");
});

test("an inconsistent usage snapshot never becomes active and a retry preserves the original counts", async (t) => {
  const vps = await managed(t, "vps");
  const cloud = await managed(t, "cloud");
  await vps.transfer("provision", "active");
  await cloud.transfer("provision", "standby");
  const verifier = await vps.authority();
  const peer = await register(vps, verifier, labelA);
  const flow = await stream(vps, verifier, peer, labelA);
  await forward(flow, peer, flow.id, Buffer.of(42));
  const out = await prepare(vps, cloud);
  await vps.object().testUsage("relay.month", [usageDay, 2, 0]);
  await assert.rejects(vps.transfer("freeze", out), refused);
  await phase(vps, "draining");
  await assert.rejects(cloud.transfer("activate", out), refused);
  await vps.object().testUsage("relay.month", [usageDay, 1, 0]);
  const packet = await vps.transfer("freeze", out);
  packet[packet.length - 1] ^= 1;
  await assert.rejects(cloud.transfer("stage", packet), refused);
  await stage(vps, cloud, out);
  await activate(vps, cloud, out);
  assert.deepEqual(usage(await snapshot(cloud)), [month(1, 0), device(labelA, 1, 0)]);
});

for (const [mismatch, bindings] of [
  ["transfer budget", { RELAY_MONTH_MAX_BYTES: String(Number(relayVars.RELAY_MONTH_MAX_BYTES) + 2) }],
  ["ingress credential", { INGRESS_KEY: "4".repeat(64) }],
]) {
  test("a different " + mismatch + " refuses the handoff and leaves source usage recoverable", async (t) => {
    const vps = await managed(t, "vps");
    const cloud = await managed(t, "cloud", bindings);
    await vps.transfer("provision", "active");
    await cloud.transfer("provision", "standby");
    const verifier = await vps.authority();
    const before = await register(vps, verifier, labelA);
    const client = await stream(vps, verifier, before, labelA);
    await forward(client, before, client.id, Buffer.of(23));
    const out = await prepare(vps, cloud);
    await expectIngressClose(client);
    const frozen = await vps.transfer("freeze", out);
    await assert.rejects(cloud.transfer("stage", frozen), refused);
    await assert.rejects(cloud.transfer("activate", out), refused);
    await assertRefused(authority(vps), 503);
    await assertRefused(authority(cloud), 503);
    await cancel(vps, cloud, out);
    assert.deepEqual(usage(await snapshot(vps)), [month(1, 0), device(labelA, 1, 0)]);
    const resumedAuthority = await vps.authority();
    const resumed = await register(vps, resumedAuthority, labelA);
    const fresh = await stream(vps, resumedAuthority, resumed, labelA);
    await forward(resumed, fresh, fresh.id, Buffer.of(24));
    assert.deepEqual(usage(await snapshot(vps)), [month(1, 1), device(labelA, 1, 1)]);
  });
}

test("the retired site stays fenced across restart with missing transfer bindings", async (t) => {
  const persistence = mkdtempSync(join(tmpdir(), "octoboard-relay-fence-"));
  try {
    await t.test("move from persistent state", async (part) => {
      const vps = await managed(part, "vps", {}, persistence);
      const cloud = await managed(part, "cloud");
      await vps.transfer("provision", "active");
      await cloud.transfer("provision", "standby");
      const out = await prepare(vps, cloud);
      await stage(vps, cloud, out);
      await activate(vps, cloud, out);
    });
    await t.test("a different configuration cannot reopen the old site", async (part) => {
      const replay = await startRelay(part, { fixture, persistence });
      await assertRefused(authority(replay), 503);
      await assert.rejects(replay.transfer("provision", "active"), refused);
    });
  } finally {
    rmSync(persistence, { recursive: true, force: true });
  }
});
