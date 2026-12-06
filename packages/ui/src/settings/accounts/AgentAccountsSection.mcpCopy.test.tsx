// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import type { AccountMcpInventory, ClientRequestBody, LocalMcpServer } from "../../protocol";
import { errorAlerts } from "../../components/alerts/errorAlerts";
import { daemonError } from "../../test/daemonError";
import { withoutIsolates } from "../../test/dom";
import { readMcpInventory, request, showNotice } from "./agentAccountsSectionTestState";
import { mount, openMcpOf } from "./agentAccountsSectionTestSupport";

vi.mock("../../components/icons/AgentIcon", async (importOriginal) => (await import("./agentAccountsSectionTestState")).agentIconStandIn(await importOriginal()));
vi.mock("../../components/text/FadeOverflow", async () => ({ FadeOverflow: (await import("./agentAccountsSectionTestState")).FadeOverflowStandIn }));
vi.mock("../../components/text/MarkedPath", async () => ({ MarkedPath: (await import("./agentAccountsSectionTestState")).MarkedPathStandIn }));
vi.mock("../useSectionRefocus", async (importOriginal) => (await import("./agentAccountsSectionTestState")).sectionRefocusStandIn(await importOriginal()));
vi.mock("../../components/form/OptionSelect", async () => ({ OptionSelect: (await import("./agentAccountsSectionTestState")).OptionSelectStandIn }));

const serverOf = (patch: Partial<LocalMcpServer>): LocalMcpServer => ({
  name: "files", origin: null, plugin: null, sign_in: "not_needed", runtime: "running", runtime_message: null, tool_count: 3, oauth_sign_in: false, copyable: true, ...patch,
});

const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await act(async () => {});
};
const button = (root: ParentNode, text: string) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((element) => (element.querySelector(".app-button__content") ?? element).textContent === text);
const dialogs = () => [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')];

/** A Codex account's Connectors and MCP dialog with `servers` read. */
async function openWithServers(servers: LocalMcpServer[]) {
  readMcpInventory.mockImplementationOnce(async () => ({ type: "account_mcp_inventory_read", id: null, inventory: { agent: "codex", account: "codex-work", read_at: Date.now(), connectors: [], servers, unavailable: null } satisfies AccountMcpInventory }));
  const { container } = mount("Codex");
  const dialog = await openMcpOf(container, "codex-work");
  await settle();
  return dialog;
}

it("offers Copy to Connectors on a server the user configured whose definition can be read, and on no other", async () => {
  const dialog = await openWithServers([
    serverOf({ name: "files" }),
    serverOf({ name: "docs", plugin: "docs-plugin", copyable: false }),
    serverOf({ name: "remote", origin: "https://mcp.example.com/mcp", copyable: false }),
  ]);
  const copies = [...dialog.querySelectorAll<HTMLButtonElement>("button")].filter((element) => element.textContent === "Copy to Connectors");
  expect(copies.map((element) => withoutIsolates(element.getAttribute("aria-label")))).toEqual(["Copy to Connectors: files"]);
});

it("reads the server's definition, opens the connector editor filled in with it, and creates the connector", async () => {
  const sent: ClientRequestBody[] = [];
  request.mockImplementation(async (body: ClientRequestBody) => {
    sent.push(body);
    if (body.type === "read_account_mcp_server") return { type: "account_mcp_server_read", id: null, definition: { type: "local", command: "node", args: ["server.js"], env: { TOKEN: { kind: "plain", text: "abc" } } } };
    if (body.type === "create_connector") return { type: "connector_created", id: null, extension: { id: "ext-files", kind: "connector", origin: "import", name: body.name, skills: [], auto_update: false, enabled: true, created_at: 1, current_version: "v", versions: [] } };
    return {};
  });
  const dialog = await openWithServers([serverOf({ name: "files" })]);
  await act(async () => button(dialog, "Copy to Connectors")!.click());
  await settle();
  expect(sent.filter((body) => body.type === "read_account_mcp_server")).toEqual([{ type: "read_account_mcp_server", agent: "codex", account: "codex-work", server: "files" }]);
  const editor = dialogs().at(-1)!;
  expect(editor.querySelector("h2")?.textContent).toBe("New connector");
  expect(withoutIsolates(editor.textContent)).toContain("A copy of files from this account’s configuration.");
  await act(async () => editor.querySelector("form")!.requestSubmit());
  await settle();
  expect(sent.filter((body) => body.type === "create_connector")).toEqual([{ type: "create_connector", name: "files", server: { type: "local", command: "node", args: ["server.js"], env: { TOKEN: { kind: "plain", text: "abc" } } } }]);
  expect(showNotice).toHaveBeenCalledWith("Created ⁨files⁩ on the Connectors tab");
  expect(dialogs()).toHaveLength(1);
});

it("raises the error alert when the definition cannot be read, and opens no editor", async () => {
  const report = vi.spyOn(errorAlerts, "report");
  request.mockImplementation(async (body: ClientRequestBody) => {
    if (body.type === "read_account_mcp_server") throw daemonError("account_mcp_server_unreadable", { server: "files" });
    return {};
  });
  const dialog = await openWithServers([serverOf({ name: "files" })]);
  await act(async () => button(dialog, "Copy to Connectors")!.click());
  await settle();
  expect(report).toHaveBeenCalledWith(expect.objectContaining({ title: "Could not read the server’s definition" }));
  expect(dialogs()).toHaveLength(1);
});
