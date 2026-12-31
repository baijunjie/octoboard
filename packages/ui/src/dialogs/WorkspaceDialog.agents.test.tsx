// @vitest-environment jsdom
import { format } from "../i18n/catalog";
import { act } from "react";
import { expect, it, onTestFinished, vi } from "vitest";

import { partSelector } from "../primitives";
import { accountOf, workspaceOf } from "../fixtures/builders";
import type { Account } from "../protocol";
import { withoutIsolates } from "../test/dom";
import { BASELINE_PROVIDERS } from "../test/testProviders";
import { trackMountRefocus } from "../components/dialog/dialogTestSupport";
import { work, lastStore, render, buttons, click, clickButton, choose, sent, asked, type, openAdvanced, clickTab, groupPicker, optionTexts, picker, tabNames } from "./workspaceDialogTestSupport";
import { matchesWidthQuery } from "../test/viewport";

const codexWork: Account = accountOf("a-codex", "codex", "Codex work", "/home/dev/.codex-work");
const agentLabelsWithoutCodex = BASELINE_PROVIDERS.filter(({ id }) => id !== "codex").map(({ label }) => label);

it("names the agent project sessions follow on the Same as entry, and keeps it current", async () => {
  render(workspaceOf("c-1", "Main", { default_agent: "codex" }));
  expect(picker("Project sessions").textContent).toContain("Same as hub sessions, Codex");
  await click(picker("Hub sessions"));
  await choose("Grok Build");
  expect(picker("Project sessions").textContent).toContain("Same as hub sessions, Grok Build");
});

it("creates with the project session agent that was picked", async () => {
  const request = render();
  type("Name", "Main");
  await click(picker("Project sessions"));
  await choose("Codex");
  await clickButton("Create");
  expect(sent(request)).toEqual([{ type: "create_workspace", name: "Main", default_agent: "claude", project_session_agent: "codex" }]);
});

it("opens a workspace stored without a project session agent on Same as and sends nothing for it", async () => {
  const request = render(workspaceOf("c-1", "Main", { default_agent: "codex" }));
  expect(picker("Project sessions").textContent).toContain(format("en", "dialog.workspace.projectAgentSame"));
  type("Name", "Renamed");
  await clickButton("Save");
  expect(sent(request)).toEqual([{ type: "update_workspace", workspace: "c-1", name: "Renamed", base_versions: { name: 1 } }]);
});

it("sends the project session agent only when it changed, and an explicit null when it goes back to Same as", async () => {
  const request = render(workspaceOf("c-1", "Main", { project_session_agent: "grok" }));
  expect(picker("Project sessions").textContent).toContain("Grok Build");
  await clickButton("Save");
  expect(sent(request)[0]).toEqual({ type: "update_workspace", workspace: "c-1" });
  await click(picker("Project sessions"));
  await choose("Same as hub sessions, Claude Code");
  await clickButton("Save");
  expect(sent(request)[1]).toEqual({ type: "update_workspace", workspace: "c-1", project_session_agent: null, base_versions: { project_session_agent: 1 } });
});

it("lets the hub session agent change without moving the project session agent", async () => {
  const request = render(workspaceOf("c-1", "Main", { project_session_agent: "grok" }));
  await click(picker("Hub sessions"));
  await choose("Codex");
  await clickButton("Save");
  expect(sent(request)).toEqual([{ type: "update_workspace", workspace: "c-1", default_agent: "codex", base_versions: { default_agent: 1 } }]);
});

it("follows the hub session agent in the Advanced section, not the project session agent", async () => {
  const request = render(workspaceOf("c-1", "Main", { default_agent: "codex", project_session_agent: "grok" }));
  await openAdvanced();
  expect(asked(request)).toEqual([{ type: "list_agent_models", agent: "codex" }]);
});

it("shows one row per agent in the accounts table, each with its own account", async () => {
  render(workspaceOf("c-1", "Main", { accounts: { codex: "a-codex" } }), [work, codexWork]);
  expect(picker("Claude Code account").textContent).toContain("Default");
  expect(picker("Codex account").textContent).toContain("Codex work");
  // Grok has only its default account, as the one option of its picker; the one way to Settings is for the whole
  // section, beside its title.
  expect(picker("Grok Build account").textContent?.replace(/[\u2066-\u2069]/g, "")).toBe("Default");
  // An icon-only button, named by its label.
  expect(buttons().filter((b) => b.getAttribute("aria-label") === "Manage accounts" && b.textContent === "")).toHaveLength(1);
  expect(document.body.textContent).toContain(format("en", "dialog.workspace.accounts"));
  expect(document.body.textContent).not.toContain("Default account:");
});

it("names the default account by the name the user gave it where it is the only account", () => {
  render(workspaceOf("c-1", "Main"), [work, codexWork]);
  act(() => lastStore.setState((state) => ({ settings: { ...state.settings, default_account_names: { grok: "Personal" } } })));
  expect(picker("Grok Build account").textContent?.replace(/[\u2066-\u2069]/g, "")).toContain("Personal");
  expect(document.body.textContent).not.toContain("Default account:");
});

