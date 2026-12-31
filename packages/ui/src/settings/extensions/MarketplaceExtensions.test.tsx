// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { messageText } from "../../i18n/catalog";
import { errorAlerts } from "../../components/alerts/errorAlerts";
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
const uninstallButton = (name: string) => [...dialog()!.querySelectorAll<HTMLButtonElement>("button")].find((button) => strip(button.getAttribute("aria-label")) === `Uninstall ${name}`)!;
const confirmation = () => document.body.querySelector<HTMLElement>('[role="alertdialog"]');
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

it("opens a dialog of all the plugins of a marketplace when its row is pressed, an installed one marked Installed after its version with Uninstall at its end", async () => {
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
  const row = rowOf(dialog()!, "test-writer");
  expect(strip(row.textContent)).toMatch(/^test-writer, 1\.3\.0, InstalledWrites tests\.Uninstall$/);
  expect([...row.querySelectorAll("button")]).toEqual([uninstallButton("test-writer")]);
  expect(uninstallButton("from-npm")).toBeUndefined();
});

it("marks an installed plugin without a version Installed right after its name", async () => {
  const { container, daemon } = await mount();
  await daemon.request({ type: "install_marketplace_plugin", marketplace: team.id, plugin: "deploy-helper" });
  await settle();
  await click(opener(rowOf(container, "team-tools")));
  await settle();
  expect(strip(rowOf(dialog()!, "deploy-helper").textContent)).toMatch(/^deploy-helper, InstalledShips builds\.Uninstall$/);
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
  expect(dialog()?.textContent).toContain(messageText("en", "settings.extensions.marketplace.plugins.notInstallable"));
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

it("moves focus from an Install that gave way to Uninstall to the next plugin's Install", async () => {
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

/** The section with the plugins of `trio` named in `held` installed, and the marketplace's dialog open. */
async function openWith(held: string[], extensions: ExtensionsFixture = trio) {
  const mounted = await mount(extensions);
  for (const plugin of held) await act(async () => void (await mounted.daemon.request({ type: "install_marketplace_plugin", marketplace: acme.id, plugin })));
  await settle();
  await click(opener(rowOf(mounted.container, "acme-plugins")));
  await settle();
  return mounted;
}
const packagesOf = async (daemon: Awaited<ReturnType<typeof mount>>["daemon"]) => (await daemon.request({ type: "list_extensions" })).extensions;
const confirmButton = (label: string) => [...confirmation()!.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === label)!;
/** Lets a closed dialog's own focus return, a frame later, run too. */
const settleFocus = async () => {
  await settle();
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 50))));
};

it("asks before uninstalling, then leaves the dialog open with Install back on the row and focus on it", async () => {
  const { container, daemon } = await openWith(["second"]);
  uninstallButton("second").focus();
  await click(uninstallButton("second"));
  await settle();
  expect(strip(confirmation()?.textContent)).toContain("Uninstall plugin");
  expect(strip(confirmation()?.textContent)).toContain("second will be uninstalled, with every version it holds.");
  expect(await packagesOf(daemon)).toHaveLength(1);
  await click(confirmButton("Uninstall"));
  await settleFocus();
  expect(await packagesOf(daemon)).toEqual([]);
  expect((await daemon.request({ type: "list_extension_marketplaces" })).marketplaces).toEqual([acme]);
  expect(confirmation()).toBeNull();
  expect(strip(rowOf(dialog()!, "second").textContent)).toBe("secondInstall");
  expect(document.activeElement).toBe(installButton("second"));
  expect(strip(rowOf(container, "acme-plugins").textContent)).toContain("3 not installed");
});

it("keeps the plugin and gives focus back to its Uninstall when the confirmation is cancelled", async () => {
  const { daemon } = await openWith(["second"]);
  uninstallButton("second").focus();
  await click(uninstallButton("second"));
  await settle();
  await click(confirmButton("Cancel"));
  await settleFocus();
  expect(await packagesOf(daemon)).toHaveLength(1);
  expect(document.activeElement).toBe(uninstallButton("second"));
});

it("uninstalls only this marketplace's plugin when another marketplace's has the same name", async () => {
  const { daemon } = await mount({ marketplaces: [acme, team], plugins: { [acme.id]: [{ name: "same", installable: true }], [team.id]: [{ name: "same", installable: true }] } });
  for (const marketplace of [team.id, acme.id]) await act(async () => void (await daemon.request({ type: "install_marketplace_plugin", marketplace, plugin: "same" })));
  await settle();
  await click(opener(rowOf(document.body, "acme-plugins")));
  await settle();
  await click(uninstallButton("same"));
  await settle();
  await click(confirmButton("Uninstall"));
  await settle();
  expect((await packagesOf(daemon)).map((pkg) => pkg.marketplace)).toEqual([team.id]);
});

it("closes the question without a word once its package has gone, and never turns it to the one installed again meanwhile", async () => {
  const { daemon } = await openWith(["second"]);
  await click(uninstallButton("second"));
  await settle();
  const [asked] = await packagesOf(daemon);
  await act(async () => void (await daemon.request({ type: "delete_extension", extension: asked!.id })));
  await act(async () => void (await daemon.request({ type: "install_marketplace_plugin", marketplace: acme.id, plugin: "second" })));
  await settle();
  expect(confirmation()).toBeNull();
  expect(await packagesOf(daemon)).toHaveLength(1);
  expect(uninstallButton("second")).toBeDefined();
});

