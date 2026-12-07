// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { daemonError } from "../../test/daemonError";
import { click, inputLabelled, type, withoutIsolates } from "../../test/dom";
import { fakeTimers, runPendingTimers } from "../../test/clock";
import { enter, openTooltip } from "../../components/hint/tooltipTestSupport";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import type { ClientRequestBody, ExtensionPackage, PluginServer } from "../../protocol";
import { PluginServerEditorDialog } from "./PluginServerEditorDialog";

/** Rests the mouse on the footer's connection badge, named `name`, and returns the text of the tooltip it opens. */
const badgeTooltip = (root: ParentNode, name: string): string => {
  enter(root.querySelector<HTMLElement>(`[role="img"][aria-label="${name}"]`)!);
  runPendingTimers();
  return openTooltip()!.textContent!;
};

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
/** The value field of the row of the variable or entry `name`, which labels it by that name. */
const valueInput = (row: HTMLElement, name: string) =>
  Array.from(row.querySelectorAll<HTMLInputElement>("input")).find((element) => withoutIsolates(element.labels?.[0]?.textContent) === `Value of ${name}`)!;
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

it("names the server in the title and its plugin and kind under it, and shows what the plugin declares read only, in a disclosure where it holds more than a line", () => {
  const { dialog } = mount(LOCAL);
  expect(withoutIsolates(dialog.querySelector("h2, [role=heading]")?.textContent)).toContain("Configure db");
  const subtitle = notes(dialog).find((note) => note?.startsWith("From the plugin"))!;
  expect(withoutIsolates(subtitle)).toBe("From the plugin tool-kit · Local command");
  expect(references([...dialog.querySelectorAll("p")].find((note) => note.textContent?.startsWith("From the plugin"))!)).toEqual(["tool-kit"]);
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

it("puts Variables before the environment variables, with one row for each variable the plugin names, its name fixed and where it is named tagged", async () => {
  const { dialog } = mount(LOCAL);
  expect(tabsOf(dialog).map((tab) => tab.name)).toEqual(["Variables", "Environment variables"]);
  expect(await helpOf(dialog, "About variables")).toContain("The variable references in the plugin’s definition. Left as From environment, a value is read from your login shell’s environment.");
  const variables = sectionNamed(dialog, "Variables");
  expect(variables.querySelectorAll("input[type=text], input:not([type])")).toHaveLength(0);
  expect(cardNamed(dialog, "API_KEY").textContent).toContain("Environment variable");
  expect(cardNamed(dialog, "TOKEN").textContent).toContain("Argument");
});

it("tags every place a variable named in several places is named", () => {
  const { dialog } = mount({ ...LOCAL, named_variables: [{ name: "TOKEN", places: ["command", "args", "url"] }] });
  expect(cardNamed(dialog, "TOKEN").textContent).toContain("Command, Argument, URL");
});

it("has no section of Variables, and so none to add, for a plugin that names none", () => {
  const { dialog } = mount({ ...LOCAL, named_variables: undefined });
  expect(headings(dialog)).not.toContain("Variables");
});

it("offers no Add among the variables: only the plugin names them", () => {
  const { dialog } = mount(LOCAL);
  expect(button(sectionNamed(dialog, "Variables"), "Add variable")).toBeUndefined();
  // The environment variables, which the user can add to, have it.
  expect(button(sectionNamed(dialog, "Environment variables"), "Add environment variable")).toBeDefined();
});

it("starts every variable left to the environment, and offers From environment, Plain text and Secret", async () => {
  const { dialog } = mount(LOCAL);
  const card = cardNamed(dialog, "TOKEN");
  expect(card.querySelector("button[aria-haspopup]")!.textContent).toContain("From environment");
  expect(card.textContent).toContain("Read from your login shell’s environment");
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
  type(valueInput(cardNamed(dialog, "TOKEN"), "TOKEN"), "abc123");
  await submit(dialog);
  expect(sent.at(-1)).toEqual({ type: "update_plugin_server", extension: "ext-tools", server: "db", variables: { TOKEN: { kind: "plain", text: "abc123" } }, env: {}, base_revision: 4 });
  expect(onSaved).toHaveBeenCalledOnce();

  await pick(cardNamed(dialog, "TOKEN"), "From environment");
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ variables: {} });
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
  expect(cardNamed(dialog, "KEY").textContent).toContain("Appears on the command line.");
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
  type(card().querySelector<HTMLInputElement>('input[type="password"]')!, "new-token");
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ variables: { TOKEN: { kind: "secret", value: "new-token" } } });

  await click(card().querySelector('button[aria-label="Cancel replacing"]'));
  await click(button(card(), "Clear"));
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ variables: { TOKEN: { kind: "secret", set: false } } });
});

