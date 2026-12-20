// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { servedAgents } from "../../agents/agents";
import { providerLabel } from "../../agents/providers";
import { t } from "../../i18n/language";
import type { ClientRequestBody, ConnectorServer, ExtensionPackage, ProviderInfo } from "../../protocol";
import { click, inputLabelled, type } from "../../test/dom";
import { daemonError } from "../../test/daemonError";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { TEST_PROVIDERS } from "../../test/testProviders";
import { ConnectorEditorDialog, type ConnectorEditorSubject } from "./ConnectorEditorDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function connectorOf(server: ConnectorServer, fields: Partial<ExtensionPackage> = {}): ExtensionPackage {
  return { id: "ext-github", kind: "connector", origin: "import", name: "github", skills: [], auto_update: false, enabled: true, created_at: 1, current_version: "ext-github-v1", versions: [], connector: server, ...fields };
}

function mount(subject: ConnectorEditorSubject, refuse?: Error, respond?: (body: ClientRequestBody) => unknown) {
  const sent: ClientRequestBody[] = [];
  const onSaved = vi.fn();
  const daemon = testDaemon({
    request: async (body) => {
      sent.push(body);
      if (refuse && body.type === "update_connector") throw refuse;
      const answer = respond?.(body);
      if (answer !== undefined) return answer as never;
      if (body.type === "create_connector") return { type: "connector_created", id: null, extension: connectorOf({ type: "local", command: "npx", args: [], env: {} }, { name: body.name }) };
      return { type: "ack", id: null };
    },
  });
  const container = mountHost(<ConnectorEditorDialog subject={subject} onSaved={onSaved} onClose={() => {}} />, { daemon });
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
  const show = (next: ConnectorEditorSubject) => container.render(<ConnectorEditorDialog subject={next} onSaved={onSaved} onClose={() => {}} />);
  return { dialog, sent, onSaved, show };
}

const button = (root: ParentNode, text: string) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((element) => (element.querySelector(".app-button__content") ?? element).textContent === text);
const entryRow = (dialog: HTMLElement, name: string) => dialog.querySelector<HTMLElement>(`[role="group"][aria-label="${name}"]`)!;
const tab = (dialog: HTMLElement, name: string) =>
  [...dialog.querySelectorAll<HTMLElement>('[role="tab"]')].find((item) => item.textContent?.startsWith(name))!;
const textareaLabelled = (dialog: HTMLElement, label: string) =>
  [...dialog.querySelectorAll<HTMLTextAreaElement>("textarea")].find((element) => element.labels?.[0]?.textContent === label)!;
const submit = async (dialog: HTMLElement) => {
  await act(async () => dialog.querySelector("form")!.requestSubmit());
  for (let turn = 0; turn < 3; turn++) await act(async () => {});
};

it("creates a local connector from its command, one argument per line, working directory and variables as written", async () => {
  const { dialog, sent, onSaved } = mount({ kind: "new" });
  expect(dialog.querySelector('[role="tablist"]')).toBeNull();
  expect(dialog.querySelector("h3")?.textContent).toBe("Environment variables");
  expect(inputLabelled("Name", dialog).placeholder).toBe("Name this connector");
  expect(inputLabelled("Command", dialog).placeholder).toBe("Ex. npx");
  type(inputLabelled("Name", dialog), "github");
  type(inputLabelled("Command", dialog), "npx");
  type(textareaLabelled(dialog, "Arguments"), "-y\n@modelcontextprotocol/server-github\n");
  type(inputLabelled("Working directory", dialog), "/srv/mcp");
  await click(button(dialog, "Add environment variable"));
  type(inputLabelled("Environment variable name", entryRow(dialog, "New entry")), "LOG_LEVEL");
  expect(inputLabelled("Value", entryRow(dialog, "LOG_LEVEL")).placeholder).toBe("Enter the value to send");
  type(inputLabelled("Value", entryRow(dialog, "LOG_LEVEL")), "debug");
  await submit(dialog);
  expect(sent).toEqual([{
    type: "create_connector",
    name: "github",
    server: { type: "local", command: "npx", args: ["-y", "@modelcontextprotocol/server-github"], cwd: "/srv/mcp", env: { LOG_LEVEL: { kind: "plain", text: "debug" } } },
  }]);
  expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ name: "github" }));
});

