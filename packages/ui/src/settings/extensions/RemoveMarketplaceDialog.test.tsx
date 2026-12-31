// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { messageText } from "../../i18n/catalog";

import { errorAlerts } from "../../components/alerts/errorAlerts";
import { SAMPLE, snapshotState } from "../../fixtures/builders";
import { createFixtureDaemon } from "../../fixtures/fixtureDaemon";
import type { ExtensionsFixture } from "../../fixtures/fixtureExtensions";
import type { ClientRequestBody, ExtensionMarketplace, ExtensionPackage } from "../../protocol";
import { daemonError } from "../../test/daemonError";
import { click, withoutIsolates } from "../../test/dom";
import { mountHost } from "../../test/mountHost";
import { RemoveMarketplaceDialog } from "./RemoveMarketplaceDialog";
import { useExtensionLibrary } from "./useExtensionLibrary";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const marketplaceOf = (id: string, name: string): ExtensionMarketplace => ({ id, name, format: "claude", source: `${name}/agent-plugins`, refreshed_at: 1, created_at: 1 });
const pluginOf = (id: string, name: string, fields: Partial<ExtensionPackage> = {}): ExtensionPackage => ({
  id,
  kind: "plugin",
  origin: "marketplace",
  name,
  marketplace: "mkt-acme",
  marketplace_name: "acme",
  skills: [],
  auto_update: false,
  enabled: true,
  created_at: 1,
  current_version: `${id}-v1`,
  versions: [{ id: `${id}-v1`, path: `/lib/${id}/v1`, installed_at: 1 }],
  ...fields,
});

const acme = marketplaceOf("mkt-acme", "acme");
const docs = pluginOf("ext-docs", "docs-writer");
const lint = pluginOf("ext-lint", "lint-fixer", { enabled: false });
/** A plugin of another marketplace, one of a removed marketplace that was named alike, and one imported under a like name. */
const others = [
  pluginOf("ext-other", "docs-writer", { marketplace: "mkt-other", marketplace_name: "other" }),
  pluginOf("ext-orphan", "old-writer", { marketplace: undefined }),
  pluginOf("ext-import", "lint-fixer", { origin: "import", marketplace: undefined, marketplace_name: undefined }),
];

const onClose = vi.fn();

/** The dialog as the section shows it: while the marketplace is held, over the library kept current. */
function Host(): React.ReactElement | null {
  const { packages, marketplaces } = useExtensionLibrary();
  const held = marketplaces.items.find(({ id }) => id === acme.id);
  return held ? <RemoveMarketplaceDialog marketplace={held} packages={packages} onClose={onClose} /> : null;
}

const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await act(async () => {});
};

/** Mounts the dialog; `answer` stands in for the daemon's reply to a request, where it returns or throws one. */
async function mount(extensions: ExtensionsFixture = {}, answer: (body: ClientRequestBody) => Promise<unknown> | undefined = () => undefined) {
  onClose.mockClear();
  const daemon = createFixtureDaemon({
    state: snapshotState({ workspaces: [SAMPLE.workspace] }),
    extensions: { packages: [docs, lint, ...others], marketplaces: [acme, marketplaceOf("mkt-other", "other")], ...extensions },
  });
  const sent: ClientRequestBody[] = [];
  const request = daemon.request.bind(daemon);
  daemon.request = ((body: ClientRequestBody) => {
    if (body.type.startsWith("remove_")) sent.push(body);
    return answer(body) ?? request(body);
  }) as typeof daemon.request;
  mountHost(<Host />, { daemon });
  await settle();
  const held = async () => (await request({ type: "list_extensions" })).extensions.map(({ id }) => id);
  const marketplaces = async () => (await request({ type: "list_extension_marketplaces" })).marketplaces.map(({ id }) => id);
  return { daemon, request, sent, held, marketplaces };
}

