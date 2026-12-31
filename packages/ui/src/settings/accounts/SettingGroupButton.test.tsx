// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { messageText } from "../../i18n/catalog";
import { errorAlerts } from "../../components/alerts/errorAlerts";
import { acknowledgeAllAlerts } from "../../test/alertQueue";
import { FIXTURE_PROVIDERS } from "../../fixtures/fixtureProviders";
import { LanguageProvider } from "../../i18n/react";
import type { ClientRequestBody, ProviderInfo, Settings } from "../../protocol";
import { providerPresentation, settingGroups } from "../../providers/registry";
import { partSelector } from "../../primitives";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { fakeTimers, runOutTimers } from "../../test/clock";
import { AgentProviderSettings } from "./AgentProviderSettings";
import { AgentSettingsDialog } from "./AgentSettingsDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DEFAULTS = { agent_model_haiku: "luna", agent_model_sonnet: "sol", agent_model_opus: "astra", agent_model_fable: "astra" };
type Values = Settings["provider_settings"][string];

/** Codex's settings with the values in effect `values`, over a daemon that saves a choice as the real one does, a cleared
 * one going back to its default, unless `refuse` names its setting. */
function mountCodex(values: Values = {}, { refuse, change = (provider) => provider }: { refuse?: string; change?: (provider: ProviderInfo) => ProviderInfo } = {}) {
  const request = vi.fn(async (body: ClientRequestBody) => {
    if (body.type !== "set_provider_setting") throw new Error(`unexpected ${body.type}`);
    if (body.setting === refuse) throw new Error("save refused");
    const value = body.value ?? DEFAULTS[body.setting as keyof typeof DEFAULTS];
    daemon.store.setState(({ settings }) => ({ settings: { ...settings, provider_settings: { codex: { ...settings.provider_settings.codex, [body.setting]: value } } } }));
    return { type: "ack" as const, id: null };
  });
  const providers = FIXTURE_PROVIDERS.map((provider) => (provider.id === "codex" ? change(provider) : provider));
  const daemon = testDaemon({ state: { providers }, request });
  daemon.store.setState(({ settings }) => ({ settings: { ...settings, provider_settings: { codex: { ...DEFAULTS, ...values } } } }));
  return { container: mountHost(<LanguageProvider><AgentProviderSettings agent="codex" /></LanguageProvider>, { daemon }), request };
}

const HEADING = "Models for Claude subagents";
const buttons = (root: ParentNode, name: string) => [...root.querySelectorAll<HTMLButtonElement>("button")].filter((button) => button.textContent!.startsWith(name));
const describedText = (element: Element) => element.getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)?.textContent).join(" ");
const dialog = (heading = HEADING) => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find((element) => element.textContent!.includes(heading));
const press = (button: HTMLElement) => act(async () => { button.focus(); button.click(); });
const families = () => [...dialog()!.querySelectorAll("select")];

async function open(container: HTMLElement) {
  await press(buttons(container, "Edit")[0]!);
  return dialog()!;
}

const nameOf = (element: Element) => element.getAttribute("aria-labelledby")!.split(" ").map((id) => document.getElementById(id)?.textContent).join(" ");
const compatibility = (container: HTMLElement) => container.querySelector<HTMLInputElement>('input[role="switch"][aria-label^="Claude compatibility"]');

