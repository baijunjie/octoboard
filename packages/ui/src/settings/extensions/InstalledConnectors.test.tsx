// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { framesAsTimers, settleFrames } from "../../components/dialog/dialogTestSupport";
import type { ClientRequestBody, ExtensionPackage } from "../../protocol";
import { fakeTimers } from "../../test/clock";
import { click, withoutIsolates } from "../../test/dom";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { type ConnectorActions, InstalledConnectors } from "./InstalledConnectors";
import type { ExtensionLibrary } from "./useExtensionLibrary";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 5, 1, 12);

function connectorOf(name: string, fields: Partial<ExtensionPackage> = {}): ExtensionPackage {
  return {
    id: `ext-${name}`, kind: "connector", origin: "created", name, skills: [], auto_update: false, enabled: true, created_at: 1, current_version: "", versions: [],
    connector: { type: "local", command: "serve", args: [], env: {} },
    ...fields,
  };
}

function listing<T>(items: readonly T[]) {
  return { items, status: "ready" as const, failure: undefined, retry: () => {}, retrying: false };
}

function mount(packages: ExtensionPackage[], respond: (body: ClientRequestBody) => unknown = () => ({ type: "ack", id: null })) {
  const sent: ClientRequestBody[] = [];
  const daemon = testDaemon({ request: async (body) => (sent.push(body), respond(body) as never) });
  const library = { packages: listing(packages), marketplaces: listing([]), catalogues: {} as never, rules: new Map() } satisfies ExtensionLibrary;
  const actions: ConnectorActions = { onEdit: vi.fn(), onConfigure: vi.fn(), onRules: vi.fn(), onDelete: vi.fn(), onNew: vi.fn(), onImportJson: vi.fn() };
  const element = (held: ExtensionPackage[]) => <InstalledConnectors query="" library={{ ...library, packages: listing(held) }} actions={actions} />;
  const container = mountHost(element(packages), { daemon });
  return { container, sent, actions, show: (held: ExtensionPackage[]) => container.render(element(held)) };
}