const dialog = () => document.body.querySelector<HTMLElement>('[role="alertdialog"]')!;
const text = () => withoutIsolates(dialog().textContent)!;
const option = () => dialog().querySelector<HTMLInputElement>('input[type="checkbox"]');
const button = (name: string) => [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((element) => (element.querySelector(".app-button__content") ?? element).textContent === name);
const press = async (element: Element | null | undefined) => {
  expect(element).toBeTruthy();
  await click(element);
  await settle();
};
const listed = () => [...dialog().querySelectorAll("li")].map((row) => withoutIsolates(row.textContent));

it("leaves the plugins alone unless the option is ticked, which it is not at first", async () => {
  const { sent, held, marketplaces } = await mount();
  expect(option()!.checked).toBe(false);
  expect(text()).toContain(messageText("en", "settings.extensions.marketplace.remove.message"));
  await press(button("Remove"));
  expect(sent).toEqual([{ type: "remove_extension_marketplace", marketplace: "mkt-acme" }]);
  expect(await held()).toEqual(["ext-docs", "ext-lint", "ext-other", "ext-orphan", "ext-import"]);
  expect(await marketplaces()).toEqual(["mkt-other"]);
});

it("counts and lists the plugins recorded with the marketplace's id, a disabled one included, and no other", async () => {
  await mount();
  expect(text()).toContain("Also uninstall the plugins installed from it (2)");
  await press(button("Details"));
  expect(listed()).toEqual(["docs-writer", "lint-fixer"]);
});

it("says what ticking adds in place of the plugins staying, and names it on the button", async () => {
  await mount();
  await press(option());
  expect(text()).toContain("2 plugins installed from it will be uninstalled too.");
  expect(text()).not.toContain("stay");
  expect(text()).toContain("cannot be recovered");
  expect(button("Remove")).toBeUndefined();
  expect(button("Remove and uninstall")).toBeDefined();
  await press(option());
  expect(text()).toContain(messageText("en", "settings.extensions.marketplace.remove.message"));
  expect(text()).not.toContain("cannot be recovered");
  expect(button("Remove")).toBeDefined();
});

it("removes the marketplace with exactly the plugins listed, in one request", async () => {
  const { sent, held, marketplaces } = await mount();
  await press(option());
  await press(button("Remove and uninstall"));
  expect(sent).toEqual([{ type: "remove_extension_marketplace_with_plugins", marketplace: "mkt-acme", extensions: ["ext-docs", "ext-lint"] }]);
  expect(await held()).toEqual(["ext-other", "ext-orphan", "ext-import"]);
  expect(await marketplaces()).toEqual(["mkt-other"]);
  expect(onClose).toHaveBeenCalled();
});

it("offers no option when nothing is installed from the marketplace", async () => {
  const { sent } = await mount({ packages: others });
  expect(option()).toBeNull();
  expect(button("Details")).toBeUndefined();
  await press(button("Remove"));
  expect(sent).toEqual([{ type: "remove_extension_marketplace", marketplace: "mkt-acme" }]);
});

it("holds Confirm once the ticked plugins change, until the current list is taken", async () => {
  const { request, sent } = await mount();
  await press(option());
  await act(async () => void (await request({ type: "delete_extension", extension: "ext-lint" })));
  await settle();
  expect(text()).toContain(messageText("en", "settings.extensions.marketplace.remove.withPlugins.changed"));
  expect(option()!.checked).toBe(true);
  expect(button("Remove and uninstall")!.disabled).toBe(true);
  await press(button("Use current list"));
  expect(text()).not.toContain("have changed");
  expect(dialog().contains(document.activeElement)).toBe(true);
  await press(button("Remove and uninstall"));
  expect(sent).toEqual([{ type: "remove_extension_marketplace_with_plugins", marketplace: "mkt-acme", extensions: ["ext-docs"] }]);
});

it("does not ask again for a change that leaves the same plugins, or while the option is not ticked", async () => {
  const { request } = await mount();
  await act(async () => void (await request({ type: "delete_extension", extension: "ext-lint" })));
  await settle();
  expect(text()).not.toContain("have changed");
  await press(option());
  await act(async () => void (await request({ type: "set_extension_enabled", extension: "ext-docs", enabled: false })));
  await settle();
  expect(text()).not.toContain("have changed");
  expect(button("Remove and uninstall")!.disabled).toBe(false);
});

it("asks to take the current list when the last of the ticked plugins goes, and then offers the plain removal", async () => {
  const { request, sent } = await mount({ packages: [docs, ...others] });
  await press(option());
  await act(async () => void (await request({ type: "delete_extension", extension: "ext-docs" })));
  await settle();
  expect(button("Remove")!.disabled).toBe(true);
  await press(button("Use current list"));
  expect(option()).toBeNull();
  await press(button("Remove"));
  expect(sent).toEqual([{ type: "remove_extension_marketplace", marketplace: "mkt-acme" }]);
});

it("asks again, with nothing removed, when the daemon refuses the list as out of date", async () => {
  const late = pluginOf("ext-late", "release-notes");
  const { sent, held, marketplaces } = await mount({ pluginsInstalledElsewhere: { "mkt-acme": [late] } });
  await press(option());
  await press(button("Remove and uninstall"));
  expect(errorAlerts.getSnapshot()).toEqual([]);
  expect(await marketplaces()).toContain("mkt-acme");
  expect(await held()).toContain("ext-docs");
  expect(text()).toContain(messageText("en", "settings.extensions.marketplace.remove.withPlugins.changed"));
  expect(text()).toContain("(3)");
  expect(button("Remove and uninstall")!.disabled).toBe(true);
  await press(button("Use current list"));
  await press(button("Remove and uninstall"));
  expect(sent.at(-1)).toEqual({ type: "remove_extension_marketplace_with_plugins", marketplace: "mkt-acme", extensions: ["ext-docs", "ext-lint", "ext-late"] });
  expect(sent).toHaveLength(2);
  expect(await marketplaces()).toEqual(["mkt-other"]);
});

it("holds Confirm on a refusal even where the library still lists the same plugins", async () => {
  await mount({}, (body) => (body.type === "remove_extension_marketplace_with_plugins" ? Promise.reject(daemonError("extension_marketplace_plugins_changed", { marketplace: "mkt-acme", name: "acme" })) : undefined));
  await press(option());
  await press(button("Remove and uninstall"));
  expect(text()).toContain(messageText("en", "settings.extensions.marketplace.remove.withPlugins.changed"));
  expect(button("Remove and uninstall")!.disabled).toBe(true);
  // Unticking leaves the plain removal, which the refusal does not concern.
  await press(option());
  expect(text()).not.toContain("have changed");
  expect(button("Remove")!.disabled).toBe(false);
});

it.each([
  ["a daemon that does not know the request", "unreadable_request", "The daemon is too old to uninstall the plugins together with the marketplace"],
  ["a failed removal", "internal_error", undefined],
] as const)("never removes the marketplace alone after %s, and stays open with the option ticked", async (_case, code, said) => {
  const { sent, held, marketplaces } = await mount({}, (body) => (body.type === "remove_extension_marketplace_with_plugins" ? Promise.reject(daemonError(code, {})) : undefined));
  await press(option());
  await press(button("Remove and uninstall"));
  expect(sent.map(({ type }) => type)).toEqual(["remove_extension_marketplace_with_plugins"]);
  const alerts = errorAlerts.getSnapshot();
  expect(alerts.map(({ title }) => title)).toEqual(["Could not remove the marketplace and uninstall its plugins"]);
  if (said !== undefined) expect((alerts[0].error as Error).message).toContain(said);
  expect(option()!.checked).toBe(true);
  expect(onClose).not.toHaveBeenCalled();
  expect(await held()).toHaveLength(5);
  expect(await marketplaces()).toContain("mkt-acme");
});

it("says the servers' values, secrets and sign-ins go too only where a plugin's servers hold some", async () => {
  await mount();
  expect(text()).toContain(messageText("en", "settings.extensions.marketplace.remove.withPlugins.hint"));
  expect(text()).not.toContain("MCP");
});

it("counts what the servers of one plugin hold for the whole marketplace, and not what another marketplace's hold", async () => {
  const given = { plugin_servers: [{ name: "search", revision: 0, env: { TOKEN: { kind: "secret" as const, set: true } } }] };
  await mount({ packages: [docs, { ...lint, ...given }] });
  expect(text()).toContain(messageText("en", "settings.extensions.marketplace.remove.withPlugins.hint.serverValues"));
});

it("leaves what a plugin of another marketplace holds out of what it says", async () => {
  const given = { plugin_servers: [{ name: "search", revision: 0, env: { TOKEN: { kind: "secret" as const, set: true } } }] };
  await mount({ packages: [docs, { ...others[0], ...given }] });
  expect(text()).not.toContain("MCP");
});

it("says the library is being read and holds Confirm until it is, instead of showing no option", async () => {
  let answered: (() => void) | undefined;
  const { sent } = await mount({}, (body) => (body.type === "list_extensions" && !answered ? new Promise((resolve) => { answered = () => resolve({ type: "extension_list", id: null, extensions: [docs, lint] }); }) : undefined));
  expect(option()).toBeNull();
  expect(text()).toContain("Loading skills, plugins and connectors");
  await press(button("Remove"));
  expect(sent).toEqual([]);
  await act(async () => answered!());
  await settle();
  expect(text()).not.toContain("Loading");
  expect(option()!.checked).toBe(false);
});

it("says the library could not be read, offers to try again, and still removes the marketplace alone", async () => {
  let failing = true;
  const { sent } = await mount({}, (body) => (body.type === "list_extensions" && failing ? Promise.reject(daemonError("internal_error", {})) : undefined));
  expect(option()).toBeNull();
  expect(text()).toContain("Could not load skills, plugins and connectors");
  expect(button("Remove")!.disabled).toBe(false);
  failing = false;
  await press(button("Try again"));
  expect(text()).not.toContain("Could not load");
  expect(option()!.checked).toBe(false);
  expect(dialog().contains(document.activeElement)).toBe(true);
  await press(button("Remove"));
  expect(sent).toEqual([{ type: "remove_extension_marketplace", marketplace: "mkt-acme" }]);
});
