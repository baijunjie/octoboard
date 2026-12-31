// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { messageText } from "../../i18n/catalog";
import { daemonError } from "../../test/daemonError";
import { click, inputLabelled, type, withoutIsolates } from "../../test/dom";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import type { ClientRequestBody, ExtensionPackage, PluginServer } from "../../protocol";
import { PluginServerEditorDialog } from "./PluginServerEditorDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PLUGIN: ExtensionPackage = { id: "ext-tools", kind: "plugin", origin: "marketplace", name: "tool-kit", skills: [], auto_update: false, enabled: true, created_at: 1, current_version: "v1", versions: [], servers: ["db"] };

/** A local server: its environment declares a plain `LOG_LEVEL` and a `${API_KEY}` reference, its argument a `${TOKEN}`. */
const LOCAL: PluginServer = {
  name: "db",
  revision: 4,
  definition: { type: "local", command: "serve", args: ["--token", "${TOKEN}"], env: { LOG_LEVEL: { kind: "env", text: "info" }, KEY: { kind: "env", text: "${API_KEY}" } } },
  named_variables: [{ name: "API_KEY", places: ["env"] }, { name: "TOKEN", places: ["args"] }],
};

const remote = (url: string, fields: Partial<PluginServer> = {}, transport: "streamable_http" | "sse" = "streamable_http"): PluginServer => ({
  name: "api",
  revision: 2,
  definition: { type: "remote", url, transport, headers: { Accept: { kind: "env", text: "application/json" } } },
  ...fields,
});

function mount(server: PluginServer, { refuse, respond }: { refuse?: Error; respond?: (body: ClientRequestBody) => unknown } = {}) {
  const sent: ClientRequestBody[] = [];
  const onSaved = vi.fn();
  const onClose = vi.fn();
  const daemon = testDaemon({
    request: async (body) => {
      sent.push(body);
      if (refuse && body.type === "update_plugin_server") throw refuse;
      const answer = respond?.(body);
      return (answer === undefined ? { type: "ack", id: null } : answer) as never;
    },
  });
  const element = (held: PluginServer) => <PluginServerEditorDialog plugin={PLUGIN} server={held} onSaved={onSaved} onClose={onClose} />;
  const container = mountHost(element(server), { daemon });
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
  return { dialog, sent, onSaved, show: (held: PluginServer) => container.render(element(held)) };
}

const button = (root: ParentNode, text: string) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((element) => (element.querySelector(".app-button__content") ?? element).textContent === text);
const submit = async (dialog: HTMLElement) => {
  await act(async () => dialog.querySelector("form")!.requestSubmit());
  for (let turn = 0; turn < 3; turn++) await act(async () => {});
};
/** The section (a group of rows or cards), one card, or one row (a group named by its variable) whose heading or name reads `name`. */
const sectionNamed = (dialog: HTMLElement, name: string) =>
  [...dialog.querySelectorAll<HTMLElement>("section, [role=group]")].find((section) => (section.getAttribute("aria-label") ?? document.getElementById(section.getAttribute("aria-labelledby") ?? "")?.textContent) === name)!;
const cardNamed = (dialog: HTMLElement, name: string) => sectionNamed(dialog, name);
const headings = (dialog: HTMLElement) => [...dialog.querySelectorAll("h3")].map((heading) => heading.textContent);
/** The strip's tabs, each with its accessible name and whether it is selected. */
const tabsOf = (dialog: HTMLElement) => [...dialog.querySelectorAll<HTMLElement>('[role="tab"]')].map((tab) => ({ name: withoutIsolates(tab.getAttribute("aria-label") ?? tab.textContent)!, selected: tab.getAttribute("aria-selected") === "true" }));
const references = (scope: ParentNode) => [...scope.querySelectorAll("[data-inline-reference]")].map((reference) => reference.textContent);
const notes = (scope: ParentNode) => [...scope.querySelectorAll("p")].map((note) => note.textContent);
const hasNote = (scope: ParentNode, start: string) => notes(scope).some((note) => note?.startsWith(start));
/** Picks `to` in the value select of `card`, whatever it holds now. */
async function pick(card: HTMLElement, to: string) {
  await click(card.querySelector("button[aria-haspopup]"));
  await click([...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === to));
}
const optionsOf = async (card: HTMLElement) => {
  await click(card.querySelector("button[aria-haspopup]"));
  const labels = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].map((option) => option.textContent);
  await act(async () => void document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  return labels;
};
const selectTab = (dialog: HTMLElement, name: string) => click([...dialog.querySelectorAll<HTMLElement>('[role="tab"]')].find((tab) => withoutIsolates(tab.textContent)!.startsWith(name)));
/** Opens the "?" named `label` and answers the text of its popover. */
const helpOf = async (dialog: HTMLElement, label: string) => {
  const tip = [...dialog.querySelectorAll<HTMLElement>("button")].find((element) => element.getAttribute("aria-label") === label)!;
  await click(tip);
  const text = withoutIsolates([...document.body.querySelectorAll(`[role="dialog"][aria-label="${label}"]`)].at(-1)!.textContent)!;
  // A second press closes it, so that a later call opens it afresh.
  await click(tip);
  return text;
};
const oauthSwitch = (dialog: HTMLElement) => dialog.querySelector<HTMLInputElement>('input[aria-label="Sign in with OAuth"]');