it("keeps a value given earlier to a variable the plugin no longer names as a card saying so, which Remove takes away", async () => {
  const server: PluginServer = { ...LOCAL, variables: { OLD_NAME: { kind: "plain", text: "x" }, TOKEN: { kind: "plain", text: "t" } } };
  const { dialog, sent } = mount(server);
  const stale = cardNamed(dialog, "OLD_NAME");
  expect(stale.textContent).toContain("The plugin no longer names it.");
  // Only that card has Remove: the others are the plugin's.
  expect(sectionNamed(dialog, "Variables").querySelectorAll('button[aria-label^="Remove the value of"]')).toHaveLength(1);
  await click(stale.querySelector('button[aria-label^="Remove the value of"]'));
  expect(sectionNamed(dialog, "OLD_NAME")).toBeUndefined();
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ variables: { TOKEN: { kind: "plain", text: "t" } } });
  expect((sent.at(-1) as { variables: object }).variables).not.toHaveProperty("OLD_NAME");
});

it("lists the plugin's environment variables with its own value read only, and says in its help that a value given here replaces it", async () => {
  const { dialog } = mount(LOCAL);
  await selectTab(dialog, "Environment variables");
  expect(await helpOf(dialog, "About environment variables")).toContain("A value given here replaces the plugin’s own.");
  const level = cardNamed(dialog, "LOG_LEVEL");
  expect(level.querySelector("button[aria-haspopup]")!.textContent).toContain("Plugin’s value");
  expect(level.textContent).toContain("Plugin’s value: info");
  expect(valueInput(level, "LOG_LEVEL")).toBeUndefined();
  expect(inputLabelled("Name", level)).toBeUndefined();
  expect(await optionsOf(level)).toEqual(["Plugin’s value", "Plain text", "Variable reference", "Secret"]);
});

it("replaces the plugin's own value with one given here, and takes it back by choosing the plugin's value", async () => {
  const { dialog, sent } = mount(LOCAL);
  await pick(cardNamed(dialog, "LOG_LEVEL"), "Plain text");
  type(valueInput(cardNamed(dialog, "LOG_LEVEL"), "LOG_LEVEL"), "debug");
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ variables: {}, env: { LOG_LEVEL: { kind: "plain", text: "debug" } } });
  await pick(cardNamed(dialog, "LOG_LEVEL"), "Plugin’s value");
  expect(cardNamed(dialog, "LOG_LEVEL").textContent).toContain("Plugin’s value: info");
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ env: {} });
});

const nameField = (row: HTMLElement) => inputLabelled("Name", row)!;
const valueOf = (row: HTMLElement, name: string) => valueInput(row, name);

it("adds an environment variable of the user's own as a row under Added by you, with an editable name and a Remove button, and sends it", async () => {
  const { dialog, sent } = mount(LOCAL);
  expect(dialog.textContent).not.toContain("Added by you");
  await click(button(sectionNamed(dialog, "Environment variables"), "Add environment variable"));
  expect(dialog.textContent).toContain("Added by you");
  const row = sectionNamed(dialog, "New entry");
  type(nameField(row), "EXTRA");
  type(valueOf(row, "EXTRA"), "1");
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
  expect(valueOf(row, "GONE").value).toBe("v");
});