it("opens a provider's grouped settings from a button before the switch they belong to, on or off", () => {
  for (const claude_compatibility of [false, true]) {
    const { container } = mountCodex({ claude_compatibility, agent_model_opus: "terra" });
    expect(container.querySelectorAll('button[aria-label^="About"]')).toHaveLength(2);
    expect(container.textContent).not.toMatch(/Haiku|Default|Customized/);
    const [edit, ...others] = buttons(container, "Edit");
    expect(others).toEqual([]);
    expect(nameOf(edit!)).toBe(`Edit ${HEADING}`);
    expect(edit!.getAttribute("aria-disabled")).toBeNull();
    const toggle = compatibility(container)!;
    expect(toggle.checked).toBe(claude_compatibility);
    expect(edit!.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(edit!.parentElement!.contains(toggle)).toBe(true);
  }
});

it("lists the group's settings in the dialog as a mapping, and saves a choice at once", async () => {
  const { container, request } = mountCodex({ agent_model_opus: "terra" });
  const shown = await open(container);
  expect(shown.textContent).toContain("runs in Codex on the newest model the account offers of the family beside it.");
  expect(shown.textContent).toContain("Claude model");
  expect(shown.textContent).toContain("Codex model family");
  expect([...shown.querySelectorAll(partSelector.fieldLabel)].map((label) => label.textContent)).toEqual(["Haiku", "Sonnet", "Opus", "Fable"]);
  expect(families().map((select) => select.value)).toEqual(["luna", "sol", "terra", "astra"]);
  // Each has a default, so nothing offers to leave it unset.
  expect([...families()[0]!.options].filter(({ value }) => value).map((option) => option.textContent)).toEqual(["Luna", "Terra", "Sol", "Astra", "Same as the starting agent"]);
  expect(shown.querySelectorAll('button[aria-label^="About"]')).toHaveLength(0);
  await act(async () => {
    families()[0]!.value = "parent";
    families()[0]!.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "set_provider_setting", agent: "codex", setting: "agent_model_haiku", value: "parent" });
  expect(families()[0]!.value).toBe("parent");
});

it("has Claude Code's settings for Codex's agents the same way, in the one direction they apply to", async () => {
  const saved = vi.fn(async () => ({ type: "ack" as const, id: null }));
  const daemon = testDaemon({ state: { providers: FIXTURE_PROVIDERS }, request: saved });
  daemon.store.setState(({ settings }) => ({ settings: { ...settings, provider_settings: { claude: { agent_model_luna: "haiku", agent_model_terra: "sonnet", agent_model_sol: "parent", agent_model_astra: "opus" } } } }));
  const container = mountHost(<LanguageProvider><AgentProviderSettings agent="claude" /></LanguageProvider>, { daemon });
  const [edit, ...others] = buttons(container, "Edit");
  expect(others).toEqual([]);
  expect(nameOf(edit!)).toBe("Edit Models for Codex subagents");
  expect(edit!.parentElement!.querySelector('input[role="switch"]')?.getAttribute("aria-label")).toMatch(/^Codex compatibility for .*Claude Code/);
  await press(edit!);
  const shown = dialog("Models for Codex subagents")!;
  expect(shown.textContent).toContain("A subagent defined for Codex that asks for one of these models, whatever its version, runs in Claude Code on the newest version of the model beside it.");
  expect(shown.textContent).toContain("Codex model");
  expect(shown.textContent).toContain("Claude model");
  expect([...shown.querySelectorAll(partSelector.fieldLabel)].map((label) => label.textContent)).toEqual(["Luna", "Terra", "Sol", "Astra"]);
  const selects = [...shown.querySelectorAll("select")];
  expect(selects.map((select) => select.value)).toEqual(["haiku", "sonnet", "parent", "opus"]);
  expect([...selects[0]!.options].filter(({ value }) => value).map((option) => option.textContent)).toEqual(["Haiku", "Sonnet", "Opus", "Fable", "Same as the starting agent"]);
  await press(buttons(shown, "Restore defaults")[0]!);
  expect(saved).toHaveBeenCalledExactlyOnceWith({ type: "set_provider_setting", agent: "claude", setting: "agent_model_sol", value: null });
});

it("restores the defaults by clearing the changed settings alone, and then has nothing to restore", async () => {
  const { container, request } = mountCodex({ agent_model_haiku: "parent", agent_model_opus: "terra" });
  const restore = buttons(await open(container), "Restore defaults")[0]!;
  expect(restore.getAttribute("aria-disabled")).toBeNull();
  await press(restore);
  expect(request.mock.calls.map(([body]) => body)).toEqual(["agent_model_haiku", "agent_model_opus"].map((setting) => ({ type: "set_provider_setting", agent: "codex", setting, value: null })));
  expect(families().map((select) => select.value)).toEqual(["luna", "sol", "astra", "astra"]);
  expect(restore.getAttribute("aria-disabled")).toBe("true");
  expect(describedText(restore)).toBe(messageText("en", "settings.accounts.settingGroup.atDefaults"));
  expect(document.activeElement).toBe(restore);
  await press(restore);
  expect(request).toHaveBeenCalledTimes(2);
});

it("reports one alert for defaults that could not all be restored, and keeps what failed", async () => {
  const { container } = mountCodex({ agent_model_haiku: "parent", agent_model_opus: "terra" }, { refuse: "agent_model_haiku" });
  const restore = buttons(await open(container), "Restore defaults")[0]!;
  await press(restore);
  expect(errorAlerts.getSnapshot().map((alert) => alert.title)).toEqual(["Could not restore the default models"]);
  acknowledgeAllAlerts();
  expect(families().map((select) => select.value)).toEqual(["parent", "sol", "astra", "astra"]);
  expect(restore.getAttribute("aria-disabled")).toBeNull();
});

it("returns focus to the row's button when the dialog closes", async () => {
  fakeTimers();
  const { container } = mountCodex();
  const edit = buttons(container, "Edit")[0]!;
  await open(container);
  runOutTimers();
  expect(dialog()!.contains(document.activeElement)).toBe(true);
  await press(dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!);
  runOutTimers();
  expect(dialog()).toBeUndefined();
  expect(document.activeElement).toBe(edit);
});

it("lists only the settings of the group the daemon serves, and has no button where it serves none", async () => {
  const served = (keep: (id: string) => boolean) => (provider: ProviderInfo) => ({ ...provider, settings: provider.settings.filter(({ id }) => keep(id)) });
  expect(mountCodex({}, { change: served((id) => !id.startsWith("agent_model_")) }).container.textContent).not.toMatch(/Edit|Models for/);
  await open(mountCodex({}, { change: served((id) => id !== "agent_model_fable") }).container);
  expect(families().map((select) => select.value)).toEqual(["luna", "sol", "astra"]);
});

it("keeps the button on a row of its own where the daemon does not serve the switch", async () => {
  const { container } = mountCodex({}, { change: (provider) => ({ ...provider, settings: provider.settings.filter(({ id }) => id !== "claude_compatibility") }) });
  expect(compatibility(container)).toBeNull();
  expect(container.textContent).toContain(HEADING);
  expect(buttons(container, "Edit")).toHaveLength(1);
  await open(container);
  expect(families()).toHaveLength(4);
});

it("groups only settings with a value to choose that the provider serves, every one of a model family, each in one group on a switch it serves, under an id no setting has", () => {
  const grouped = FIXTURE_PROVIDERS.flatMap((provider) => settingGroups(provider.id).map((group) => [provider, group] as const));
  expect(grouped.length).toBeGreaterThan(0);
  for (const [provider, [id, { on, settings: members }]] of grouped) {
    expect(provider.settings.find((setting) => setting.id === on)?.kind.type, on).toBe("switch");
    expect(provider.settings.map((setting) => setting.id)).not.toContain(id);
    expect(members).toEqual(expect.arrayContaining(provider.settings.filter((setting) => setting.kind.type === "model_family").map((setting) => setting.id)));
    for (const member of members) {
      expect(provider.settings.find((setting) => setting.id === member)?.kind.type, member).toMatch(/^(choice|model_family)$/);
      expect(settingGroups(provider.id).filter(([, { settings }]) => settings.includes(member)), member).toHaveLength(1);
    }
  }
});

it("opens each of a provider's mappings from the row of its own switch, with that agent's models alone", async () => {
  const daemon = testDaemon({ state: { providers: FIXTURE_PROVIDERS } });
  const container = mountHost(<LanguageProvider><AgentProviderSettings agent="grok" /></LanguageProvider>, { daemon });
  const edits = buttons(container, "Edit");
  expect(edits.map(nameOf)).toEqual(["Edit Models for Claude subagents", "Edit Models for Codex subagents"]);
  for (const [index, heading, models] of [[0, HEADING, ["Haiku", "Sonnet", "Opus", "Fable"]], [1, "Models for Codex subagents", ["Luna", "Terra", "Sol", "Astra"]]] as const) {
    await press(edits[index]!);
    const opened = dialog(heading)!;
    const selects = [...opened.querySelectorAll("select")];
    expect(selects).toHaveLength(models.length);
    for (const model of models) expect(opened.textContent).toContain(model);
    expect([...selects[0]!.options].map((option) => option.textContent!.trim()).filter(Boolean)).toEqual(["Grok", "Grok Fast", "Same as the starting agent"]);
    await press(opened.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!);
  }
});

const GROUPED = FIXTURE_PROVIDERS.filter(({ id }) => settingGroups(id).length > 0);
const headingOf = (agent: ProviderInfo["id"], group: string) => (providerPresentation(agent)!.messages.en as Record<string, string>)[`provider.${agent}.setting.${group}.heading`]!;
const pressEscape = () => act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));