it("names the server, its plugin and kind under the shared connector title, and shows what the plugin declares read only, in a disclosure where it holds more than a line", () => {
  const { dialog } = mount(LOCAL);
  expect(withoutIsolates(dialog.querySelector("h2, [role=heading]")?.textContent)).toBe("Configure connector");
  const subtitle = [...dialog.querySelectorAll("p")].find((note) => note.textContent?.includes("From the plugin"))!;
  expect(withoutIsolates(subtitle.textContent)).toBe("db · From the plugin tool-kit · Local command");
  expect(references(subtitle)).toEqual(["db", "tool-kit"]);
  expect(dialog.textContent).toContain("The plugin’s definition");
  expect(dialog.textContent).toContain("serve --token ${TOKEN}");
  expect([...dialog.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(expect.arrayContaining(["${TOKEN}", "${API_KEY}"]));
  expect(inputLabelled("Command", dialog)).toBeUndefined();
});

it("shows a remote server's URL and transport read only", () => {
  const { dialog } = mount(remote("https://mcp.example.com/mcp", {}, "sse"));
  expect(dialog.textContent).toContain("Remote server");
  expect(dialog.textContent).toContain("https://mcp.example.com/mcp");
  expect(dialog.textContent).toContain("SSE");
  expect(inputLabelled("URL", dialog)).toBeUndefined();
});

it("puts Plugin variables before the environment variables, with one row for each variable the plugin names, its name fixed and where it is named tagged", async () => {
  const { dialog } = mount(LOCAL);
  expect(tabsOf(dialog).map((tab) => tab.name)).toEqual(["Plugin variables", "Environment variables"]);
  expect(await helpOf(dialog, "About plugin variables")).toContain("The plugin defines the names. The tags show where each variable is used. Choose From environment to read the matching variable from your login shell’s environment.");
  const variables = sectionNamed(dialog, "Plugin variables");
  expect(variables.textContent).toContain("These values replace placeholders such as ${NAME} wherever the plugin uses them.");
  expect(references(variables)).toContain("${NAME}");
  for (const name of ["API_KEY", "TOKEN"]) {
    const row = sectionNamed(variables, name);
    expect(inputLabelled("Variable name", row).value).toBe(name);
    expectReadOnly(inputLabelled("Variable name", row));
    expect(row.textContent).toContain("Value type");
    expect(row.querySelector('button[aria-label^="Remove"]')).toBeNull();
  }
  expect(cardNamed(dialog, "API_KEY").textContent).toContain("Environment variable");
  expect(cardNamed(dialog, "TOKEN").textContent).toContain("Argument");
});

it("tags every place a variable named in several places is named", () => {
  const { dialog } = mount({ ...LOCAL, named_variables: [{ name: "TOKEN", places: ["command", "args", "url"] }] });
  const row = cardNamed(dialog, "TOKEN");
  const label = inputLabelled("Variable name", row).labels![0]!;
  for (const place of ["Command", "Argument", "URL"]) expect(label.parentElement!.textContent).toContain(place);
});

it("has no section of Plugin variables, and so none to add, for a plugin that names none", () => {
  const { dialog } = mount({ ...LOCAL, named_variables: undefined });
  expect(headings(dialog)).not.toContain("Plugin variables");
});

it("offers no Add among the variables: only the plugin names them", () => {
  const { dialog } = mount(LOCAL);
  expect(button(sectionNamed(dialog, "Plugin variables"), "Add variable")).toBeUndefined();
  // The environment variables, which the user can add to, have it.
  expect(button(sectionNamed(dialog, "Environment variables"), "Add environment variable")).toBeDefined();
});

it("starts every variable left to the environment, and offers From environment, Plain text and Secret", async () => {
  const { dialog } = mount(LOCAL);
  const card = cardNamed(dialog, "TOKEN");
  expect(card.querySelector("button[aria-haspopup]")!.textContent).toContain("From environment");
  expect(card.textContent).not.toContain("Read from your login shell’s environment");
  expect(await optionsOf(card)).toEqual(["From environment", "Plain text", "Secret"]);
});

it("says a variable left to the environment that the environment does not set has no value, and stops saying so once it is given one", async () => {
  const { dialog } = mount({ ...LOCAL, missing_variables: ["TOKEN"] });
  const unset = "Not set in your login shell’s environment, so sessions do not get this MCP server yet.";
  expect(cardNamed(dialog, "TOKEN").textContent).toContain(unset);
  expect(cardNamed(dialog, "API_KEY").textContent).not.toContain(unset);
  await pick(cardNamed(dialog, "TOKEN"), "Plain text");
  expect(cardNamed(dialog, "TOKEN").textContent).not.toContain(unset);
  await pick(cardNamed(dialog, "TOKEN"), "From environment");
  expect(cardNamed(dialog, "TOKEN").textContent).toContain(unset);
});

it("gives a value to a variable as plain text, and takes it back by choosing From the environment", async () => {
  const { dialog, sent, onSaved } = mount(LOCAL);
  await pick(cardNamed(dialog, "TOKEN"), "Plain text");
  type(inputLabelled("Value", cardNamed(dialog, "TOKEN")), "abc123");
  await submit(dialog);
  expect(sent.at(-1)).toEqual({ type: "update_plugin_server", extension: "ext-tools", server: "db", variables: { TOKEN: { kind: "plain", text: "abc123" } }, env: {}, base_revision: 4 });
  expect(onSaved).toHaveBeenCalledOnce();

  await pick(cardNamed(dialog, "TOKEN"), "From environment");
  await submit(dialog);
  expect((sent.at(-1) as { variables: object }).variables).toEqual({});
});

it("warns that a secret a variable's value is passed on a command line or in an address, only where the plugin names it in the command, an argument or the URL", async () => {
  const warning = "Appears on the command line.";
  const { dialog } = mount(LOCAL);
  await pick(cardNamed(dialog, "TOKEN"), "Secret");
  expect(cardNamed(dialog, "TOKEN").textContent).toContain(warning);
  await pick(cardNamed(dialog, "API_KEY"), "Secret");
  expect(cardNamed(dialog, "API_KEY").textContent).not.toContain(warning);
  await pick(cardNamed(dialog, "TOKEN"), "Plain text");
  expect(cardNamed(dialog, "TOKEN").textContent).not.toContain(warning);
});

it("warns of the command line for a secret named in the URL", async () => {
  const { dialog } = mount(remote("https://${HOST}/mcp?k=${KEY}", { named_variables: [{ name: "HOST", places: ["url"] }, { name: "KEY", places: ["url", "headers"] }] }));
  await pick(cardNamed(dialog, "KEY"), "Secret");
  expect(cardNamed(dialog, "KEY").textContent).toContain(messageText("en", "settings.extensions.pluginServer.variable.secretOnCommandLine"));
});

it("keeps a stored secret given to a variable unseen, as Set, and replaces or clears it as the connector editor does", async () => {
  const server: PluginServer = { ...LOCAL, variables: { TOKEN: { kind: "secret", set: true } } };
  const { dialog, sent } = mount(server);
  const card = () => cardNamed(dialog, "TOKEN");
  expect(card().textContent).toContain("Set");
  expect(dialog.querySelector('input[type="password"]')).toBeNull();
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ variables: { TOKEN: { kind: "secret", set: true } } });

  await click(button(card(), "Replace"));
  const replacement = inputLabelled("New secret value", card());
  expect(replacement.type).toBe("password");
  type(replacement, "new-token");
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ variables: { TOKEN: { kind: "secret", value: "new-token" } } });

  await click(card().querySelector('button[aria-label="Cancel replacing"]'));
  await click(button(card(), "Clear"));
  expect(inputLabelled("Secret value", card()).type).toBe("password");
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ variables: { TOKEN: { kind: "secret", set: false } } });
});