it("says under the name of an entry of its own what is blank, ill-formed or repeated at Save, and sends nothing", async () => {
  const { dialog, sent } = mount(LOCAL);
  await click(button(sectionNamed(dialog, "Environment variables"), "Add environment variable"));
  await click(button(sectionNamed(dialog, "Environment variables"), "Add environment variable"));
  const [first, second] = [...dialog.querySelectorAll<HTMLElement>('[role="group"][aria-label="New entry"]')];
  type(nameField(second!), "1BAD");
  await submit(dialog);
  expect(first!.textContent).toContain("Enter a name.");
  expect(second!.textContent).toContain("Use letters, digits and underscores, not starting with a digit.");
  expect(sent.filter((body) => body.type === "update_plugin_server")).toEqual([]);
});

it("gives a remote server's declared headers, its note in the help, and Add header", async () => {
  const { dialog, sent } = mount(remote("https://mcp.example.com/mcp"));
  const section = sectionNamed(dialog, "Headers");
  expect(await helpOf(dialog, "About headers")).toContain("A header’s value is sent exactly as typed");
  expect(await helpOf(dialog, "About headers")).toContain("Bearer <token>");
  expect(cardNamed(dialog, "Accept").textContent).toContain("Plugin’s value: application/json");
  await click(button(section, "Add header"));
  const row = sectionNamed(dialog, "New entry");
  type(nameField(row), "X-Team");
  type(valueOf(row, "X-Team"), "blue");
  await submit(dialog);
  expect(sent.at(-1)).toEqual({ type: "update_plugin_server", extension: "ext-tools", server: "api", variables: {}, headers: { "X-Team": { kind: "plain", text: "blue" } }, oauth: null, base_revision: 2 });
});

it("has no sign-in switch for a local server", () => {
  expect(oauthSwitch(mount(LOCAL).dialog)).toBeNull();
});

it("starts the sign-in off for a remote server, and sends it with the client ID once turned on", async () => {
  const { dialog, sent } = mount(remote("https://mcp.example.com/mcp"));
  const switchOf = oauthSwitch(dialog)!;
  expect(switchOf.checked).toBe(false);
  expect(await helpOf(dialog, "About OAuth sign-in")).toContain("each agent signs in on its own");
  await click(switchOf);
  expect(await helpOf(dialog, "About OAuth sign-in")).toContain("Once this is saved, sign in from the server’s row.");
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
  expect(dialog.textContent).toContain("Only a server over Streamable HTTP can sign in with OAuth.");
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ oauth: null });
});

it("makes the sign-in unavailable at an http address that is not a loopback one, saying why, and available at a loopback one", () => {
  const insecure = mount(remote("http://mcp.example.com/mcp"));
  expect(oauthSwitch(insecure.dialog)!.getAttribute("aria-disabled")).toBe("true");
  expect(insecure.dialog.textContent).toContain("Only a server at an https address, or at an http address on the daemon host, can sign in with OAuth.");
});

it("leaves the sign-in available at an http address on this computer", () => {
  const { dialog } = mount(remote("http://localhost:8080/mcp"));
  expect(oauthSwitch(dialog)!.getAttribute("aria-disabled")).not.toBe("true");
  expect(dialog.textContent).not.toContain("Only a server at an https address");
});

it("says where the URL names a variable that the sign-in is for the address as it stands, and that it cannot be made until the variable has a value", async () => {
  const server = remote("https://${HOST}/mcp", { named_variables: [{ name: "HOST", places: ["url"] }], missing_variables: ["HOST"] });
  const { dialog } = mount(server);
  expect(await helpOf(dialog, "About OAuth sign-in")).toContain("The sign-in is for the address as it stands when you sign in, and is made again when the address changes.");
  const waiting = notes(dialog).find((note) => note?.startsWith("Cannot sign in until a value is given for"))!;
  expect(waiting).toBe("Cannot sign in until a value is given for HOST, which the server’s address names.");
  await pick(cardNamed(dialog, "HOST"), "Plain text");
  type(valueInput(cardNamed(dialog, "HOST"), "HOST"), "mcp.example.com");
  expect(hasNote(dialog, "Cannot sign in until")).toBe(false);
  expect(await helpOf(dialog, "About OAuth sign-in")).toContain("The sign-in is for the address as it stands");
});

it("says nothing of the address where the URL names no variable, nor where every variable it names has a value", async () => {
  const { dialog } = mount(remote("https://mcp.example.com/mcp"));
  expect(await helpOf(dialog, "About OAuth sign-in")).not.toContain("The sign-in is for the address as it stands");
});

