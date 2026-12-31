// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { messageText } from "../../i18n/catalog";
import { workspaceOf, SAMPLE, snapshotState } from "../../fixtures/builders";
import { createFixtureDaemon } from "../../fixtures/fixtureDaemon";
import type { ExtensionsFixture } from "../../fixtures/fixtureExtensions";
import { errorAlerts } from "../../components/alerts/errorAlerts";
import type { ClientRequestBody, ConnectionCheck, ExtensionPackage, PluginServer, ProviderInfo } from "../../protocol";
import { DEFAULT_SETTINGS } from "../../store";
import { framesAsTimers, settleFrames } from "../../components/dialog/dialogTestSupport";
import { CONTROL_TOOLTIP_DELAY_MS, enter, leave, openTooltip, tooltipsCooledDown } from "../../components/hint/tooltipTestSupport";
import { partSelector } from "../../primitives";
import { daemonError } from "../../test/daemonError";
import { fakeTimers } from "../../test/clock";
import { click, inputLabelled, type } from "../../test/dom";
import { ThemeProvider } from "../../preferences/theme";
import { mountHost } from "../../test/mountHost";
import { ExtensionsSection } from "./ExtensionsSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const clients = workspaceOf("c-clients", "Client work");

function packageOf(id: string, name: string, fields: Partial<ExtensionPackage> = {}): ExtensionPackage {
  return { id, kind: "skill", origin: "import", name, skills: [{ name, dir: "" }], auto_update: false, enabled: true, created_at: 1, current_version: `${id}-v1`, versions: [{ id: `${id}-v1`, path: `/lib/${id}/v1`, installed_at: 1 }], ...fields };
}

/** A plugin's MCP server as the library lists it: a remote one, given no values. */
function serverOf(name: string): PluginServer {
  return { name, revision: 0, definition: { type: "remote", url: `https://${name}.example.com/mcp`, transport: "streamable_http", headers: {} } };
}

const builtIn = packageOf("ext-built-in", "octoboard-sessions", { origin: "built_in", version: "1.0.0" });
const review = packageOf("ext-review", "code-review");
const docs = packageOf("ext-docs", "docs-writer", {
  kind: "plugin",
  origin: "marketplace",
  version: "2.1.0",
  marketplace: "mkt-acme",
  marketplace_name: "acme-plugins",
  skills: [{ name: "doc-check", dir: "skills/doc-check", description: "Checks the docs." }, { name: "doc-draft", dir: "skills/doc-draft" }],
});

const library: ExtensionsFixture = {
  packages: [builtIn, review, docs],
  rules: { [docs.id]: [{ workspace_ids: [clients.id], session_kinds: "project", agents: ["claude"] }] },
  marketplaces: [{ id: "mkt-acme", name: "acme-plugins", format: "claude", source: "acme/agent-plugins", refreshed_at: 1, created_at: 1 }],
  plugins: { "mkt-acme": [{ name: "test-writer", version: "1.3.0", installable: true, installs: { kind: "plugin", name: "test-writer" } }] },
  updates: [{ extension: docs.id, version: "2.1.0", latest_version: "2.2.0" }],
  importable: { "/downloads/pr-summary.zip": { kind: "skill", name: "pr-summary" } },
};

// The files dialog's code surface has its own suite, and the theme asks the window for the system's.
vi.mock("../../viewer/code/CodeSurface", () => ({
  CodeSurface: (props: { text: string }) => <pre data-code-surface="">{props.text}</pre>,
}));
beforeEach(() => void vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })));
afterEach(() => void vi.unstubAllGlobals());

/** The section mounted and, unless `opening` is `null` (the tab the section opens on), turned to the tab `opening`
 * names, as a user does; most tests here are about the Skills list. */
async function mount(extensions: ExtensionsFixture = library, opening: string | null = "Skills", beforeMount: (daemon: ReturnType<typeof createFixtureDaemon>) => void = () => {}) {
  const daemon = createFixtureDaemon({
    state: { ...snapshotState({ workspaces: [SAMPLE.workspace, clients] }), settings: { ...DEFAULT_SETTINGS, added_agents: ["claude", "codex"] } },
    extensions,
  });
  beforeMount(daemon);
  const container = mountHost(<ThemeProvider><ExtensionsSection /></ThemeProvider>, { daemon });
  await settle();
  if (opening !== null) {
    await click([...document.body.querySelectorAll<HTMLElement>('[role="tab"]')].find((element) => element.textContent === opening));
    await settle();
  }
  return { container, daemon };
}