it("preserves unused values when saving without opening their disclosure", async () => {
  const variables = { OLD_NAME: { kind: "plain" as const, text: "x" }, OLD_TOKEN: { kind: "secret" as const, set: true } };
  const { dialog, sent } = mount({ ...LOCAL, variables });
  expect(button(sectionNamed(dialog, "Plugin variables"), "No longer used")?.getAttribute("aria-expanded")).toBe("false");
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ type: "update_plugin_server", variables });
});

it("offers only Plain text and Secret for an unused variable, keeping it in the save when its type changes", async () => {
  const { dialog, sent } = mount({ ...LOCAL, variables: { OLD_NAME: { kind: "plain", text: "kept" } } });
  await click(button(sectionNamed(dialog, "Plugin variables"), "No longer used"));
  const row = sectionNamed(dialog, "OLD_NAME");
  expect(await optionsOf(row)).toEqual(["Plain text", "Secret"]);
  await pick(row, "Secret");
  expect(inputLabelled("Secret value", row).value).toBe("kept");
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ type: "update_plugin_server", variables: { OLD_NAME: { kind: "secret", value: "kept" } } });
});

it("groups unused variables after the active ones, explains removal and omits removed values from the save", async () => {
  const server: PluginServer = { ...LOCAL, variables: { OLD_NAME: { kind: "plain", text: "x" }, TOKEN: { kind: "plain", text: "t" } } };
  const { dialog, sent } = mount(server);
  const group = sectionNamed(dialog, "Plugin variables");
  const trigger = button(group, "No longer used")!;
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(cardNamed(dialog, "TOKEN").compareDocumentPosition(trigger) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  const stale = cardNamed(dialog, "OLD_NAME");
  expect(trigger.compareDocumentPosition(stale) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(group.textContent).toContain(messageText("en", "settings.extensions.pluginServer.unusedNote"));
  expectReadOnly(inputLabelled("Variable name", stale));
  expect(inputLabelled("Value", stale).value).toBe("x");
  // Only that card has Remove: the others are the plugin's.
  expect(sectionNamed(dialog, "Plugin variables").querySelectorAll('button[aria-label^="Remove the value of"]')).toHaveLength(1);
  await click(stale.querySelector('button[aria-label^="Remove the value of"]'));
  expect(sectionNamed(dialog, "OLD_NAME")).toBeUndefined();
  expect(group.textContent).not.toContain("No longer used");
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ variables: { TOKEN: { kind: "plain", text: "t" } } });
  expect((sent.at(-1) as { variables: object }).variables).not.toHaveProperty("OLD_NAME");
});