/** `provider`'s settings over a daemon that takes every save, each switch off and each setting of a group on a value
 * other than its default. */
function mountProvider(provider: ProviderInfo) {
  const request = vi.fn(async (_body: ClientRequestBody) => ({ type: "ack" as const, id: null }));
  const daemon = testDaemon({ state: { providers: FIXTURE_PROVIDERS }, request });
  const values = Object.fromEntries(provider.settings.flatMap(({ id, kind }): [string, boolean | string][] => {
    if (kind.type === "switch") return [[id, false]];
    const other = kind.choices.find(({ value }) => value !== kind.default);
    return other ? [[id, other.value]] : [];
  }));
  daemon.store.setState(({ settings }) => ({ settings: { ...settings, provider_settings: { [provider.id]: values } } }));
  return { container: mountHost(<LanguageProvider><AgentProviderSettings agent={provider.id} /></LanguageProvider>, { daemon }), request };
}

it.each(GROUPED.map((provider) => [provider.id, provider] as const))("%s has each group's Edit button before the switch the group belongs to, available while that switch is off", async (agent, provider) => {
  fakeTimers();
  const { container, request } = mountProvider(provider);
  const groups = settingGroups(agent);
  const edits = buttons(container, "Edit");
  expect(edits.map(nameOf).sort()).toEqual(groups.map(([group]) => `Edit ${headingOf(agent, group)}`).sort());
  for (const [group, { on }] of groups) {
    const edit = edits.find((button) => nameOf(button) === `Edit ${headingOf(agent, group)}`)!;
    const toggle = edit.parentElement!.querySelector<HTMLInputElement>('input[role="switch"]')!;
    expect(edit.getAttribute("aria-disabled")).toBeNull();
    expect(edit.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(toggle.checked).toBe(false);
    // Which switch it is shows in what turning it on saves.
    request.mockClear();
    await press(toggle);
    expect(request).toHaveBeenCalledExactlyOnceWith({ type: "set_provider_setting", agent, setting: on, value: true });
  }
});

it("restores in one mapping of a provider with several only that mapping's settings", async () => {
  fakeTimers();
  const several = GROUPED.filter(({ id }) => settingGroups(id).length > 1);
  expect(several.length).toBeGreaterThan(0);
  for (const provider of several) {
    const { container, request } = mountProvider(provider);
    for (const [group, { settings }] of settingGroups(provider.id)) {
      const heading = headingOf(provider.id, group);
      await press(buttons(container, "Edit").find((button) => nameOf(button) === `Edit ${heading}`)!);
      request.mockClear();
      await press(buttons(dialog(heading)!, "Restore defaults")[0]!);
      expect(request.mock.calls.map(([body]) => body), heading).toEqual(settings.map((setting) => ({ type: "set_provider_setting", agent: provider.id, setting, value: null })));
      await press(dialog(heading)!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!);
      runOutTimers();
    }
  }
});

it("keeps the stored value of a choice that could not be saved, and raises an alert", async () => {
  fakeTimers();
  const { container } = mountCodex({ agent_model_haiku: "terra" }, { refuse: "agent_model_haiku" });
  await open(container);
  await act(async () => {
    families()[0]!.value = "parent";
    families()[0]!.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(errorAlerts.getSnapshot()).toHaveLength(1);
  acknowledgeAllAlerts();
  expect(families()[0]!.value).toBe("terra");
});

it("raises one alert, not one for each, where none of the defaults could be restored", async () => {
  fakeTimers();
  const { container, request } = mountCodex({ agent_model_haiku: "parent", agent_model_opus: "terra" });
  request.mockImplementation(async () => { throw new Error("save refused"); });
  const restore = buttons(await open(container), "Restore defaults")[0]!;
  await press(restore);
  expect(request).toHaveBeenCalledTimes(2);
  expect(errorAlerts.getSnapshot()).toHaveLength(1);
  acknowledgeAllAlerts();
  expect(families().map((select) => select.value)).toEqual(["parent", "sol", "terra", "astra"]);
  expect(restore.getAttribute("aria-disabled")).toBeNull();
});

it("closes on Escape only the mapping over the agent's settings dialog, returning focus to Edit, and the next Escape the dialog under it", async () => {
  fakeTimers();
  const daemon = testDaemon({ state: { providers: FIXTURE_PROVIDERS } });
  daemon.store.setState(({ settings }) => ({ settings: { ...settings, added_agents: ["codex"] } }));
  const closed = vi.fn();
  mountHost(<LanguageProvider><AgentSettingsDialog agent="codex" onClose={closed} onGone={() => {}} /></LanguageProvider>, { daemon });
  runOutTimers();
  const edit = buttons(document.body, "Edit").find((button) => nameOf(button) === `Edit ${HEADING}`)!;
  // The dialogs as they are stacked, the mapping's after the settings' (whose Edit button holds the heading too).
  const open = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')];
  await press(edit);
  runOutTimers();
  const [under, mapping, ...more] = open();
  expect(more).toEqual([]);
  expect(under!.contains(edit)).toBe(true);
  expect(mapping!.querySelectorAll("select")).toHaveLength(4);
  expect(mapping!.contains(document.activeElement)).toBe(true);

  await pressEscape();
  runOutTimers();
  expect(open()).toEqual([under]);
  expect(closed).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(edit);

  await pressEscape();
  expect(closed).toHaveBeenCalledTimes(1);
});
