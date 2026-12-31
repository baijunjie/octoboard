// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { messageText } from "../../i18n/catalog";
import { framesAsTimers, settleFrames } from "../../components/dialog/dialogTestSupport";
import { errorAlerts } from "../../components/alerts/errorAlerts";
import { CONTROL_TOOLTIP_DELAY_MS, enter, leave, openTooltip, tooltipsCooledDown } from "../../components/hint/tooltipTestSupport";
import type { PlatformAdapter } from "../../platform";
import type { ClientRequestBody, ExtensionPackage, PluginServer } from "../../protocol";
import type { ExtensionChangeEvent } from "../../store";
import { fakeTimers } from "../../test/clock";
import { click, withoutIsolates } from "../../test/dom";
import { daemonError } from "../../test/daemonError";
import { BROWSER_HOST } from "../../test/hosts";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { ConnectorSignInAlerts } from "./ConnectorSignInAlerts";
import { type ConnectorActions, InstalledConnectors } from "./InstalledConnectors";
import type { ExtensionLibrary } from "./useExtensionLibrary";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 5, 1, 12);

const remote = (url = "https://api.example.com/mcp"): PluginServer["definition"] => ({ type: "remote", url, transport: "streamable_http", headers: {} });

function serverOf(name: string, fields: Partial<PluginServer> = {}): PluginServer {
  return { name, revision: 0, definition: remote(`https://${name}.example.com/mcp`), ...fields };
}

function pluginOf(servers: PluginServer[], fields: Partial<ExtensionPackage> = {}): ExtensionPackage {
  return {
    id: "ext-tools", kind: "plugin", origin: "marketplace", name: "tool-kit", skills: [], auto_update: false, enabled: true, created_at: 1, current_version: "v1", versions: [],
    servers: servers.map((server) => server.name), plugin_servers: servers, ...fields,
  };
}

function listing<T>(items: readonly T[]) {
  return { items, status: "ready" as const, failure: undefined, retry: () => {}, retrying: false };
}

function mount(packages: ExtensionPackage[], respond: (body: ClientRequestBody) => unknown = () => ({ type: "ack", id: null }), state?: Parameters<typeof testDaemon>[0]) {
  const sent: ClientRequestBody[] = [];
  const listeners = new Set<(event: ExtensionChangeEvent) => void>();
  const opened: string[] = [];
  const notices: string[] = [];
  const daemon = testDaemon({
    ...state,
    showNotice: (message) => void notices.push(message),
    request: async (body) => {
      sent.push(body);
      return respond(body) as never;
    },
    onExtensionChange: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  });
  const platform: PlatformAdapter = { kind: "browser", host: BROWSER_HOST, links: { open: async (url: string) => void opened.push(url) } } as PlatformAdapter;
  const library = { packages: listing(packages), marketplaces: listing([]), catalogues: {} as never, rules: new Map() } satisfies ExtensionLibrary;
  const actions: ConnectorActions = { onEdit: vi.fn(), onConfigure: vi.fn(), onRules: vi.fn(), onDelete: vi.fn(), onNew: vi.fn(), onImportJson: vi.fn() };
  const container = mountHost(
    <>
      <ConnectorSignInAlerts />
      <InstalledConnectors query="" library={library} actions={actions} />
    </>,
    { daemon, platform },
  );
  const broadcast = (event: ExtensionChangeEvent) => act(() => listeners.forEach((listener) => listener(event)));
  return { container, sent, opened, notices, broadcast, actions, daemon };
}

