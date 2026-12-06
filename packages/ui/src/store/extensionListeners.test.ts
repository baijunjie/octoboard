import { expect, it, vi } from "vitest";

import type { Event } from "../protocol";
import { createExtensionListeners, isExtensionChangeEvent } from "./extensionListeners";

const list: Event = { type: "extension_list", id: null, extensions: [] };
const marketplaces: Event = { type: "extension_marketplace_list", id: null, marketplaces: [] };
const rules: Event = { type: "extension_rules", id: null, extension: "e", rules: [], revision: 1, max_rules: 32 };

it("takes a broadcast of the packages, the marketplaces or a package's rules for a change of the library, and nothing else", () => {
  expect([list, marketplaces, rules].map(isExtensionChangeEvent)).toEqual([true, true, true]);
  expect(isExtensionChangeEvent({ type: "extension_imported", id: null, extension: {} as never })).toBe(false);
  expect(isExtensionChangeEvent({ type: "ack", id: null } as Event)).toBe(false);
});

it("takes the end of a connector's sign-in, which is only ever broadcast, for a change of the library", () => {
  expect(isExtensionChangeEvent({ type: "connector_sign_in_ended", extension: "e", run: 1, outcome: "succeeded" })).toBe(true);
});

it("never takes the reply to a request of this window for a broadcast", () => {
  expect([{ ...list, id: "r1" }, { ...marketplaces, id: "r2" }, { ...rules, id: "r3" }].map((event) => isExtensionChangeEvent(event as Event))).toEqual([false, false, false]);
});

it("hands every change to every listener subscribed, in subscription order, until it unsubscribes", () => {
  const listeners = createExtensionListeners();
  const calls: string[] = [];
  const first = vi.fn(() => void calls.push("first"));
  const second = vi.fn(() => void calls.push("second"));
  const unsubscribeFirst = listeners.subscribe(first);
  listeners.subscribe(second);
  listeners.deliver(list as never);
  expect(calls).toEqual(["first", "second"]);
  expect(first).toHaveBeenCalledWith(list);

  unsubscribeFirst();
  listeners.deliver(rules as never);
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(2);
});
