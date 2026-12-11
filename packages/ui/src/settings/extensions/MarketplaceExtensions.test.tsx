// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { MIN_SPIN_MS } from "../../components/controls/useMinimumSpin";
import { snapshotState } from "../../fixtures/builders";
import { createFixtureDaemon } from "../../fixtures/fixtureDaemon";
import type { ExtensionsFixture } from "../../fixtures/fixtureExtensions";
import type { ExtensionMarketplace } from "../../protocol";
import { fakeTimers } from "../../test/clock";
import { click, type } from "../../test/dom";
import { partSelector } from "../../primitives";
import { mountHost } from "../../test/mountHost";
import { ExtensionsSection } from "./ExtensionsSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const acme: ExtensionMarketplace = { id: "mkt-acme", name: "acme-plugins", format: "claude", source: "acme/agent-plugins", refreshed_at: 1, created_at: 1 };
const team: ExtensionMarketplace = { id: "mkt-team", name: "team-tools", format: "codex", source: "/code/team-tools", refreshed_at: 1, created_at: 1 };

const library: ExtensionsFixture = {
  marketplaces: [acme, team],
  plugins: {
    [acme.id]: [
      { name: "test-writer", version: "1.3.0", description: "Writes tests.", installable: true },
      { name: "from-npm", installable: false },
    ],
    [team.id]: [{ name: "deploy-helper", description: "Ships builds.", installable: true }],
  },
};

async function mount(extensions: ExtensionsFixture = library) {
  const daemon = createFixtureDaemon({ state: snapshotState({}), extensions });
  const container = mountHost(<ExtensionsSection />, { daemon });
  await settle();
  const tab = [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((element) => element.textContent === "Marketplace")!;
  await click(tab);
  await settle();
  return { container, daemon };
}

const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await act(async () => {});
};
const strip = (text: string | null | undefined) => (text ?? "").replace(/[⁨⁩]/g, "");
const rowOf = (container: HTMLElement, name: string) => [...container.querySelectorAll<HTMLElement>('[role="listitem"]')].find((row) => strip(row.textContent).includes(name))!;
const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');
const installButton = (name: string) => [...dialog()!.querySelectorAll<HTMLButtonElement>("button")].find((button) => strip(button.getAttribute("aria-label")).includes(`Install ${name}`))!;
const opener = (row: HTMLElement) => row.querySelector<HTMLButtonElement>("button")!;
const failed = { code: "store_write_failed", params: { cause: "other", detail: "disk I/O error" }, message: "disk I/O error" } as const;

it("lists only the added marketplaces, each with its format, source and how many plugins are not installed", async () => {
  const { container } = await mount();
  expect([...container.querySelectorAll("h3")].map((heading) => strip(heading.textContent))).toEqual(["Added marketplaces2"]);
  expect(strip(rowOf(container, "acme-plugins").textContent)).toContain("Claude Code");
  expect(strip(rowOf(container, "acme-plugins").textContent)).toContain("acme/agent-plugins");
  expect(strip(rowOf(container, "acme-plugins").textContent)).toContain("2 not installed");
  expect(strip(rowOf(container, "team-tools").textContent)).toContain("1 not installed");
  expect(container.textContent).not.toContain("Writes tests.");
});

it("filters the marketplaces by name or source", async () => {
  const { container } = await mount();
  type(container.querySelector<HTMLInputElement>('input[type="search"]')!, "/code");
  await settle();
  expect(container.querySelectorAll('[role="listitem"]')).toHaveLength(1);
  expect(strip(container.textContent)).toContain("team-tools");
  type(container.querySelector<HTMLInputElement>('input[type="search"]')!, "zzz");
  await settle();
  expect(container.textContent).toContain("Nothing matches the search");
});

it("says a marketplace offers no plugins, and a failed catalogue compactly on its row", async () => {
  const { container } = await mount({ ...library, plugins: { [acme.id]: [] }, catalogue: { [team.id]: failed } });
  expect(strip(rowOf(container, "acme-plugins").textContent)).toContain("Offers no plugins");
  expect(strip(rowOf(container, "team-tools").textContent)).toContain("Could not list the plugins");
});

