// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { consoleOf } from "../../fixtures/builders";
import type { ClientRequestBody, Event, ExtensionPackage, ExtensionRule } from "../../protocol";
import { createExtensionListeners } from "../../store";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { useExtensionLibrary } from "./useExtensionLibrary";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const work = consoleOf("c-work", "Work");
const clients = consoleOf("c-clients", "Client work");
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
    state: { connectionState: "open", snapshotEpoch: 1, consoles: new Map([work, clients].map((console_) => [console_.id, console_])) },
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

it("asks for each package's rules once, and again once a console is deleted, since its rules go with it unannounced", async () => {
  const { daemon, seen, rulesAsked } = mount(async (asked) => (asked === 1 ? [{ console_id: clients.id, session_kinds: "both" }] : []));
  await settle();
  expect(rulesAsked()).toBe(1);
  expect(seen.rules?.get(skill.id)).toEqual([{ console_id: clients.id, session_kinds: "both" }]);

  act(() => daemon.store.setState({ consoles: new Map([[work.id, work]]) }));
  await settle();
  expect(rulesAsked()).toBe(2);
  expect(seen.rules?.get(skill.id)).toEqual([]);
});

it("does not ask again when a console is added", async () => {
  const { daemon, rulesAsked } = mount(async () => []);
  await settle();
  const added = consoleOf("c-new", "New");
  act(() => daemon.store.setState((state) => ({ consoles: new Map([...state.consoles, [added.id, added]]) })));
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