it("hands focus to Save when removing the last unused variable takes its tab away", async () => {
  const { dialog, sent } = mount(remote("https://mcp.example.com/mcp", { variables: { OLD_NAME: { kind: "plain", text: "x" } } }));
  const variables = sectionNamed(dialog, "Plugin variables");
  expect(variables.textContent).not.toContain("These values replace placeholders");
  const trigger = button(variables, "No longer used")!;
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(button(dialog, "Save"));
  await click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  const remove = variables.querySelector<HTMLButtonElement>('button[aria-label^="Remove the value of"]')!;
  act(() => remove.focus());
  expect(document.activeElement).toBe(remove);
  await click(remove);
  expect(tabsOf(dialog)).toEqual([{ name: "Headers", selected: true }, { name: "Sign-in", selected: false }]);
  expect(document.activeElement).toBe(button(dialog, "Save"));
  await submit(dialog);
  expect(sent.at(-1)).toEqual({ type: "update_plugin_server", extension: "ext-tools", server: "api", variables: {}, headers: {}, oauth: null, base_revision: 2 });
});

function expectReadOnly(field: HTMLInputElement, reason = "The plugin defines this name. You cannot change it.") {
  expect(field.readOnly).toBe(true);
  expect(field.disabled).toBe(false);
  const descriptions = field.getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)?.textContent);
  expect(descriptions).toContain(reason);
}

function expectInherited(row: HTMLElement, label: string, name: string, value: string) {
  const field = inputLabelled(label, row);
  expect(field.value).toBe(name);
  expectReadOnly(field);
  expect(row.textContent).toContain("Value type");
  expect(row.querySelector("button[aria-haspopup]")!.textContent).toContain("Plugin’s value");
  const inherited = inputLabelled("Value", row);
  expect(inherited.value).toBe(value);
  expectReadOnly(inherited, "The plugin supplies this value. Choose a different value type to set your own.");
  expect(row.querySelector('button[aria-label^="Remove"]')).toBeNull();
}

it("shows the plugin’s environment names and inherited values in read-only fields and explains overrides in the help", async () => {
  const { dialog } = mount(LOCAL);
  await selectTab(dialog, "Environment variables");
  expect(await helpOf(dialog, "About environment variables")).toContain(messageText("en", "settings.extensions.pluginServer.entriesNote"));
  const level = cardNamed(dialog, "LOG_LEVEL");
  expectInherited(level, "Environment variable name", "LOG_LEVEL", "info");
  expectInherited(sectionNamed(dialog, "KEY"), "Environment variable name", "KEY", "${API_KEY}");
  expect(sectionNamed(dialog, "Environment variables").querySelector("mark")).toBeNull();
  expect(await optionsOf(level)).toEqual(["Plugin’s value", "Plain text", "Variable reference", "Secret"]);
});

it("replaces the plugin's own value with one given here, and takes it back by choosing the plugin's value", async () => {
  const { dialog, sent } = mount(LOCAL);
  await selectTab(dialog, "Environment variables");
  const level = sectionNamed(dialog, "LOG_LEVEL");
  await pick(level, "Plain text");
  expectReadOnly(inputLabelled("Environment variable name", level));
  expect(inputLabelled("Value", level).disabled).toBe(false);
  expect(inputLabelled("Value", level).readOnly).toBe(false);
  type(inputLabelled("Value", level), "debug");
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ variables: {}, env: { LOG_LEVEL: { kind: "plain", text: "debug" } } });
  await pick(level, "Plugin’s value");
  expectInherited(level, "Environment variable name", "LOG_LEVEL", "info");
  await submit(dialog);
  expect((sent.at(-1) as { env: object }).env).toEqual({});
});