it("opens a dialog of all the plugins of a marketplace when its row is pressed, an installed one marked Installed", async () => {
  const { container, daemon } = await mount();
  await daemon.request({ type: "install_marketplace_plugin", marketplace: acme.id, plugin: "test-writer" });
  await settle();
  expect(strip(rowOf(container, "acme-plugins").textContent)).toContain("1 not installed");
  await click(opener(rowOf(container, "acme-plugins")));
  await settle();
  const text = strip(dialog()?.textContent);
  expect(text).toContain("acme-plugins offers these plugins.");
  expect(text).toContain("test-writer");
  expect(text).toContain("1.3.0");
  expect(text).toContain("Writes tests.");
  expect(text).toContain("Installed");
  expect(text).toContain("from-npm");
  expect(installButton("test-writer")).toBeUndefined();
});

it("keeps Install unavailable for a plugin whose source cannot be installed from, and says why", async () => {
  const { container, daemon } = await mount();
  await click(opener(rowOf(container, "acme-plugins")));
  await settle();
  const button = installButton("from-npm");
  expect(button.getAttribute("aria-disabled")).toBe("true");
  await click(button);
  await settle();
  expect((await daemon.request({ type: "list_extensions" })).extensions).toEqual([]);
  expect(dialog()?.textContent).toContain("Its source is not one the app can install from.");
});

it("installs a plugin from the dialog, leaves it open with the row marked Installed and says so, the plugin holding the default rule", async () => {
  const { container, daemon } = await mount();
  const notice = vi.spyOn(daemon, "showNotice");
  // The section reads `showNotice` when it renders: opening the dialog renders it again, with the spy.
  await click(opener(rowOf(container, "acme-plugins")));
  await settle();
  await click(installButton("test-writer"));
  await settle();
  const [installed] = (await daemon.request({ type: "list_extensions" })).extensions;
  expect(installed).toMatchObject({ name: "test-writer", origin: "marketplace", marketplace: acme.id, auto_update: false });
  expect(dialog()).not.toBeNull();
  const row = rowOf(dialog()!, "test-writer");
  expect(strip(row.textContent)).toContain("Installed");
  expect(installButton("test-writer")).toBeUndefined();
  expect(installButton("from-npm")).toBeDefined();
  expect(strip(notice.mock.calls[0]?.[0])).toBe("Installed test-writer");
  expect(await daemon.request({ type: "get_extension_rules", extension: installed!.id })).toMatchObject({ rules: [{ session_kinds: "both" }] });
});

it("leaves the section on the tab it was on behind the dialog an install leaves open", async () => {
  const { container } = await mount();
  const selectedTab = () => [...container.querySelectorAll<HTMLElement>('[role="tab"][aria-selected="true"]')].map((tab) => tab.textContent);
  expect(selectedTab()).toEqual(["Marketplace"]);
  await click(opener(rowOf(container, "acme-plugins")));
  await settle();
  await click(installButton("test-writer"));
  await settle();
  expect(dialog()).not.toBeNull();
  expect(selectedTab()).toEqual(["Marketplace"]);
});

const trio: ExtensionsFixture = {
  marketplaces: [acme],
  plugins: { [acme.id]: ["first", "second", "third"].map((name) => ({ name, installable: true })) },
};

/** Installs `name` from the open dialog with focus on its Install button, as a keyboard user does. */
async function installFocused(name: string) {
  installButton(name).focus();
  await click(installButton(name));
  await settle();
}

it("moves focus from an Install that turned into the mark to the next plugin's Install", async () => {
  const { container } = await mount(trio);
  await click(opener(rowOf(container, "acme-plugins")));
  await settle();
  await installFocused("second");
  expect(document.activeElement).toBe(installButton("third"));
});