const rows = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[role="listitem"]')];
const text = (row: HTMLElement) => withoutIsolates(row.textContent)!;
/** The row's status badge: ONE button, named by the status and the server, that opens the details. */
const badgeOf = (row: HTMLElement) => row.querySelector<HTMLButtonElement>("button[data-status-mark]")!;
/** The words of the row's status, from the badge's name. */
const statusOf = (row: HTMLElement) => withoutIsolates(badgeOf(row).getAttribute("aria-label"))!.split(". Show details")[0];
/** Opens the row's details and answers their text. */
const detailsOf = async (row: HTMLElement) => {
  await click(badgeOf(row));
  return withoutIsolates([...document.body.querySelectorAll("[data-status-mark-popover]")].at(-1)!.textContent)!;
};
const menuItems = () => [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')];
const openMenu = (row: HTMLElement) => click([...row.querySelectorAll("button")].find((element) => element.getAttribute("aria-label")?.startsWith("More actions")));

it("reads Variables not set for a connector that references a variable the environment does not set, naming them in its details with Configure", async () => {
  const connector = connectorOf("atlas", { connector_missing_variables: ["API_TOKEN", "REGION"] });
  const { container, actions } = mount([connector]);
  expect(statusOf(rows(container)[0]!)).toBe("Variables not set");
  const popover = await detailsOf(rows(container)[0]!);
  expect(popover).toMatch(/Not set in your login shell’s environment: API_TOKEN.+REGION\. Sessions do not get this connector until they are set there, or the value is kept another way\./u);
  expect([...document.body.querySelectorAll("[data-status-mark-popover] [data-inline-reference]")].map((chip) => chip.textContent)).toEqual(["API_TOKEN", "REGION"]);
  const pill = badgeOf(rows(container)[0]!);
  // jsdom lays nothing out, and focus goes back only to a pill that is in view.
  vi.spyOn(pill, "getBoundingClientRect").mockReturnValue({ top: 0, bottom: 20, left: 0, right: 80, width: 80, height: 20 } as DOMRect);
  framesAsTimers();
  let heldFocus: Element | null = null;
  vi.mocked(actions.onEdit).mockImplementation(() => { heldFocus = document.activeElement; });
  await click([...document.body.querySelectorAll<HTMLButtonElement>("button")].find((element) => element.textContent === "Configure" && !element.closest('[role="listitem"]')));
  // The popover goes first, and focus is back on the pill before the editor opens, so the editor's close returns there.
  await settleFrames();
  expect(actions.onEdit).toHaveBeenCalledWith(connector);
  expect(document.body.querySelector("[data-status-mark-popover]")).toBeNull();
  expect(heldFocus).toBe(pill);
});

it("holds a secret not set and variables not set in one status", async () => {
  const connector = connectorOf("atlas", {
    connector: { type: "remote", url: "https://atlas.example.com/mcp", transport: "streamable_http", headers: { Authorization: { kind: "secret", set: false } } },
    connector_missing_variables: ["API_TOKEN"],
  });
  const { container } = mount([connector]);
  expect(statusOf(rows(container)[0]!)).toBe("Values not set");
  const popover = await detailsOf(rows(container)[0]!);
  expect(popover).toContain("A secret is not set, so sessions do not get this connector.");
  expect(popover).toContain("Not set in your login shell’s environment: API_TOKEN.");
});

it("puts a value not set before an expired sign-in, and has the details hold both, in a connector's words", async () => {
  const connector = connectorOf("atlas", {
    connector: { type: "remote", url: "https://atlas.example.com/mcp", transport: "streamable_http", headers: {}, oauth: {} },
    connector_sign_in: { state: "expired", error: "invalid_grant" },
    connector_missing_variables: ["API_TOKEN"],
  });
  const { container } = mount([connector]);
  expect(statusOf(rows(container)[0]!)).toBe("Variables not set");
  const popover = await detailsOf(rows(container)[0]!);
  expect(popover).toContain("The sign-in expired. Sign in again for sessions to use this connector.");
  expect(popover).toContain("invalid_grant");
  expect(popover).toContain("Not set in your login shell’s environment: API_TOKEN.");
});

it("does not read a value not set for a connector whose variables are all set", () => {
  const { container } = mount([connectorOf("atlas", { connector_missing_variables: [] }), connectorOf("beacon")]);
  for (const row of rows(container)) expect(statusOf(row)).toBe("Not tested");
});

it("shows a connector's latest connection test in its details with its age, and Not tested for one never tested", async () => {
  fakeTimers({ now: NOW });
  const { container } = mount([
    connectorOf("atlas", { connection: { result: "connected", tools: 12, at: NOW } }),
    connectorOf("beacon", { connection: { result: "left_out", reason: "variable_not_set", at: NOW - 3 * 60_000 } }),
    connectorOf("comet"),
  ]);
  const [atlas, beacon, comet] = rows(container);
  // The pill says the result alone; the number of tools is a badge of its own after it.
  expect(statusOf(atlas!)).toBe("Connected");
  expect(text(atlas!)).toContain("12 tools");
  expect(badgeOf(atlas!).textContent).not.toContain("tools");
  const count = [...atlas!.querySelectorAll("*")].filter((element) => element.textContent === "12 tools" && element.children.length === 0);
  expect(count).toHaveLength(1);
  expect(badgeOf(atlas!).contains(count[0]!)).toBe(false);
  for (const row of [beacon!, comet!]) expect(text(row)).not.toMatch(/\d tools?\b/);
  expect(statusOf(beacon!)).toBe("Not tried");
  expect(statusOf(comet!)).toBe("Not tested");
  expect(await detailsOf(atlas!)).toContain("Just now");
  const details = await detailsOf(beacon!);
  expect(details).toContain("A variable of this server has no value.");
  expect(details).toContain("3 minutes ago");
});

it("shows a connected connector's single tool in the singular, and no count for a connected one that listed none", () => {
  fakeTimers({ now: NOW });
  const { container } = mount([
    connectorOf("atlas", { connection: { result: "connected", tools: 1, at: NOW } }),
    connectorOf("beacon", { connection: { result: "connected", at: NOW } }),
  ]);
  const [atlas, beacon] = rows(container);
  expect(statusOf(atlas!)).toBe("Connected");
  expect(text(atlas!)).toContain("1 tool");
  expect(statusOf(beacon!)).toBe("Connected");
  expect(text(beacon!)).not.toMatch(/\d tools?\b/);
});

it("shows no tool count on the row of a connected connector that listed none, and says so in its details", async () => {
  fakeTimers({ now: NOW });
  const { container } = mount([connectorOf("atlas", { connection: { result: "connected", tools: 0, at: NOW } })]);
  const [atlas] = rows(container);
  expect(statusOf(atlas!)).toBe("Connected");
  expect(text(atlas!)).not.toMatch(/\d tools?\b/);
  expect(await detailsOf(atlas!)).toContain("0 tools");
});

it("shows no tool count beside a status other than Connected, though the last test listed tools", () => {
  fakeTimers({ now: NOW });
  const { container } = mount([connectorOf("atlas", { enabled: false, connection: { result: "connected", tools: 4, at: NOW } })]);
  expect(statusOf(rows(container)[0]!)).not.toBe("Connected");
  expect(text(rows(container)[0]!)).not.toMatch(/\d tools?\b/);
});

it("tests a connector's connection from its details, showing the result, and the button is busy while the test runs, the line saying so without a spinner; the menu has no test", async () => {
  fakeTimers({ now: NOW });
  let answer!: (reply: unknown) => void;
  const { container, sent, show } = mount([connectorOf("atlas")], (body) => (body.type === "test_connector" ? new Promise((resolve) => void (answer = resolve)) : { type: "ack", id: null }));
  const row = rows(container)[0]!;
  await openMenu(row);
  expect(menuItems().map((item) => item.textContent)).toEqual(["Configure", "Rules", "Delete"]);
  await act(async () => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await click(badgeOf(row));
  const popover = () => document.body.querySelector<HTMLElement>("[data-status-mark-popover]")!;
  const test = () => [...popover().querySelectorAll<HTMLButtonElement>("button")].find((element) => (element.querySelector(".app-button__content") ?? element).textContent === "Test connection")!;
  await click(test());
  expect(sent).toEqual([{ type: "test_connector", extension: "ext-atlas" }]);
  expect(withoutIsolates(popover().textContent)).toContain("Testing the connection…");
  expect(test().getAttribute("aria-busy")).toBe("true");
  // The innermost section holding the line: an outer one also holds the button's spinner.
  const line = [...popover().querySelectorAll<HTMLElement>("section")].filter((section) => withoutIsolates(section.textContent)?.includes("Testing the connection…")).at(-1);
  expect(line).toBeDefined();
  expect(line!.querySelector("svg, .app-spinner")).toBeNull();
  expect(popover().querySelectorAll(".app-spinner")).toHaveLength(1);
  expect(test().querySelector(".app-spinner")).not.toBeNull();
  const connection = { result: "auth_required" as const, failure: "http_status" as const, status: 401, at: NOW };
  await act(async () => answer({ type: "connector_tested", id: null, extension: "ext-atlas", connection }));
  // What the test found comes with the library's listing, which the daemon broadcasts as it ends.
  show([connectorOf("atlas", { connection })]);
  expect(withoutIsolates(popover().textContent)).not.toContain("Testing the connection…");
  expect(withoutIsolates(popover().textContent)).toContain("Needs sign-in or credentials");
  expect(withoutIsolates(popover().textContent)).toContain("The server answered with HTTP status 401.");
  expect(statusOf(row)).toBe("Needs sign-in or credentials");
});

it("offers no connection test for a connector whose kind of server this build does not know", async () => {
  const { container } = mount([connectorOf("odd", { connector: { type: "websocket" } as never })]);
  await openMenu(rows(container)[0]!);
  expect(menuItems().map((item) => item.textContent)).toEqual(["Rules", "Delete"]);
});

it("reads Overridden for a connector an agent's own server took the place of, with the agents in its details", async () => {
  const { container } = mount([
    connectorOf("atlas", { overridden_by: [{ agent: "claude", source: "project_config" }, { agent: "codex", source: "account_config" }] }),
    connectorOf("beacon"),
  ]);
  const [atlas, beacon] = rows(container);
  expect(statusOf(atlas!)).toBe("Overridden");
  expect(statusOf(beacon!)).toBe("Not tested");
  const details = await detailsOf(atlas!);
  expect(details).toContain("These agents’ own configurations define an MCP server of this name, which they use instead of this one:");
  expect(details).toContain("a project’s configuration");
  expect(details).toContain("its account’s configuration");
  expect(text(beacon!)).not.toContain("define an MCP server of this name");
});

it("keeps the word connector in a connector's sign-in copy", async () => {
  const { container } = mount([connectorOf("atlas", {
    connector: { type: "remote", url: "https://atlas.example.com/mcp", transport: "streamable_http", headers: {}, oauth: {} },
    connector_sign_in: { state: "signed_out" },
  })]);
  expect(statusOf(rows(container)[0]!)).toBe("Not signed in");
  const details = await detailsOf(rows(container)[0]!);
  expect(details).toContain("Sessions cannot use this connector until it is signed in.");
  expect(details).not.toContain("MCP server");
});

it("lists the connectors and the plugins' servers in two groups, each under its heading with its count, a group with none left out", () => {
  const plugin: ExtensionPackage = {
    id: "ext-kit", kind: "plugin", origin: "marketplace", name: "kit", skills: [], auto_update: false, enabled: true, created_at: 1, current_version: "v1", versions: [],
    servers: ["api"], plugin_servers: [{ name: "api", revision: 0, definition: { type: "remote", url: "https://api.example.com/mcp", transport: "streamable_http", headers: {} } }],
  };
  const headings = (container: HTMLElement) => [...container.querySelectorAll("h3")].map((heading) => withoutIsolates(heading.textContent));
  expect(headings(mount([connectorOf("atlas"), connectorOf("beacon"), plugin]).container)).toEqual(["Connectors2", "From plugins1"]);
  expect(headings(mount([plugin]).container)).toEqual(["From plugins1"]);
  expect(headings(mount([connectorOf("atlas")]).container)).toEqual(["Connectors1"]);
});

it("finds a plugin's server by its name, its target or its plugin", () => {
  const server = (name: string) => ({ name, revision: 0, definition: { type: "remote" as const, url: `https://${name}.example.com/mcp`, transport: "streamable_http" as const, headers: {} } });
  const plugin = (id: string, name: string, servers: string[]): ExtensionPackage => ({
    id, kind: "plugin", origin: "marketplace", name, skills: [], auto_update: false, enabled: true, created_at: 1, current_version: "v1", versions: [], servers, plugin_servers: servers.map(server),
  });
  const packages = [plugin("ext-a", "alpha-kit", ["github"]), plugin("ext-b", "beta-kit", ["linear"])];
  const found = (query: string) => {
    const library = { packages: listing(packages), marketplaces: listing([]), catalogues: {} as never, rules: new Map() } satisfies ExtensionLibrary;
    const actions: ConnectorActions = { onEdit: vi.fn(), onConfigure: vi.fn(), onRules: vi.fn(), onDelete: vi.fn(), onNew: vi.fn(), onImportJson: vi.fn() };
    return rows(mountHost(<InstalledConnectors query={query} library={library} actions={actions} />)).map((row) => /^\w+/u.exec(text(row))![0]);
  };
  expect(found("linear")).toEqual(["linear"]);
  expect(found("beta")).toEqual(["linear"]);
  expect(found("github.example")).toEqual(["github"]);
  expect(found("")).toEqual(["github", "linear"]);
});
