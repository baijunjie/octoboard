// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { workspaceOf } from "../../fixtures/builders";
import type { ClientRequestBody, Event, ExtensionPackage, ExtensionRule } from "../../protocol";
import { createExtensionListeners } from "../../store";
import { fakeTimers, flushPromises } from "../../test/clock";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { useExtensionLibrary } from "./useExtensionLibrary";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const work = workspaceOf("c-work", "Work");
const clients = workspaceOf("c-clients", "Client work");
const skill: ExtensionPackage = { id: "ext-1", kind: "skill", origin: "import", name: "code-review", skills: [], auto_update: false, enabled: true, created_at: 1, current_version: "v1", versions: [{ id: "v1", path: "/lib/ext-1/v1", installed_at: 1 }] };

const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await act(async () => {});
};

function mount(answerRules: (asked: number) => Promise<readonly ExtensionRule[]>) {
  const listeners = createExtensionListeners();
  let asked = 0;
  const request = vi.fn(async (body: ClientRequestBody): Promise<Event> => {
    if (body.type === "list_extensions") return { type: "extension_list", id: null, extensions: [skill] };
    if (body.type === "list_extension_marketplaces") return { type: "extension_marketplace_list", id: null, marketplaces: [] };
    if (body.type === "get_extension_rules") return { type: "extension_rules", id: null, extension: body.extension, rules: [...(await answerRules(++asked))], revision: 1, max_rules: 32 };
    throw new Error(`unexpected ${body.type}`);
  });
  const daemon = testDaemon({
    state: { connectionState: "open", snapshotEpoch: 1, workspaces: new Map([work, clients].map((workspace_) => [workspace_.id, workspace_])) },
    request: request as never,
    onExtensionChange: listeners.subscribe,
  });
  const seen: { rules?: ReadonlyMap<string, readonly ExtensionRule[]> } = {};
  function Probe() {
    seen.rules = useExtensionLibrary().rules;
    return null;
  }
  mountHost(<Probe />, { daemon });
  const rulesAsked = () => request.mock.calls.filter(([body]) => body.type === "get_extension_rules").length;
  return { daemon, listeners, seen, rulesAsked };
}

it("asks for each package's rules once, and again once a workspace is deleted, since its rules go with it unannounced", async () => {
  const { daemon, seen, rulesAsked } = mount(async (asked) => (asked === 1 ? [{ workspace_ids: [clients.id], session_kinds: "both" }] : []));
  await settle();
  expect(rulesAsked()).toBe(1);
  expect(seen.rules?.get(skill.id)).toEqual([{ workspace_ids: [clients.id], session_kinds: "both" }]);

  act(() => daemon.store.setState({ workspaces: new Map([[work.id, work]]) }));
  await settle();
  expect(rulesAsked()).toBe(2);
  expect(seen.rules?.get(skill.id)).toEqual([]);
});

it("does not ask again when a workspace is added", async () => {
  const { daemon, rulesAsked } = mount(async () => []);
  await settle();
  const added = workspaceOf("c-new", "New");
  act(() => daemon.store.setState((state) => ({ workspaces: new Map([...state.workspaces, [added.id, added]]) })));
  await settle();
  expect(rulesAsked()).toBe(1);
});

it("keeps the rules a broadcast told over an older reply", async () => {
  let answer!: (rules: readonly ExtensionRule[]) => void;
  const { listeners, seen } = mount(() => new Promise((resolve) => (answer = resolve)));
  await settle();
  act(() => listeners.deliver({ type: "extension_rules", id: null, extension: skill.id, rules: [{ session_kinds: "project" }], revision: 2, max_rules: 32 }));
  await act(async () => answer([]));
  await settle();
  expect(seen.rules?.get(skill.id)).toEqual([{ session_kinds: "project" }]);
});

it("drops the waiting run a held listing names when that run's end arrives, and keeps it for the end of another run", async () => {
  const listeners = createExtensionListeners();
  const connector: ExtensionPackage = { ...skill, id: "ext-c", kind: "connector", name: "atlas", connector_sign_in: { state: "signed_out", waiting_run: 5 } };
  const request = vi.fn(async (body: ClientRequestBody): Promise<Event> => {
    if (body.type === "list_extensions") return { type: "extension_list", id: null, extensions: [connector] };
    if (body.type === "list_extension_marketplaces") return { type: "extension_marketplace_list", id: null, marketplaces: [] };
    if (body.type === "get_extension_rules") return { type: "extension_rules", id: null, extension: body.extension, rules: [], revision: 1, max_rules: 32 };
    throw new Error(`unexpected ${body.type}`);
  });
  const daemon = testDaemon({ state: { connectionState: "open", snapshotEpoch: 1 }, request: request as never, onExtensionChange: listeners.subscribe });
  const seen: { packages?: readonly ExtensionPackage[] } = {};
  function Probe() {
    seen.packages = useExtensionLibrary().packages.items;
    return null;
  }
  mountHost(<Probe />, { daemon });
  await settle();
  expect(seen.packages?.[0]?.connector_sign_in?.waiting_run).toBe(5);
  act(() => listeners.deliver({ type: "connector_sign_in_ended", extension: "ext-c", run: 4, outcome: "cancelled" }));
  expect(seen.packages?.[0]?.connector_sign_in?.waiting_run).toBe(5);
  act(() => listeners.deliver({ type: "connector_sign_in_ended", extension: "ext-c", run: 5, outcome: "succeeded" }));
  expect(seen.packages?.[0]?.connector_sign_in).toEqual({ state: "signed_out" });
});