it("names beside the working directory the agents that start a server in it", () => {
  const { dialog } = mount({ kind: "new" });
  expect(dialog.textContent).toMatch(/Only .+ start the server in this directory\. While one is set, other agents leave this connector out of their sessions\./u);
});

it("names in that note the agents whose provider declares it starts a connector in its directory, and no other", () => {
  const { dialog } = mount({ kind: "new" });
  const note = [...dialog.querySelectorAll("*")].map((element) => element.textContent ?? "").find((text) => /^Only .+ start the server in this directory\./u.test(text))!;
  const named = note.slice("Only ".length, note.indexOf(" start the server"));
  const label = (provider: ProviderInfo) => providerLabel(t, TEST_PROVIDERS, provider.id);
  const starting = servedAgents(TEST_PROVIDERS).flatMap((id) => TEST_PROVIDERS.filter((provider) => provider.id === id && provider.capabilities.connector_cwd));
  const others = servedAgents(TEST_PROVIDERS).flatMap((id) => TEST_PROVIDERS.filter((provider) => provider.id === id && !provider.capabilities.connector_cwd));
  expect(starting.length).toBeGreaterThan(0);
  expect(others.length).toBeGreaterThan(0);
  for (const provider of starting) expect(named, provider.id).toContain(label(provider));
  for (const provider of others) expect(named, provider.id).not.toContain(label(provider));
});

it("says what is missing or ill-formed under each field at submit, and sends nothing", async () => {
  const { dialog, sent } = mount({ kind: "new" });
  type(inputLabelled("Name", dialog), "octoboard");
  await click(button(dialog, "Add environment variable"));
  type(inputLabelled("Environment variable name", entryRow(dialog, "New entry")), "1BAD");
  await submit(dialog);
  expect(dialog.textContent).toContain("This name belongs to the app’s own server.");
  expect(dialog.textContent).toContain("Enter the command to run.");
  expect(dialog.textContent).toContain("Use letters, digits and underscores, not starting with a digit.");
  expect(sent).toEqual([]);
});

it("edits a remote connector, keeping a stored secret unseen unless it is replaced or cleared", async () => {
  const connector = connectorOf({
    type: "remote",
    url: "https://mcp.example.com/mcp",
    transport: "sse",
    headers: { Authorization: { kind: "secret", set: true }, "X-Team": { kind: "env", text: "${TEAM}" } },
  }, { description: "Issues" });
  const { dialog, sent, onSaved } = mount({ kind: "edit", connector });
  expect(inputLabelled("URL", dialog).value).toBe("https://mcp.example.com/mcp");
  expect(dialog.textContent).toContain("Set");
  expect(dialog.querySelector('input[type="password"]')).toBeNull();
  await submit(dialog);
  expect(sent.at(-1)).toEqual({
    type: "update_connector",
    extension: "ext-github",
    name: "github",
    description: "Issues",
    server: { type: "remote", url: "https://mcp.example.com/mcp", transport: "sse", headers: { Authorization: { kind: "secret", set: true }, "X-Team": { kind: "env", text: "${TEAM}" } } },
  });
  expect(onSaved).toHaveBeenCalledWith(undefined);

  await click(button(dialog, "Replace"));
  type(dialog.querySelector<HTMLInputElement>('input[type="password"]')!, "Bearer new");
  await submit(dialog);
  expect((sent.at(-1) as { server: { headers: object } }).server.headers).toEqual({ Authorization: { kind: "secret", value: "Bearer new" }, "X-Team": { kind: "env", text: "${TEAM}" } });

  await click(dialog.querySelector("button[aria-label=\"Cancel replacing\"]"));
  await click(button(dialog, "Clear"));
  type(inputLabelled("Description", dialog), " ");
  await submit(dialog);
  expect(sent.at(-1)).toEqual(expect.objectContaining({ description: null }));
  expect((sent.at(-1) as { server: { headers: object } }).server.headers).toEqual({ Authorization: { kind: "secret", set: false }, "X-Team": { kind: "env", text: "${TEAM}" } });
});

it("opens filled in with a copied server, and its intro", () => {
  const { dialog } = mount({
    kind: "new",
    name: "files",
    server: { type: "local", command: "node", args: ["server.js", "--root", "my docs"], env: { TOKEN: { kind: "env", text: "${TOKEN}" } } },
    intro: "A copy of files.",
  });
  expect(dialog.textContent).toContain("A copy of files.");
  expect(inputLabelled("Name", dialog).value).toBe("files");
  expect(textareaLabelled(dialog, "Arguments").value).toBe("server.js\n--root\nmy docs");
  expect(button(dialog, "Create")).toBeDefined();
});

