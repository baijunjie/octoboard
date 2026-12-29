// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";

import examples from "../../../../contracts/direct/v1/management.json";
import { CodedError } from "../errors/codedError";
import { MACOS_MACHINE } from "../fixtures/builders";
import type { DirectDevice, DirectOperation, DirectResult, HostInfo } from "../protocol";
import { applyDaemonEvent } from "../store";
import { DEFAULT_SETTINGS } from "../store/defaultSettings";
import { testDaemon } from "../test/testDaemon";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { acknowledgeAllAlerts } from "../test/alertQueue";
import { fakeTimers } from "../test/clock";
import { DirectManager, PAIRING_LIFETIME, POLL_INTERVAL, serviceProblem } from "./directManager";

beforeEach(() => { acknowledgeAllAlerts(); fakeTimers(); });
const tick = () => vi.advanceTimersByTimeAsync(0);
const client = { ...examples.pending.result.client, code: "000123" };
const device = examples.paired.device;

async function setup({ direct = true, readOnly = false, accessVia, devices = [{ ...device }] }: {
  direct?: boolean;
  readOnly?: boolean;
  accessVia?: HostInfo["access_via"];
  devices?: DirectDevice[];
} = {}) {
  const requests: DirectOperation[] = [];
  const responses = {
    status: { ...examples.status.result, kind: "status" } as Extract<DirectResult, { kind: "status" }>,
    devices,
    client: { ...client } as typeof client | null,
    refusal: "",
    roster: undefined as Promise<void> | undefined,
    wait: undefined as Promise<void> | undefined,
  };
  const expires_at = Date.now() - 3600_000;
  const daemon = testDaemon({
    state: { host: { ...MACOS_MACHINE.host, access_via: accessVia, direct_access: direct, direct_device_rename: true }, connectionState: "open" },
    request: async (body) => {
      if (body.type !== "direct") throw new Error();
      const { operation } = body;
      requests.push(operation);
      const reply = (result: DirectResult) => ({ type: "direct_result" as const, id: null, result });
      const revision = responses.status.revision;
      switch (operation.kind) {
        case "status": return reply({ ...responses.status });
        case "list":
          await responses.roster;
          return reply({ kind: "devices", revision, devices: responses.devices });
        case "pending": return reply({ kind: "pending", expires_at, client: responses.client });
        case "cancel": return reply({ kind: "applied", revision });
      }
      if (responses.refusal) throw new CodedError("private diagnostic", responses.refusal, {});
      if (operation.kind === "issue") {
        await responses.wait;
        return reply({ ...examples.invitation.result, kind: "invitation", expires_at });
      }
      if (operation.kind === "enable") responses.status.enabled = true;
      return reply({ kind: "applied", revision });
    },
  });
  const manager = new DirectManager(daemon, readOnly);
  const stop = manager.start();
  await tick();
  const broadcast = () => applyDaemonEvent(daemon.store, { type: "direct_access_changed", revision: responses.status.revision });
  return { manager, stop, requests, responses, store: daemon.store, broadcast };
}

it("never queries a client without authority", async () => {
  const { manager, requests, stop } = await setup({ direct: false, readOnly: true });
  await manager.issue();
  expect(requests).toEqual([]);
  stop();
});

it("reads direct status and devices without sending changes in a read-only view", async () => {
  const { manager, requests, responses, broadcast, stop } = await setup({ readOnly: true });
  expect(manager.snapshot().overview?.status.enabled).toBe(true);
  expect(manager.snapshot().overview?.devices).toEqual([device]);

  for (const change of ["disable", device] as const) {
    manager.ask(change);
    expect(manager.snapshot().question).toBeUndefined();
    await manager.confirm();
  }
  await manager.issue();
  await manager.decide("approve");
  await manager.decide("reject");

  responses.status.enabled = false;
  responses.devices = [];
  broadcast();
  await tick();
  expect(manager.snapshot().overview?.status.enabled).toBe(false);
  expect(manager.snapshot().overview?.devices).toEqual([]);
  manager.ask("enable");
  expect(manager.snapshot().question).toBeUndefined();
  await manager.confirm();
  stop();

  expect(new Set(requests.map((operation) => operation.kind))).toEqual(new Set(["list", "status"]));
});

