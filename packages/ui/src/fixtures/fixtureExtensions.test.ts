// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import type { ConnectorServer, ExtensionPackage } from "../protocol";
import type { ExtensionChangeEvent } from "../store";
import { createFixtureDaemon } from "./fixtureDaemon";
import type { FixtureDaemon } from "./fixtureDaemon";
import type { Fixture } from "./fixture";

const connectorOf = (id: string, name: string, connector: ConnectorServer, extra: Partial<ExtensionPackage> = {}): ExtensionPackage => ({
  id,
  kind: "connector",
  origin: "created",
  name,
  skills: [],
  auto_update: false,
  enabled: true,
  created_at: 1,
  current_version: "",
  versions: [],
  connector,
  ...extra,
});
const local: ConnectorServer = { type: "local", command: "npx", args: ["-y", "server"], env: {} };
const remote: ConnectorServer = { type: "remote", url: "https://mcp.example.com/mcp", transport: "streamable_http", headers: {}, oauth: {} };

/** A daemon over `packages`, with the extension changes it broadcast collected as they are delivered. */
function daemonOf(packages: ExtensionPackage[], extra: Partial<Fixture> = {}): { daemon: FixtureDaemon; heard: ExtensionChangeEvent[] } {
  const daemon = createFixtureDaemon({ extensions: { packages }, ...extra });
  const heard: ExtensionChangeEvent[] = [];
  daemon.onExtensionChange?.((event) => heard.push(event));
  return { daemon, heard };
}