it("does not say the sign-in waits for a variable the environment sets", async () => {
  const { dialog } = mount(remote("https://${HOST}/mcp", { named_variables: [{ name: "HOST", places: ["url"] }] }));
  expect(await helpOf(dialog, "About OAuth sign-in")).toContain("The sign-in is for the address as it stands");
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
  type(valueInput(cardNamed(dialog, "TOKEN"), "TOKEN"), "mine");
  show({ ...LOCAL, revision: 5, variables: { TOKEN: { kind: "plain", text: "theirs" } } });
  await act(async () => {});
  expect(dialog.textContent).toContain(CHANGED);
  expect(valueInput(cardNamed(dialog, "TOKEN"), "TOKEN").value).toBe("mine");
  await submit(dialog);
  expect(sent.filter((body) => body.type === "update_plugin_server")).toEqual([]);

  await click(button(dialog, "Reload"));
  expect(dialog.textContent).not.toContain(CHANGED);
  expect(valueInput(cardNamed(dialog, "TOKEN"), "TOKEN").value).toBe("theirs");
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ base_revision: 5, variables: { TOKEN: { kind: "plain", text: "theirs" } } });
});

it("keeps the edits and offers Reload when the daemon refuses the save as changed elsewhere", async () => {
  const { dialog, onSaved } = mount(LOCAL, { refuse: daemonError("plugin_server_changed", {}) });
  await pick(cardNamed(dialog, "TOKEN"), "Plain text");
  type(valueInput(cardNamed(dialog, "TOKEN"), "TOKEN"), "mine");
  await submit(dialog);
  expect(onSaved).not.toHaveBeenCalled();
  expect(dialog.textContent).toContain(CHANGED);
  expect(valueInput(cardNamed(dialog, "TOKEN"), "TOKEN").value).toBe("mine");
  expect(button(dialog, "Reload")).toBeDefined();
});

it("keeps the edits when a plugin update changes what the dialog shows of the plugin", async () => {
  const { dialog, show } = mount(LOCAL);
  await pick(cardNamed(dialog, "TOKEN"), "Plain text");
  type(valueInput(cardNamed(dialog, "TOKEN"), "TOKEN"), "mine");
  show({ ...LOCAL, definition: { type: "local", command: "serve-v2", args: ["--token", "${TOKEN}", "--zone", "${ZONE}"], env: { LOG_LEVEL: { kind: "env", text: "info" } } }, named_variables: [{ name: "TOKEN", places: ["args"] }, { name: "ZONE", places: ["args"] }, { name: "API_KEY", places: [] }] });
  await act(async () => {});
  expect(dialog.textContent).toContain("serve-v2 --token ${TOKEN} --zone ${ZONE}");
  expect(valueInput(cardNamed(dialog, "TOKEN"), "TOKEN").value).toBe("mine");
  expect(cardNamed(dialog, "ZONE")).toBeDefined();
});

it("tests the saved server's connection from the dialog, naming the plugin and the server, and shows the result", async () => {
  const now = Date.UTC(2026, 5, 1, 12);
  fakeTimers({ now });
  const connection = { result: "auth_required" as const, failure: "server_error" as const, message: "bad token", at: now };
  const { dialog, sent, show } = mount(LOCAL, { respond: (body) => (body.type === "test_connector" ? { type: "connector_tested", id: null, connection } : undefined) });
  await click(button(dialog, "Test connection"));
  expect(sent.at(-1)).toEqual({ type: "test_connector", extension: "ext-tools", server: "db" });
  // What the test found comes with the library's listing, which the daemon broadcasts as it ends.
  show({ ...LOCAL, connection });
  expect(dialog.textContent).toContain("Needs sign-in or credentials");
  expect(dialog.textContent).not.toContain("bad token");
  const details = badgeTooltip(dialog, "Needs sign-in or credentials");
  expect(details).toContain("The server answered with an error.");
  expect(details).toContain("bad token");
  expect(details).toContain("Just now");
});