const nameField = (row: HTMLElement) => inputLabelled("Environment variable name", row);

it("adds an environment variable of the user's own as a row under Added by you, with an editable name and a Remove button, and sends it", async () => {
  const { dialog, sent } = mount(LOCAL);
  expect(dialog.textContent).not.toContain("Added by you");
  await click(button(sectionNamed(dialog, "Environment variables"), "Add environment variable"));
  expect(dialog.textContent).toContain("Added by you");
  const row = sectionNamed(dialog, "New entry");
  type(nameField(row), "EXTRA");
  type(inputLabelled("Value", sectionNamed(dialog, "EXTRA")), "1");
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ env: { EXTRA: { kind: "plain", text: "1" } } });
  expect(dialog.textContent).not.toContain("Variable 1");
  await click([...row.querySelectorAll("button")].find((element) => withoutIsolates(element.getAttribute("aria-label")) === "Remove EXTRA"));
  expect(sectionNamed(dialog, "EXTRA")).toBeUndefined();
});

it("keeps an environment variable given earlier that the plugin no longer declares as a row of the user's own", () => {
  const { dialog } = mount({ ...LOCAL, env: { GONE: { kind: "plain", text: "v" } } });
  const row = sectionNamed(dialog, "GONE");
  expect(nameField(row).value).toBe("GONE");
  expect(inputLabelled("Value", row).value).toBe("v");
});

it("says under the name of an entry of its own what is blank, ill-formed or repeated at Save, and sends nothing", async () => {
  const { dialog, sent } = mount(LOCAL);
  await click(button(sectionNamed(dialog, "Environment variables"), "Add environment variable"));
  await click(button(sectionNamed(dialog, "Environment variables"), "Add environment variable"));
  const [first, second] = [...dialog.querySelectorAll<HTMLElement>('[role="group"][aria-label="New entry"]')];
  type(nameField(second!), "1BAD");
  await submit(dialog);
  expect(first!.textContent).toContain("Enter a name.");
  expect(second!.textContent).toContain(messageText("en", "settings.extensions.connector.entry.variableInvalid"));
  expect(sent.filter((body) => body.type === "update_plugin_server")).toEqual([]);
});

it("gives a remote server's declared headers, its note in the help, and Add header", async () => {
  const { dialog, sent } = mount(remote("https://mcp.example.com/mcp"));
  const section = sectionNamed(dialog, "Headers");
  expect(await helpOf(dialog, "About headers")).toContain("A header’s value is sent exactly as typed");
  expect(await helpOf(dialog, "About headers")).toContain("Bearer <token>");
  const accept = sectionNamed(dialog, "Accept");
  expectInherited(accept, "Header name", "Accept", "application/json");
  const inherited = inputLabelled("Value", accept);
  act(() => inherited.focus());
  expect(document.activeElement).toBe(inherited);
  inherited.select();
  expect([inherited.selectionStart, inherited.selectionEnd]).toEqual([0, inherited.value.length]);
  await click(button(section, "Add header"));
  const row = sectionNamed(dialog, "New entry");
  expect(row.textContent).toContain("Value type");
  expect(inputLabelled("Value", row)).toBeDefined();
  type(inputLabelled("Header name", row), "X-Team");
  const named = sectionNamed(dialog, "X-Team");
  expect(inputLabelled("Header name", named).value).toBe("X-Team");
  expect(named.textContent).toContain("Value type");
  type(inputLabelled("Value", named), "blue");
  await submit(dialog);
  expect(sent.at(-1)).toEqual({ type: "update_plugin_server", extension: "ext-tools", server: "api", variables: {}, headers: { "X-Team": { kind: "plain", text: "blue" } }, oauth: null, base_revision: 2 });
});

it("sends a header override only while the plugin’s own value is replaced", async () => {
  const { dialog, sent } = mount(remote("https://mcp.example.com/mcp"));
  const row = sectionNamed(dialog, "Accept");
  await pick(row, "Plain text");
  expectReadOnly(inputLabelled("Header name", row));
  expect(inputLabelled("Value", row).disabled).toBe(false);
  expect(inputLabelled("Value", row).readOnly).toBe(false);
  type(inputLabelled("Value", row), "text/plain");
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ type: "update_plugin_server", headers: { Accept: { kind: "plain", text: "text/plain" } } });
  await pick(row, "Plugin’s value");
  expectInherited(row, "Header name", "Accept", "application/json");
  await submit(dialog);
  expect((sent.at(-1) as { headers: object }).headers).toEqual({});
});

it("has no sign-in switch for a local server", () => {
  expect(oauthSwitch(mount(LOCAL).dialog)).toBeNull();
});