it("keeps the question and the plugin when the uninstall is refused", async () => {
  const { daemon } = await openWith(["second"]);
  // The confirmation reads `request` when it renders: the spy is in place before it opens.
  const request = daemon.request.bind(daemon);
  vi.spyOn(daemon, "request").mockImplementation(((body: Parameters<typeof request>[0]) => (body.type === "delete_extension" ? Promise.reject(new Error("disk I/O error")) : request(body))) as typeof daemon.request);
  await click(uninstallButton("second"));
  await settle();
  await click(confirmButton("Uninstall"));
  await settle();
  expect(errorAlerts.getSnapshot().map((alert) => alert.title)).toEqual(["Could not uninstall the plugin"]);
  expect(confirmation()).not.toBeNull();
  expect(uninstallButton("second")).toBeDefined();
  expect(installButton("second")).toBeUndefined();
});

it("never lands focus on Uninstall where an Install gave way, the last one left included", async () => {
  await openWith(["first", "second"]);
  const install = installButton("third");
  await installFocused("third");
  await settleFocus();
  expect(uninstallButton("third")).toBeDefined();
  // Not the same element under another name, which would keep the focus the press gave it.
  expect(uninstallButton("third")).not.toBe(install);
  expect(document.activeElement).toBe(dialog()!.querySelector(partSelector.dialogCloseButton));
});

/** The question about `second` open over the dialog, pressed with focus on its Uninstall, as the marketplace is refreshed
 * elsewhere: the catalogue is being read again, its list gone from the dialog, until `answer` is called. */
async function refreshUnderQuestion() {
  const daemon = createFixtureDaemon({ state: snapshotState({}), extensions: trio });
  const request = daemon.request.bind(daemon);
  let hold = false;
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const sent = vi.spyOn(daemon, "request").mockImplementation((async (body: Parameters<typeof request>[0]) => {
    if (hold && body.type === "list_marketplace_plugins") await held;
    return request(body);
  }) as typeof daemon.request);
  await request({ type: "install_marketplace_plugin", marketplace: acme.id, plugin: "first" });
  await request({ type: "install_marketplace_plugin", marketplace: acme.id, plugin: "second" });
  const container = mountHost(<ExtensionsSection />, { daemon });
  await settle();
  await click([...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((element) => element.textContent === "Marketplace")!);
  await settle();
  await click(opener(rowOf(container, "acme-plugins")));
  await settle();
  const target = (await packagesOf(daemon)).find((pkg) => pkg.name === "second")!;
  uninstallButton("second").focus();
  await click(uninstallButton("second"));
  await settleFocus();
  expect(confirmation()!.contains(document.activeElement)).toBe(true);
  hold = true;
  await act(async () => void (await request({ type: "refresh_extension_marketplace", marketplace: acme.id })));
  await settleFocus();
  expect(dialog()!.querySelector('[role="list"]')).toBeNull();
  expect(strip(confirmation()?.textContent)).toContain("second will be uninstalled");
  expect(confirmation()!.contains(document.activeElement)).toBe(true);
  return { daemon, sent, target, answer: () => act(async () => release()) };
}

it("keeps focus in the dialog when the question is cancelled while the catalogue is being read again", async () => {
  const { daemon, answer } = await refreshUnderQuestion();
  await click(confirmButton("Cancel"));
  await settleFocus();
  expect(confirmation()).toBeNull();
  expect(document.activeElement).toBe(dialog()!.querySelector(partSelector.dialogCloseButton));
  await answer();
  await settleFocus();
  expect(await packagesOf(daemon)).toHaveLength(2);
  expect(dialog()!.contains(document.activeElement)).toBe(true);
});

it("uninstalls the package first asked about, focus staying in the dialog, when it is confirmed while the catalogue is being read again", async () => {
  const { daemon, sent, target, answer } = await refreshUnderQuestion();
  await click(confirmButton("Uninstall"));
  await settleFocus();
  expect(sent.mock.calls.map(([body]) => body).filter((body) => body.type === "delete_extension")).toEqual([{ type: "delete_extension", extension: target.id }]);
  expect(confirmation()).toBeNull();
  expect(document.activeElement).toBe(dialog()!.querySelector(partSelector.dialogCloseButton));
  await answer();
  await settleFocus();
  expect((await packagesOf(daemon)).map((pkg) => pkg.name)).toEqual(["first"]);
  expect(installButton("second")).toBeDefined();
  expect(dialog()!.contains(document.activeElement)).toBe(true);
});

it("goes back to the plugin's own row when the catalogue has been read again before the question is cancelled", async () => {
  const { answer } = await refreshUnderQuestion();
  await answer();
  await settleFocus();
  expect(confirmation()!.contains(document.activeElement)).toBe(true);
  await click(confirmButton("Cancel"));
  await settleFocus();
  expect(document.activeElement).toBe(uninstallButton("second"));
});

it("leaves the focus alone while the question is open, even when it is on nothing as the library changes", async () => {
  const { daemon } = await openWith(["first", "second"]);
  await click(uninstallButton("second"));
  await settleFocus();
  (document.activeElement as HTMLElement).blur();
  expect(document.activeElement).toBe(document.body);
  const focused = vi.fn();
  dialog()!.addEventListener("focusin", focused);
  const other = (await packagesOf(daemon)).find((pkg) => pkg.name === "first")!;
  await act(async () => void (await daemon.request({ type: "delete_extension", extension: other.id })));
  expect(confirmation()).not.toBeNull();
  expect(focused).not.toHaveBeenCalled();
});