it("sends an account chosen for an agent that is not the hub session agent", async () => {
  const request = render(workspaceOf("c-1", "Main"), [work, codexWork]);
  await click(picker("Codex account"));
  await choose("Codex work");
  await clickButton("Save");
  expect(sent(request)).toEqual([{ type: "update_workspace", workspace: "c-1", accounts: { codex: "a-codex" }, base_versions: { "accounts.codex": 1 } }]);
});

function stubSettingsViewport() {
  vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: matchesWidthQuery(media, 1440), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  document.documentElement.style.setProperty("--breakpoint-tablet", "768px");
  document.documentElement.style.setProperty("--breakpoint-phone", "390px");
  onTestFinished(() => {
    vi.unstubAllGlobals();
    document.documentElement.style.removeProperty("--breakpoint-tablet");
    document.documentElement.style.removeProperty("--breakpoint-phone");
  });
}

it("opens Settings at the agent accounts from the section's Manage accounts button", async () => {
  stubSettingsViewport();
  render();
  await clickButton((b) => b.getAttribute("aria-label") === "Manage accounts");
  const settings = document.body.querySelector('[aria-label="Settings"]');
  expect(settings).not.toBeNull();
  expect(settings?.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Agent accounts");
});

it("keeps the workspace dialog open and unsaved while an account is added in the Settings over it", async () => {
  stubSettingsViewport();
  const request = render(workspaceOf("c-1", "Main"), [], (body) => Promise.resolve(body.type === "list_dir"
    ? { type: "dir_listing", id: null, path: "/home/dev", entries: [] }
    : { type: "ack", id: null }));
  await clickButton((b) => b.getAttribute("aria-label") === "Manage accounts");
  await clickButton((b) => b.getAttribute("aria-label") === "Add account");
  const fill = (label: string, value: string) => {
    const input = Array.from(document.body.querySelectorAll<HTMLInputElement>("input")).filter((el) => el.labels?.[0]?.textContent === label).at(-1)!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  fill("Name", "Work");
  fill("Config directory", "/home/dev/.claude-work");
  await clickButton("Add");
  expect(sent(request)).toEqual([
    { type: "check_agent_clis" },
    { type: "list_dir", path: "~" },
    { type: "create_account", agent: "claude", name: "Work", config_dir: "/home/dev/.claude-work" },
  ]);
  expect(document.body.textContent).toContain("Workspace settings");
});

it("restores Manage accounts after virtual activation followed by a pointer backdrop dismissal", async () => {
  stubSettingsViewport();
  render();
  await trackMountRefocus()();
  const opener = buttons().find((button) => button.getAttribute("aria-label") === "Manage accounts")!;
  const name = Array.from(document.querySelectorAll<HTMLInputElement>("input")).find((input) => input.labels?.[0]?.textContent === "Name")!;
  act(() => name.focus());
  expect(document.activeElement).toBe(name);
  // An accessibility click activates the button without a pointer-down focus transfer.
  await click(opener);
  const settings = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Settings"]')!;
  expect(settings).not.toBeNull();
  await trackMountRefocus()();
  expect(settings.contains(document.activeElement)).toBe(true);
  const backdrop = settings.closest<HTMLElement>(partSelector.dialogBackdrop)!;
  act(() => {
    backdrop.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }));
    backdrop.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    // jsdom does not perform WebKit's native blur when pressing a nonfocusable backdrop.
    (document.activeElement as HTMLElement).blur();
    backdrop.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerType: "mouse" }));
    backdrop.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
    backdrop.click();
  });
  await vi.waitFor(() => {
    expect(document.querySelector('[role="dialog"][aria-label="Settings"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

it("lists only the agents that may be picked, and the accounts of those", () => {
  render(undefined, [work, codexWork], undefined, { codex: "unavailable" });
  expect(picker("Hub sessions")).toBeDefined();
  expect(picker("Claude Code account")).toBeDefined();
  expect(buttons().some((b) => withoutIsolates(b.getAttribute("aria-label")) === "Codex account")).toBe(false);
  expect(document.body.textContent).not.toContain("Codex, Not installed");
});

it("leaves the missing agents out of both default agent pickers", async () => {
  render(undefined, [], undefined, { codex: "unavailable" });
  await click(picker("Hub sessions"));
  expect(optionTexts()).toEqual(agentLabelsWithoutCodex);
  await choose("Claude Code");
  await click(picker("Project sessions"));
  expect(optionTexts()).toEqual(["Same as hub sessions, Claude Code", ...agentLabelsWithoutCodex]);
});

it("keeps the stored agent in its picker as not installed while it is the value, and drops it once moved off", async () => {
  render(workspaceOf("c-1", "Main", { default_agent: "codex" }), [], undefined, { codex: "unavailable" });
  expect(picker("Hub sessions").textContent).toContain("Codex, Not installed");
  await click(picker("Hub sessions"));
  const codex = Array.from(document.body.querySelectorAll('[role="option"]')).find((o) => o.textContent === "Codex, Not installed");
  expect(codex?.getAttribute("aria-selected")).toBe("true");
  await choose("Claude Code");
  await click(picker("Hub sessions"));
  expect(optionTexts()).toEqual(agentLabelsWithoutCodex);
});

it("keeps a missing agent's row while the workspace pins a named account for it, and drops it once moved off", async () => {
  render(workspaceOf("c-1", "Main", { accounts: { codex: "a-codex" } }), [work, codexWork], undefined, { codex: "unavailable" });
  expect(picker("Codex account").textContent).toContain("Codex work");
  expect(document.body.textContent).toContain("Codex, Not installed");
  await click(picker("Codex account"));
  await choose("Default");
  expect(document.body.textContent).not.toContain("Codex, Not installed");
});

it("lists only the added agents, in the order they were added, in the agent pickers, the account rows and the Advanced tabs", async () => {
  render(undefined, [work, codexWork], undefined, {}, ["grok", "claude"]);
  expect(buttons().some((b) => withoutIsolates(b.getAttribute("aria-label")) === "Codex account")).toBe(false);
  await click(picker("Hub sessions"));
  expect(optionTexts()).toEqual(["Grok Build", "Claude Code"]);
  await choose("Grok Build");
  await click(picker("Project sessions"));
  expect(optionTexts()).toEqual(["Same as hub sessions, Grok Build", "Grok Build", "Claude Code"]);
  await choose("Claude Code");
  await openAdvanced();
  expect(tabNames()).toEqual(["Grok Build", "Claude Code"]);
  expect(buttons().map((b) => withoutIsolates(b.getAttribute("aria-label")) ?? "").filter((label) => /^(Grok Build|Claude Code) account$/.test(label))).toEqual(["Grok Build account", "Claude Code account"]);
});

it("opens a new workspace on the first added agent that may be picked when Claude Code is not added", () => {
  render(undefined, [], undefined, {}, ["codex"]);
  expect(picker("Hub sessions").textContent).toContain("Codex");
});

it("keeps the stored agent in its picker as not added while it is the value, and drops it once moved off", async () => {
  render(workspaceOf("c-1", "Main", { default_agent: "codex" }), [], undefined, {}, ["claude"]);
  expect(picker("Hub sessions").textContent).toContain("Codex, Not added");
  await click(picker("Hub sessions"));
  expect(optionTexts()).toEqual(["Claude Code", "Codex, Not added"]);
  await choose("Claude Code");
  await click(picker("Hub sessions"));
  expect(optionTexts()).toEqual(["Claude Code"]);
});

it("keeps the row of an agent that is not added while the workspace pins a named account for it, marked, and drops it once moved off", async () => {
  render(workspaceOf("c-1", "Main", { accounts: { codex: "a-codex" } }), [work, codexWork], undefined, {}, ["claude"]);
  expect(picker("Codex account").textContent).toContain("Codex work");
  expect(document.body.textContent).toContain("Codex, Not added");
  await click(picker("Codex account"));
  await choose("Default");
  expect(document.body.textContent).not.toContain("Codex, Not added");
});

it("shows the badge after the name of a row that may not be picked, with the row dimmed, and none on the others", () => {
  render(workspaceOf("c-1", "Main", { accounts: { codex: "a-codex" } }), [work, codexWork], undefined, {}, ["claude"]);
  const names = Array.from(document.body.querySelectorAll<HTMLElement>('[aria-hidden="true"].text-sm')).filter((el) => /^(Claude Code|Codex)/.test(el.textContent ?? ""));
  const codex = names.find((el) => el.textContent?.startsWith("Codex"))!;
  const claude = names.find((el) => el.textContent?.startsWith("Claude Code"))!;
  expect(codex.querySelector("[data-variant=bordered]")?.textContent).toBe("Not added");
  expect(codex.querySelector("span.text-app-muted")?.textContent).toBe("Codex");
  expect(claude.querySelector("[data-variant=bordered]")).toBeNull();
  expect(claude.querySelector("span.text-foreground")?.textContent).toBe("Claude Code");
});

it("keeps the Advanced tab of an agent that is not added while the workspace stores a value for it, marked, and drops it once cleared", async () => {
  render(workspaceOf("c-1", "Main", { project_session_launch: { codex: { model: "kept" } } }), [], undefined, {}, ["claude"]);
  await openAdvanced();
  expect(tabNames()).toEqual(["Claude Code", "Codex, Not added"]);
  await clickTab("Codex, Not added");
  await click(groupPicker("Project sessions", "Model").parentElement!.querySelector<HTMLElement>(partSelector.selectClearButton));
  expect(tabNames()).toEqual(["Claude Code"]);
});

it("lists every agent before availability has been determined", async () => {
  render();
  await click(picker("Hub sessions"));
  expect(optionTexts()).toEqual(BASELINE_PROVIDERS.map(({ label }) => label));
});