it("starts the sign-in off for a remote server, and sends it with the client ID once turned on", async () => {
  const { dialog, sent } = mount(remote("https://mcp.example.com/mcp"));
  const switchOf = oauthSwitch(dialog)!;
  expect(switchOf.checked).toBe(false);
  expect(await helpOf(dialog, "About OAuth sign-in")).toContain(messageText("en", "settings.extensions.connector.oauth.description.off"));
  await click(switchOf);
  expect(await helpOf(dialog, "About OAuth sign-in")).toContain(messageText("en", "settings.extensions.pluginServer.oauth.description.on"));
  type(inputLabelled("Client ID", dialog), "octoboard-app");
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ oauth: { client_id: "octoboard-app" } });
});

it("shows a signed-in server's sign-in on, with its client ID", () => {
  const { dialog } = mount(remote("https://mcp.example.com/mcp", { oauth: { client_id: "app" } }));
  expect(oauthSwitch(dialog)!.checked).toBe(true);
  expect(inputLabelled("Client ID", dialog).value).toBe("app");
});

it("makes the sign-in unavailable over SSE, saying why, and sends it off", async () => {
  const { dialog, sent } = mount(remote("https://mcp.example.com/sse", {}, "sse"));
  expect(oauthSwitch(dialog)!.getAttribute("aria-disabled")).toBe("true");
  expect(dialog.textContent).toContain(messageText("en", "settings.extensions.connector.oauth.sseUnavailable"));
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ oauth: null });
});

it("makes the sign-in unavailable at an http address that is not a loopback one, saying why, and available at a loopback one", () => {
  const insecure = mount(remote("http://mcp.example.com/mcp"));
  expect(oauthSwitch(insecure.dialog)!.getAttribute("aria-disabled")).toBe("true");
  expect(insecure.dialog.textContent).toContain(messageText("en", "settings.extensions.pluginServer.oauth.insecureUnavailable"));
});

it("leaves the sign-in available at an http address on this computer", () => {
  const { dialog } = mount(remote("http://localhost:8080/mcp"));
  expect(oauthSwitch(dialog)!.getAttribute("aria-disabled")).not.toBe("true");
  expect(dialog.textContent).not.toContain(messageText("en", "settings.extensions.pluginServer.oauth.insecureUnavailable"));
});

it("says where the URL names a variable that the sign-in is for the address as it stands, and that it cannot be made until the variable has a value", async () => {
  const server = remote("https://${HOST}/mcp", { named_variables: [{ name: "HOST", places: ["url"] }], missing_variables: ["HOST"] });
  const { dialog } = mount(server);
  expect(await helpOf(dialog, "About OAuth sign-in")).toContain(messageText("en", "settings.extensions.pluginServer.oauth.addressNote"));
  const waiting = notes(dialog).find((note) => note?.startsWith("Cannot sign in until a value is given for"))!;
  expect(waiting).toBe("Cannot sign in until a value is given for HOST, which the server’s address names.");
  await pick(cardNamed(dialog, "HOST"), "Plain text");
  type(inputLabelled("Value", cardNamed(dialog, "HOST")), "mcp.example.com");
  expect(hasNote(dialog, "Cannot sign in until")).toBe(false);
  expect(await helpOf(dialog, "About OAuth sign-in")).toContain(messageText("en", "settings.extensions.pluginServer.oauth.addressNote"));
});

it("says nothing of the address where the URL names no variable, nor where every variable it names has a value", async () => {
  const { dialog } = mount(remote("https://mcp.example.com/mcp"));
  expect(await helpOf(dialog, "About OAuth sign-in")).not.toContain(messageText("en", "settings.extensions.pluginServer.oauth.addressNote"));
});

it("does not say the sign-in waits for a variable the environment sets", async () => {
  const { dialog } = mount(remote("https://${HOST}/mcp", { named_variables: [{ name: "HOST", places: ["url"] }] }));
  expect(await helpOf(dialog, "About OAuth sign-in")).toContain(messageText("en", "settings.extensions.pluginServer.oauth.addressNote"));
  expect(hasNote(dialog, "Cannot sign in until")).toBe(false);
});

const CHANGED = "The MCP server’s values were changed elsewhere while you were editing. Your edits are kept here; reload to replace them with the current values.";

it("sends the revision the server was at when the edits began as the base of the save", async () => {
  const { dialog, sent } = mount(LOCAL);
  await pick(cardNamed(dialog, "TOKEN"), "Plain text");
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ type: "update_plugin_server", base_revision: 4 });
});

it("does not take the revision's move while its own save is out, which comes before the reply, for a change made elsewhere", async () => {
  let answer!: (reply: unknown) => void;
  const { dialog, onSaved, show } = mount(LOCAL, { respond: (body) => (body.type === "update_plugin_server" ? new Promise((resolve) => void (answer = resolve)) : undefined) });
  await pick(cardNamed(dialog, "TOKEN"), "Plain text");
  await act(async () => dialog.querySelector("form")!.requestSubmit());
  show({ ...LOCAL, revision: 5, variables: { TOKEN: { kind: "plain", text: "" } } });
  await act(async () => {});
  expect(dialog.textContent).not.toContain(CHANGED);
  await act(async () => answer({ type: "ack", id: null }));
  expect(onSaved).toHaveBeenCalledOnce();
});