it("moves focus to the previous plugin's Install when none after the one installed is left", async () => {
  const { container } = await mount(trio);
  await click(opener(rowOf(container, "acme-plugins")));
  await settle();
  await installFocused("third");
  expect(document.activeElement).toBe(installButton("second"));
});

it("moves focus to the dialog's close button when no Install is left", async () => {
  const { container, daemon } = await mount(trio);
  await daemon.request({ type: "install_marketplace_plugin", marketplace: acme.id, plugin: "first" });
  await daemon.request({ type: "install_marketplace_plugin", marketplace: acme.id, plugin: "second" });
  await settle();
  await click(opener(rowOf(container, "acme-plugins")));
  await settle();
  await installFocused("third");
  const close = dialog()!.querySelector<HTMLElement>(partSelector.dialogCloseButton)!;
  expect(close).not.toBeNull();
  expect(document.activeElement).toBe(close);
});

/** A marketplace listing `plugins` in order, each installable unless named in `notInstallable`. */
const listing = (plugins: string[], notInstallable: string[]): ExtensionsFixture => ({
  marketplaces: [acme],
  plugins: { [acme.id]: plugins.map((name) => ({ name, installable: !notInstallable.includes(name) })) },
});

it("skips an Install that is unavailable when moving focus on: to the next installable plugin's", async () => {
  const { container } = await mount(listing(["first", "second", "third", "fourth"], ["third"]));
  await click(opener(rowOf(container, "acme-plugins")));
  await settle();
  await installFocused("second");
  expect(document.activeElement).toBe(installButton("fourth"));
});

it("skips an Install that is unavailable when moving focus on: to the previous installable plugin's when none after is installable", async () => {
  const { container } = await mount(listing(["first", "second", "third", "fourth"], ["first", "fourth"]));
  await click(opener(rowOf(container, "acme-plugins")));
  await settle();
  await installFocused("third");
  expect(document.activeElement).toBe(installButton("second"));
  await installFocused("second");
  expect(document.activeElement).toBe(dialog()!.querySelector(partSelector.dialogCloseButton));
});

it("shows the failure of a catalogue in the dialog, with Try again", async () => {
  const { container } = await mount({ ...library, catalogue: { [team.id]: failed } });
  await click(opener(rowOf(container, "team-tools")));
  await settle();
  expect([...dialog()!.querySelectorAll("button")].some((button) => button.textContent === "Try again")).toBe(true);
});

it("spins every row's Refresh together for at least the minimum time while Refresh all marketplaces runs", async () => {
  fakeTimers();
  const { container } = await mount();
  const spinning = () => [...container.querySelectorAll<SVGElement>('[role="listitem"] button svg')].filter((icon) => icon.getAttribute("class")?.includes("animate-spin-slow")).length;
  const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  expect(spinning()).toBe(0);
  await click(document.body.querySelector('[aria-label="Refresh all marketplaces"]'));
  expect(spinning()).toBe(2);
  await advance(MIN_SPIN_MS - 1);
  expect(spinning()).toBe(2);
  await advance(1);
  expect(spinning()).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it("lets a plugin's long description wrap onto as many lines as it needs, not clipped to one", async () => {
  const long = "Reviews every change for correctness, style and missing tests, then explains each finding in plain language so the author can act on it without a second round of questions about what was meant.";
  const { container } = await mount({ ...library, plugins: { ...library.plugins, [acme.id]: [{ name: "long-winded", description: long, installable: true }] } });
  await click(opener(rowOf(container, "acme-plugins")));
  await settle();
  const text = [...dialog()!.querySelectorAll<HTMLElement>("*")].find((element) => element.children.length === 0 && element.textContent === long)!;
  expect(text).toBeDefined();
  expect(text.getAttribute("title")).toBeNull();
  const clipping = /(^|\s)(truncate|whitespace-nowrap|overflow-hidden|line-clamp-\d+|text-ellipsis)(\s|$)/;
  for (let element: HTMLElement | null = text; element && element !== dialog(); element = element.parentElement) {
    expect(element.className, element.outerHTML.slice(0, 120)).not.toMatch(clipping);
  }
});