it("lists in the dialog the agents that use their own server of the name instead", () => {
  const { dialog } = mount({ ...LOCAL, overridden_by: [{ agent: "claude", source: "account_config" }, { agent: "codex", source: "project_config" }] });
  expect(dialog.textContent).toContain("These agents use their own server of this name instead");
  expect(dialog.textContent).toContain("its account’s configuration");
  expect(dialog.textContent).toContain("a project’s configuration");
});

it("opens with focus on Save, in the footer", async () => {
  const { dialog } = mount(LOCAL);
  await act(async () => {});
  expect(document.activeElement).toBe(button(dialog, "Save"));
});

it("makes the footer's state badge no stop of the keyboard, and no button", () => {
  const now = Date.UTC(2026, 5, 1, 12);
  const { dialog } = mount({ ...LOCAL, connection: { result: "connected", tools: 3, at: now } });
  const badge = dialog.querySelector<HTMLElement>('[role="img"][aria-label="Connected"]')!;
  expect(badge).not.toBeNull();
  expect(badge.closest("button")).toBeNull();
  expect(badge.tabIndex).toBeLessThan(0);
  // The state alone is on screen; the tool count is in the badge's tooltip.
  expect(dialog.textContent).not.toContain("3 tools");
});

describe("the tabs", () => {
  it("has one help tip at the end of the strip, which follows the selected tab, and no heading in a panel that repeats the tab's name", async () => {
    const { dialog } = mount(LOCAL);
    const tips = () => [...dialog.querySelectorAll<HTMLElement>("button")].map((element) => element.getAttribute("aria-label")).filter((label) => label?.startsWith("About"));
    expect(tips()).toEqual(["About variables"]);
    await selectTab(dialog, "Environment variables");
    expect(tips()).toEqual(["About environment variables"]);
    expect(dialog.querySelectorAll("h3")).toHaveLength(0);
  });

  it("gives a remote server Headers and Sign-in, and a local one Environment variables, with Variables only where the plugin names some", () => {
    expect(tabsOf(mount(remote("https://mcp.example.com/mcp")).dialog).map((tab) => tab.name)).toEqual(["Headers", "Sign-in"]);
  });

  it("opens on the first tab, with no mark where nothing needs attention", () => {
    expect(tabsOf(mount(LOCAL).dialog)).toEqual([{ name: "Variables", selected: true }, { name: "Environment variables", selected: false }]);
  });

  it("opens on the first tab that needs attention, with a warning mark named in its label", () => {
    expect(tabsOf(mount({ ...LOCAL, missing_variables: ["TOKEN"] }).dialog)[0]).toEqual({ name: "Variables, needs attention", selected: true });
  });

  it("has no Variables tab where the plugin names none", () => {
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
  it("focuses the first text field of the open tab", () => {
    const { dialog } = mount({ ...LOCAL, named_variables: [], env: { GONE: { kind: "plain", text: "v" } } });
    expect(document.activeElement).toBe(nameField(sectionNamed(dialog, "GONE")));
  });

  it("focuses the Save button where the open tab has no text field", () => {
    const { dialog } = mount(LOCAL);
    expect(document.activeElement).toBe(dialog.querySelector('button[type="submit"]'));
  });

  it("says under the dialog's body, in a warning, that an agent uses its own server of the name instead", () => {
    const { dialog } = mount({ ...LOCAL, overridden_by: [{ agent: "claude", source: "account_config" }] });
    expect(dialog.textContent).toContain("This agent uses its own server of this name instead");
    expect(dialog.querySelector("[role=alert], [data-alert]") ?? dialog.querySelector("[class*=warning]")).not.toBeNull();
  });

  it("shows no kind and no panels, and saves nothing, for a definition it cannot read", () => {
    const { dialog } = mount({ ...LOCAL, definition: { type: "later" } as never, named_variables: [] });
    expect(tabsOf(dialog)).toEqual([]);
    expect(dialog.querySelectorAll("h3")).toHaveLength(0);
    expect(withoutIsolates(notes(dialog).find((note) => note?.startsWith("Plugin:")))).toBe("Plugin: tool-kit");
    expect(button(dialog, "Save")?.getAttribute("aria-disabled") === "true" || button(dialog, "Save")?.disabled).toBe(true);
  });
});