it("follows the server as the library holds it until the first edit", async () => {
  const { dialog, show } = mount(remote("https://a.example.com/mcp"));
  show(remote("https://b.example.com/mcp", { revision: 3 }));
  await act(async () => {});
  expect(dialog.textContent).toContain("https://b.example.com/mcp");
  expect(dialog.textContent).not.toContain(CHANGED);
});

it("keeps the edits and holds Save when the values changed elsewhere meanwhile, and Reload takes the current ones", async () => {
  const { dialog, sent, show } = mount(LOCAL);
  await pick(cardNamed(dialog, "TOKEN"), "Plain text");
  type(inputLabelled("Value", cardNamed(dialog, "TOKEN")), "mine");
  show({ ...LOCAL, revision: 5, variables: { TOKEN: { kind: "plain", text: "theirs" } } });
  await act(async () => {});
  expect(dialog.textContent).toContain(CHANGED);
  expect(inputLabelled("Value", cardNamed(dialog, "TOKEN")).value).toBe("mine");
  await submit(dialog);
  expect(sent.filter((body) => body.type === "update_plugin_server")).toEqual([]);

  await click(button(dialog, "Reload"));
  expect(dialog.textContent).not.toContain(CHANGED);
  expect(inputLabelled("Value", cardNamed(dialog, "TOKEN")).value).toBe("theirs");
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ base_revision: 5, variables: { TOKEN: { kind: "plain", text: "theirs" } } });
});

it("keeps the edits and offers Reload when the daemon refuses the save as changed elsewhere", async () => {
  const { dialog, onSaved } = mount(LOCAL, { refuse: daemonError("plugin_server_changed", {}) });
  await pick(cardNamed(dialog, "TOKEN"), "Plain text");
  type(inputLabelled("Value", cardNamed(dialog, "TOKEN")), "mine");
  await submit(dialog);
  expect(onSaved).not.toHaveBeenCalled();
  expect(dialog.textContent).toContain(CHANGED);
  expect(inputLabelled("Value", cardNamed(dialog, "TOKEN")).value).toBe("mine");
  expect(button(dialog, "Reload")).toBeDefined();
});

it("keeps the edits when a plugin update changes what the dialog shows of the plugin", async () => {
  const { dialog, show } = mount(LOCAL);
  await pick(cardNamed(dialog, "TOKEN"), "Plain text");
  type(inputLabelled("Value", cardNamed(dialog, "TOKEN")), "mine");
  show({ ...LOCAL, definition: { type: "local", command: "serve-v2", args: ["--token", "${TOKEN}", "--zone", "${ZONE}"], env: { LOG_LEVEL: { kind: "env", text: "info" } } }, named_variables: [{ name: "TOKEN", places: ["args"] }, { name: "ZONE", places: ["args"] }, { name: "API_KEY", places: [] }] });
  await act(async () => {});
  expect(dialog.textContent).toContain("serve-v2 --token ${TOKEN} --zone ${ZONE}");
  expect(inputLabelled("Value", cardNamed(dialog, "TOKEN")).value).toBe("mine");
  expect(cardNamed(dialog, "ZONE")).toBeDefined();
});

it("lists in the dialog the agents that use their own server of the name instead", () => {
  const { dialog } = mount({ ...LOCAL, overridden_by: [{ agent: "claude", source: "account_config" }, { agent: "codex", source: "project_config" }] });
  expect(dialog.textContent).toContain("These agents’ own configurations define an MCP server of this name, which they use instead of this one:");
  expect(dialog.textContent).toContain("its account’s configuration");
  expect(dialog.textContent).toContain("a project’s configuration");
});

it("opens with focus on Save, in the footer", async () => {
  const { dialog } = mount(LOCAL);
  await act(async () => {});
  expect(document.activeElement).toBe(button(dialog, "Save"));
});

it("shows no connection state or Test connection", () => {
  const { dialog } = mount({ ...LOCAL, connection: { result: "connected", tools: 3, at: Date.UTC(2026, 5, 1, 12) } });
  expect(button(dialog, "Save")).toBeDefined();
  expect(button(dialog, "Test connection")).toBeUndefined();
  expect(dialog.textContent).not.toMatch(/Connected|Testing the connection/);
});