it("blocks disconnection of the current direct device but allows renaming it and revoking another device", async () => {
  const current = { ...device, current: true };
  const other = { ...device, device: "other" };
  const { manager, requests, responses, stop } = await setup({ accessVia: "direct", devices: [current, other] });
  const revision = responses.status.revision;
  for (const change of ["disable", current] as const) {
    manager.ask(change);
    expect(manager.snapshot().question).toBeUndefined();
    await manager.confirm();
  }
  expect(requests.map((operation) => operation.kind).sort()).toEqual(["list", "status"]);

  const name = "Travel computer";
  manager.askRename(current);
  await manager.rename(name);
  expect(requests).toContainEqual({ kind: "rename", device: current.device, name, revision });
  manager.ask(other);
  await manager.confirm();
  expect(requests).toContainEqual({ kind: "revoke", device: other.device, revision });
  stop();
});

it("abandons a revoke awaiting the roster when a new connection uses the target device", async () => {
  const { manager, requests, store, responses, stop } = await setup({ accessVia: "ssh" });
  let finishRead!: () => void;
  responses.roster = new Promise<void>((resolve) => { finishRead = resolve; });
  manager.ask(device);
  expect(manager.snapshot().question?.kind).toBe("change");
  const revoke = manager.confirm();

  const current = { ...device, current: true };
  responses.devices = [current];
  store.setState((s) => ({
    host: { ...s.host!, access_via: "direct" },
    snapshotEpoch: s.snapshotEpoch + 1,
  }));
  finishRead();
  await revoke;
  await manager.refresh();
  expect(manager.snapshot().overview?.devices).toEqual([current]);
  expect(manager.snapshot().question).toBeUndefined();
  expect(requests.some((op) => op.kind === "revoke")).toBe(false);
  stop();
});

it.each(["approve", "reject"] as const)("echoes the exact observed exchange once on %s", async (kind) => {
  const { manager, requests, store, stop } = await setup();
  await manager.issue();
  await tick();
  expect(manager.snapshot().question).toEqual({ kind: "approve", client });
  expect(JSON.stringify(store.getState())).not.toContain(client.exchange);
  await Promise.all([manager.decide(kind), manager.decide(kind)]);
  expect(requests.filter((op) => op.kind === kind)).toEqual([{ kind, pairing: examples.invitation.result.pairing, device: client.device, exchange: client.exchange, code: "000123" }]);
  expect(manager.snapshot().question).toBeUndefined();
  stop();
});

it("requires confirmation again when connectivity changes without changing the revision", async () => {
  const { manager, requests, responses, broadcast, stop } = await setup();
  manager.ask("disable");
  responses.devices = [{ ...device, connected: true }];
  await manager.confirm();
  expect(errorAlerts.getSnapshot()[0]?.error).toMatchObject({ code: "direct_stale" });
  expect(requests.some((op) => op.kind === "disable")).toBe(false);
  manager.ask(responses.devices[0]);
  responses.devices = [];
  broadcast();
  await tick();
  broadcast();
  await tick();
  expect(manager.snapshot().question).toBeUndefined();
  expect(requests.filter((op) => op.kind === "list")).toHaveLength(4);
  expect(requests.filter((op) => op.kind === "status")).toHaveLength(4);
  stop();
});

it("issues only after local activation comes online and never on reopening", async () => {
  const { manager, responses, requests, stop, broadcast } = await setup();
  responses.status.enabled = false;
  responses.status.service = "connecting";
  responses.client = null;
  await manager.refresh();
  manager.ask("enable");
  await manager.confirm();
  expect(requests.some((op) => op.kind === "issue")).toBe(false);
  responses.status.service = "online";
  broadcast();
  await tick();
  expect(manager.snapshot().question?.kind).toBe("invitation");
  stop();
  expect(requests.at(-1)?.kind).toBe("cancel");
  const close = manager.start();
  await tick();
  expect(requests.filter((op) => op.kind === "issue")).toHaveLength(1);
  close();
});

it("masks the invitation on expiry, limits polling and rejects a replacement scanner", async () => {
  const { manager, responses, requests, stop } = await setup();
  responses.client = null;
  await manager.issue();
  await vi.advanceTimersByTimeAsync(2 * POLL_INTERVAL - 1);
  expect(requests.filter((op) => op.kind === "pending")).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(PAIRING_LIFETIME - 2 * POLL_INTERVAL + 1);
  expect(manager.snapshot()).toMatchObject({ question: undefined, expired: true });
  expect(requests.some((op) => op.kind === "cancel")).toBe(true);
  stop();
  const next = await setup();
  await next.manager.issue();
  await tick();
  next.responses.client = { ...client, exchange: "replacement" };
  await vi.advanceTimersByTimeAsync(POLL_INTERVAL);
  expect(next.manager.snapshot().question).toBeUndefined();
  expect(errorAlerts.getSnapshot()[0]?.error).toMatchObject({ code: "direct_mismatch" });
  next.stop();
});

