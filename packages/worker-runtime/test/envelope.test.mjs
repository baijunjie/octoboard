import assert from "node:assert/strict";
import { test } from "node:test";
import { TransferChannel } from "../transfer/envelope.mjs";

const configuration = {
  service: "relay",
  deployment: "disposable",
  schema: 3,
  site: "cloud",
  peer: "vps",
  secret: new Uint8Array(32).fill(41),
};
const reverse = { ...configuration, site: configuration.peer, peer: configuration.site };
const receipt = {
  epoch: 5,
  id: "33333333-4444-4555-8666-777777777777",
  records: { revocations: [["synthetic-record", 1]] },
};

test("the channel carries an authenticated envelope in either direction", async () => {
  const source = new TransferChannel(configuration);
  const destination = new TransferChannel(reverse);
  const snapshot = await source.seal("snapshot", receipt);
  assert.ok(!new TextDecoder().decode(snapshot).includes("synthetic-record"));
  assert.deepEqual(await destination.open("snapshot", snapshot), receipt);
  const response = { id: receipt.id, epoch: receipt.epoch, choice: "activate" };
  assert.deepEqual(await source.open("decision", await destination.seal("decision", response)), response);
});

test("receivers refuse wrong service, deployment, schema, direction, key or operation", async () => {
  const packet = await new TransferChannel(configuration).seal("snapshot", receipt);
  for (const variant of [
    { ...reverse, service: "push" },
    { ...reverse, deployment: "other" },
    { ...reverse, schema: 4 },
    { ...reverse, site: "other" },
    { ...reverse, peer: "other" },
    { ...reverse, secret: new Uint8Array(32).fill(16) },
    configuration,
  ]) {
    await assert.rejects(new TransferChannel(variant).open("snapshot", packet), { message: "State transfer refused" });
  }
  await assert.rejects(new TransferChannel(reverse).open("decision", packet), { message: "State transfer refused" });
});

test("damaged packets and authenticated messages without a valid ticket are safely refused", async () => {
  const source = new TransferChannel(configuration);
  const destination = new TransferChannel(reverse);
  const packet = await source.seal("snapshot", receipt);
  const changed = packet.slice();
  changed[changed.length - 1] ^= 1;
  for (const invalid of [changed, packet.subarray(0, packet.length - 1), new Uint8Array(), "synthetic-record"]) {
    await assert.rejects(destination.open("snapshot", invalid), { message: "State transfer refused" });
  }
  for (const message of [{ ...receipt, epoch: 0 }, { ...receipt, epoch: "5" }, { ...receipt, id: "invalid" }]) {
    const invalid = await source.seal("snapshot", message);
    await assert.rejects(destination.open("snapshot", invalid), { message: "State transfer refused" });
  }
});

test("an envelope only accepts a distinct peer, supported scope and a full-length key", () => {
  for (const override of [{ peer: configuration.site }, { deployment: "" }, { schema: 0 }, { secret: new Uint8Array(31) }]) {
    assert.throws(() => new TransferChannel({ ...configuration, ...override }), { message: "State transfer refused" });
  }
});