it("keeps a remote connector's OAuth sign-in, its client id and stored client secret, when it is saved", async () => {
  const connector = connectorOf({
    type: "remote",
    url: "https://mcp.example.com/mcp",
    transport: "streamable_http",
    headers: {},
    oauth: { client_id: "octoboard-app", client_secret: { kind: "secret", set: true } },
  });
  const { dialog, sent } = mount({ kind: "edit", connector });
  await submit(dialog);
  expect((sent.at(-1) as { server: object }).server).toEqual({
    type: "remote",
    url: "https://mcp.example.com/mcp",
    transport: "streamable_http",
    headers: {},
    oauth: { client_id: "octoboard-app", client_secret: { kind: "secret", set: true } },
  });
});

it.each(["untouched", "turned back off"] as const)("creates a remote connector with the OAuth switch %s", async (choice) => {
  const server: ConnectorServer = { type: "remote", url: "https://atlas.example.com/mcp", transport: "streamable_http", headers: {} };
  const { dialog, sent } = mount({ kind: "new", name: "atlas", server });
  await click(tab(dialog, "Sign-in"));
  if (choice === "turned back off") {
    const toggle = () => dialog.querySelector<HTMLInputElement>('input[aria-label="Sign in with OAuth"]')!;
    await click(toggle());
    await click(toggle());
    expect(toggle().checked).toBe(false);
  }
  await submit(dialog);
  expect(sent).toEqual([{ type: "create_connector", name: "atlas", server, ...(choice === "untouched" && { detect_oauth: true }) }]);
});

it("turns OAuth on for a remote server over streamable HTTP, with a client id and its secret, and offers none over SSE", async () => {
  const { dialog, sent } = mount({ kind: "new" });
  type(inputLabelled("Name", dialog), "atlas");
  await click(dialog.querySelector<HTMLElement>('[role="button"][aria-haspopup], button[aria-haspopup]')!);
  const remote = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === "Remote server");
  await click(remote);
  type(inputLabelled("URL", dialog), "https://atlas.example.com/mcp");
  await click(tab(dialog, "Sign-in"));
  const oauth = dialog.querySelector<HTMLInputElement>('input[aria-label="Sign in with OAuth"]')!;
  await click(oauth);
  type(inputLabelled("Client ID", dialog), "octoboard-app");
  type(inputLabelled("Client secret", dialog), "s3cret");
  await submit(dialog);
  expect((sent.at(-1) as { server: object }).server).toEqual({
    type: "remote",
    url: "https://atlas.example.com/mcp",
    transport: "streamable_http",
    headers: {},
    oauth: { client_id: "octoboard-app", client_secret: { kind: "secret", value: "s3cret" } },
  });
});

it("leaves OAuth off, and its switch unavailable, for a remote server over SSE", async () => {
  const connector = connectorOf({ type: "remote", url: "https://mcp.example.com/sse", transport: "sse", headers: {} });
  const { dialog, sent } = mount({ kind: "edit", connector });
  await click(tab(dialog, "Sign-in"));
  const oauth = dialog.querySelector<HTMLInputElement>('input[aria-label="Sign in with OAuth"]')!;
  expect(oauth.getAttribute("aria-disabled")).toBe("true");
  expect(dialog.textContent).toContain("Only a server over Streamable HTTP can sign in with OAuth.");
  await submit(dialog);
  expect((sent.at(-1) as { server: object }).server).not.toHaveProperty("oauth");
});

it("shows a stored secret as not set once its entry is renamed, and sends it not set unless a value is typed", async () => {
  const connector = connectorOf({ type: "remote", url: "https://mcp.example.com/mcp", transport: "streamable_http", headers: { Authorization: { kind: "secret", set: true } } });
  const { dialog, sent } = mount({ kind: "edit", connector });
  expect(button(dialog, "Replace")).toBeDefined();
  type(inputLabelled("Header name", entryRow(dialog, "Authorization")), "X-Auth");
  expect(button(dialog, "Replace")).toBeUndefined();
  await submit(dialog);
  expect((sent.at(-1) as { server: { headers: object } }).server.headers).toEqual({ "X-Auth": { kind: "secret", set: false } });
});