it.each([false, true])("cancels invitations on a live resync only, including a late issue (disconnect %s)", async (disconnect) => {
  const { manager, store, requests, responses, stop } = await setup();
  const resync = async () => {
    const reads = requests.filter((op) => op.kind === "list").length;
    if (disconnect) {
      store.setState({ connectionState: "reconnecting" });
      store.setState({ connectionState: "open" });
      await tick();
      expect(requests.filter((op) => op.kind === "list")).toHaveLength(reads);
    }
    store.setState((s) => ({ snapshotEpoch: s.snapshotEpoch + 1 }));
    await tick();
    expect(requests.filter((op) => op.kind === "list")).toHaveLength(reads + 1);
  };
  await manager.issue();
  await tick();
  await resync();
  expect(manager.snapshot().question).toBeUndefined();
  let release!: () => void;
  responses.wait = new Promise((resolve) => { release = resolve; });
  const issue = manager.issue();
  await resync();
  release();
  await issue;
  expect(manager.snapshot().question).toBeUndefined();
  expect(requests.filter((op) => op.kind === "cancel")).toHaveLength(disconnect ? 0 : 2);
  stop();
});

it.each([false, true])("only suppresses the approving window’s notice (broadcast first %s)", async (first) => {
  const owner = await setup();
  const peer = await setup();
  await owner.manager.issue();
  await tick();
  const notify = () => {
    for (const { store } of [owner, peer]) applyDaemonEvent(store, { type: "direct_device_paired", device });
  };
  const decision = owner.manager.decide("approve");
  expect(owner.manager.snapshot().question?.kind).toBe("approve");
  if (first) notify();
  await decision;
  if (!first) notify();
  expect(owner.store.getState().directNotices).toEqual([]);
  expect(peer.store.getState().directNotices).toEqual([device]);
  peer.store.setState({ connectionState: "reconnecting" });
  peer.store.setState((s) => ({ connectionState: "open", snapshotEpoch: s.snapshotEpoch + 1 }));
  expect(peer.store.getState().directNotices).toEqual([device]);
  owner.stop();
  peer.stop();
});

it("settles approval before the roster refresh so a resync cannot reinstate a stale notice skip", async () => {
  const { manager, store, responses, stop } = await setup();
  await manager.issue();
  await tick();
  let release!: () => void;
  responses.roster = new Promise((resolve) => { release = resolve; });
  const decision = manager.decide("approve");
  await tick();
  expect(store.getState().directNoticeHeld).toBe(false);
  expect(store.getState().directNoticeSkip).toBe(device.device);
  applyDaemonEvent(store, {
    type: "snapshot", hosts: [], workspaces: [], projects: [], sessions: [], trusted_directories: [],
    settings: DEFAULT_SETTINGS, providers: [], git_statuses: [], agent_availability: [], account_quotas: [],
    account_logins: [], account_sharing: [], agent_cli_statuses: [], daemon_update: null, home_dir: null,
    host: { ...MACOS_MACHINE.host, direct_access: true }, keep_awake_held: false, shell_terminals: [], remote_access: null,
  });
  release();
  await decision;
  applyDaemonEvent(store, { type: "direct_device_paired", device });
  expect(store.getState().directNotices).toEqual([device]);
  stop();
});

it("refreshes the losing window after a concurrent revoke", async () => {
  const a = await setup();
  const b = await setup();
  a.manager.ask(device);
  b.manager.ask(device);
  await a.manager.confirm();
  b.responses.devices = [];
  b.responses.status.revision = "other";
  await b.manager.confirm();
  expect(b.requests.some((r) => r.kind === "revoke")).toBe(false);
  expect(b.manager.snapshot().overview?.devices).toEqual([]);
  a.stop();
  b.stop();
});

it.each(["direct_limit", "direct_forbidden", "direct_busy", "direct_stale", "direct_replay", "future_error"])("stops on %s without echoing diagnostics", async (code) => {
  const { manager, responses, stop } = await setup();
  responses.refusal = code;
  await manager.issue();
  expect(errorAlerts.getSnapshot()[0]?.error).toMatchObject({ code });
  expect(errorAlerts.getSnapshot()[0]?.title).toBe("Could not create a pairing link");
  expect(manager.snapshot().question).toBeUndefined();
  stop();
});

it("distinguishes a service limit from unknown service failures and states", async () => {
  const { responses, stop } = await setup();
  expect(serviceProblem({ ...responses.status, service: "future_service" })).toBe("settings.direct.fallback");
  expect(serviceProblem({ ...responses.status, failure: "service_limited" })).toBe("settings.direct.limited");
  expect(serviceProblem({ ...responses.status, failure: "direct_limit" })).toBe("settings.direct.fallback");
  stop();
});
