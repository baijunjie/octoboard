// @vitest-environment jsdom
import { act, useState } from "react";
import { expect, it, vi } from "vitest";

import { firstWriteDelayPassed } from "../../components/announce/statusAnnouncerTestSupport";
import { workspaceOf, SAMPLE } from "../../fixtures/builders";
import type { ClientRequestBody, Event, ExtensionPackage, ExtensionRule } from "../../protocol";
import { createExtensionListeners, DEFAULT_SETTINGS } from "../../store";
import { daemonError } from "../../test/daemonError";
import { partSelector } from "../../primitives";
import { click, optionElements, pickerNamed, withoutIsolates } from "../../test/dom";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { ExtensionRulesDialog } from "./ExtensionRulesDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const clients = workspaceOf("c-clients", "Client work");
const pkg: ExtensionPackage = { id: "ext-review", kind: "skill", origin: "import", name: "code-review", skills: [], auto_update: false, enabled: true, created_at: 1, current_version: "v1", versions: [{ id: "v1", path: "/lib/v1", installed_at: 1 }] };
const held: ExtensionRule = { workspace_ids: [clients.id], session_kinds: "project", agents: ["claude"] };

/** A daemon that keeps the package's rules and their revision as the real one does: a save naming a revision other
 * than the current one is refused as `extension_rules_changed`, and one that goes through is broadcast before it is
 * replied to. */
async function mount(initial: readonly ExtensionRule[], maxRules = 32) {
  let rules = [...initial];
  let revision = 1;
  const listeners = createExtensionListeners();
  const sent: ClientRequestBody[] = [];
  const reply = (): Event => ({ type: "extension_rules", id: null, extension: pkg.id, rules, revision, max_rules: maxRules });
  const request = vi.fn(async (body: ClientRequestBody): Promise<Event> => {
    if (body.type === "get_extension_rules") return reply();
    if (body.type !== "set_extension_rules") throw new Error(`unexpected ${body.type}`);
    sent.push(body);
    if (body.base_revision !== undefined && body.base_revision !== revision) throw daemonError("extension_rules_changed", { extension: pkg.id });
    rules = body.rules;
    revision += 1;
    act(() => listeners.deliver(reply() as never));
    return reply();
  });
  const daemon = testDaemon({
    state: { connectionState: "open", snapshotEpoch: 1, workspaces: new Map([SAMPLE.workspace, clients].map((workspace_) => [workspace_.id, workspace_])), settings: { ...DEFAULT_SETTINGS, added_agents: ["claude", "codex"] } },
    request: request as never,
    onExtensionChange: listeners.subscribe,
  });
  const onClose = vi.fn();
  // Closing takes the dialog away, as the settings page does.
  const Host = () => {
    const [open, setOpen] = useState(true);
    return open ? <ExtensionRulesDialog pkg={pkg} onClose={() => { onClose(); setOpen(false); }} /> : null;
  };
  mountHost(<Host />, { daemon });
  await settle();
  /** Another window changes the rules, without this window hearing of it yet. */
  const changeSilently = (next: readonly ExtensionRule[]) => {
    rules = [...next];
    revision += 1;
  };
  const announced = () => [...document.body.querySelectorAll('[role="status"], [role="alert"]')].map((region) => region.textContent).join("|");
  const changeElsewhere = (next: readonly ExtensionRule[]) => {
    changeSilently(next);
    act(() => listeners.deliver(reply() as never));
  };
  return { onClose, sent, announced, saved: () => rules, changeElsewhere, changeSilently };
}

const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await act(async () => {});
};
const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')!;
const button = (text: string) => [...dialog().querySelectorAll<HTMLButtonElement>("button")].find((element) => (element.querySelector(".app-button__content") ?? element).textContent === text);

it("says what the rules give a session, and that a change reaches only new and restarted sessions", async () => {
  await mount([held]);
  expect(withoutIsolates(dialog().textContent)).toContain("code-review is given to every session that one of these rules matches.");
  expect(dialog().textContent).toContain("Changes reach new and restarted sessions. Running sessions keep what they were launched with.");
});

it("never shows or announces the rules as changed elsewhere over a save of its own, whose broadcast comes before its reply", async () => {
  const { saved, onClose, announced } = await mount([held]);
  await click(button("Add rule"));
  const seen: string[] = [];
  const watch = new MutationObserver(() => seen.push(document.body.textContent + announced()));
  watch.observe(document.body, { subtree: true, childList: true, characterData: true });
  await click(button("Save"));
  await settle();
  watch.disconnect();
  expect(saved()).toHaveLength(2);
  expect(onClose).toHaveBeenCalledOnce();
  expect(seen.join("")).not.toContain("changed elsewhere");
});

