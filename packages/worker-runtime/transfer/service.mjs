import { Ownership } from "./ownership.mjs";
import { requireTransfer } from "./envelope.mjs";

// Existing single-site deployments may opt in once. A missing binding must never release an existing fence.
export function serviceOwner(storage, env, scope, adapter) {
  const { TRANSFER_SITE: site, TRANSFER_KEY: key } = env;
  // An unset workerd environment binding is null. Workers omits the property.
  if (site == null && key == null && !Ownership.provisioned(storage)) return;
  requireTransfer(site === "cloud" || site === "vps");
  requireTransfer(typeof key === "string" && /^[0-9a-f]{64}$/.test(key));
  return new Ownership(storage, {
    ...scope, site, peer: site === "cloud" ? "vps" : "cloud",
    secret: Uint8Array.from(key.match(/../g), (value) => parseInt(value, 16)),
  }, adapter);
}

// Only reachable over a trusted object binding. Keep business writes and callbacks out of the RPC vocabulary.
export function transfer(owner, command, value) {
  switch (command) {
    case "status": return owner.status();
    case "provision": return owner.provision(value);
    case "prepare": return owner.prepare();
    case "drain": return owner.drain(value);
    case "freeze": return owner.freeze(value);
    case "stage": return owner.stage(value);
    case "activate":
    case "cancel": return owner.decide(value, command);
    case "finish": return owner.finish(value);
    case "confirmCancel": return owner.confirmCancel(value);
    default: throw new Error("State transfer refused");
  }
}