it("keeps what was typed as a value when its kind is changed to secret", async () => {
  const { dialog } = mount({ kind: "new" });
  await click(button(dialog, "Add environment variable"));
  type(inputLabelled("Value", entryRow(dialog, "New entry")), "typed");
  const kind = [...dialog.querySelectorAll<HTMLElement>("button[aria-haspopup]")].find((trigger) => trigger.textContent?.includes("Plain text"))!;
  await click(kind);
  await click([...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === "Secret"));
  expect(dialog.querySelector<HTMLInputElement>('input[type="password"]')!.value).toBe("typed");
});

const CHANGED = "The connector was changed elsewhere while you were editing. Your edits are kept here; reload to replace them with the current connector.";
const REMOTE = (url: string): ConnectorServer => ({ type: "remote", url, transport: "streamable_http", headers: {} });

it("returns from Sign-in to the invalid header on Save and keeps edits to both panels", async () => {
  const { dialog, sent } = mount({ kind: "edit", connector: connectorOf(REMOTE("https://a.example.com/mcp")) });
  expect([...dialog.querySelectorAll('[role="tab"]')].map((item) => item.textContent)).toEqual(["Headers", "Sign-in"]);
  expect(tab(dialog, "Headers").getAttribute("aria-selected")).toBe("true");
  await click(button(dialog, "Add header"));
  const row = entryRow(dialog, "New entry");
  const name = inputLabelled("Header name", row);
  expect(name).toBeDefined();
  expect(row.textContent).toContain("Value type");
  expect(dialog.textContent).not.toContain("Added by you");
  type(inputLabelled("Value", entryRow(dialog, "New entry")), "blue");
  await click(tab(dialog, "Sign-in"));
  expect(tab(dialog, "Sign-in").getAttribute("aria-selected")).toBe("true");
  await click(dialog.querySelector('input[aria-label="Sign in with OAuth"]'));
  type(inputLabelled("Client ID", dialog), "atlas");
  await submit(dialog);
  expect(sent).toEqual([]);
  expect(tab(dialog, "Headers").getAttribute("aria-selected")).toBe("true");
  expect(dialog.textContent).toContain("Enter a name.");
  expect(document.activeElement).toBe(name);
  type(name, "X-Team");
  const named = entryRow(dialog, "X-Team");
  expect(inputLabelled("Header name", named).value).toBe("X-Team");
  expect(named.textContent).toContain("Value type");
  expect(inputLabelled("Value", named).value).toBe("blue");
  await submit(dialog);
  expect(sent).toMatchObject([{ type: "update_connector", server: { headers: { "X-Team": { kind: "plain", text: "blue" } }, oauth: { client_id: "atlas" } } }]);
});

it("sends the revision the connector was at when the edits began as the base of the save", async () => {
  const { dialog, sent } = mount({ kind: "edit", connector: connectorOf(REMOTE("https://a.example.com/mcp"), { connector_revision: 2 }) });
  type(inputLabelled("URL", dialog), "https://b.example.com/mcp");
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ type: "update_connector", base_revision: 2 });
  expect(dialog.textContent).not.toContain(CHANGED);
});

it("keeps the edits and holds Save when the connector changed elsewhere meanwhile, and Reload takes the current one", async () => {
  const { dialog, sent, show } = mount({ kind: "edit", connector: connectorOf(REMOTE("https://a.example.com/mcp"), { connector_revision: 2 }) });
  type(inputLabelled("Description", dialog), "mine");
  show({ kind: "edit", connector: connectorOf(REMOTE("https://c.example.com/mcp"), { connector_revision: 3 }) });
  await act(async () => {});
  expect(dialog.textContent).toContain(CHANGED);
  expect(inputLabelled("Description", dialog).value).toBe("mine");
  expect(inputLabelled("URL", dialog).value).toBe("https://a.example.com/mcp");
  await submit(dialog);
  expect(sent).toEqual([]);
  await click(button(dialog, "Reload"));
  expect(dialog.textContent).not.toContain(CHANGED);
  expect(inputLabelled("URL", dialog).value).toBe("https://c.example.com/mcp");
  expect(inputLabelled("Description", dialog).value).toBe("");
  await submit(dialog);
  expect(sent.at(-1)).toMatchObject({ base_revision: 3 });
});

