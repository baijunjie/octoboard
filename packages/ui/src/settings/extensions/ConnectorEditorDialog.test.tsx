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

function mount(subject: ConnectorEditorSubject, refuse?: Error) {
  const sent: ClientRequestBody[] = [];
  const onSaved = vi.fn();
  const daemon = testDaemon({
    request: async (body) => {
      sent.push(body);
      if (refuse && body.type === "update_connector") throw refuse;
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
const textareaLabelled = (dialog: HTMLElement, label: string) =>
  [...dialog.querySelectorAll<HTMLTextAreaElement>("textarea")].find((element) => element.labels?.[0]?.textContent === label)!;
const submit = async (dialog: HTMLElement) => {
  await act(async () => dialog.querySelector("form")!.requestSubmit());
  for (let turn = 0; turn < 3; turn++) await act(async () => {});
};

it("creates a local connector from its command, one argument per line, working directory and variables as written", async () => {
  const { dialog, sent, onSaved } = mount({ kind: "new" });
  type(inputLabelled("Name", dialog), "github");
  type(inputLabelled("Command", dialog), "npx");
  type(textareaLabelled(dialog, "Arguments"), "-y\n@modelcontextprotocol/server-github\n");
  type(inputLabelled("Working directory", dialog), "/srv/mcp");
  await click(button(dialog, "Add variable"));
  type(inputLabelled("Name", dialog.querySelector("section")!), "LOG_LEVEL");
  type(inputLabelled("Value", dialog), "debug");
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
  await click(button(dialog, "Add variable"));
  type(inputLabelled("Name", dialog.querySelector("section")!), "1BAD");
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

  await click(button(dialog, "Keep current"));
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

it("turns OAuth on for a remote server over streamable HTTP, with a client id and its secret, and offers none over SSE", async () => {
  const { dialog, sent } = mount({ kind: "new" });
  type(inputLabelled("Name", dialog), "atlas");
  await click(dialog.querySelector<HTMLElement>('[role="button"][aria-haspopup], button[aria-haspopup]')!);
  const remote = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === "Remote server");
  await click(remote);
  type(inputLabelled("URL", dialog), "https://atlas.example.com/mcp");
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
  type([...dialog.querySelectorAll<HTMLInputElement>("input")].filter((el) => el.labels?.[0]?.textContent === "Name").at(-1)!, "X-Auth");
  expect(button(dialog, "Replace")).toBeUndefined();
  await submit(dialog);
  expect((sent.at(-1) as { server: { headers: object } }).server.headers).toEqual({ "X-Auth": { kind: "secret", set: false } });
});

it("keeps what was typed as a value when its kind is changed to secret", async () => {
  const { dialog } = mount({ kind: "new" });
  await click(button(dialog, "Add variable"));
  type(inputLabelled("Value", dialog), "typed");
  const kind = [...dialog.querySelectorAll<HTMLElement>("button[aria-haspopup]")].find((trigger) => trigger.textContent?.includes("Plain text"))!;
  await click(kind);
  await click([...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === "Secret"));
  expect(dialog.querySelector<HTMLInputElement>('input[type="password"]')!.value).toBe("typed");
});

const CHANGED = "The connector was changed elsewhere while you were editing. Your edits are kept here; reload to replace them with the current connector.";
const REMOTE = (url: string): ConnectorServer => ({ type: "remote", url, transport: "streamable_http", headers: {} });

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

it("keeps every entry's card mounted, and the one with focus focused, when the library holds the connector again before the first edit", async () => {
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