describe("the tabs", () => {
  it("uses Left Arrow from Sign-in to select Headers and reveal its panel", async () => {
    const { dialog } = mount(remote("https://mcp.example.com/mcp"));
    await selectTab(dialog, "Sign-in");
    const [headers, signIn] = dialog.querySelectorAll<HTMLElement>('[role="tab"]');
    await act(async () => {
      signIn!.focus();
      signIn!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(headers);
    expect(tabsOf(dialog)).toEqual([{ name: "Headers", selected: true }, { name: "Sign-in", selected: false }]);
    expect(sectionNamed(dialog, "Headers").closest('[role="tabpanel"]')).toBe(dialog.querySelector('[role="tabpanel"]:not([inert])'));
  });

  it("has one help tip at the end of the strip, which follows the selected tab, and no heading in a panel that repeats the tab's name", async () => {
    const { dialog } = mount(LOCAL);
    const tips = () => [...dialog.querySelectorAll<HTMLElement>("button")].map((element) => element.getAttribute("aria-label")).filter((label) => label?.startsWith("About"));
    expect(tips()).toEqual(["About plugin variables"]);
    await selectTab(dialog, "Environment variables");
    expect(tips()).toEqual(["About environment variables"]);
    expect(dialog.querySelectorAll("h3")).toHaveLength(0);
  });

  it("gives a remote server Headers and Sign-in, and a local one Environment variables, with Plugin variables only where the plugin names some", () => {
    expect(tabsOf(mount(remote("https://mcp.example.com/mcp")).dialog).map((tab) => tab.name)).toEqual(["Headers", "Sign-in"]);
  });

  it("opens on the first tab, with no mark where nothing needs attention", () => {
    expect(tabsOf(mount(LOCAL).dialog)).toEqual([{ name: "Plugin variables", selected: true }, { name: "Environment variables", selected: false }]);
  });

  it("opens on the first tab that needs attention, with a warning mark named in its label", () => {
    expect(tabsOf(mount({ ...LOCAL, missing_variables: ["TOKEN"] }).dialog)[0]).toEqual({ name: "Plugin variables, needs attention", selected: true });
  });

  it("has no Plugin variables tab where the plugin names none", () => {
    const none: PluginServer = { ...LOCAL, definition: { type: "local", command: "serve", args: [], env: {} }, named_variables: [] };
    const { dialog } = mount(none);
    // One part only: no strip of a single tab, the part under a heading with its "?".
    expect(tabsOf(dialog)).toEqual([]);
    // A definition of a command alone is shown as it is, with no disclosure.
    expect(dialog.textContent).not.toContain("The plugin’s definition");
    expect(dialog.textContent).toContain("serve");
    expect([...dialog.querySelectorAll("h3")].map((heading) => heading.textContent)).toEqual(["Environment variables"]);
    expect([...dialog.querySelectorAll("button")].some((element) => element.getAttribute("aria-label") === "About environment variables")).toBe(true);
  });

  it("selects the first tab with an error at Save and focuses its field", async () => {
    const { dialog, sent } = mount(LOCAL);
    await click(button(sectionNamed(dialog, "Environment variables"), "Add environment variable"));
    await click(dialog.querySelectorAll<HTMLElement>('[role="tab"]')[0]);
    expect(tabsOf(dialog)[0]!.selected).toBe(true);
    await submit(dialog);
    expect(tabsOf(dialog)[1]).toEqual({ name: "Environment variables, needs attention", selected: true });
    expect(document.activeElement).toBe(nameField(sectionNamed(dialog, "New entry")));
    expect(sent.filter((body) => body.type === "update_plugin_server")).toEqual([]);
  });
});

describe("the dialog opening, and a definition this build cannot read", () => {
  it("skips read-only fields and focuses the first editable field of the open tab", () => {
    const { dialog } = mount({ ...LOCAL, named_variables: [], env: { GONE: { kind: "plain", text: "v" } } });
    expect(document.activeElement).toBe(nameField(sectionNamed(dialog, "GONE")));
  });

  it("focuses the Save button where the open tab has only read-only text fields", () => {
    const { dialog } = mount(LOCAL);
    expect(document.activeElement).toBe(dialog.querySelector('button[type="submit"]'));
  });

  it("says under the dialog's body, in a warning, that an agent uses its own server of the name instead", () => {
    const { dialog } = mount({ ...LOCAL, overridden_by: [{ agent: "claude", source: "account_config" }] });
    expect(dialog.textContent).toContain("This agent’s own configuration defines an MCP server of this name, which it uses instead of this one:");
    expect(dialog.querySelector("[role=alert], [data-alert]") ?? dialog.querySelector("[class*=warning]")).not.toBeNull();
  });

  it("shows no kind and no panels, and saves nothing, for a definition it cannot read", () => {
    const { dialog } = mount({ ...LOCAL, definition: { type: "later" } as never, named_variables: [] });
    expect(tabsOf(dialog)).toEqual([]);
    expect(dialog.querySelectorAll("h3")).toHaveLength(0);
    expect(withoutIsolates(notes(dialog).find((note) => note?.includes("Plugin:")))).toBe("db · Plugin: tool-kit");
    expect(button(dialog, "Save")?.getAttribute("aria-disabled") === "true" || button(dialog, "Save")?.disabled).toBe(true);
  });
});