it("follows the connector as the library holds it until the first edit", async () => {
  const { dialog, show } = mount({ kind: "edit", connector: connectorOf(REMOTE("https://a.example.com/mcp"), { connector_revision: 2 }) });
  show({ kind: "edit", connector: connectorOf(REMOTE("https://c.example.com/mcp"), { connector_revision: 3 }) });
  await act(async () => {});
  expect(dialog.textContent).not.toContain(CHANGED);
  expect(inputLabelled("URL", dialog).value).toBe("https://c.example.com/mcp");
});

it("keeps every entry's row mounted, and the one with focus focused, when the library holds the connector again before the first edit", async () => {
  const held = (revision: number) => connectorOf({
    type: "remote",
    url: "https://mcp.example.com/mcp",
    transport: "streamable_http",
    headers: { Authorization: { kind: "secret", set: true }, "X-Team": { kind: "plain", text: "blue" } },
  }, { connector_revision: revision });
  const { dialog, show } = mount({ kind: "edit", connector: held(2) });
  const fields = () => [...dialog.querySelectorAll<HTMLInputElement>("input")];
  const before = fields();
  // The entries' names, among the connector's own fields.
  const teamName = before.find((field) => field.value === "X-Team")!;
  expect(teamName).toBeDefined();
  act(() => teamName.focus());

  show({ kind: "edit", connector: held(3) });
  await act(async () => {});
  expect(dialog.textContent).not.toContain(CHANGED);
  const after = fields();
  expect(after).toHaveLength(before.length);
  after.forEach((field, index) => expect(field).toBe(before[index]));
  expect(document.activeElement).toBe(teamName);
});

it("keeps the edits and offers Reload when the daemon refuses the save as changed elsewhere", async () => {
  const { dialog, onSaved } = mount({ kind: "edit", connector: connectorOf(REMOTE("https://a.example.com/mcp"), { connector_revision: 2 }) }, daemonError("connector_changed", { extension: "ext-github" }));
  type(inputLabelled("URL", dialog), "https://b.example.com/mcp");
  await submit(dialog);
  expect(onSaved).not.toHaveBeenCalled();
  expect(dialog.textContent).toContain(CHANGED);
  expect(inputLabelled("URL", dialog).value).toBe("https://b.example.com/mcp");
  expect(button(dialog, "Reload")).toBeDefined();
});

/** The text of each reference chip (`InlineReference`) under `scope`. */
const references = (scope: ParentNode) => [...scope.querySelectorAll("[data-inline-reference]")].map((reference) => reference.textContent);
const pickValueType = async (dialog: HTMLElement, from: string, to: string) => {
  await click([...dialog.querySelectorAll<HTMLElement>("button[aria-haspopup]")].find((trigger) => trigger.textContent?.includes(from)));
  await click([...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === to));
};
/** The note under the entry row named by the text it starts with. */
const noteStarting = (dialog: HTMLElement, start: string) => [...dialog.querySelectorAll<HTMLElement>("p")].find((note) => note.textContent?.startsWith(start));

/** Opens the "?" named `label` and answers its popover (closing it again with a second press, as it toggles). */
const helpPopover = async (dialog: HTMLElement, label: string) => {
  const tip = [...dialog.querySelectorAll<HTMLElement>("button")].find((element) => element.getAttribute("aria-label") === label)!;
  await click(tip);
  const popover = [...document.body.querySelectorAll<HTMLElement>(`[role="dialog"][aria-label="${label}"]`)].at(-1)!;
  return { popover, close: () => click(tip) };
};

it("says in the help beside the values what each kind of value is for, with the examples", async () => {
  const { dialog } = mount({ kind: "new" });
  await click(button(dialog, "Add environment variable"));
  // Nothing on a row says what the kinds are for.
  expect(noteStarting(dialog, "For a value that is not private.")).toBeUndefined();
  const { popover } = await helpPopover(dialog, "About environment variables");
  const paragraph = (start: string) => [...popover.querySelectorAll("p")].find((note) => note.textContent?.startsWith(start))!;
  expect(paragraph("For a value that is not private.").textContent).toBe("For a value that is not private. It is sent as typed and shown here.");
  const reference = paragraph("For a value you already keep in your login shell");
  expect(reference.textContent).toContain("It is read when a session starts, so it is never stored.");
  expect(reference.textContent).toContain("Write it as ${NAME}, as in ${LOG_LEVEL}.");
  expect(references(reference)).toEqual(["${NAME}", "${LOG_LEVEL}"]);
  expect(paragraph("For a token, password or key.").textContent).toBe("For a token, password or key. It is kept in the system’s credential store or, where the system has none or it refuses, in plain text in the app’s secrets file, which only you can read. It is sent as typed and never shown again.");
});

