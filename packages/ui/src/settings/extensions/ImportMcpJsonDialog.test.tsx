// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { messageText } from "../../i18n/catalog";
import { daemonError } from "../../test/daemonError";
import type { ClientRequestBody, ParsedMcpServer } from "../../protocol";
import { click, type, withoutIsolates } from "../../test/dom";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { ImportMcpJsonDialog } from "./ImportMcpJsonDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PARSED: ParsedMcpServer[] = [
  { name: "github", server: { type: "local", command: "npx", args: ["-y", "@modelcontextprotocol/server-github"], env: { GITHUB_TOKEN: { kind: "env", text: "${GITHUB_TOKEN}" } } } },
  { name: "linear", server: { type: "remote", url: "https://mcp.linear.app/sse", transport: "sse", headers: {} } },
  { name: "Kept", server: { type: "local", command: "kept", args: [], env: {} }, skip: { reason: "name_taken" } },
  { name: "socket", skip: { reason: "unsupported_transport" } },
  { name: "rooted", skip: { reason: "invalid_field", field: "cwd" } },
];

function mount({ parsed = PARSED, refuseCreate }: { parsed?: ParsedMcpServer[]; refuseCreate?: string } = {}) {
  const sent: ClientRequestBody[] = [];
  const onCreated = vi.fn();
  const daemon = testDaemon({
    request: async (body) => {
      sent.push(body);
      if (body.type === "parse_mcp_json") {
        if (body.text?.trim() === "nope") throw daemonError("mcp_json_invalid", {});
        return { type: "mcp_json_parsed", id: null, servers: parsed };
      }
      if (body.type === "create_connector") {
        if (body.name === refuseCreate) throw daemonError("extension_name_taken", { name: "linear", kind: "connector" });
        return { type: "connector_created", id: null, extension: { id: `ext-${body.name}`, kind: "connector", origin: "import", name: body.name, skills: [], auto_update: false, enabled: true, created_at: 1, current_version: "v", versions: [] } };
      }
      return { type: "ack", id: null };
    },
  });
  mountHost(<ImportMcpJsonDialog onCreated={onCreated} onClose={() => {}} />, { daemon });
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
  return { dialog, sent, onCreated };
}

const button = (root: ParentNode, text: string) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((element) => (element.querySelector(".app-button__content") ?? element).textContent === text);
const field = (dialog: HTMLElement) => dialog.querySelector<HTMLTextAreaElement>("textarea")!;
const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await act(async () => {});
};
const submit = async (dialog: HTMLElement) => {
  await act(async () => dialog.querySelector("form")!.requestSubmit());
  await settle();
};
const rows = (dialog: HTMLElement) => [...dialog.querySelectorAll<HTMLElement>('[role="listitem"]')];
const checkbox = (row: HTMLElement) => row.querySelector<HTMLInputElement>('input[type="checkbox"]')!;

it("reads pasted JSON and lists every server, those that would be skipped marked so with why, the others chosen", async () => {
  const { dialog, sent } = mount();
  type(field(dialog), '{"mcpServers": {}}');
  await submit(dialog);
  expect(sent).toEqual([{ type: "parse_mcp_json", text: '{"mcpServers": {}}' }]);
  expect(dialog.textContent).toContain("The JSON holds 5 servers. Choose which to create.");
  expect(dialog.textContent).toContain("3 servers cannot be created; each one’s checkbox says why.");
  const [github, linear, kept, socket, rooted] = rows(dialog);
  expect(withoutIsolates(github.textContent)).toContain("npx -y @modelcontextprotocol/server-github");
  expect(linear.textContent).toContain("https://mcp.linear.app/sse");
  expect(checkbox(github).checked).toBe(true);
  expect(checkbox(linear).checked).toBe(true);
  for (const row of [kept, socket, rooted]) {
    expect(row.textContent).toContain("Skipped");
    expect(checkbox(row).checked).toBe(false);
  }
  expect(kept.textContent).toContain(messageText("en", "settings.extensions.mcpJson.skip.name_taken"));
  expect(socket.textContent).toContain(messageText("en", "settings.extensions.mcpJson.skip.unsupported_transport"));
  expect(rooted.textContent).toContain("Its cwd field cannot be given to sessions.");
  expect(button(dialog, "Create 2 connectors")).toBeDefined();
});

