// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import type { ClientRequestBody, Event, ExtensionRule } from "../../protocol";
import { createExtensionListeners } from "../../store";
import { daemonError } from "../../test/daemonError";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { usePackageRules, type PackageRules } from "./usePackageRules";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await act(async () => {});
};

const both: ExtensionRule = { session_kinds: "both" };
const projects: ExtensionRule = { session_kinds: "project" };

/** `answer` is called for each ask of the rules, with how many have been asked. */
function mount(answer: (asked: number) => Promise<readonly ExtensionRule[]>) {
  const listeners = createExtensionListeners();
  let asked = 0;
  const request = vi.fn(async (body: ClientRequestBody): Promise<Event> => {
    if (body.type !== "get_extension_rules") throw new Error(`unexpected ${body.type}`);
    return { type: "extension_rules", id: null, extension: body.extension, rules: [...(await answer(++asked))], revision: 1, max_rules: 32 };
  });
  const daemon = testDaemon({ state: { connectionState: "open", snapshotEpoch: 1 }, request: request as never, onExtensionChange: listeners.subscribe });
  const seen: { rules?: PackageRules } = {};
  function Probe() {
    seen.rules = usePackageRules("ext-1");
    return null;
  }
  mountHost(<Probe />, { daemon });
  return { daemon, listeners, seen, request };
}

it("is loading until the daemon answers, then holds the package's rules", async () => {
  let answer!: (rules: readonly ExtensionRule[]) => void;
  const { seen } = mount(() => new Promise((resolve) => (answer = resolve)));
  await settle();
  expect(seen.rules).toEqual({ status: "loading" });
  await act(async () => answer([both]));
  expect(seen.rules).toEqual({ status: "ready", rules: [both], revision: 1, maxRules: 32 });
});

it("follows a broadcast of that package's rules and ignores another package's", async () => {
  const { listeners, seen } = mount(async () => [both]);
  await settle();
  act(() => listeners.deliver({ type: "extension_rules", id: null, extension: "ext-2", rules: [projects], revision: 2, max_rules: 32 }));
  expect(seen.rules).toEqual({ status: "ready", rules: [both], revision: 1, maxRules: 32 });
  act(() => listeners.deliver({ type: "extension_rules", id: null, extension: "ext-1", rules: [projects], revision: 2, max_rules: 32 }));
  expect(seen.rules).toEqual({ status: "ready", rules: [projects], revision: 2, maxRules: 32 });
});

it("keeps what a broadcast told over a reply that was asked for before it", async () => {
  let answer!: (rules: readonly ExtensionRule[]) => void;
  const { listeners, seen } = mount(() => new Promise((resolve) => (answer = resolve)));
  await settle();
  act(() => listeners.deliver({ type: "extension_rules", id: null, extension: "ext-1", rules: [projects], revision: 2, max_rules: 32 }));
  await act(async () => answer([both]));
  expect(seen.rules).toEqual({ status: "ready", rules: [projects], revision: 2, maxRules: 32 });
});

it("asks again after a new snapshot, since the rules may have changed while the connection was down", async () => {
  const { daemon, seen, request } = mount(async (asked) => (asked === 1 ? [both] : [projects]));
  await settle();
  expect(seen.rules).toEqual({ status: "ready", rules: [both], revision: 1, maxRules: 32 });
  act(() => daemon.store.setState({ snapshotEpoch: 2 }));
  await settle();
  expect(request).toHaveBeenCalledTimes(2);
  expect(seen.rules).toEqual({ status: "ready", rules: [projects], revision: 1, maxRules: 32 });
});

it("says the rules could not be read when the package is refused, and keeps the rules held when a later ask fails", async () => {
  const refused = mount(async () => {
    throw daemonError("extension_not_found", { extension: "ext-1" });
  });
  await settle();
  expect(refused.seen.rules).toMatchObject({ status: "failed", retrying: false });

  const later = mount(async (asked) => {
    if (asked === 1) return [both];
    throw daemonError("extension_not_found", { extension: "ext-1" });
  });
  await settle();
  act(() => later.daemon.store.setState({ snapshotEpoch: 2 }));
  await settle();
  expect(later.seen.rules).toEqual({ status: "ready", rules: [both], revision: 1, maxRules: 32 });
});

it("asks again on retry and shows what the daemon then says", async () => {
  const { seen, request } = mount(async (asked) => {
    if (asked === 1) throw daemonError("extension_not_found", { extension: "ext-1" });
    return [both];
  });
  await settle();
  const failed = seen.rules as Extract<PackageRules, { status: "failed" }>;
  act(() => failed.retry());
  expect(seen.rules).toMatchObject({ status: "failed", retrying: true });
  await settle();
  expect(request).toHaveBeenCalledTimes(2);
  expect(seen.rules).toEqual({ status: "ready", rules: [both], revision: 1, maxRules: 32 });
});