it("gives a header's reference the example of a header in the help, and notes that a header's value is sent as typed", async () => {
  const { dialog } = mount({ kind: "new", name: "api", server: { type: "remote", url: "https://mcp.example.com/mcp", transport: "streamable_http", headers: { Authorization: { kind: "env", text: "Bearer ${API_TOKEN}" } } } });
  const { popover } = await helpPopover(dialog, "About headers");
  const headersNote = noteStarting(popover, "A header’s value is sent exactly as typed")!;
  expect(headersNote.textContent).toBe("A header’s value is sent exactly as typed, so a token usually needs its scheme in front, as in Bearer <token> for an Authorization header.");
  expect(references(headersNote)).toEqual(["Bearer <token>", "Authorization"]);
  expect(references(noteStarting(popover, "For a value you already keep")!)).toEqual(["${NAME}", "Bearer ${API_TOKEN}"]);
});

it("has no header note on a local command, whose entries are environment variables", async () => {
  const { dialog } = mount({ kind: "new" });
  const { popover } = await helpPopover(dialog, "About environment variables");
  expect(popover.textContent).not.toContain("A header’s value is sent exactly as typed");
});

it("says in the OAuth help, in either state of the switch, what it does and that it is not for a token, and asks for a client ID only while on", async () => {
  const { dialog } = mount({ kind: "new", name: "atlas", server: { type: "remote", url: "https://atlas.example.com/mcp", transport: "streamable_http", headers: {} } });
  await click(tab(dialog, "Sign-in"));
  const automatic = "After you create the connector, the app checks whether the server requires OAuth and turns this on if it does. You still choose when to sign in.";
  const off = "The server’s definition goes to each agent as it is. If the server needs a sign-in, each agent signs in on its own, per account, and some agents cannot.";
  const tokenNote = "Not for a server that gave you a token or API key: leave this off and send it in an Authorization header as a Secret.";
  const clientNote = "Usually leave blank. Enter one only when the server’s operator asked you to register an app and gave you a client ID.";
  const switchOf = () => dialog.querySelector<HTMLInputElement>('input[aria-label="Sign in with OAuth"]')!;
  expect(switchOf().checked).toBe(false);
  expect(dialog.textContent).not.toContain(off);
  const closed = await helpPopover(dialog, "About OAuth sign-in");
  expect(closed.popover.textContent).toContain(automatic);
  expect(closed.popover.textContent).not.toContain(off);
  expect(closed.popover.textContent).toContain(tokenNote);
  expect(closed.popover.textContent).not.toContain(clientNote);
  await closed.close();
  expect(inputLabelled("Client ID", dialog)).toBeUndefined();

  await click(switchOf());
  const open = await helpPopover(dialog, "About OAuth sign-in");
  expect(open.popover.textContent).not.toContain(automatic);
  expect(open.popover.textContent).not.toContain(off);
  expect(open.popover.textContent).toContain("The app signs in to this server once, in your browser.");
  expect(open.popover.textContent).toContain("Once the connector is saved, sign in from its row.");
  expect(open.popover.textContent).toContain(tokenNote);
  expect(references(noteStarting(open.popover, "Not for a server that gave you a token")!)).toEqual(["Authorization", "Secret"]);
  expect(open.popover.textContent).toContain(clientNote);
  await open.close();
  expect(inputLabelled("Client ID", dialog).placeholder).toBe("Registered automatically");
  expect(inputLabelled("Client secret", dialog)).toBeUndefined();

  type(inputLabelled("Client ID", dialog), "octoboard-app");
  expect(inputLabelled("Client secret", dialog)).toBeDefined();

  await click(switchOf());
  const disabled = await helpPopover(dialog, "About OAuth sign-in");
  expect(disabled.popover.textContent).toContain(off);
  expect(disabled.popover.textContent).not.toContain(automatic);
  expect(disabled.popover.textContent).toContain(tokenNote);
  await disabled.close();
});