it("saves a rule added with its choices untouched as one matching every workspace, both kinds of session and every agent", async () => {
  const { saved, onClose } = await mount([held]);
  await click(button("Add rule"));
  await click(button("Save"));
  await settle();
  expect(saved()).toEqual([held, { session_kinds: "both" }]);
  expect(onClose).toHaveBeenCalledOnce();
});

it("saves no rules once every rule is removed, and says the package then reaches no session", async () => {
  const { saved, onClose } = await mount([held]);
  await click(dialog().querySelector('[aria-label="Remove rule 1"]'));
  expect(dialog().textContent).toContain("With no rules, it reaches no session.");
  await click(button("Save"));
  await settle();
  expect(saved()).toEqual([]);
  expect(onClose).toHaveBeenCalledOnce();
});

it("holds a rule that names chosen agents and none until one is chosen", async () => {
  const { saved, onClose } = await mount([]);
  await click(button("Add rule"));
  await click(pickerNamed("Agents"));
  await click(optionElements().find((option) => option.textContent?.includes("Chosen agents")));
  await click(button("Save"));
  await settle();
  expect(dialog().textContent).toContain("Choose at least one agent.");
  expect(saved()).toEqual([]);
  expect(onClose).not.toHaveBeenCalled();

  const claude = [...dialog().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((box) => box.closest("label")?.textContent?.includes("Claude"));
  await click(claude);
  await click(button("Save"));
  await settle();
  expect(saved()).toEqual([{ session_kinds: "both", agents: ["claude"] }]);
  expect(onClose).toHaveBeenCalledOnce();
});

/** The ticks of the workspaces group of the dialog's `index`-th rule card, by label. */
const workspaceBoxes = (index = 0) => {
  const group = [...dialog().querySelectorAll<HTMLElement>('[role="group"]')].filter((element) => element.textContent?.includes("Workspaces to include"))[index];
  return group === undefined ? undefined : [...group.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map((box) => [box.closest("label")?.textContent, box.checked] as const);
};
const workspaceBox = (name: string) => [...dialog().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((box) => box.closest("label")?.textContent === name);
/** The Workspaces select trigger of the dialog's `index`-th rule card. */
const workspacesSelect = (index: number) =>
  [...dialog().querySelectorAll<HTMLElement>(partSelector.selectTrigger)].filter((trigger) =>
    trigger.getAttribute("aria-labelledby")?.split(" ").some((id) => withoutIsolates(document.getElementById(id)?.textContent) === "Workspaces"),
  )[index];
const chooseWorkspaces = async (mode: "Every workspace" | "Chosen workspaces") => {
  await click(pickerNamed("Workspaces"));
  await click(optionElements().find((option) => option.textContent?.includes(mode)));
};

it("opens a rule that names workspaces as Chosen with those ticked, and one that names none as Every workspace", async () => {
  await mount([held, { session_kinds: "both" }]);
  expect(workspaceBoxes(0)).toEqual([["Main", false], ["Client work", true]]);
  expect(workspaceBoxes(1)).toBeUndefined();
  expect(workspacesSelect(0)!.textContent).toContain("Chosen workspaces");
  expect(workspacesSelect(1)!.textContent).toContain("Every workspace");
});

it("puts the chosen workspaces right under the Workspaces select, before the Sessions select", async () => {
  await mount([held]);
  const group = [...dialog().querySelectorAll<HTMLElement>('[role="group"]')].find((element) => element.textContent?.includes("Workspaces to include"))!;
  const sessions = [...dialog().querySelectorAll<HTMLElement>(partSelector.selectTrigger)].find((trigger) =>
    trigger.getAttribute("aria-labelledby")?.split(" ").some((id) => document.getElementById(id)?.textContent === "Sessions"),
  )!;
  expect(group).toBeDefined();
  expect(sessions).toBeDefined();
  expect(workspacesSelect(0)!.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(group.compareDocumentPosition(sessions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("lists every workspace the window holds under Chosen workspaces, and a gone workspace the rule names as ticked Deleted workspace", async () => {
  await mount([{ workspace_ids: [clients.id, "c-gone"], session_kinds: "both" }]);
  expect(workspaceBoxes()).toEqual([["Main", false], ["Client work", true], ["Deleted workspace", true]]);
});

it("shows every gone workspace a rule names as one ticked Deleted workspace, which drops them all, and is no longer offered, once unticked", async () => {
  const { saved } = await mount([{ workspace_ids: ["c-gone-1", clients.id, "c-gone-2"], session_kinds: "both" }]);
  expect(workspaceBoxes()).toEqual([["Main", false], ["Client work", true], ["Deleted workspace", true]]);
  await click(workspaceBox("Deleted workspace"));
  expect(workspaceBoxes()).toEqual([["Main", false], ["Client work", true]]);
  await click(button("Save"));
  await settle();
  expect(saved()).toEqual([{ workspace_ids: [clients.id], session_kinds: "both" }]);
});

it("drops a gone workspace from the rule when it is unticked", async () => {
  const { saved } = await mount([{ workspace_ids: [clients.id, "c-gone"], session_kinds: "both" }]);
  await click(workspaceBox("Deleted workspace"));
  await click(button("Save"));
  await settle();
  expect(saved()).toEqual([{ workspace_ids: [clients.id], session_kinds: "both" }]);
});

it("saves the ticked workspaces of a Chosen rule, and none for Every workspace", async () => {
  const { saved } = await mount([]);
  await click(button("Add rule"));
  await chooseWorkspaces("Chosen workspaces");
  expect(workspaceBoxes()).toEqual([["Main", false], ["Client work", false]]);
  await click(workspaceBox("Client work"));
  await click(workspaceBox("Main"));
  await click(button("Add rule"));
  await click(button("Save"));
  await settle();
  expect(saved()).toHaveLength(2);
  expect(new Set(saved()[0]!.workspace_ids)).toEqual(new Set([SAMPLE.workspace.id, clients.id]));
  expect(saved()[0]!.workspace_ids).toHaveLength(2);
  expect(saved()[1]).not.toHaveProperty("workspace_ids");
});

it("sends no workspace list once a Chosen rule is switched back to Every workspace", async () => {
  const { saved } = await mount([held]);
  await chooseWorkspaces("Every workspace");
  expect(workspaceBoxes()).toBeUndefined();
  await click(button("Save"));
  await settle();
  expect(saved()).toEqual([{ session_kinds: "project", agents: ["claude"] }]);
});

it("keeps the earlier ticks when a rule is switched to Every workspace and back to Chosen workspaces", async () => {
  await mount([held]);
  await chooseWorkspaces("Every workspace");
  await chooseWorkspaces("Chosen workspaces");
  expect(workspaceBoxes()).toEqual([["Main", false], ["Client work", true]]);
});

it("holds a rule that chooses workspaces and none until one is ticked", async () => {
  const { saved, onClose } = await mount([]);
  await click(button("Add rule"));
  await chooseWorkspaces("Chosen workspaces");
  await click(button("Save"));
  await settle();
  expect(dialog().textContent).toContain("Choose at least one workspace.");
  expect(saved()).toEqual([]);
  expect(onClose).not.toHaveBeenCalled();

  await click(workspaceBox("Client work"));
  await click(button("Save"));
  await settle();
  expect(saved()).toEqual([{ workspace_ids: [clients.id], session_kinds: "both" }]);
  expect(onClose).toHaveBeenCalledOnce();
});

it("takes no more rules than the daemon says a package can have", async () => {
  const many = Array.from({ length: 3 }, (): ExtensionRule => ({ session_kinds: "hub" }));
  await mount(many, 3);
  const add = button("Add rule")!;
  expect(add.getAttribute("aria-disabled")).toBe("true");
  expect(dialog().textContent).toContain("No more rules can be added.");
  await click(add);
  expect(dialog().querySelectorAll('[aria-label^="Remove rule"]')).toHaveLength(3);
});

function mountUnread(answer: () => Promise<never>) {
  const daemon = testDaemon({ request: (async (body: ClientRequestBody) => {
    if (body.type !== "get_extension_rules") throw new Error(`unexpected ${body.type}`);
    return answer();
  }) as never });
  mountHost(<ExtensionRulesDialog pkg={pkg} onClose={vi.fn()} />, { daemon });
}

it("says the rules are being read and holds Save until they are known", async () => {
  mountUnread(() => new Promise(() => {}));
  await settle();
  expect(dialog().textContent).toContain("Loading the rules");
  expect(button("Add rule")).toBeUndefined();
  expect(button("Save")!.disabled).toBe(true);
});

it("saves over the revision the rules were at when the edits began", async () => {
  const { sent } = await mount([held]);
  await click(button("Add rule"));
  await click(button("Save"));
  await settle();
  expect(sent).toEqual([expect.objectContaining({ base_revision: 1 })]);
});

it("keeps the edits when the rules change elsewhere meanwhile, says so, holds Save and reloads on request", async () => {
  const { changeElsewhere, saved, onClose } = await mount([held]);
  await click(button("Add rule"));
  expect(dialog().querySelectorAll('[aria-label^="Remove rule"]')).toHaveLength(2);
  changeElsewhere([{ session_kinds: "hub" }]);
  await settle();
  expect(dialog().textContent).toContain("The rules were changed elsewhere while you were editing.");
  expect(dialog().querySelectorAll('[aria-label^="Remove rule"]')).toHaveLength(2);
  expect(button("Save")!.disabled).toBe(true);
  button("Reload")!.focus();
  await click(button("Reload"));
  await settle();
  // The button is gone: focus goes to the first rule's workspace field, not to the page and not to Remove.
  expect(document.activeElement).toBe(dialog().querySelector("[data-first-field] button"));
  expect(document.activeElement).not.toBe(dialog().querySelector('[aria-label="Remove rule 1"]'));
  expect(dialog().textContent).not.toContain("changed elsewhere");
  expect(dialog().querySelectorAll('[aria-label^="Remove rule"]')).toHaveLength(1);
  await click(button("Save"));
  await settle();
  expect(saved()).toEqual([{ session_kinds: "hub" }]);
  expect(onClose).toHaveBeenCalledOnce();
});

it("says the rules changed meanwhile when the daemon refuses the save for it, keeping the edits", async () => {
  const { changeSilently, onClose } = await mount([held]);
  await click(button("Add rule"));
  // The broadcast has not reached this window when Save is pressed.
  changeSilently([]);
  await click(button("Save"));
  await settle();
  expect(dialog().textContent).toContain("The rules were changed elsewhere while you were editing.");
  expect(dialog().querySelectorAll('[aria-label^="Remove rule"]')).toHaveLength(2);
  expect(button("Save")!.disabled).toBe(true);
  expect(onClose).not.toHaveBeenCalled();
});

it("says the rules could not be read, with Save held, rather than offering to replace them with none", async () => {
  mountUnread(() => Promise.reject(new Error("offline")));
  await firstWriteDelayPassed();
  expect(dialog().textContent).toContain("Could not load the rules");
  expect(button("Add rule")).toBeUndefined();
  expect(button("Save")!.disabled).toBe(true);
  expect(button("Try again")).toBeDefined();
  expect(document.body.querySelector('[role="alert"]')?.textContent).toBe("Could not load the rules");
});

it("announces the failure again when Try again fails again", async () => {
  mountUnread(() => Promise.reject(new Error("offline")));
  await firstWriteDelayPassed();
  const alert = () => document.body.querySelector('[role="alert"]')!.textContent;
  expect(alert()).toBe("Could not load the rules");
  const seen: string[] = [];
  const watch = new MutationObserver(() => seen.push(alert() ?? ""));
  watch.observe(document.body, { subtree: true, childList: true, characterData: true });
  await click(button("Try again"));
  await settle();
  watch.disconnect();
  // The region was emptied while the retry ran, so the same words are spoken afresh.
  expect(seen).toContain("");
  expect(alert()).toBe("Could not load the rules");
});

it("hands focus to Add rule when Try again succeeds and the package has no rules", async () => {
  let attempts = 0;
  const daemon = testDaemon({ request: (async (body: ClientRequestBody) => {
    if (body.type !== "get_extension_rules") throw new Error(`unexpected ${body.type}`);
    if (attempts++ === 0) throw new Error("offline");
    return { type: "extension_rules", id: null, extension: pkg.id, rules: [], revision: 1, max_rules: 32 };
  }) as never });
  mountHost(<ExtensionRulesDialog pkg={pkg} onClose={vi.fn()} />, { daemon });
  await settle();
  button("Try again")!.focus();
  await click(button("Try again"));
  await settle();
  expect(button("Add rule")).toBeDefined();
  expect(document.activeElement).toBe(button("Add rule"));
});

it("hands focus to the first rule's Workspace select when Try again succeeds and the package has rules", async () => {
  let attempts = 0;
  const daemon = testDaemon({
    state: { connectionState: "open", snapshotEpoch: 1, workspaces: new Map([SAMPLE.workspace, clients].map((workspace_) => [workspace_.id, workspace_])), settings: { ...DEFAULT_SETTINGS, added_agents: ["claude", "codex"] } },
    request: (async (body: ClientRequestBody) => {
      if (body.type !== "get_extension_rules") throw new Error(`unexpected ${body.type}`);
      if (attempts++ === 0) throw new Error("offline");
      return { type: "extension_rules", id: null, extension: pkg.id, rules: [held, { session_kinds: "hub" }], revision: 1, max_rules: 32 };
    }) as never,
  });
  mountHost(<ExtensionRulesDialog pkg={pkg} onClose={vi.fn()} />, { daemon });
  await settle();
  button("Try again")!.focus();
  await click(button("Try again"));
  await settle();
  expect(dialog().querySelectorAll('[aria-label^="Remove rule"]')).toHaveLength(2);
  expect(document.activeElement).toBe(dialog().querySelector("[data-first-field] button"));
  expect(document.activeElement).not.toBe(dialog().querySelector('[aria-label="Remove rule 1"]'));
});