const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await act(async () => {});
};
const rows = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[role="listitem"]')];
const text = (row: HTMLElement) => withoutIsolates(row.textContent)!;
const buttonLabelled = (root: ParentNode, label: string) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((element) => withoutIsolates(element.getAttribute("aria-label")) === label);
/** The row's status badge: ONE button, named by the status and the server, that opens the details. */
const badgeOf = (row: HTMLElement) => row.querySelector<HTMLButtonElement>("button[data-status-mark]")!;
/** The words of the row's status, from the badge's name. */
const statusOf = (row: HTMLElement) => withoutIsolates(badgeOf(row).getAttribute("aria-label"))!.split(". Show details")[0];
/** Opens the row's details and answers their text. */
const detailsOf = async (row: HTMLElement) => {
  await click(badgeOf(row));
  return withoutIsolates([...document.body.querySelectorAll("[data-status-mark-popover]")].at(-1)!.textContent)!;
};
const popoverButton = (label: string) => [...document.body.querySelectorAll<HTMLButtonElement>("[data-status-mark-popover] button")].find((element) => (element.querySelector(".app-button__content") ?? element).textContent === label);
const menuItems = () => [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')];
const openMenu = (row: HTMLElement) => click(buttonLabelled(row, "More actions for tool") ?? [...row.querySelectorAll("button")].find((element) => element.getAttribute("aria-label")?.startsWith("More actions")));

it("shows a server's name, its plugin, Local or Remote and its target, and has no description and no rules line", () => {
  const local = serverOf("db", { definition: { type: "local", command: "serve", args: ["--root", "my docs"], env: {} } });
  const { container } = mount([pluginOf([serverOf("api"), local])]);
  const [api, db] = rows(container).map(text);
  expect(api).toContain("api");
  expect(api).toContain("Plugin: tool-kit");
  expect(api).toContain("Remote");
  expect(api).toContain("https://api.example.com/mcp");
  expect(db).toContain("Plugin: tool-kit");
  expect(db).toContain("Local");
  expect(db).toContain('serve --root "my docs"');
  for (const row of [api, db]) {
    expect(row).not.toContain("Rules");
    expect(row).not.toContain("reaches no session");
    expect(row).not.toContain("Disabled");
  }
});

it("sorts the servers by plugin and then by name", () => {
  const { container } = mount([
    pluginOf([serverOf("zeta"), serverOf("alpha")], { id: "ext-b", name: "beta-kit" }),
    pluginOf([serverOf("mid")], { id: "ext-a", name: "alpha-kit" }),
  ]);
  expect(rows(container).map((row) => /^(\w+)/u.exec(text(row))![1])).toEqual(["mid", "alpha", "zeta"]);
});

it("opens Configure from the row, naming the plugin and the server, and offers Configure and Plugin rules in its menu, with no Delete", async () => {
  const plugin = pluginOf([serverOf("api")]);
  const { container, actions, sent } = mount([plugin]);
  const row = rows(container)[0]!;
  expect(buttonLabelled(row, "Configure api")).toBeDefined();
  await click(buttonLabelled(row, "Configure api"));
  expect(actions.onConfigure).toHaveBeenCalledWith(plugin, plugin.plugin_servers![0]);

  await openMenu(row);
  expect(menuItems().map((item) => item.textContent)).toEqual(["Configure", "Plugin rules"]);
  await click(menuItems()[0]);
  expect(actions.onConfigure).toHaveBeenCalledTimes(2);
  await openMenu(row);
  await click(menuItems()[1]);
  expect(actions.onRules).toHaveBeenCalledWith(plugin);
  expect(sent).toEqual([]);
});

it("shows a server whose definition could not be read with neither a kind nor a target, and opens its plugin's rules from the row", async () => {
  const plugin = pluginOf([{ name: "odd", revision: 0 }]);
  const { container, actions } = mount([plugin]);
  const row = rows(container)[0]!;
  expect(text(row)).toContain("odd");
  expect(text(row)).not.toContain("Local");
  expect(text(row)).not.toContain("Remote");
  await click(buttonLabelled(row, "Rules of tool-kit"));
  expect(actions.onRules).toHaveBeenCalledWith(plugin);
  expect(actions.onConfigure).not.toHaveBeenCalled();
  await openMenu(row);
  expect(menuItems().map((item) => item.textContent)).toEqual(["Plugin rules"]);
});

it("reads Secret not set for a server whose secret is not set, with Configure in the details, for a secret of any of its values", async () => {
  const plugin = pluginOf([
    serverOf("viaVariable", { variables: { KEY: { kind: "secret", set: false } } }),
    serverOf("viaHeader", { headers: { Authorization: { kind: "secret", set: false } } }),
    serverOf("viaEnv", { env: { TOKEN: { kind: "secret", set: false } } }),
    serverOf("viaClient", { oauth: { client_id: "app", client_secret: { kind: "secret", set: false } }, sign_in: { state: "signed_in", signed_in_at: NOW } }),
    serverOf("stored", { variables: { KEY: { kind: "secret", set: true } } }),
  ]);
  const { container, actions } = mount([plugin]);
  const found = rows(container);
  const status = Object.fromEntries(found.map((row) => [/^\w+/u.exec(text(row))![0], statusOf(row)]));
  expect(status).toEqual({ viaVariable: "Secret not set", viaHeader: "Secret not set", viaEnv: "Secret not set", viaClient: "Secret not set", stored: "Not tested" });
  await detailsOf(found.find((row) => text(row).startsWith("viaHeader"))!);
  framesAsTimers();
  await click(popoverButton("Configure"));
  await settleFrames();
  expect(actions.onConfigure).toHaveBeenCalledWith(plugin, plugin.plugin_servers!.find((server) => server.name === "viaHeader"));
});

it("closes the details before Configure opens its dialog, and keeps them open while Test connection runs", async () => {
  const plugin = pluginOf([serverOf("api")]);
  const { container, actions, sent } = mount([plugin], (body) => (body.type === "test_connector" ? new Promise(() => {}) : { type: "ack", id: null }));
  await detailsOf(rows(container)[0]!);
  await click(popoverButton("Test connection"));
  expect(sent.at(-1)).toEqual({ type: "test_connector", extension: "ext-tools", server: "api" });
  expect(document.body.querySelector("[data-status-mark-popover]")).not.toBeNull();
  framesAsTimers();
  await click(popoverButton("Configure"));
  await settleFrames();
  expect(actions.onConfigure).toHaveBeenCalledTimes(1);
  expect(document.body.querySelector("[data-status-mark-popover]")).toBeNull();
});

it("reads Variables not set for a server that still needs variables, naming them in its details, saying they are given a value in Configure or set in the login shell's environment", async () => {
  const plugin = pluginOf([serverOf("api", { missing_variables: ["HOST", "TOKEN"] })]);
  const { container } = mount([plugin]);
  expect(statusOf(rows(container)[0]!)).toBe("Variables not set");
  const popover = await detailsOf(rows(container)[0]!);
  expect(popover).toMatch(/Not set in your login shell’s environment: HOST.+TOKEN\. Sessions do not get this MCP server until each is given a value in Configure, or set there\./u);
  const chips = [...document.body.querySelectorAll("[data-status-mark-popover] [data-inline-reference]")].map((chip) => chip.textContent);
  expect(chips).toEqual(["HOST", "TOKEN", "Configure"]);
});

it("holds a secret not set and variables not set in one status", async () => {
  const plugin = pluginOf([serverOf("api", { missing_variables: ["HOST"], headers: { Authorization: { kind: "secret", set: false } } })]);
  const { container } = mount([plugin]);
  expect(statusOf(rows(container)[0]!)).toBe("Values not set");
  expect(await detailsOf(rows(container)[0]!)).toContain("Not set in your login shell’s environment: HOST.");
});

it("reads Not tested where nothing keeps the server from sessions", () => {
  const { container } = mount([pluginOf([serverOf("api", { variables: { KEY: { kind: "plain", text: "x" } } })])]);
  expect(statusOf(rows(container)[0]!)).toBe("Not tested");
});

it("reads an expired sign-in as the status, in the MCP server's words, with the reason in its details", async () => {
  const plugin = pluginOf([serverOf("api", { oauth: {}, sign_in: { state: "expired", error: "the address changed" } })]);
  const { container } = mount([plugin]);
  const row = rows(container)[0]!;
  expect(statusOf(row)).toBe("Sign-in expired");
  expect(text(row)).toContain("Sign in again");
  const details = await detailsOf(row);
  expect(details).toContain(messageText("en", "settings.extensions.pluginServer.signIn.expiredNoWhy"));
  expect(details).toContain("the address changed");
});

it.each([
  ["variable", "A value given to a variable changed the server’s address, so the sign-in no longer applies."],
  ["update", "A plugin update changed the server’s address, so the sign-in no longer applies."],
  ["environment", "A change in your login shell’s environment changed the server’s address, so the sign-in no longer applies."],
  [undefined, "The server’s address changed since the sign-in, so it no longer applies."],
  ["from_a_newer_daemon", "The server’s address changed since the sign-in, so it no longer applies."],
])("words an expiry because the address changed, through %s, with no daemon text under it", async (through, words) => {
  const plugin = pluginOf([serverOf("api", { oauth: {}, sign_in: { state: "expired", expiry: "address_changed", address_changed_through: through } })]);
  const { container } = mount([plugin]);
  const details = await detailsOf(rows(container)[0]!);
  expect(details).toContain(words);
  expect(details).toContain("Sign in again for sessions to use this MCP server.");
  expect(document.body.querySelector("[data-status-mark-popover] .diagnostic-block")).toBeNull();
});

it("puts a value not set before an expired sign-in, and has the details hold the expiry with its reason and the value, with Configure", async () => {
  const plugin = pluginOf([serverOf("api", { oauth: {}, sign_in: { state: "expired", error: "invalid_grant" }, missing_variables: ["HOST"] })]);
  const { container, actions } = mount([plugin]);
  expect(statusOf(rows(container)[0]!)).toBe("Variables not set");
  const details = await detailsOf(rows(container)[0]!);
  expect(details).toContain(messageText("en", "settings.extensions.pluginServer.signIn.expiredNoWhy"));
  expect(details).not.toContain("this connector");
  expect(details).toContain("invalid_grant");
  expect(details).toContain("Not set in your login shell’s environment: HOST.");
  framesAsTimers();
  await click(popoverButton("Configure"));
  await settleFrames();
  expect(actions.onConfigure).toHaveBeenCalledOnce();
});

it("shows a server that signs in with OAuth as a connector does: where its sign-in stands, in the MCP server's words", async () => {
  const { container } = mount([pluginOf([
    serverOf("in", { oauth: {}, sign_in: { state: "signed_in", signed_in_at: NOW } }),
    serverOf("out", { oauth: {} }),
    serverOf("plain"),
  ])]);
  // The rows are sorted by name: in, out, plain.
  const [signedIn, signedOut, plain] = rows(container);
  expect(statusOf(signedIn!)).toBe("Signed in");
  expect(statusOf(signedOut!)).toBe("Not signed in");
  expect(await detailsOf(signedOut!)).toContain(messageText("en", "settings.extensions.pluginServer.signIn.signedOutNote"));
  expect(text(signedOut!)).not.toContain("connector");
  expect(text(plain!)).not.toContain("Sign in");
  expect(text(plain!)).not.toContain("signed in");
});

it("signs in to a plugin's server by naming the plugin and the server, and tells the end of the sign-in in the MCP server's words", async () => {
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  const { container, sent, opened, notices, broadcast } = mount([pluginOf([serverOf("api", { oauth: {} })])], (body) =>
    body.type === "sign_in_connector" ? { type: "connector_sign_in_started", id: null, extension: "ext-tools", server: "api", authorization_url: "https://auth.example.com/authorize", run: 7 } : { type: "ack", id: null });
  await click(buttonLabelled(container, "Sign in to api"));
  await settle();
  expect(sent).toEqual([{ type: "sign_in_connector", extension: "ext-tools", server: "api", confirm_browser_open: true }]);
  expect(opened).toEqual(["https://auth.example.com/authorize"]);
  expect(container.textContent).toContain("Signing in…");

  await click(buttonLabelled(container, "Cancel signing in to api"));
  await settle();
  expect(sent.at(-1)).toEqual({ type: "cancel_connector_sign_in", extension: "ext-tools", server: "api", run: 7 });

  await broadcast({ type: "connector_sign_in_ended", extension: "ext-tools", server: "api", run: 7, outcome: "succeeded" });
  await settle();
  expect(notices.map(withoutIsolates)).toEqual(["Signed in to api."]);

  await click(buttonLabelled(container, "Sign in to api"));
  await settle();
  await broadcast({ type: "connector_sign_in_ended", extension: "ext-tools", server: "api", run: 7, outcome: "failed", error: "access_denied" });
  await settle();
  expect(report).toHaveBeenCalledWith(expect.objectContaining({ title: "Could not sign in to the MCP server" }));
  expect(withoutIsolates(String(report.mock.calls[0]![0].message))).toBe("The sign-in to api did not finish.");
  report.mockRestore();
});

it("does not take the end of a connector's sign-in for that of a plugin's server of the same extension id", async () => {
  const { container, broadcast, notices } = mount([pluginOf([serverOf("api", { oauth: {} })])], (body) =>
    body.type === "sign_in_connector" ? { type: "connector_sign_in_started", id: null, extension: "ext-tools", server: "api", authorization_url: "https://auth.example.com/a", run: 7 } : { type: "ack", id: null });
  await click(buttonLabelled(container, "Sign in to api"));
  await settle();
  await broadcast({ type: "connector_sign_in_ended", extension: "ext-tools", run: 7, outcome: "succeeded" });
  expect(notices).toEqual([]);
  expect(container.textContent).toContain("Signing in…");
});

it("raises a refused sign-in or sign-out of a plugin's server under the MCP server's titles, and a refused sign-in's own message", async () => {
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  const { container, sent, notices } = mount([pluginOf([
    serverOf("in", { oauth: {}, sign_in: { state: "signed_in", signed_in_at: NOW } }),
    serverOf("out", { oauth: {} }),
  ])], (body) => {
    if (body.type === "sign_in_connector") throw daemonError("connector_sign_in_failed", {});
    if (body.type === "sign_out_connector") throw daemonError("connector_sign_in_not_running", {});
    return { type: "ack", id: null };
  });
  await click(buttonLabelled(container, "Sign in to out"));
  await settle();
  await click(buttonLabelled(container, "Sign out of in"));
  await settle();
  expect(sent).toEqual([{ type: "sign_in_connector", extension: "ext-tools", server: "out", confirm_browser_open: true }, { type: "sign_out_connector", extension: "ext-tools", server: "in" }]);
  expect(report.mock.calls.map(([alert]) => alert.title)).toEqual(["Could not sign in to the MCP server", "Could not sign out of the MCP server"]);
  expect(notices).toEqual([]);
  report.mockRestore();
});

it("signs out of a plugin's server, and says so as a notice", async () => {
  const { container, sent, notices } = mount([pluginOf([serverOf("in", { oauth: {}, sign_in: { state: "signed_in", signed_in_at: NOW } })])]);
  await click(buttonLabelled(container, "Sign out of in"));
  await settle();
  expect(sent).toEqual([{ type: "sign_out_connector", extension: "ext-tools", server: "in" }]);
  expect(notices.map(withoutIsolates)).toEqual(["Signed out of in."]);
});

it("makes Sign in unavailable, saying which variable, while one the server's URL names has no value, and available once it has", async () => {
  await tooltipsCooledDown();
  fakeTimers({ now: NOW });
  const named = [{ name: "HOST", places: ["url" as const] }, { name: "KEY", places: ["headers" as const] }];
  const waiting = serverOf("api", { oauth: {}, named_variables: named, missing_variables: ["HOST", "KEY"], definition: remote("https://${HOST}/mcp") });
  const { container, sent } = mount([pluginOf([waiting, { ...waiting, name: "ready", missing_variables: ["KEY"] }])]);
  const byName = (name: string) => rows(container).find((row) => text(row).startsWith(name))!;
  const blocked = buttonLabelled(byName("api"), "Sign in to api")!;
  expect(blocked.getAttribute("aria-disabled")).toBe("true");
  enter(blocked);
  act(() => void vi.advanceTimersByTime(CONTROL_TOOLTIP_DELAY_MS));
  expect(withoutIsolates(openTooltip()?.textContent)).toBe("Cannot sign in until a value is given for HOST, which the server’s address names.");
  leave(blocked);
  await click(blocked);
  expect(sent).toEqual([]);
  // A variable only a header names does not hold the sign-in back.
  expect(buttonLabelled(byName("ready"), "Sign in to ready")!.getAttribute("aria-disabled")).not.toBe("true");
});