const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await act(async () => {});
};
const byLabel = (label: string) => document.body.querySelector<HTMLElement>(`[aria-label="${label}"]`);
/** The button showing `text`, by its visible content alone. */
const button = (root: ParentNode, text: string) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((element) => (element.querySelector(".app-button__content") ?? element).textContent === text);
/** The dialog on top: the last one opened. */
const dialog = () => [...document.body.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]')].at(-1);
const menuItems = () => [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((item) => item.textContent);
/** The rows of the list shown, in order: skills, or plugins on the Plugins tab. */
const packageRows = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[role="tabpanel"] [role="listitem"]')];
const tab = (name: string) => [...document.body.querySelectorAll<HTMLElement>('[role="tab"]')].find((element) => element.textContent === name);
const headings = (container: HTMLElement) => [...container.querySelectorAll("h3")].map((heading) => strip(heading.textContent));
const strip = (text: string | null | undefined) => (text ?? "").replace(/[⁨⁩]/g, "");

it("opens on the Connectors tab, the first of the tabs Connectors, Skills, Plugins and Marketplace", async () => {
  await mount(library, null);
  const tabs = [...document.body.querySelectorAll<HTMLElement>('[role="tab"]')];
  expect(tabs.map((element) => element.textContent)).toEqual(["Connectors", "Skills", "Plugins", "Marketplace"]);
  expect(selectedTab()).toEqual(["Connectors"]);
});

it("lists every skill grouped by where it came from, those of a plugin with its plugin named, and says a skill with no rules reaches no session", async () => {
  const { container } = await mount();
  expect(headings(container)).toEqual(["Built in1", "Imported1", "From marketplaces2"]);
  const rows = packageRows(container).map((row) => strip(row.textContent));
  expect(rows).toHaveLength(4);
  expect(rows[0]).toContain("octoboard-sessions");
  expect(rows[1]).toContain("code-review");
  expect(rows[1]).toContain("No rules, so it reaches no session");
  expect(rows[2]).toContain("doc-check");
  expect(rows[2]).toContain("Plugin: docs-writer");
  expect(rows[2]).toContain("From acme-plugins");
  expect(rows[2]).toContain("Checks the docs.");
  // The plugin's rules, automatic updates and menu stay on the plugin's row.
  expect(rows[2]).not.toContain("Client work");
  expect(rows[2]).not.toContain("Rules");
  expect(rows[3]).toContain("doc-draft");
});

it("lists the plugins with the number of skills each holds, on their own tab", async () => {
  const { container } = await mount();
  await click(tab("Plugins"));
  await settle();
  const rows = packageRows(container).map((row) => strip(row.textContent));
  expect(rows).toHaveLength(1);
  expect(rows[0]).toContain("docs-writer");
  expect(rows[0]).toContain("2 skills");
  expect(rows[0]).toContain("2.1.0");
  expect(headings(container)).toEqual(["From marketplaces1"]);
});

it("leaves the skills badge out of a plugin row that holds no skills, and keeps its other badges", async () => {
  const bare = packageOf("ext-bare", "bare-kit", { kind: "plugin", version: "0.3.0", skills: [], servers: ["github"], plugin_servers: [serverOf("github")] });
  const single = packageOf("ext-single", "single-kit", { kind: "plugin", skills: [{ name: "only", dir: "skills/only" }] });
  const { container } = await mount({ ...library, packages: [bare, single, docs] }, "Plugins");
  const rows = packageRows(container).map((row) => strip(row.textContent));
  const rowOf = (name: string) => rows.find((row) => row.includes(name))!;
  expect(rowOf("bare-kit")).not.toMatch(/\d+ skills?/);
  expect(rowOf("bare-kit")).toContain("0.3.0");
  expect(rowOf("bare-kit")).toContain("1 MCP server");
  expect(rowOf("single-kit")).toContain("1 skill");
  expect(rowOf("docs-writer")).toContain("2 skills");
});

it("filters the list by name and description", async () => {
  const { container } = await mount();
  type(container.querySelector<HTMLInputElement>('input[type="search"]')!, "checks");
  await settle();
  expect(packageRows(container).map((row) => strip(row.textContent))).toEqual([expect.stringContaining("doc-check")]);
  type(container.querySelector<HTMLInputElement>('input[type="search"]')!, "zzz");
  await settle();
  expect(packageRows(container)).toHaveLength(0);
  expect(container.textContent).toContain("Nothing matches the search");
});

it("offers no Delete for a built-in skill, and for an imported one Rules and Delete only (it has one version)", async () => {
  await mount();
  await click(byLabel("More actions for ⁨octoboard-sessions⁩") ?? byLabel("More actions for octoboard-sessions"));
  expect(menuItems()).toEqual(["Rules", "Versions"]);
  await act(async () => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await settle();
  await click(byLabel("More actions for ⁨code-review⁩") ?? byLabel("More actions for code-review"));
  // The built-in skill's menu may still be leaving: the one just opened is the last.
  const imported = [...document.body.querySelectorAll<HTMLElement>('[role="menu"]')].at(-1)!;
  expect([...imported.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)).toEqual(["Rules", "Delete"]);
});

it("gives a skill of a plugin no menu, and pressing its row opens that skill's files alone", async () => {
  await mount();
  expect(byLabel("More actions for ⁨doc-check⁩") ?? byLabel("More actions for doc-check")).toBeNull();
  await click(byLabel("Files of ⁨doc-check⁩") ?? byLabel("Files of doc-check"));
  await settle();
  expect(strip(dialog()?.textContent)).toContain("The files of doc-check in the plugin docs-writer, read only.");
  expect(dialog()?.textContent).toContain("Files of the skill");
  expect([...dialog()!.querySelectorAll('[aria-label="Files"] [role="option"]')].map((option) => option.textContent)).toEqual(["SKILL.md"]);
});

it("says the library is empty when it holds nothing", async () => {
  const { container } = await mount({});
  expect(container.textContent).toContain("No skills yet");
});

it("shows a failure when the packages cannot be listed", async () => {
  const { container } = await mount({ ...library, listing: { code: "store_write_failed", params: { cause: "other", detail: "disk I/O error" }, message: "disk I/O error" } });
  expect(container.textContent).toContain("Could not load skills, plugins and connectors");
  expect(packageRows(container)).toHaveLength(0);
});

it("imports a package from a typed path, says so, and shows its default rule", async () => {
  const { container, daemon } = await mount();
  const notice = vi.spyOn(daemon, "showNotice");
  // The section reads `showNotice` when it renders: a tab change renders it again, with the spy.
  await click(tab("Skills"));
  await settle();
  await click(byLabel("Import from a repository, folder or zip archive"));
  await settle();
  const field = dialog()!.querySelector<HTMLInputElement>("input")!;
  type(field, "/downloads/pr-summary.zip");
  await click(button(dialog()!, "Import"));
  await settle();
  expect(dialog()).toBeUndefined();
  expect(strip(notice.mock.calls[0]?.[0])).toBe("Imported pr-summary");
  expect(packageRows(container).map((row) => strip(row.textContent)).some((text) => text.includes("pr-summary"))).toBe(true);
});

const selectedTab = () => [...document.body.querySelectorAll<HTMLElement>('[role="tab"][aria-selected="true"]')].map((element) => element.textContent);

it("turns to the Skills tab when an import adds a skill from another tab", async () => {
  await mount();
  await click(tab("Plugins"));
  await settle();
  expect(selectedTab()).toEqual(["Plugins"]);
  await click(byLabel("Import from a repository, folder or zip archive"));
  await settle();
  type(dialog()!.querySelector<HTMLInputElement>("input")!, "/downloads/pr-summary.zip");
  await click(button(dialog()!, "Import"));
  await settle();
  expect(dialog()).toBeUndefined();
  expect(selectedTab()).toEqual(["Skills"]);
});

it("imports the skills ticked from a repository as one import, turning to the Skills tab and counting them in one notice", async () => {
  const skills = [{ path: "skills/review", name: "review" }, { path: "skills/deploy", name: "deploy" }, { path: "skills/lint", name: "lint" }];
  const { daemon } = await mount({ ...library, collections: { "acme/agent-skills": { skills } } }, "Plugins");
  const notice = vi.spyOn(daemon, "showNotice");
  await click(tab("Plugins"));
  await settle();
  expect(selectedTab()).toEqual(["Plugins"]);
  await click(byLabel("Import from a repository, folder or zip archive"));
  await settle();
  type(dialog()!.querySelector<HTMLInputElement>("input")!, "acme/agent-skills");
  await click(button(dialog()!, "Import"));
  await settle();
  const boxes = [...dialog()!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  expect(boxes).toHaveLength(3);
  await click(boxes[0]);
  await click(boxes[2]);
  await click(button(dialog()!, "Import 2 skills"));
  await settle();
  expect(dialog()).toBeUndefined();
  expect(selectedTab()).toEqual(["Skills"]);
  expect(notice).toHaveBeenCalledTimes(1);
  expect(strip(notice.mock.calls[0]?.[0])).toBe("Imported 2 skills");
});

it("opens Add marketplace with the source carried over when the source typed is a marketplace", async () => {
  await mount({ ...library, collections: { "acme/agent-plugins": { marketplace: true } } }, "Skills");
  await click(byLabel("Import from a repository, folder or zip archive"));
  await settle();
  type(dialog()!.querySelector<HTMLInputElement>("input")!, "acme/agent-plugins");
  await click(button(dialog()!, "Import"));
  await settle();
  await click(button(dialog()!, "Add marketplace"));
  await settle();
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Add marketplace");
  expect(dialog()!.querySelector<HTMLInputElement>("input")!.value).toBe("acme/agent-plugins");
  expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
});

it("creates a connector from the Add menu on the Connectors tab, closing the dialog, saying so and staying on that tab", async () => {
  const { daemon } = await mount();
  const notice = vi.spyOn(daemon, "showNotice");
  // The section reads `showNotice` when it renders: a tab change renders it again, with the spy.
  await click(tab("Connectors"));
  await settle();
  await click(byLabel("Add"));
  await click([...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === "New connector"));
  await settle();
  const field = (label: string) => [...dialog()!.querySelectorAll<HTMLInputElement>("input")].find((input) => input.labels?.[0]?.textContent === label)!;
  type(field("Name"), "atlas");
  type(field("Command"), "npx");
  await click(button(dialog()!, "Create"));
  await settle();
  expect(dialog()).toBeUndefined();
  expect(selectedTab()).toEqual(["Connectors"]);
  expect(strip(notice.mock.calls[0]?.[0])).toBe("Created atlas");
});

it("deletes a package once confirmed", async () => {
  const { container } = await mount();
  await click(byLabel("More actions for ⁨code-review⁩") ?? byLabel("More actions for code-review"));
  await click([...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === "Delete"));
  await settle();
  expect(strip(dialog()?.textContent)).toContain("code-review will be deleted, with every version it holds.");
  await click(button(dialog()!, "Delete"));
  await settle();
  expect(packageRows(container).map((row) => strip(row.textContent)).some((text) => text.includes("code-review"))).toBe(false);
});

/** Opens the menu of `name` on the tab shown and chooses `item`. */
const chooseFrom = async (name: string, item: string) => {
  await click(byLabel(`More actions for \u2068${name}\u2069`) ?? byLabel(`More actions for ${name}`));
  await click([...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) => element.textContent === item));
  await settle();
};

it("uninstalls a plugin from a marketplace once confirmed, by its id, saying what its MCP servers were given goes too only when they were given something", async () => {
  const configured: ExtensionPackage = { ...docs, plugin_servers: [{ name: "docs-index", revision: 1, env: { TOKEN: { kind: "secret", set: true } } }] };
  const { container, daemon } = await mount({ ...library, packages: [...library.packages!.filter((pkg) => pkg.id !== docs.id), configured] }, "Plugins");
  // The confirmation reads `request` when it renders: the spy is in place before it opens.
  const request = vi.spyOn(daemon, "request");
  await chooseFrom("docs-writer", "Uninstall");
  expect(dialog()?.getAttribute("role")).toBe("alertdialog");
  expect(strip(dialog()?.textContent)).toContain("Uninstall plugin");
  expect(strip(dialog()?.textContent)).toContain("docs-writer will be uninstalled, with every version it holds and the values, secrets and sign-ins of its MCP servers.");
  await click(button(dialog()!, "Uninstall"));
  await settle();
  expect(request).toHaveBeenCalledWith({ type: "delete_extension", extension: docs.id });
  expect(dialog()).toBeUndefined();
  expect(packageRows(container).some((row) => strip(row.textContent).includes("docs-writer"))).toBe(false);
});

it("words a plugin whose marketplace was removed as uninstalled, and an imported plugin as deleted", async () => {
  const orphan: ExtensionPackage = { ...docs, id: "ext-orphan", name: "orphan", marketplace: undefined, marketplace_name: undefined, plugin_servers: undefined };
  const imported: ExtensionPackage = { ...orphan, id: "ext-imported", name: "by-hand", origin: "import" };
  await mount({ ...library, packages: [orphan, imported] }, "Plugins");
  await chooseFrom("orphan", "Uninstall");
  expect(strip(dialog()?.textContent)).toContain("orphan will be uninstalled, with every version it holds.");
  await click(button(dialog()!, "Cancel"));
  await settle();
  await chooseFrom("by-hand", "Delete");
  expect(strip(dialog()?.textContent)).toContain("Delete plugin");
  expect(strip(dialog()?.textContent)).toContain("by-hand will be deleted, with every version it holds.");
  expect(button(dialog()!, "Uninstall")).toBeUndefined();
});

it("has no check on its own: no update badge, no per-row Update button, no count of updates found", async () => {
  const { container } = await mount();
  await click(tab("Plugins"));
  await settle();
  expect(packageRows(container)[0]!.textContent).not.toContain("Update available");
  expect(button(container, "Update")).toBeUndefined();
  expect(byLabel("Check for updates")).toBeNull();
  expect(container.textContent).not.toContain("update available");
});

it("checks and installs what is newer with Update all, and says how many it updated", async () => {
  const { container, daemon } = await mount();
  const notice = vi.spyOn(daemon, "showNotice");
  await click(tab("Plugins"));
  await settle();
  await click(byLabel("Update all")!);
  await settle();
  expect(notice).toHaveBeenCalledWith("Updated 1 skill or plugin");
  expect(container.textContent).not.toContain("Updated 1 skill or plugin");
  expect((await daemon.request({ type: "list_extensions" })).extensions.find((pkg) => pkg.id === docs.id)?.version).toBe("2.2.0");
});

it("says everything is up to date when Update all finds nothing newer", async () => {
  const { daemon } = await mount({ ...library, updates: [] });
  const notice = vi.spyOn(daemon, "showNotice");
  // The section reads `showNotice` when it renders: a tab change renders it again, with the spy.
  await click(tab("Plugins"));
  await settle();
  await click(byLabel("Update all")!);
  await settle();
  expect(notice).toHaveBeenCalledWith("All skills and plugins are up to date");
});

/** Opens the Versions dialog of the package and presses Update now in it. */
const updateInVersions = async (name: string) => {
  await click(byLabel(`More actions for ⁨${name}⁩`) ?? byLabel(`More actions for ${name}`));
  await click([...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === "Versions"));
  await settle();
  await click(button(dialog()!, "Update now"));
  await settle();
};
const closeDialog = async () => {
  await click(byLabel("Close") ?? [...dialog()!.querySelectorAll<HTMLElement>("button")].find((element) => element.getAttribute("aria-label") === "Close"));
  await settle();
};

it("updates one package from its Versions dialog, installing what its marketplace offers and saying so", async () => {
  const { container, daemon } = await mount();
  const notice = vi.spyOn(daemon, "showNotice");
  await click(tab("Plugins"));
  await settle();
  await click(byLabel("More actions for ⁨docs-writer⁩") ?? byLabel("More actions for docs-writer"));
  expect(menuItems()).toEqual(["Rules", "Versions", "Uninstall"]);
  await click(byLabel("Close") ?? document.body);
  await updateInVersions("docs-writer");
  expect(strip(notice.mock.calls[0]?.[0])).toBe("Updated docs-writer to 2.2.0");
  expect((await daemon.request({ type: "list_extensions" })).extensions.find((pkg) => pkg.id === docs.id)?.version).toBe("2.2.0");
  expect(packageRows(container)[0]!.textContent).toContain("2.2.0");
  // Nothing newer is offered any more.
  await click(button(dialog()!, "Update now"));
  await settle();
  expect(strip(notice.mock.calls[1]?.[0])).toBe("docs-writer is up to date");
});

it("shows a spinner after a package's badges while it is being updated from its Versions dialog", async () => {
  const { container, daemon } = await mount();
  const request = daemon.request.bind(daemon);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  vi.spyOn(daemon, "request").mockImplementation((async (body: ClientRequestBody) => {
    if (body.type === "install_extension_update") await gate;
    return request(body);
  }) as never);
  // The section reads `request` when it renders: a tab change renders it again, with the spy.
  await click(tab("Plugins"));
  await settle();
  const spinner = () => packageRows(container)[0]!.querySelector('[role="status"][aria-label="Updating"]');
  expect(spinner()).toBeNull();
  await updateInVersions("docs-writer");
  await closeDialog();
  expect(spinner()).not.toBeNull();
  await act(async () => release());
  await settle();
  expect(spinner()).toBeNull();
});

it("has no Update in a package's menu, whichever marketplace keeps it up to date", async () => {
  await mount();
  await click(byLabel("More actions for ⁨code-review⁩") ?? byLabel("More actions for code-review"));
  expect(menuItems()).not.toContain("Update");
});

const switchOf = (name: string) => document.body.querySelector<HTMLInputElement>(`input[role="switch"][aria-label="Enable ${name}"], input[role="switch"][aria-label="Enable ⁨${name}⁩"]`);

it("opens a row's files from a click on its description text, which a clipped (masked) description must not swallow", async () => {
  await mount();
  const description = [...document.body.querySelectorAll<HTMLElement>('[role="listitem"] span')].find((element) => element.children.length === 0 && element.textContent === "Checks the docs.")!;
  await click(description);
  await settle();
  expect(strip(dialog()?.textContent)).toContain("The files of doc-check in the plugin docs-writer");
});

it("turns a skill off and on with the switch at the end of its row, a disabled skill showing a Disabled badge", async () => {
  const { container, daemon } = await mount();
  expect(switchOf("code-review")!.checked).toBe(true);
  expect(packageRows(container)[1]!.textContent).not.toContain("Disabled");
  await click(switchOf("code-review"));
  await settle();
  expect((await daemon.request({ type: "list_extensions" })).extensions.find((pkg) => pkg.id === review.id)?.enabled).toBe(false);
  expect(switchOf("code-review")!.checked).toBe(false);
  expect(strip(packageRows(container)[1]!.textContent)).toContain("Disabled");
  expect(packageRows(container)[0]!.textContent).not.toContain("Disabled");
  await click(switchOf("code-review"));
  await settle();
  expect(switchOf("code-review")!.checked).toBe(true);
});

it("gives a built-in skill the switch too", async () => {
  await mount();
  expect(switchOf("octoboard-sessions")).not.toBeNull();
});

it("turns one skill of a plugin off and on with its own switch, which marks that skill alone Disabled and leaves the plugin on", async () => {
  const { container, daemon } = await mount();
  expect(switchOf("doc-check")!.checked).toBe(true);
  await click(switchOf("doc-check"));
  await settle();
  const held = (await daemon.request({ type: "list_extensions" })).extensions.find((pkg) => pkg.id === docs.id)!;
  expect(held.disabled_skills).toEqual(["doc-check"]);
  expect(held.enabled).toBe(true);
  expect(switchOf("doc-check")!.checked).toBe(false);
  const rows = packageRows(container).map((row) => strip(row.textContent));
  expect(rows[2]).toContain("Disabled");
  expect(rows[3]).not.toContain("Disabled");
  await click(switchOf("doc-check"));
  await settle();
  expect(switchOf("doc-check")!.checked).toBe(true);
});

it("shows a plugin's Disabled badge on its skill rows, whose switches cannot be changed and say why, and its switch on the Plugins tab", async () => {
  const { container } = await mount({ ...library, packages: [builtIn, review, { ...docs, enabled: false }] });
  const rows = packageRows(container).map((row) => strip(row.textContent));
  expect(rows[2]).toContain("Disabled");
  expect(rows[3]).toContain("Disabled");
  expect(rows[1]).not.toContain("Disabled");
  expect(switchOf("doc-check")!.getAttribute("aria-disabled")).toBe("true");
  expect(switchOf("doc-check")!.checked).toBe(false);
  expect(switchOf("doc-draft")!.getAttribute("aria-disabled")).toBe("true");
  expect(switchOf("docs-writer")).toBeNull();
  await click(tab("Plugins"));
  await settle();
  expect(switchOf("docs-writer")!.checked).toBe(false);
  expect(strip(packageRows(container)[0]!.textContent)).toContain("Disabled");
});

const serverSwitchOf = (name: string) => document.body.querySelector<HTMLInputElement>(`input[role="switch"][aria-label="Enable MCP server ${name}"], input[role="switch"][aria-label="Enable MCP server ⁨${name}⁩"]`);

it("lists a plugin's MCP servers under From plugins on the Connectors tab, each turned off and on with its own switch, the plugin staying on", async () => {
  const tools = packageOf("ext-tools", "tool-kit", { kind: "plugin", skills: [], servers: ["github", "linear"], plugin_servers: [serverOf("github"), serverOf("linear")], disabled_servers: ["linear"] });
  const { container, daemon } = await mount({ ...library, packages: [tools] }, "Connectors");
  expect(headings(container)).toEqual(["From plugins2"]);
  const rows = packageRows(container).map((row) => strip(row.textContent));
  expect(rows).toHaveLength(2);
  expect(rows[0]).toContain("github");
  expect(rows[0]).toContain("Plugin: tool-kit");
  expect(rows[0]).toContain("Remote");
  expect(rows[0]).toContain("https://github.example.com/mcp");
  expect(rows[0]).not.toContain("Disabled");
  expect(rows[1]).toContain("linear");
  expect(rows[1]).toContain("Disabled");
  expect(serverSwitchOf("github")!.checked).toBe(true);
  expect(serverSwitchOf("linear")!.checked).toBe(false);

  await click(serverSwitchOf("github"));
  await settle();
  let held = (await daemon.request({ type: "list_extensions" })).extensions.find((pkg) => pkg.id === tools.id)!;
  expect(held.disabled_servers).toEqual(["github", "linear"]);
  expect(held.enabled).toBe(true);
  expect(serverSwitchOf("github")!.checked).toBe(false);

  await click(serverSwitchOf("linear"));
  await settle();
  held = (await daemon.request({ type: "list_extensions" })).extensions.find((pkg) => pkg.id === tools.id)!;
  expect(held.disabled_servers).toEqual(["github"]);
  expect(serverSwitchOf("linear")!.checked).toBe(true);
});

it("shows a plugin server's latest connection test and the agents using their own server of its name instead", async () => {
  const connection = { result: "connected" as const, tools: 3, at: Date.now() };
  const tools = packageOf("ext-tools", "tool-kit", { kind: "plugin", skills: [], servers: ["github"], plugin_servers: [{ ...serverOf("github"), connection, overridden_by: [{ agent: "claude", source: "account_config" as const }] }] });
  const { container } = await mount({ ...library, packages: [tools] }, "Connectors");
  // The row carries the one most pressing status, and the rest is in the popover it opens.
  const row = strip(packageRows(container)[0]!.textContent);
  expect(row).toContain("Overridden");
  expect(row).not.toContain("Connected");
  expect(row).not.toMatch(/\d tools?/);
  expect(row).not.toContain("its account’s configuration");
  await click(statusButton(container, "Overridden"));
  const details = strip(document.body.querySelector("[data-status-mark-popover]")!.textContent);
  // The age is on the heading's line; the badge holds the result alone, and the count of tools is a badge of its own after it.
  const popover = document.body.querySelector("[data-status-mark-popover]")!;
  const heading = [...popover.querySelectorAll("h4")].find((h) => h.textContent === "Connection test")!;
  expect(heading.parentElement!.textContent).toContain("Just now");
  const badges = [...popover.querySelectorAll(partSelector.chip)].map((chip) => strip(chip.textContent));
  expect(badges).toEqual(expect.arrayContaining(["Connected", "3 tools"]));
  expect(details).not.toContain("·");
  // The agents that keep their own server are under a heading of their own, in the title's words.
  expect([...popover.querySelectorAll("h4")].map((h) => h.textContent)).toContain("Overridden");
  expect(details).toContain("This agent’s own configuration defines an MCP server of this name, which it uses instead of this one:");
  // The popover's actions stand in a row of their own, set apart from the details by a divider.
  const testButton = [...document.body.querySelectorAll<HTMLElement>("[data-status-mark-popover] button")].find((button) => button.textContent === "Test connection")!;
  expect(testButton.parentElement!.classList.contains("groove-t")).toBe(true);
  expect(testButton.parentElement!.textContent).toBe("Test connectionConfigure");
  expect(details).toContain("its account’s configuration");
});

it("shows a plugin's servers off and unchangeable, with Disabled, while the plugin is off", async () => {
  const tools = packageOf("ext-tools", "tool-kit", { kind: "plugin", skills: [], servers: ["github"], plugin_servers: [serverOf("github")], enabled: false });
  const { container } = await mount({ ...library, packages: [tools, docs] }, "Connectors");
  expect(serverSwitchOf("github")!.checked).toBe(false);
  expect(serverSwitchOf("github")!.getAttribute("aria-disabled")).toBe("true");
  expect(strip(packageRows(container)[0]!.textContent)).toContain("Disabled");
});

it("does not list a plugin's MCP servers in its row on the Plugins tab, which only counts them", async () => {
  const tools = packageOf("ext-tools", "tool-kit", { kind: "plugin", skills: [], servers: ["github", "linear"], plugin_servers: [serverOf("github"), serverOf("linear")] });
  const { container } = await mount({ ...library, packages: [tools, docs] }, "Plugins");
  const rows = packageRows(container).map((row) => strip(row.textContent));
  expect(rows).toHaveLength(2);
  expect(rows.find((row) => row.includes("tool-kit"))).toContain("2 MCP servers");
  expect(rows.find((row) => row.includes("tool-kit"))).not.toContain("github");
  expect(serverSwitchOf("github")).toBeNull();
  expect(rows.find((row) => row.includes("docs-writer"))).not.toContain("MCP server");
  expect(rows.find((row) => row.includes("tool-kit"))).not.toMatch(/\d+ skills?/);
});

/** The text of the tooltip a switch shows when hovered, once the control tooltip delay has run out; `null` for none. */
function tooltipOfSwitch(input: HTMLInputElement | null): string | null {
  const box = input?.closest("label")?.querySelector(partSelector.toggleBox);
  expect(box).toBeTruthy();
  enter(box!);
  act(() => void vi.advanceTimersByTime(CONTROL_TOOLTIP_DELAY_MS));
  const text = strip(openTooltip()?.textContent ?? null) || null;
  leave(box!);
  return text;
}

it("tells on a package's switch what pressing it does: Disable while it is on, Enable while it is off", async () => {
  await tooltipsCooledDown();
  fakeTimers();
  const off = packageOf("ext-off", "old-skill", { enabled: false });
  await mount({ ...library, packages: [review, off] });
  expect(tooltipOfSwitch(switchOf("code-review"))).toBe("Disable");
  expect(tooltipOfSwitch(switchOf("old-skill"))).toBe("Enable");
});

it("tells the same on a plugin's switch on the Plugins tab", async () => {
  await tooltipsCooledDown();
  fakeTimers();
  const off = packageOf("ext-off", "old-plugin", { kind: "plugin", skills: [], enabled: false });
  await mount({ ...library, packages: [docs, off] });
  await click(tab("Plugins"));
  await settle();
  expect(tooltipOfSwitch(switchOf("docs-writer"))).toBe("Disable");
  expect(tooltipOfSwitch(switchOf("old-plugin"))).toBe("Enable");
});

it("tells on a plugin's skill switch what pressing it does: Disable while the skill is on, Enable while it is turned off on its own", async () => {
  await tooltipsCooledDown();
  fakeTimers();
  const { container } = await mount({ ...library, packages: [{ ...docs, disabled_skills: ["doc-check"] }] });
  expect(tooltipOfSwitch(switchOf("doc-draft"))).toBe("Disable");
  expect(tooltipOfSwitch(switchOf("doc-check"))).toBe("Enable");
  expect(packageRows(container)).toHaveLength(2);
});

it("tells the plugin is off on its skill switches' tooltip, in place of Enable or Disable", async () => {
  await tooltipsCooledDown();
  fakeTimers();
  await mount({ ...library, packages: [{ ...docs, enabled: false, disabled_skills: ["doc-check"] }] });
  expect(tooltipOfSwitch(switchOf("doc-draft"))).toBe("The plugin docs-writer is off. Turn it on to change this skill.");
  expect(tooltipOfSwitch(switchOf("doc-check"))).toBe("The plugin docs-writer is off. Turn it on to change this skill.");
});

it("tells on a plugin's MCP server switch what pressing it does: Disable while the server is on, Enable while it is turned off on its own", async () => {
  await tooltipsCooledDown();
  fakeTimers();
  const tools = packageOf("ext-tools", "tool-kit", { kind: "plugin", skills: [], servers: ["github", "linear"], plugin_servers: [serverOf("github"), serverOf("linear")], disabled_servers: ["linear"] });
  await mount({ ...library, packages: [tools] }, "Connectors");
  expect(tooltipOfSwitch(serverSwitchOf("github"))).toBe("Disable");
  expect(tooltipOfSwitch(serverSwitchOf("linear"))).toBe("Enable");
});

it("tells the plugin is off on its MCP server switches' tooltip, in place of Enable or Disable", async () => {
  await tooltipsCooledDown();
  fakeTimers();
  const tools = packageOf("ext-tools", "tool-kit", { kind: "plugin", skills: [], servers: ["github"], plugin_servers: [serverOf("github")], enabled: false });
  await mount({ ...library, packages: [tools] }, "Connectors");
  expect(tooltipOfSwitch(serverSwitchOf("github"))).toBe("The plugin tool-kit is off. Turn it on to change this MCP server.");
});

it("marks a plugin's MCP server Disabled while it is turned off on its own or the plugin is off, and not while both are on", async () => {
  const tools = packageOf("ext-tools", "tool-kit", { kind: "plugin", skills: [], servers: ["github", "linear"], plugin_servers: [serverOf("github"), serverOf("linear")], disabled_servers: ["linear"] });
  const idle = packageOf("ext-idle", "idle-kit", { kind: "plugin", skills: [], servers: ["sentry"], plugin_servers: [serverOf("sentry")], enabled: false });
  const { container } = await mount({ ...library, packages: [tools, idle] }, "Connectors");
  const rowOf = (name: string) => strip(packageRows(container).find((row) => strip(row.textContent).includes(name))!.textContent);
  expect(rowOf("github")).not.toContain("Disabled");
  expect(rowOf("linear")).toContain("Disabled");
  expect(rowOf("sentry")).toContain("Disabled");
});

it("offers Update all on the skills and plugins tabs, and Refresh all marketplaces on the Marketplace tab", async () => {
  await mount();
  expect(byLabel("Update all")).not.toBeNull();
  expect(byLabel("Refresh all marketplaces")).toBeNull();
  await click(tab("Marketplace"));
  await settle();
  expect(byLabel("Update all")).toBeNull();
  expect(byLabel("Refresh all marketplaces")).not.toBeNull();
});

it("labels the search by what the tab lists: skills and plugins, or marketplaces", async () => {
  const { container } = await mount();
  const search = () => container.querySelector('input[type="search"]')!.getAttribute("aria-label") ?? container.querySelector("label")?.textContent;
  expect(search()).toBe("Search skills and plugins");
  await click(tab("Marketplace"));
  await settle();
  expect(search()).toBe("Search marketplaces");
});

it("follows a change another window makes to the library", async () => {
  const { container, daemon } = await mount();
  await act(async () => void (await daemon.request({ type: "delete_extension", extension: review.id })));
  await settle();
  expect(packageRows(container)).toHaveLength(3);
});

it("shows under Marketplace only the marketplaces, the plugins not installed counted on the row and not listed", async () => {
  const { container } = await mount({ ...library, plugins: { "mkt-acme": [...library.plugins!["mkt-acme"]!, { name: "docs-writer", installable: true }] } });
  await click(tab("Marketplace"));
  await settle();
  expect(headings(container)).toEqual(["Added marketplaces1"]);
  const text = strip(container.textContent);
  expect(text).toContain("1 not installed");
  expect(text).not.toContain("docs-writer");
});

it("lists the added marketplaces first under Marketplace: their name, format and source", async () => {
  const { container } = await mount();
  await click(tab("Marketplace"));
  await settle();
  const text = strip(container.querySelector("section")!.textContent);
  expect(text).toContain("acme-plugins");
  expect(text).toContain("Claude Code");
  expect(text).toContain("acme/agent-plugins");
  expect(byLabel("Refresh acme-plugins") ?? byLabel("Refresh ⁨acme-plugins⁩")).not.toBeNull();
  expect(byLabel("Add")).toBeNull();
  expect(byLabel("Add marketplace")).not.toBeNull();
});

it("removes a marketplace once confirmed, keeping the plugins installed from it", async () => {
  const { daemon } = await mount();
  await click(tab("Marketplace"));
  await settle();
  await click(byLabel("More actions for ⁨acme-plugins⁩") ?? byLabel("More actions for acme-plugins"));
  await click([...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === "Remove"));
  await settle();
  expect(strip(dialog()?.textContent)).toContain(messageText("en", "settings.extensions.marketplace.remove.message"));
  await click(button(dialog()!, "Remove"));
  await settle();
  expect((await daemon.request({ type: "list_extension_marketplaces" })).marketplaces).toEqual([]);
  expect((await daemon.request({ type: "list_extensions" })).extensions).toHaveLength(3);
});

it("offers Import and Marketplace when nothing is installed, and Add marketplace under Marketplace when none is added", async () => {
  const { container } = await mount({});
  expect(button(container, "Import")).toBeDefined();
  await click(button(container, "Marketplace"));
  await settle();
  expect(container.textContent).toContain("No marketplaces added");
  await click(button(container, "Add marketplace"));
  await settle();
  expect(dialog()?.textContent).toContain("Folder or repository");
});

it("tells a search that matches nothing under Marketplace", async () => {
  const { container } = await mount();
  await click(tab("Marketplace"));
  await settle();
  type(container.querySelector<HTMLInputElement>('input[type="search"]')!, "zzz");
  await settle();
  expect(container.textContent).toContain("Nothing matches the search");
  expect(headings(container)).toEqual([]);
});

// A package is updated by one run at a time, whichever of its Versions dialog and Update all asks.
const lint = packageOf("ext-lint", "lint-rules", { ...docs, id: "ext-lint", name: "lint-rules", current_version: "ext-lint-v1", versions: [{ id: "ext-lint-v1", path: "/lib/ext-lint/v1", installed_at: 1 }] });
const twoOffered: ExtensionsFixture = {
  ...library,
  packages: [docs, lint],
  updates: [
    { extension: docs.id, version: "2.1.0", latest_version: "2.2.0" },
    { extension: lint.id, version: "2.1.0", latest_version: "2.2.0" },
  ],
};

/** Holds every `install_extension_update` until `release()`, and records which packages were asked to install. */
async function mountWithInstallsHeld() {
  const { container, daemon } = await mount(twoOffered);
  const request = daemon.request.bind(daemon);
  const installs: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  vi.spyOn(daemon, "request").mockImplementation((async (body: ClientRequestBody) => {
    if (body.type === "install_extension_update") {
      installs.push(body.extension);
      await gate;
    }
    return request(body);
  }) as never);
  // The section reads `request` when it renders: a tab change renders it again, with the spy.
  await click(tab("Plugins"));
  await settle();
  return { container, daemon, installs, release: () => act(async () => release()) };
}

const updatingSpinner = (row: HTMLElement | undefined) => row?.querySelector('[role="status"][aria-label="Updating"]') ?? null;
const rowOf = (container: HTMLElement, name: string) => packageRows(container).find((row) => strip(row.textContent).includes(name));
const pressInMenu = async (name: string, item: string) => {
  await click(byLabel(`More actions for ⁨${name}⁩`) ?? byLabel(`More actions for ${name}`));
  await click([...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].filter((entry) => entry.textContent === item).at(-1));
};

it("marks each package Update all installs as updating while it runs, and holds that package's Update now, which then starts no second install", async () => {
  const { container, installs, release } = await mountWithInstallsHeld();
  await click(byLabel("Update all")!);
  await settle();
  expect([...installs].sort()).toEqual([docs.id, lint.id]);
  expect(updatingSpinner(rowOf(container, "docs-writer"))).not.toBeNull();
  expect(updatingSpinner(rowOf(container, "lint-rules"))).not.toBeNull();

  await pressInMenu("docs-writer", "Versions");
  await settle();
  const held = [...dialog()!.querySelectorAll<HTMLButtonElement>("button")].find((element) => (element.querySelector(".app-button__content") ?? element).textContent === "Update now")!;
  await click(held);
  await settle();
  expect(installs).toHaveLength(2);
  await closeDialog();

  await release();
  await settle();
  expect(updatingSpinner(rowOf(container, "docs-writer"))).toBeNull();
  expect(updatingSpinner(rowOf(container, "lint-rules"))).toBeNull();
});

it("leaves out of Update all a package already being updated from its Versions dialog, and installs the others", async () => {
  const { container, installs, release } = await mountWithInstallsHeld();
  await updateInVersions("docs-writer");
  await closeDialog();
  expect(installs).toEqual([docs.id]);

  await click(byLabel("Update all")!);
  await settle();
  expect(installs.filter((id) => id === docs.id)).toHaveLength(1);
  expect(installs.filter((id) => id === lint.id)).toHaveLength(1);

  await release();
  await settle();
  expect(updatingSpinner(rowOf(container, "docs-writer"))).toBeNull();
});

it("holds a package's Update now in its Versions dialog only while that package is updated, not while another is", async () => {
  const { installs, release } = await mountWithInstallsHeld();
  await updateInVersions("docs-writer");
  await closeDialog();
  expect(installs).toEqual([docs.id]);

  await pressInMenu("lint-rules", "Versions");
  await settle();
  const updateNow = () => [...dialog()!.querySelectorAll<HTMLButtonElement>("button")].find((element) => (element.querySelector(".app-button__content") ?? element).textContent === "Update now");
  expect(updateNow()).toBeDefined();
  expect(updateNow()!.getAttribute("aria-busy")).not.toBe("true");

  await release();
  await settle();
});

const github = packageOf("ext-github", "github", {
  kind: "connector",
  skills: [],
  description: "Issues and pull requests",
  connector: { type: "local", command: "npx", args: ["-y", "@modelcontextprotocol/server-github"], env: {} },
});
const linear = packageOf("ext-linear", "linear", { kind: "connector", skills: [], enabled: false, connector: { type: "remote", url: "https://mcp.linear.app/sse", transport: "sse", headers: {} } });

it("lists the connectors on their own tab, each with its transport, target and menu, and leaves them off the skills and plugins tabs", async () => {
  const { container } = await mount({ ...library, packages: [...library.packages!, github, linear] });
  expect(headings(container)).toEqual(["Built in1", "Imported1", "From marketplaces2"]);
  await click(tab("Connectors"));
  await settle();
  expect(headings(container)).toEqual(["Connectors2"]);
  const [first, second] = packageRows(container).map((row) => strip(row.textContent));
  expect(first).toContain("github");
  expect(first).toContain("Local");
  expect(first).toContain("npx -y @modelcontextprotocol/server-github");
  expect(second).toContain("Remote");
  expect(second).toContain("Disabled");
  expect(second).toContain("https://mcp.linear.app/sse");
  expect(byLabel("Update all")).toBeNull();
  expect(container.querySelector('input[type="search"]')!.getAttribute("aria-label") ?? container.querySelector("label")?.textContent).toBe("Search connectors");
  await click(byLabel("More actions for ⁨github⁩"));
  expect(menuItems()).toEqual(["Configure", "Rules", "Delete"]);
});

it("finds a connector by its target", async () => {
  const { container } = await mount({ ...library, packages: [github, linear] });
  await click(tab("Connectors"));
  await settle();
  type(container.querySelector<HTMLInputElement>('input[type="search"]')!, "linear.app");
  await settle();
  expect(packageRows(container).map((row) => strip(row.textContent))).toEqual([expect.stringContaining("linear")]);
});

it("opens a connector's editor from its row, filled in with it", async () => {
  await mount({ ...library, packages: [github] });
  await click(tab("Connectors"));
  await settle();
  await click(byLabel("Configure ⁨github⁩"));
  await settle();
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Configure connector");
  expect(dialog()?.querySelector<HTMLInputElement>("input")?.value).toBe("github");
});

it("offers New connector and Import MCP JSON with no connector, and in the Add menu", async () => {
  const { container } = await mount({ ...library, packages: [review] });
  await click(tab("Connectors"));
  await settle();
  expect(container.textContent).toContain("No connectors yet");
  expect(button(container, "New connector")).toBeDefined();
  await click(button(container, "Import MCP JSON"));
  await settle();
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Import MCP JSON");
  await click(button(dialog()!, "Cancel"));
  await settle();
  await click(byLabel("Add"));
  expect(menuItems()).toEqual(["New connector", "Import MCP JSON"]);
});

it("offers Add on the Connectors tab as a menu of New connector and Import MCP JSON, each opening its dialog", async () => {
  await mount(library, null);
  expect(selectedTab()).toEqual(["Connectors"]);
  expect(byLabel("Import from a repository, folder or zip archive")).toBeNull();
  expect(byLabel("Add marketplace")).toBeNull();
  await click(byLabel("Add"));
  expect(menuItems()).toEqual(["New connector", "Import MCP JSON"]);
  await click([...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === "Import MCP JSON"));
  await settle();
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Import MCP JSON");
});

it.each(["Skills", "Plugins"])("offers a single import button, no menu, on the %s tab, opening the import dialog", async (name) => {
  await mount(library, name);
  expect(selectedTab()).toEqual([name]);
  expect(byLabel("Add")).toBeNull();
  expect(byLabel("Add marketplace")).toBeNull();
  await click(byLabel("Import from a repository, folder or zip archive"));
  await settle();
  expect(document.body.querySelector('[role="menuitem"]')).toBeNull();
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Import a skill or plugin");
});

it("offers a single Add marketplace button, no menu, on the Marketplace tab, opening the add-marketplace dialog", async () => {
  await mount(library, "Marketplace");
  expect(byLabel("Add")).toBeNull();
  expect(byLabel("Import from a repository, folder or zip archive")).toBeNull();
  await click(byLabel("Add marketplace"));
  await settle();
  expect(document.body.querySelector('[role="menuitem"]')).toBeNull();
  expect(dialog()?.textContent).toContain("Folder or repository");
});

/** The support table in the dialog that Support by agent opens: its column headers, a cell's words (a glyph's name, else
 * its text) and the words the first legend, that of the deliveries, explains. */
async function openSupport(beforeMount?: (daemon: ReturnType<typeof createFixtureDaemon>) => void) {
  await mount(library, "Skills", beforeMount);
  await click(byLabel("Support by agent"));
  await settle();
  const table = dialog()!.querySelector("table")!;
  const headers = [...table.querySelectorAll('[role="columnheader"]')].map((header) => header.textContent!);
  const cell = (agent: string, column: string) => {
    const element = [...table.querySelectorAll<HTMLElement>('[role="row"]')].find((row) => row.textContent?.includes(agent))!.children[headers.indexOf(column)]!;
    return element.querySelector('[role="img"]')?.getAttribute("aria-label") ?? strip(element.textContent);
  };
  const legend = [...dialog()!.querySelector("ul")!.children].map((item) => strip(item.textContent));
  return { headers, cell, legend };
}

/** Changes what the daemon says of the extensions of the provider `id`, before the section mounts. */
const withExtensions = (id: string, change: (extensions: ProviderInfo["capabilities"]["extensions"]) => Partial<ProviderInfo["capabilities"]["extensions"]>) => (daemon: ReturnType<typeof createFixtureDaemon>) =>
  daemon.store.setState((state) => ({
    providers: state.providers.map((provider) => (provider.id === id
      ? { ...provider, capabilities: { ...provider.capabilities, extensions: change(provider.capabilities.extensions) as typeof provider.capabilities.extensions } }
      : provider)),
  }));

it("names in the support table how each added agent takes each kind of content, connectors with the MCP servers, and whether the library's server wins over the account's", async () => {
  const { headers, cell } = await openSupport();
  expect(headers).toEqual(["Agent", "Skills", "MCP servers and connectors", "Plugin agents", "Plugin commands", "Whole plugins", "Overrides account"]);
  expect(headers.slice(1).map((column) => cell("Claude Code", column))).toEqual(["Native", "Native", "Native", "Native", "Native", "Yes"]);
  expect(headers.slice(1).map((column) => cell("Codex", column))).toEqual(["Native", "Native", "Native", "Native", "Not supported", "No"]);
});

it("reads a plugin's agents and commands as unknown where the daemon predates them", async () => {
  const { cell } = await openSupport(withExtensions("codex", ({ plugin_agents: _agents, plugin_commands: _commands, ...older }) => older));
  expect([cell("Codex", "Plugin agents"), cell("Codex", "Plugin commands"), cell("Codex", "Whole plugins")]).toEqual(["Unknown", "Unknown", "Not supported"]);
  expect(cell("Claude Code", "Plugin agents")).toBe("Native");
});

it("explains under the support table only the deliveries some row has", async () => {
  const { legend } = await openSupport();
  expect(legend).toEqual(["NativeThe agent loads it itself.", "Not supportedThe agent does not take this kind of content."]);
});

it("explains the fallback under the support table once an agent takes something through it", async () => {
  const { cell, legend } = await openSupport(withExtensions("codex", (extensions) => ({ ...extensions, skills: "fallback" })));
  expect(cell("Codex", "Skills")).toBe("Fallback");
  expect(legend.map((line) => line.match(/^(Native|Fallback|Not supported)/u)?.[1])).toEqual(["Native", "Fallback", "Not supported"]);
});

/** A plugin with one MCP server that names `${TOKEN}` in its URL and has no value for it. */
const kitServer: PluginServer = {
  name: "api",
  revision: 0,
  definition: { type: "remote", url: "https://api.example.com/${TOKEN}/mcp", transport: "streamable_http", headers: {} },
  named_variables: [{ name: "TOKEN", places: ["url"] }],
  missing_variables: ["TOKEN"],
};
const kit = packageOf("ext-kit", "tool-kit", { kind: "plugin", skills: [], servers: ["api"], plugin_servers: [kitServer] });
/** The status badge of a row, a button named by its status and the details it opens. */
const statusButton = (container: HTMLElement, status: string) => [...container.querySelectorAll<HTMLElement>("button")].find((element) => strip(element.getAttribute("aria-label")).startsWith(`${status}. Show details of`));
const valueFieldOf = (name: string) => inputLabelled("Value", dialog()!.querySelector<HTMLElement>(`[role="group"][aria-label="${name}"]`)!);

it("opens Configure from a plugin server's row and from its menu, and Plugin rules from the menu", async () => {
  const { container } = await mount({ ...library, packages: [kit] }, "Connectors");
  await click(byLabel("Configure ⁨api⁩") ?? byLabel("Configure api"));
  await settle();
  expect(strip(dialog()?.querySelector("h2")?.textContent)).toBe("Configure connector");
  expect(strip(dialog()!.textContent)).toContain("From the plugin tool-kit · Remote server");
  await click(button(dialog()!, "Cancel"));
  await settle();

  await click(byLabel("More actions for ⁨api⁩") ?? byLabel("More actions for api"));
  expect(menuItems()).toEqual(["Configure", "Plugin rules"]);
  await click([...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === "Configure"));
  await settle();
  expect(strip(dialog()?.querySelector("h2")?.textContent)).toBe("Configure connector");
  await click(button(dialog()!, "Cancel"));
  await settle();

  await click(byLabel("More actions for ⁨api⁩") ?? byLabel("More actions for api"));
  await click([...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === "Plugin rules"));
  await settle();
  expect(dialog()?.querySelector("h2")?.textContent).toContain("Rules of the plugin");
  expect(strip(dialog()!.textContent)).toContain("tool-kit");
  expect(container.textContent).toContain("api");
});

it("gives a plugin server's variable a value in Configure, which closes on Save and takes the warning mark off the row", async () => {
  const { container, daemon } = await mount({ ...library, packages: [kit] }, "Connectors");
  const status = "Variables not set";
  expect(statusButton(container, status)).toBeDefined();
  framesAsTimers();
  await click(statusButton(container, status));
  await click([...document.body.querySelectorAll<HTMLElement>("button")].find((element) => element.textContent === "Configure" && !element.closest('[role="listitem"]')));
  await settleFrames();
  await settle();
  expect(strip(dialog()?.querySelector("h2")?.textContent)).toBe("Configure connector");

  const kind = [...dialog()!.querySelectorAll<HTMLElement>("button[aria-haspopup]")].find((trigger) => trigger.textContent?.includes("From environment"))!;
  await click(kind);
  await click([...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === "Plain text"));
  type(valueFieldOf("TOKEN"), "abc123");
  await act(async () => dialog()!.querySelector("form")!.requestSubmit());
  await settle();

  expect(dialog()).toBeUndefined();
  const held = (await daemon.request({ type: "list_extensions" })).extensions.find((pkg) => pkg.id === kit.id)!.plugin_servers![0]!;
  expect(held.variables).toEqual({ TOKEN: { kind: "plain", text: "abc123" } });
  expect(statusButton(container, status)).toBeUndefined();
});

it("keeps the edits and says the values were changed elsewhere when another client saved the server first", async () => {
  const { daemon } = await mount({ ...library, packages: [kit], pluginServerChangedElsewhere: { "ext-kit/api": { variables: { TOKEN: { kind: "plain", text: "theirs" } } } } }, "Connectors");
  await click(byLabel("Configure ⁨api⁩") ?? byLabel("Configure api"));
  await settle();
  const kind = [...dialog()!.querySelectorAll<HTMLElement>("button[aria-haspopup]")].find((trigger) => trigger.textContent?.includes("From environment"))!;
  await click(kind);
  await click([...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === "Plain text"));
  const valueInput = () => valueFieldOf("TOKEN");
  type(valueInput(), "mine");
  await act(async () => dialog()!.querySelector("form")!.requestSubmit());
  await settle();
  expect(dialog()).toBeDefined();
  expect(dialog()!.textContent).toContain(messageText("en", "settings.extensions.pluginServer.changed"));
  expect(valueInput().value).toBe("mine");
  const held = (await daemon.request({ type: "list_extensions" })).extensions.find((pkg) => pkg.id === kit.id)!.plugin_servers![0]!;
  expect(held.variables).toEqual({ TOKEN: { kind: "plain", text: "theirs" } });
  await click(button(dialog()!, "Reload"));
  expect(valueInput().value).toBe("theirs");
});

it("tests a plugin server's connection from its status details with the plugin's id and the server's name, and shows the answer there", async () => {
  const { container, daemon } = await mount({ ...library, packages: [kit], connectionTests: { "ext-kit/api": { result: "unreachable", message: "connection refused" } } }, "Connectors");
  await click(byLabel("More actions for ⁨api⁩") ?? byLabel("More actions for api"));
  expect(menuItems()).toEqual(["Configure", "Plugin rules"]);
  await click(byLabel("Close") ?? document.body);
  // The variable the server still needs is the more pressing status; the test's result is in its details.
  await click(statusButton(container, "Variables not set"));
  await click(button(document.body.querySelector<HTMLElement>("[data-status-mark-popover]")!, "Test connection"));
  await settle();
  const details = strip(document.body.querySelector("[data-status-mark-popover]")!.textContent);
  expect(details).toContain("Unreachable");
  expect(details).toContain("connection refused");
  expect((await daemon.request({ type: "list_extensions" })).extensions.find((pkg) => pkg.id === kit.id)!.plugin_servers![0]!.connection?.result).toBe("unreachable");
});

/** A connector as the library lists it, with the latest test it has, if any. */
const connectorOf = (name: string, connection?: ConnectionCheck): ExtensionPackage =>
  packageOf(`ext-${name}`, name, { kind: "connector", origin: "created", skills: [], connector: { type: "local", command: "serve", args: [], env: {} }, ...(connection && { connection }) });
/** A plugin with one remote MCP server per name, each with its latest test if `connections` has one. */
const pluginOfServers = (id: string, names: readonly string[], connections: Readonly<Record<string, ConnectionCheck>> = {}, fields: Partial<ExtensionPackage> = {}): ExtensionPackage =>
  packageOf(id, id, { kind: "plugin", skills: [], servers: [...names], plugin_servers: names.map((name) => ({ ...serverOf(name), ...(connections[name] && { connection: connections[name] }) })), ...fields });
const connected: ConnectionCheck = { result: "connected", tools: 2, at: 1 };
const unreachable: ConnectionCheck = { result: "unreachable", message: "connection refused", at: 1 };

/** The `test_connector` requests the section sends while it opens, as `[extension, server]` pairs, sorted. */
async function opening(extensions: ExtensionsFixture) {
  const sent: ClientRequestBody[] = [];
  const mounted = await mount(extensions, null, (daemon) => {
    const request = daemon.request.bind(daemon);
    vi.spyOn(daemon, "request").mockImplementation((async (body: ClientRequestBody) => (sent.push(body), request(body))) as never);
  });
  const tests = () => sent.filter((body) => body.type === "test_connector").map((body) => (body.type === "test_connector" ? `${body.extension}/${body.server ?? ""}` : "")).sort();
  return { ...mounted, sent, tests };
}

it("tests again the servers that did not connect when the section opens, and no connected one", async () => {
  const { tests } = await opening({ packages: [connectorOf("down", unreachable), connectorOf("fine", connected), pluginOfServers("ext-kit", ["api", "fine"], { fine: connected })] });
  expect(tests()).toEqual(["ext-down/", "ext-kit/api"]);
});

it("shows a server as testing in its details while the automatic test runs, as plain readable text", async () => {
  const { container } = await opening({ packages: [connectorOf("down", unreachable)], testPending: true });
  await click(statusButton(container, "Unreachable"));
  const popover = document.body.querySelector<HTMLElement>("[data-status-mark-popover]")!;
  expect(strip(popover.textContent)).toContain(messageText("en", "settings.extensions.connection.testing"));
  expect(strip(popover.textContent)).not.toContain("connection refused");
  // The details opened on a test already running, so the line is plain text for a screen reader to read, not announced.
  const line = [...popover.querySelectorAll<HTMLElement>("section")].filter((section) => strip(section.textContent).includes("Testing the connection…")).at(-1)!;
  expect(line.querySelector('[aria-hidden="true"], [role="status"]')).toBeNull();
  expect(button(popover, "Test connection")?.getAttribute("aria-busy")).toBe("true");
});

it("still raises the error alert when the Test connection button is refused", async () => {
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  const { container } = await mount({ packages: [connectorOf("fine", connected)] }, null, (daemon) => {
    const request = daemon.request.bind(daemon);
    vi.spyOn(daemon, "request").mockImplementation((async (body: ClientRequestBody) => {
      if (body.type === "test_connector") throw daemonError("unknown_extension", { extension: body.extension });
      return request(body);
    }) as never);
  });
  await click(statusButton(container, "Connected"));
  await click(button(document.body.querySelector<HTMLElement>("[data-status-mark-popover]")!, "Test connection"));
  await settle();
  expect(report).toHaveBeenCalledWith(expect.objectContaining({ title: "Could not test the connection" }));
  report.mockRestore();
});