describe("the fixture daemon's connectors", () => {
  it("creates a connector with its secrets as set or not set, broadcasting the library before the reply", async () => {
    const { daemon, heard } = daemonOf([]);
    const reply = await daemon.request({
      type: "create_connector",
      name: "linear",
      description: "Issues",
      server: { type: "remote", url: "https://mcp.linear.app/mcp", transport: "streamable_http", headers: { Authorization: { kind: "secret", value: "x" }, "X-Empty": { kind: "secret" } }, oauth: { client_id: "abc", client_secret: { kind: "secret", value: "s" } } },
    });
    expect(reply).toMatchObject({ type: "connector_created", extension: { kind: "connector", origin: "created", name: "linear", description: "Issues", connector_sign_in: { state: "signed_out" } } });
    expect(reply.type === "connector_created" && reply.extension.connector).toMatchObject({ headers: { Authorization: { kind: "secret", set: true }, "X-Empty": { kind: "secret", set: false } }, oauth: { client_id: "abc", client_secret: { kind: "secret", set: true } } });
    expect(heard).toMatchObject([{ type: "extension_list", extensions: [{ name: "linear" }] }]);
  });

  it("refuses a name a connector cannot have, or one taken without regard to case", async () => {
    const { daemon } = daemonOf([connectorOf("c1", "linear", local)]);
    await expect(daemon.request({ type: "create_connector", name: "bad name", server: { type: "local", command: "x" } })).rejects.toMatchObject({ code: "connector_invalid", params: { field: "name" } });
    await expect(daemon.request({ type: "create_connector", name: "octoboard", server: { type: "local", command: "x" } })).rejects.toMatchObject({ code: "connector_invalid" });
    await expect(daemon.request({ type: "create_connector", name: "Linear", server: { type: "local", command: "x" } })).rejects.toMatchObject({ code: "extension_name_taken" });
  });

  it("updates a connector, keeping a secret sent as set and its sign-in unless the address changes", async () => {
    const signed = connectorOf("c1", "linear", { ...remote, headers: { Authorization: { kind: "secret", set: true } } }, { connector_sign_in: { state: "signed_in", signed_in_at: 5 } });
    const { daemon } = daemonOf([signed]);
    await daemon.request({ type: "update_connector", extension: "c1", description: "Issues", server: { type: "remote", url: "https://mcp.example.com/mcp", transport: "streamable_http", headers: { Authorization: { kind: "secret", set: true } }, oauth: {} } });
    const listed = await daemon.request({ type: "list_extensions" });
    expect(listed.type === "extension_list" && listed.extensions[0]).toMatchObject({ description: "Issues", connector: { headers: { Authorization: { set: true } } }, connector_sign_in: { state: "signed_in" } });
    await daemon.request({ type: "update_connector", extension: "c1", server: { type: "remote", url: "https://other.example.com/mcp", transport: "streamable_http", oauth: {} } });
    const moved = await daemon.request({ type: "list_extensions" });
    expect(moved.type === "extension_list" && moved.extensions[0]?.connector_sign_in).toEqual({ state: "signed_out" });
  });

  it("lets another client change a connector on the first save, refusing the stale revision and broadcasting the change", async () => {
    const held = connectorOf("c1", "linear", local, { connector_revision: 3 });
    const { daemon, heard } = daemonOf([held], { extensions: { packages: [held], connectorChangedElsewhere: { c1: { description: "Changed elsewhere" } } } });
    await expect(daemon.request({ type: "update_connector", extension: "c1", description: "Mine", base_revision: 3 })).rejects.toMatchObject({ code: "connector_changed" });
    const listed = await daemon.request({ type: "list_extensions" });
    expect(listed.type === "extension_list" && listed.extensions[0]).toMatchObject({ description: "Changed elsewhere", connector_revision: 4 });
    expect(heard).toHaveLength(1);
    await daemon.request({ type: "update_connector", extension: "c1", description: "Mine", base_revision: 4 });
    expect(heard).toHaveLength(2);
  });

  it("reads an MCP JSON as the daemon does: servers to create, and those it skips with the reason", async () => {
    const { daemon } = daemonOf([connectorOf("c1", "linear", local)]);
    const text = JSON.stringify({ mcpServers: { github: { command: "npx", args: ["-y", "gh"], env: { TOKEN: "${GH_TOKEN}" } }, Linear: { url: "https://x.example.com/mcp" }, socket: { type: "ws", url: "wss://x" }, "bad name": { command: "x" }, broken: { command: "x", args: "no" } } });
    const reply = await daemon.request({ type: "parse_mcp_json", text });
    expect(reply).toMatchObject({
      type: "mcp_json_parsed",
      servers: [
        { name: "github", server: { type: "local", env: { TOKEN: { kind: "env", text: "${GH_TOKEN}" } } } },
        { name: "Linear", skip: { reason: "name_taken" } },
        { name: "socket", skip: { reason: "unsupported_transport" } },
        { name: "bad name", skip: { reason: "name_invalid" } },
        { name: "broken", skip: { reason: "invalid_field", field: "args" } },
      ],
    });
  });

  it("refuses text that is not an MCP JSON", async () => {
    const { daemon } = daemonOf([]);
    for (const text of ["{ not json", "[]", '{"mcpServers": {"a": 1}}']) await expect(daemon.request({ type: "parse_mcp_json", text })).rejects.toMatchObject({ code: "mcp_json_invalid" });
  });

  it("starts a sign-in that waits until it is cancelled, the listing without it before the end, and signs out", async () => {
    const { daemon, heard } = daemonOf([connectorOf("c1", "linear", remote, { connector_sign_in: { state: "signed_out" } }), connectorOf("c2", "files", local)]);
    await expect(daemon.request({ type: "sign_in_connector", extension: "c2" })).rejects.toMatchObject({ code: "connector_invalid", params: { field: "oauth" } });
    await expect(daemon.request({ type: "cancel_connector_sign_in", extension: "c1" })).rejects.toMatchObject({ code: "connector_sign_in_not_running" });
    const started = await daemon.request({ type: "sign_in_connector", extension: "c1" });
    expect(started).toMatchObject({ type: "connector_sign_in_started", run: expect.any(Number), authorization_url: expect.stringContaining("https://mcp.example.com/") });
    // The listing names the run that waits while it does, and no longer once it is cancelled.
    expect(heard.at(-1)).toMatchObject({ type: "extension_list", extensions: [{ connector_sign_in: { state: "signed_out", waiting_run: (started as { run: number }).run } }, {}] });
    await daemon.request({ type: "cancel_connector_sign_in", extension: "c1" });
    expect(heard.at(-1)).toEqual({ type: "connector_sign_in_ended", extension: "c1", run: (started as { run: number }).run, outcome: "cancelled" });
    expect(heard.at(-2)).toMatchObject({ type: "extension_list", extensions: [{ connector_sign_in: { state: "signed_out" } }, {}] });
    expect(JSON.stringify(heard.at(-2))).not.toContain("waiting_run");
    await daemon.request({ type: "sign_out_connector", extension: "c1" });
    expect(heard.at(-1)).toMatchObject({ type: "extension_list", extensions: [{ connector_sign_in: { state: "signed_out" } }, {}] });
  });

  it("replaces a waiting sign-in with a new run, ending the old run as cancelled before it answers", async () => {
    const { daemon, heard } = daemonOf([connectorOf("c1", "linear", remote, { connector_sign_in: { state: "signed_out" } })]);
    const first = (await daemon.request({ type: "sign_in_connector", extension: "c1" })) as { run: number };
    const second = (await daemon.request({ type: "sign_in_connector", extension: "c1" })) as { run: number };
    expect(second.run).not.toBe(first.run);
    // The listing names the new run, then the old run ends; none lists nothing as waiting between.
    expect(heard.at(-1)).toEqual({ type: "connector_sign_in_ended", extension: "c1", run: first.run, outcome: "cancelled" });
    expect(heard.at(-2)).toMatchObject({ type: "extension_list", extensions: [{ connector_sign_in: { waiting_run: second.run } }] });
  });

  it("holds a sign-in the listing reports as waiting, so Cancel ends that run", async () => {
    const { daemon, heard } = daemonOf([connectorOf("c1", "linear", remote, { connector_sign_in: { state: "signed_out", waiting_run: 4 } })]);
    await daemon.request({ type: "cancel_connector_sign_in", extension: "c1" });
    expect(heard.at(-1)).toEqual({ type: "connector_sign_in_ended", extension: "c1", run: 4, outcome: "cancelled" });
    expect(JSON.stringify(heard.at(-2))).not.toContain("waiting_run");
  });

  it("reads an account's server definition from the staged ones, and refuses any other", async () => {
    const { daemon } = daemonOf([], { accountMcpDefinitions: { notes: local } });
    await expect(daemon.request({ type: "read_account_mcp_server", agent: "claude", account: null, server: "notes" })).resolves.toMatchObject({ type: "account_mcp_server_read", definition: local });
    await expect(daemon.request({ type: "read_account_mcp_server", agent: "claude", account: null, server: "gone" })).rejects.toMatchObject({ code: "account_mcp_server_unreadable", params: { server: "gone" } });
  });
});