it("creates the chosen servers one after another, as the JSON gave them", async () => {
  const { dialog, sent, onCreated } = mount();
  type(field(dialog), "{}");
  await submit(dialog);
  await click(checkbox(rows(dialog)[1]));
  expect(button(dialog, "Create 1 connector")).toBeDefined();
  await submit(dialog);
  expect(sent.slice(1)).toEqual([{
    type: "create_connector",
    name: "github",
    server: { type: "local", command: "npx", args: ["-y", "@modelcontextprotocol/server-github"], env: { GITHUB_TOKEN: { kind: "env", text: "${GITHUB_TOKEN}" } } },
  }]);
  expect(onCreated).toHaveBeenCalledWith(1);
});

it("requests OAuth detection only for Streamable HTTP when creating connectors from JSON", async () => {
  const remote: ParsedMcpServer = { name: "docs", server: { type: "remote", url: "https://docs.example.com/mcp", transport: "streamable_http", headers: {} } };
  const { dialog, sent } = mount({ parsed: [remote, PARSED[1]] });
  type(field(dialog), "{}");
  await submit(dialog);
  await submit(dialog);
  expect(sent.slice(1)).toEqual([
    { type: "create_connector", name: "docs", server: remote.server, detect_oauth: true },
    { type: "create_connector", name: "linear", server: PARSED[1].server },
  ]);
});

it("stops at a refusal, and reads the JSON again so what was created reads as taken", async () => {
  const { dialog, sent, onCreated } = mount({ refuseCreate: "linear" });
  type(field(dialog), "{}");
  await submit(dialog);
  await submit(dialog);
  expect(sent.map((body) => body.type)).toEqual(["parse_mcp_json", "create_connector", "create_connector", "parse_mcp_json"]);
  expect(onCreated).not.toHaveBeenCalled();
});

it("says under the field when the text is not MCP JSON, or is blank, without leaving the first step", async () => {
  const { dialog, sent } = mount();
  await submit(dialog);
  expect(dialog.textContent).toContain(messageText("en", "settings.extensions.mcpJson.textRequired"));
  expect(sent).toEqual([]);
  type(field(dialog), "nope");
  await submit(dialog);
  expect(dialog.textContent).toContain("This is not MCP JSON.");
  expect(field(dialog)).toBeDefined();
});

it("fills the field with the file chosen on this computer", async () => {
  const { dialog } = mount();
  const input = dialog.querySelector<HTMLInputElement>('input[type="file"]')!;
  const file = new File(['{"mcpServers": {"a": {"command": "a"}}}'], "mcp.json", { type: "application/json" });
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  await settle();
  expect(field(dialog).value).toBe('{"mcpServers": {"a": {"command": "a"}}}');
});

it("says under the field when the JSON holds no server, without leaving the first step", async () => {
  const { dialog } = mount({ parsed: [] });
  type(field(dialog), "{}");
  await submit(dialog);
  expect(dialog.textContent).toContain(messageText("en", "settings.extensions.mcpJson.none"));
  expect(field(dialog).value).toBe("{}");
  expect(button(dialog, "Back")).toBeUndefined();
});

it("shows a server of a type this build does not know as skipped, not chosen and not created", async () => {
  const unknown = { name: "future", server: { type: "container", image: "x" } } as unknown as ParsedMcpServer;
  const { dialog, sent } = mount({ parsed: [unknown, { name: "ok", server: { type: "local", command: "ok", args: [], env: {} } }] });
  type(field(dialog), "{}");
  await submit(dialog);
  const future = rows(dialog).find((row) => row.textContent?.includes("future"))!;
  expect(future.textContent).toContain("Skipped");
  expect(checkbox(future).checked).toBe(false);
  expect(button(dialog, "Create 1 connector")).toBeDefined();
  await submit(dialog);
  expect(sent.filter((body) => body.type === "create_connector").map((body) => (body as { name: string }).name)).toEqual(["ok"]);
});
