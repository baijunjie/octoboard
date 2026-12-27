import examples from "../../../../contracts/direct/v1/management.json";
import type { DirectClient, DirectDevice, DirectResult } from "../protocol";
import { OFFICIAL_ORIGIN } from "../settings/directManager";
import { applyDaemonEvent } from "../store";
import type { FixtureContext, Handlers } from "./fixtureContext";

export interface DirectFixture {
  enabled: boolean;
  origin?: string;
  unavailable?: boolean;
  state?: "loading" | "connecting" | "readError" | "expired" | "full";
  devices: DirectDevice[];
  client?: DirectClient;
}

/** The reserved example.org invitation is never usable. Only its display deadline moves. */
export function directReply({ scenario, store, fail }: FixtureContext): Handlers["direct"] {
  const config = scenario.direct;
  let enabled = config?.enabled ?? false;
  let devices = config?.devices ?? [];
  let revision = examples.status.result.revision;
  let sequence = 2;
  let expires = 0;
  const reply = (result: DirectResult) => ({ type: "direct_result" as const, id: null, result });
  return ({ operation }) => {
    if (!config || !store.getState().host?.direct_access) return fail({ params: {}, code: "direct_forbidden", message: "Unavailable" });
    if ("revision" in operation && operation.revision !== revision) return fail({ params: {}, code: "direct_stale", message: "Stale" });
    if ("pairing" in operation && (!expires || operation.pairing !== examples.invitation.result.pairing)) return fail(examples.failed);
    const client = config.client;
    switch (operation.kind) {
      case "status":
        if (config.state === "loading") return new Promise<never>(() => {});
        if (config.state === "readError") return fail({ code: "direct_forbidden", params: {}, message: "Unavailable" });
        return reply({ kind: "status", revision, origin: config.origin ?? OFFICIAL_ORIGIN, enabled,
          service: !enabled ? "off" : config.unavailable ? "offline" : config.state === "connecting" ? "connecting" : "online", failure: null });
      case "list": return reply({ kind: "devices", revision, devices });
      case "enable": enabled = true; break;
      case "disable":
        enabled = false;
        expires = 0;
        devices = devices.map((device) => ({ ...device, connected: false }));
        break;
      case "issue":
        if (config.state === "full" || devices.length >= 32) return fail(examples.roster_full);
        expires = Date.now() + 120_000;
        return reply({ ...examples.invitation.result, kind: "invitation", expires_at: expires });
      case "pending":
        if (config.state === "expired") return fail(examples.failed);
        return reply({ kind: "pending", expires_at: expires, client: client ?? null });
      case "reject":
      case "cancel":
        expires = 0;
        return reply({ kind: "applied", revision });
      case "approve": {
        if (!client || client.device !== operation.device || client.exchange !== operation.exchange || client.code !== operation.code) return fail({ params: {}, code: "direct_mismatch", message: "Mismatch" });
        expires = 0;
        const device = { name: client.name, kind: client.kind, device: client.device, paired_at: Date.now(), last_used_at: null, connected: false, source: { channel: "local" as const } };
        devices = [...devices, device];
        applyDaemonEvent(store, { type: "direct_device_paired", device });
        break;
      }
      case "revoke": devices = devices.filter((device) => device.device !== operation.device); break;
    }
    revision = "revision-" + ++sequence;
    applyDaemonEvent(store, { type: "direct_access_changed", revision });
    return reply({ kind: "applied", revision });
  };
}
