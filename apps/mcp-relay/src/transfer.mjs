import { serviceOwner } from "../../../packages/worker-runtime/transfer/service.mjs";
import { configured } from "./edge.mjs";
import { readUsage, restoreUsage, validUsage } from "./usage.mjs";

const frozen = "relay.controls";

async function fingerprint(values) {
  const bytes = new TextEncoder().encode(JSON.stringify(values));
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))));
}

// The authority and the application grants stay in place. Compare admission
// policy on both sides without moving any key, socket or pending request.
export async function relayOwner(ctx, env, settled, limits) {
  const name = "v1";
  if (!configured(env) || !ctx.id.equals(env.RELAY.idFromName(name))) throw new Error("Invalid relay");
  const { storage } = ctx;
  const { kv } = storage;
  const scope = { service: "mcp-relay", schema: 1 };
  let controls;
  if (env.TRANSFER_SITE != null || env.TRANSFER_KEY != null) {
    if ([env.AUTHORITY_KEY, env.INGRESS_KEY].includes(env.TRANSFER_KEY)) throw new Error("Invalid transfer key");
    scope.deployment = await fingerprint([name, env.RELAY_ORIGIN, env.RELAY_ZONE]);
    const access = [env.AUTHORITY_KEY, env.INGRESS_KEY];
    controls = await fingerprint([access, limits]);
  }
  return serviceOwner(storage, env, scope, {
    sections: ["controls", "month", "devices"],
    settled,
    finalize() {
      kv.put(frozen, controls);
    },
    read() {
      return { controls: [kv.get(frozen)], ...readUsage(kv) };
    },
    valid(records) {
      return records.controls.length === 1 && records.controls[0] === controls && validUsage(records);
    },
    restore(records) {
      restoreUsage(kv, records);
      kv.put(frozen, controls);
    },
  });
}