it("still reads the first listing when a sign-in's end arrives while it is out", async () => {
  const listeners = createExtensionListeners();
  let answer!: (reply: Event) => void;
  const request = vi.fn((body: ClientRequestBody): Promise<Event> => {
    if (body.type === "list_extensions") return new Promise((resolve) => (answer = resolve));
    if (body.type === "list_extension_marketplaces") return Promise.resolve({ type: "extension_marketplace_list", id: null, marketplaces: [] });
    return Promise.resolve({ type: "extension_rules", id: null, extension: "ext-1", rules: [], revision: 1, max_rules: 32 });
  });
  const daemon = testDaemon({ state: { connectionState: "open", snapshotEpoch: 1 }, request: request as never, onExtensionChange: listeners.subscribe });
  const seen: { status?: string; count?: number } = {};
  function Probe() {
    const { packages } = useExtensionLibrary();
    seen.status = packages.status;
    seen.count = packages.items.length;
    return null;
  }
  mountHost(<Probe />, { daemon });
  await settle();
  act(() => listeners.deliver({ type: "connector_sign_in_ended", extension: "ext-c", run: 5, outcome: "succeeded" }));
  await act(async () => answer({ type: "extension_list", id: null, extensions: [skill] }));
  await settle();
  expect(seen).toEqual({ status: "ready", count: 1 });
});

const connectorOverride: NonNullable<ExtensionPackage["overridden_by"]> = [{ agent: "codex", source: "account_config" }];
const overriddenConnector: ExtensionPackage = { ...skill, id: "ext-c", kind: "connector", name: "memory", overridden_by: connectorOverride };

function mountExtensionListing() {
  const listeners = createExtensionListeners();
  let connector = overriddenConnector;
  let pendingReply: Promise<void> | undefined;
  const request = vi.fn(async (body: ClientRequestBody): Promise<Event> => {
    if (body.type === "list_extensions") {
      const reply = { ...connector };
      const waiting = pendingReply;
      pendingReply = undefined;
      await waiting;
      return { type: "extension_list", id: null, extensions: [reply] };
    }
    if (body.type === "list_extension_marketplaces") return { type: "extension_marketplace_list", id: null, marketplaces: [] };
    if (body.type === "get_extension_rules") return { type: "extension_rules", id: null, extension: body.extension, rules: [], revision: 1, max_rules: 32 };
    throw new Error(`unexpected ${body.type}`);
  });
  const daemon = testDaemon({ state: { connectionState: "open", snapshotEpoch: 1 }, request: request as never, onExtensionChange: listeners.subscribe });
  const seen: { connector?: ExtensionPackage } = {};
  function Probe() {
    seen.connector = useExtensionLibrary().packages.items[0];
    return null;
  }
  const host = mountHost(<Probe />, { daemon });
  const requestsFor = (type: ClientRequestBody["type"]) => request.mock.calls.filter(([body]) => body.type === type).length;
  const returnToWindow = () => act(() => void window.dispatchEvent(new Event("focus")));
  const removeOverride = () => {
    connector = { ...connector, overridden_by: [] };
  };
  const holdNextList = () => {
    let finish!: () => void;
    pendingReply = new Promise<void>((resolve) => (finish = resolve));
    return () => act(async () => finish());
  };
  return { daemon, host, listeners, seen, requestsFor, returnToWindow, removeOverride, holdNextList };
}

it("refreshes MCP overrides on window focus or a new snapshot while the extension settings are open", async () => {
  fakeTimers();

  const { daemon, host, seen, requestsFor, returnToWindow, removeOverride, holdNextList } = mountExtensionListing();
  await flushPromises();
  expect(seen.connector?.overridden_by).toEqual(connectorOverride);
  expect(requestsFor("list_extensions")).toBe(1);
  expect(requestsFor("list_extension_marketplaces")).toBe(1);

  await act(async () => void (await vi.runOnlyPendingTimersAsync()));
  expect(vi.getTimerCount()).toBe(0);
  expect(requestsFor("list_extensions")).toBe(1);

  const finishRead = holdNextList();
  returnToWindow();
  await flushPromises();
  removeOverride();
  returnToWindow();
  returnToWindow();
  expect(requestsFor("list_extensions")).toBe(2);
  expect(requestsFor("list_extension_marketplaces")).toBe(1);
  expect(seen.connector?.overridden_by).toEqual(connectorOverride);
  await finishRead();
  expect(requestsFor("list_extensions")).toBe(3);
  expect(requestsFor("list_extension_marketplaces")).toBe(1);
  expect(seen.connector?.overridden_by).toEqual([]);

  act(() => daemon.store.setState({ snapshotEpoch: 2 }));
  await flushPromises();
  expect(requestsFor("list_extensions")).toBe(4);
  expect(requestsFor("list_extension_marketplaces")).toBe(2);

  host.render(null);
  returnToWindow();
  expect(requestsFor("list_extensions")).toBe(4);
  expect(vi.getTimerCount()).toBe(0);
});

it("rechecks MCP overrides once when a library broadcast supersedes a focus refresh", async () => {
  fakeTimers();

  const { listeners, seen, requestsFor, returnToWindow, removeOverride, holdNextList } = mountExtensionListing();
  await flushPromises();
  expect(seen.connector?.overridden_by).toEqual(connectorOverride);

  const finishRead = holdNextList();
  removeOverride();
  returnToWindow();
  act(() => listeners.deliver({ type: "extension_list", id: null, extensions: [overriddenConnector] }));
  expect(requestsFor("list_extensions")).toBe(2);
  expect(seen.connector?.overridden_by).toEqual(connectorOverride);

  await finishRead();
  expect(requestsFor("list_extensions")).toBe(3);
  expect(seen.connector?.overridden_by).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
});
