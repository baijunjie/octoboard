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
    const host = store.getState().host;
    const forbidden = () => fail({ params: {}, code: "direct_forbidden", message: "This connection does not have permission to manage direct connection." });
    if (!config || !host?.direct_access) return forbidden();
    if (operation.kind !== "status" && operation.kind !== "list") {
      if (!host.access_via && !host.direct_device_rename) return forbidden();
      if (operation.kind === "issue" && operation.detached && host.access_via !== "local") return forbidden();
      if (host.access_via === "direct" && (operation.kind === "disable" ||
        (operation.kind === "revoke" && devices.some((device) => device.current && device.device === operation.device)))) return forbidden();
    }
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
        const device: DirectDevice = { name: client.name, kind: client.kind, device: client.device, paired_at: Date.now(), last_used_at: null, connected: false,
          source: { channel: host.access_via && host.access_via !== "local" ? "shared_owner" : "local" } };
        devices = [...devices, device];
        applyDaemonEvent(store, { type: "direct_device_paired", device });
        break;
      }
      case "rename": {
        const name = operation.name.trim();
        // The registration name rule in packages/direct/src/wire.rs.
        if (!name || [...name].length > 64 || new TextEncoder().encode(name).length > 128 || /[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(name)) {
          return fail({
            code: "unreadable_request",
            params: { detail: "Expected a display name of 1 to 64 characters and at most 128 UTF-8 bytes without control characters." },
            message: "Invalid Direct device name.",
          });
        }
        if (!devices.some(({ device }) => device === operation.device)) {
          return fail({ code: "direct_unknown_device", params: {}, message: "The device is no longer paired." });
        }
        devices = devices.map((device) => device.device === operation.device ? { ...device, name } : device);
        break;
      }
      case "revoke": devices = devices.filter((device) => device.device !== operation.device); break;
    }
    revision = "revision-" + ++sequence;
    applyDaemonEvent(store, { type: "direct_access_changed", revision });
    return reply({ kind: "applied", revision });
  };
}
