import { DurableObject } from "cloudflare:workers";
import { ledger } from "../fixture/ledger.mjs";
import { TransferChannel } from "../transfer/envelope.mjs";

const scope = {
  service: "synthetic-ledger",
  deployment: "disposable",
  schema: 1,
  secret: new Uint8Array(32).fill(34),
};

const configuration = (site) => ({ ...scope, site, peer: site === "cloud" ? "vps" : "cloud" });

class Replica extends DurableObject {
  run(site, family, method, args) {
    const { ownership, ...operations } = ledger(this.ctx.storage, configuration(site));
    const target = family === "ownership" ? ownership : operations;
    return target[method](...args);
  }
}

export class CloudReplica extends Replica {}
export class VpsReplica extends Replica {}

function equal(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(label + " got " + JSON.stringify(actual));
}

async function refused(action, label) {
  try {
    await action();
  } catch (error) {
    equal(error.message, "State transfer refused", label);
    return;
  }
  throw new Error(label + " unexpectedly succeeded");
}

function endpoint(site, binding) {
  const stub = binding.getByName("ledger");
  return {
    transfer: (method, ...args) => stub.run(site, "ownership", method, args),
    run: (method, ...args) => stub.run(site, "ledger", method, args),
  };
}

async function prepare(cloud, vps) {
  await cloud.transfer("provision", "active");
  await vps.transfer("provision", "standby");
  equal(await cloud.run("claim", "first"), true, "source accepts a claim");
  await cloud.run("pending", true);

  const { id, packet } = await vps.transfer("prepare");
  await cloud.transfer("drain", packet);
  await refused(() => cloud.run("claim", "during-drain"), "draining source cannot accept a claim");
  await refused(() => cloud.run("alarm"), "new alarm work stays fenced during drain");
  await refused(() => cloud.transfer("freeze", id), "unfinished work blocks freeze");
  await cloud.run("revoke", "earlier-grant");
  await cloud.run("pending", false);
  const content = await cloud.transfer("freeze", id);
  await vps.transfer("stage", content);
  await refused(() => cloud.run("revoke", "during-freeze"), "late source revocation is fenced");
  await refused(() => vps.run("claim", "during-stage"), "staged destination is a nonwriter");
}

async function cutover(cloud, vps) {
  const frozen = await cloud.transfer("status");
  const staged = await vps.transfer("status");
  equal([frozen.phase, staged.phase, frozen.id], ["frozen", "staged", staged.id], "freeze and stage survive restart");
  equal(await vps.run("read"), {
    claims: [["first", 1]],
    revocations: [["earlier-grant", 1]],
    replay: [["first", 1]],
    usage: [["calls", 1]],
  }, "staged records survived restart");

  const receipt = await vps.transfer("decide", staged.id, "activate");
  await refused(() => cloud.run("alarm"), "old alarm remains fenced without a delivered receipt");
  equal(await vps.run("claim", "first"), false, "transferred claim is not replayed");
  equal(await vps.run("claim", "second"), true, "new owner accepts a claim");
  await vps.run("revoke", "newer-grant");
  await cloud.transfer("finish", receipt);

  const reverse = await cloud.transfer("prepare");
  await vps.transfer("drain", reverse.packet);
  await cloud.transfer("stage", await vps.transfer("freeze", reverse.id));
  await vps.transfer("finish", await cloud.transfer("decide", reverse.id, "activate"));
  await refused(() => vps.run("alarm"), "former destination cannot write after return");
  await refused(() => cloud.transfer("finish", receipt), "old activation receipt cannot change new ownership");
  equal(await cloud.run("claim", "second"), false, "claim accepted by new owner survives reverse transfer");
  equal(await cloud.run("read"), {
    claims: [["first", 1], ["second", 1]],
    revocations: [["earlier-grant", 1], ["newer-grant", 1]],
    replay: [["first", 1], ["second", 1]],
    usage: [["calls", 2]],
  }, "returning writer owns the latest complete state");
}

async function inconsistent(cloud, vps) {
  await cloud.transfer("provision", "active");
  await vps.transfer("provision", "standby");
  equal(await cloud.run("claim", "first"), true, "source accepts a claim");
  const { id, packet } = await vps.transfer("prepare");
  await cloud.transfer("drain", packet);
  const snapshot = await cloud.transfer("freeze", id);
  const correct = await new TransferChannel(configuration("vps")).open("snapshot", snapshot);
  const sender = new TransferChannel(configuration("cloud"));

  const variants = [
    ["a replay guard for an unrelated claim", { replay: [["other", 1]] }],
    ["a wrong usage count", { usage: [["calls", 2]] }],
  ];
  const rejectVariants = async () => {
    const status = await vps.transfer("status");
    const records = await vps.run("read");
    for (const [label, replacement] of variants) {
      const invalid = await sender.seal("snapshot", { ...correct, records: { ...correct.records, ...replacement } });
      await refused(() => vps.transfer("stage", invalid), label);
      equal(await vps.run("read"), records, "bad snapshot preserves records");
      equal(await vps.transfer("status"), status, "bad snapshot preserves authority");
    }
  };

  await rejectVariants();
  await vps.transfer("stage", snapshot);
  await rejectVariants();
  await vps.transfer("stage", snapshot);
  equal(await vps.run("read"), correct.records, "valid snapshot transfers all records");
  equal((await vps.transfer("status")).phase, "staged", "valid import retains staged authority");
  await refused(() => vps.run("claim", "before activation"), "staged destination cannot write");
}

export default {
  async test(_controller, env) {
    const cloud = endpoint("cloud", env.CLOUD);
    const vps = endpoint("vps", env.VPS);
    if (env.TRANSFER_PHASE === "prepare") await prepare(cloud, vps);
    else if (env.TRANSFER_PHASE === "cutover") await cutover(cloud, vps);
    else if (env.TRANSFER_PHASE === "inconsistent") await inconsistent(cloud, vps);
    else throw new Error("Unexpected test phase");
  },
};
