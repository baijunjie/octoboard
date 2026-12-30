import assert from "node:assert/strict";
import { test } from "node:test";
import { TransferChannel } from "../transfer/envelope.mjs";
import { Ownership } from "../transfer/ownership.mjs";

const REFUSED = { message: "State transfer refused" };
const initialScope = { service: "test", deployment: "example", schema: 1, secret: new Uint8Array(32).fill(25) };

function replica(site, peer) {
  let control = new Map();
  let records = { claims: [], revocations: [] };
  let settled = true;
  let restoreFault = null;
  const config = { ...initialScope, site, peer };
  const storage = {
    kv: {
      get: (key) => structuredClone(control.get(key)),
      put: (key, value) => { control.set(key, structuredClone(value)); },
    },
    transactionSync(action) {
      const before = { control: structuredClone(control), records: structuredClone(records), settled };
      try {
        return action();
      } catch (error) {
        ({ control, records, settled } = before);
        throw error;
      }
    },
  };
  const adapter = {
    sections: ["claims", "revocations"],
    settled: () => settled,
    read: () => structuredClone(records),
    valid: (value) => Object.values(value).every((rows) => rows.every((row) => typeof row === "string")),
    restore(value) {
      if (restoreFault === "mutate-input") value.claims[0] = "wrong input record";
      records = structuredClone(value);
      if (restoreFault === "throw") throw new Error("synthetic private record");
      if (restoreFault === "alter") records.claims[0] = "different record";
    },
  };
  const reopen = (override = {}, adapterOverride = {}) => new Ownership(storage, { ...config, ...override }, { ...adapter, ...adapterOverride });
  return {
    reopen,
    control: reopen(),
    channel: new TransferChannel(config),
    records: adapter.read,
    changeRestore: (fault) => { restoreFault = fault; },
    claim: (value) => { records.claims.push(value); },
    revoke: (value) => { records.revocations.push(value); },
    unsettled: (value) => { settled = !value; },
  };
}

function transfer() {
  const a = replica("vps", "cloud");
  const b = replica("cloud", "vps");
  a.control.provision("active");
  b.control.provision("standby");
  return { a, b };
}

async function stage(a, b) {
  const { id, packet } = await b.control.prepare();
  await a.control.drain(packet);
  const snapshot = await a.control.freeze(id);
  await b.control.stage(snapshot);
  return { id, packet, snapshot };
}

test("the authority survives reopening and requires explicit exclusive provisioning", () => {
  const replicaA = replica("vps", "cloud");
  assert.throws(() => replicaA.control.status(), REFUSED);
  assert.throws(() => replicaA.control.write(() => {}), REFUSED);
  replicaA.control.provision("active");
  assert.equal(replicaA.reopen().status().phase, "active");
  assert.throws(() => replicaA.reopen().provision("standby"), REFUSED);
  assert.throws(() => replicaA.reopen({ deployment: "other" }).status(), REFUSED);
});

test("an asynchronous mutation or adapter callback is rejected before it runs", () => {
  const { a } = transfer();
  let ran = false;
  const asynchronous = async () => { ran = true; a.claim("unfenced"); };
  assert.throws(() => a.control.write(asynchronous), REFUSED);
  for (const callback of ["settled", "valid", "read", "restore"]) {
    assert.throws(() => a.reopen({}, { [callback]: asynchronous }), REFUSED);
  }
  assert.equal(ran, false);
  assert.deepEqual(a.records(), { claims: [], revocations: [] });
});

test("drain permits revocation and settling old work, then freeze fences mutations", async () => {
  const { a, b } = transfer();
  a.control.write(() => a.claim("accepted"));
  a.control.write(() => a.unsettled(true));
  const { id, packet } = await b.control.prepare();
  await a.control.drain(packet);
  assert.throws(() => a.control.write(() => a.claim("late")), REFUSED);
  assert.throws(() => b.control.write(() => b.claim("too soon")), REFUSED);
  await assert.rejects(a.control.freeze(id), REFUSED);
  a.control.write(() => a.revoke("authorized grant"), { duringDrain: true });
  a.control.write(() => a.unsettled(false), { duringDrain: true });
  const snapshot = await a.control.freeze(id);
  assert.throws(() => a.reopen().write(() => a.revoke("after freeze"), { duringDrain: true }), REFUSED);
  await b.control.stage(snapshot);
  assert.throws(() => b.reopen().write(() => b.claim("staged but inactive")), REFUSED);
  assert.deepEqual(b.records(), { claims: ["accepted"], revocations: ["authorized grant"] });
});