it("keeps a stored secret and discards what was typed to replace it when Cancel replacing, an icon-only button, is pressed", async () => {
  const connector = connectorOf({ type: "remote", url: "https://mcp.example.com/mcp", transport: "streamable_http", headers: { Authorization: { kind: "secret", set: true } } });
  const { dialog, sent } = mount({ kind: "edit", connector });
  await click(button(dialog, "Replace"));
  const typed = dialog.querySelector<HTMLInputElement>('input[type="password"]')!;
  expect(inputLabelled("New secret value", entryRow(dialog, "Authorization"))).toBe(typed);
  type(typed, "Bearer typed");

  const cancel = dialog.querySelector<HTMLButtonElement>('button[aria-label="Cancel replacing"]')!;
  expect(cancel.textContent).toBe("");
  expect(cancel.querySelector("svg")).not.toBeNull();
  // It sits after the field's show/hide toggle.
  const toggle = dialog.querySelector<HTMLButtonElement>('button[aria-label="Show value"]')!;
  expect(toggle.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  await click(cancel);
  expect(dialog.querySelector('input[type="password"]')).toBeNull();
  expect(dialog.textContent).toContain("Set");
  expect(button(dialog, "Replace")).toBeDefined();
  await submit(dialog);
  expect((sent.at(-1) as { server: { headers: object } }).server.headers).toEqual({ Authorization: { kind: "secret", set: true } });
  expect(JSON.stringify(sent)).not.toContain("Bearer typed");
});

it("shows and hides a secret's typed value with the toggle beside its field", async () => {
  const { dialog } = mount({ kind: "new" });
  await click(button(dialog, "Add environment variable"));
  await pickValueType(dialog, "Plain text", "Secret");
  const field = () => dialog.querySelector<HTMLInputElement>('input[placeholder="Not set if left blank"]')!;
  expect(inputLabelled("Secret value", entryRow(dialog, "New entry"))).toBe(field());
  type(field(), "hunter2");
  expect(field().type).toBe("password");
  await click(dialog.querySelector('button[aria-label="Show value"]'));
  expect(field().type).toBe("text");
  await click(dialog.querySelector('button[aria-label="Hide value"]'));
  expect(field().type).toBe("password");
});

it("names, under a connector's editor that holds a variable the environment does not set, the variables, and goes by the connector as saved", async () => {
  const connector = connectorOf({ type: "local", command: "serve", args: [], env: { TOKEN: { kind: "env", text: "${API_TOKEN}" } } }, { connector_missing_variables: ["API_TOKEN", "REGION"] });
  const { dialog } = mount({ kind: "edit", connector });
  const note = noteStarting(dialog, "Not set in your login shell’s environment")!;
  expect(references(note)).toEqual(["API_TOKEN", "REGION"]);
  expect(note.textContent).toContain("Sessions do not get this connector until they are set there, or the value is kept another way.");
  await click(button(dialog, "Add environment variable"));
  type(inputLabelled("Value", entryRow(dialog, "New entry")), "typed");
  expect(references(noteStarting(dialog, "Not set in your login shell’s environment")!)).toEqual(["API_TOKEN", "REGION"]);
});

it.each([
  ["a new connector", { kind: "new" } as ConnectorEditorSubject],
  ["a connector that has none", { kind: "edit", connector: connectorOf({ type: "local", command: "serve", args: [], env: {} }) } as ConnectorEditorSubject],
])("has no note of missing variables for %s", (_, subject) => {
  expect(noteStarting(mount(subject).dialog, "Not set in your login shell’s environment")).toBeUndefined();
});

it("shows no connection state or Test connection, for a saved connector or a new one", () => {
  const connection = { result: "connected" as const, tools: 4, at: Date.UTC(2026, 5, 1, 12) };
  const saved = mount({ kind: "edit", connector: { ...connectorOf(REMOTE("https://a.example.com/mcp")), connection } }).dialog;
  expect(button(saved, "Save")).toBeDefined();
  expect(button(saved, "Test connection")).toBeUndefined();
  expect(saved.textContent).not.toMatch(/Connected|Testing the connection/);
  const created = mount({ kind: "new" }).dialog;
  expect(button(created, "Save")).toBeDefined();
  expect(button(created, "Test connection")).toBeUndefined();
});

it("labels in a connector's editor the agents that use their own server of its name instead, with the account and project named where known", () => {
  const connector = connectorOf(REMOTE("https://a.example.com/mcp"), {
    overridden_by: [
      { agent: "claude", source: "account_config" },
    ],
  });
  const { dialog } = mount({ kind: "edit", connector });
  expect(dialog.textContent).toContain("This agent’s own configuration defines an MCP server of this name, which it uses instead of this one:");
  expect(dialog.textContent).toContain("its account’s configuration");
});