test("a damaged, partial or incompatible snapshot does not change the inactive deployment", async () => {
  const { a, b } = transfer();
  a.control.write(() => a.claim("accepted"));
  const { id, packet } = await b.control.prepare();
  await a.control.drain(packet);
  const snapshot = await a.control.freeze(id);
  const data = await b.channel.open("snapshot", snapshot);
  for (const modified of [
    { ...data, coverage: [["claims", 2], ["revocations", 0]] },
    { ...data, coverage: [["claims", 1]], records: { claims: ["accepted"] } },
    { ...data, records: { claims: [1], revocations: [] } },
    { ...data, id: "33333333-4444-4555-8666-777777777777" },
    { ...data, epoch: data.epoch + 1 },
  ]) {
    await assert.rejects(b.control.stage(await a.channel.seal("snapshot", modified)), REFUSED);
    assert.deepEqual(b.records(), { claims: [], revocations: [] });
    assert.equal(b.reopen().status().phase, "prepared");
  }
  await assert.rejects(b.control.stage(snapshot.subarray(0, snapshot.length - 1)), REFUSED);
  assert.equal(a.reopen().status().phase, "frozen");
  assert.equal(b.control.status().phase, "prepared");
  await b.control.stage(snapshot);
  assert.deepEqual(b.records(), { claims: ["accepted"], revocations: [] });
});

test("restoring is atomic when an adapter throws or restores different content", async () => {
  const { a, b } = transfer();
  a.control.write(() => a.claim("accepted"));
  const { id, packet } = await b.control.prepare();
  await a.control.drain(packet);
  const snapshot = await a.control.freeze(id);
  for (const fault of ["throw", "alter", "mutate-input"]) {
    b.changeRestore(fault);
    await assert.rejects(b.reopen().stage(snapshot), REFUSED);
    assert.deepEqual(b.records(), { claims: [], revocations: [] });
    assert.equal(b.reopen().status().phase, "prepared");
  }
  b.changeRestore(null);
  await b.reopen().stage(snapshot);
  assert.deepEqual(b.records(), { claims: ["accepted"], revocations: [] });
});

test("retries after lost replies preserve one decision across reopened replicas", async () => {
  const { a, b } = transfer();
  const { id, packet } = await b.control.prepare();
  const retried = await b.reopen().prepare();
  assert.equal(retried.id, id);
  await a.control.drain(packet);
  await a.reopen().drain(retried.packet);
  const snapshot = await a.control.freeze(id);
  await b.control.stage(snapshot);
  b.changeRestore("throw");
  await b.reopen().stage(await a.reopen().freeze(id));
  const changed = await b.channel.open("snapshot", snapshot);
  changed.records.claims.push("different snapshot");
  changed.coverage.find(([section]) => section === "claims")[1] += 1;
  await assert.rejects(b.reopen().stage(await a.channel.seal("snapshot", changed)), REFUSED);
  await b.control.decide(id, "activate");
  await assert.rejects(b.reopen().decide(id, "cancel"), REFUSED);
  const activation = await b.reopen().decide(id, "activate");
  assert.throws(() => a.reopen().write(() => a.claim("first writer stayed fenced")), REFUSED);
  b.reopen().write(() => b.claim("new writer"));
  await a.control.finish(activation);
  await a.reopen().finish(activation);
  assert.deepEqual(b.records(), { claims: ["new writer"], revocations: [] });
});

test("cancelling a staged handoff fences the destination before the source can resume", async () => {
  const { a, b } = transfer();
  const { id, snapshot } = await stage(a, b);
  assert.throws(() => a.reopen().write(() => a.claim("before receipt")), REFUSED);
  await b.control.decide(id, "cancel");
  await assert.rejects(b.reopen().decide(id, "activate"), REFUSED);
  assert.throws(() => b.reopen().write(() => b.claim("cancelled")), REFUSED);
  await assert.rejects(b.reopen().prepare(), REFUSED);
  await a.reopen().finish(await b.reopen().decide(id, "cancel"));
  a.control.write(() => a.revoke("after cancellation"));
  const resumed = await a.reopen().finish(await b.reopen().decide(id, "cancel"));
  await b.control.confirmCancel(resumed);
  assert.equal(b.control.status().phase, "standby");
  assert.throws(() => b.control.write(() => b.claim("old destination")), REFUSED);

  const next = await stage(a, b);
  assert.notEqual(next.id, id);
  await assert.rejects(b.control.stage(snapshot), REFUSED);
  await assert.rejects(b.control.confirmCancel(resumed), REFUSED);
  assert.deepEqual(b.records(), { claims: [], revocations: ["after cancellation"] });
});

test("reversing an activated transfer preserves new writes and rejects old exports and receipts", async () => {
  const { a, b } = transfer();
  a.control.write(() => a.claim("original claim"));
  const out = await stage(a, b);
  const active = await b.control.decide(out.id, "activate");
  await a.control.finish(active);
  b.control.write(() => b.revoke("new revocation"));
  b.control.write(() => b.claim("new claim"));

  const back = await stage(b, a);
  const returned = await a.control.decide(back.id, "activate");
  await b.control.finish(returned);
  await assert.rejects(a.reopen().stage(out.snapshot), REFUSED);
  await assert.rejects(a.reopen().finish(active), REFUSED);
  await assert.rejects(b.reopen().decide(out.id, "activate"), REFUSED);
  assert.throws(() => b.reopen().write(() => b.claim("late old writer")), REFUSED);
  assert.deepEqual(a.records(), { claims: ["original claim", "new claim"], revocations: ["new revocation"] });
});
