// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import type { ConnectorServer, ExtensionPackage, PluginServer } from "../protocol";
import type { ExtensionChangeEvent } from "../store";
import { fakeTimers } from "../test/clock";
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

const pluginOf = (servers: PluginServer[]): ExtensionPackage => ({
  id: "p1",
  kind: "plugin",
  origin: "marketplace",
  name: "docs-writer",
  skills: [],
  auto_update: false,
  enabled: true,
  created_at: 1,
  current_version: "v1",
  versions: [],
  servers: servers.map((server) => server.name),
  plugin_servers: servers,
});
const indexServer: PluginServer = {
  name: "docs-index",
  revision: 0,
  definition: { type: "local", command: "node", args: ["${ROOT}"], env: {} },
  named_variables: [{ name: "ROOT", places: ["args"] }],
  missing_variables: ["ROOT"],
};
const wikiServer: PluginServer = { name: "wiki", revision: 1, definition: { type: "remote", url: "https://wiki.example.com/mcp", transport: "streamable_http", headers: {} }, oauth: {}, sign_in: { state: "signed_out" } };

describe("the fixture daemon's plugin servers and connection tests", () => {
  it("gives a plugin server values, moving its revision and the variables it still misses", async () => {
    const { daemon, heard } = daemonOf([pluginOf([indexServer])]);
    await daemon.request({ type: "update_plugin_server", extension: "p1", server: "docs-index", variables: { ROOT: { kind: "plain", text: "/docs" } }, env: { TOKEN: { kind: "secret", value: "x" } }, base_revision: 0 });
    expect(heard.at(-1)).toMatchObject({ type: "extension_list", extensions: [{ plugin_servers: [{ name: "docs-index", revision: 1, variables: { ROOT: { kind: "plain", text: "/docs" } }, env: { TOKEN: { kind: "secret", set: true } } }] }] });
    expect(JSON.stringify(heard.at(-1))).not.toContain("missing_variables");
    await daemon.request({ type: "update_plugin_server", extension: "p1", server: "docs-index", variables: {}, env: {} });
    const listed = await daemon.request({ type: "list_extensions" });
    expect(listed.type === "extension_list" && listed.extensions[0]?.plugin_servers?.[0]).toMatchObject({ revision: 2 });
    expect(JSON.stringify(listed)).toContain("missing_variables");
  });

  it("refuses a save that names a revision the server has left, after another client's change is in", async () => {
    const { daemon, heard } = daemonOf([pluginOf([indexServer])], { extensions: { packages: [pluginOf([indexServer])], pluginServerChangedElsewhere: { "p1/docs-index": { variables: { ROOT: { kind: "plain", text: "/elsewhere" } } } } } });
    await expect(daemon.request({ type: "update_plugin_server", extension: "p1", server: "docs-index", variables: {}, base_revision: 0 })).rejects.toMatchObject({ code: "plugin_server_changed" });
    expect(heard.at(-1)).toMatchObject({ type: "extension_list", extensions: [{ plugin_servers: [{ revision: 1, variables: { ROOT: { text: "/elsewhere" } } }] }] });
  });

  it("turns a plugin server's sign-in on and off, and refuses an unknown server", async () => {
    const { daemon } = daemonOf([pluginOf([indexServer])]);
    await daemon.request({ type: "update_plugin_server", extension: "p1", server: "docs-index", oauth: null });
    await expect(daemon.request({ type: "update_plugin_server", extension: "p1", server: "gone" })).rejects.toMatchObject({ code: "unknown_extension" });
    await expect(daemon.request({ type: "sign_in_connector", extension: "p1", server: "docs-index" })).rejects.toMatchObject({ code: "connector_invalid" });
  });

  it("signs in to and out of a plugin's server, naming the server in the run it ends", async () => {
    const { daemon, heard } = daemonOf([pluginOf([wikiServer])]);
    const started = (await daemon.request({ type: "sign_in_connector", extension: "p1", server: "wiki" })) as { run: number; server?: string };
    expect(started.server).toBe("wiki");
    expect(heard.at(-1)).toMatchObject({ type: "extension_list", extensions: [{ plugin_servers: [{ sign_in: { waiting_run: started.run } }] }] });
    await daemon.request({ type: "cancel_connector_sign_in", extension: "p1", server: "wiki" });
    expect(heard.at(-1)).toEqual({ type: "connector_sign_in_ended", extension: "p1", server: "wiki", run: started.run, outcome: "cancelled" });
    await daemon.request({ type: "sign_out_connector", extension: "p1", server: "wiki" });
    expect(heard.at(-1)).toMatchObject({ extensions: [{ plugin_servers: [{ sign_in: { state: "signed_out" } }] }] });
  });

  it("tests a connector or a plugin's server, answering the staged result or a connection, and lists it", async () => {
    const extensions = { packages: [connectorOf("c1", "files", local), pluginOf([indexServer])], connectionTests: { c1: { result: "unreachable" as const, message: "refused" } } };
    const { daemon, heard } = daemonOf([], { extensions });
    await expect(daemon.request({ type: "test_connector", extension: "c1" })).resolves.toMatchObject({ type: "connector_tested", extension: "c1", connection: { result: "unreachable", message: "refused" } });
    await expect(daemon.request({ type: "test_connector", extension: "p1", server: "docs-index" })).resolves.toMatchObject({ type: "connector_tested", server: "docs-index", connection: { result: "connected", tools: 3 } });
    expect(heard.at(-1)).toMatchObject({ extensions: [{ connection: { result: "unreachable" } }, { plugin_servers: [{ connection: { result: "connected" } }] }] });
    await expect(daemon.request({ type: "test_connector", extension: "p1", server: "gone" })).rejects.toMatchObject({ code: "unknown_extension" });
  });

  it("refuses the test of a server staged as refused, and leaves what it listed", async () => {
    const refusal = { code: "internal_error", params: { detail: "the connection test did not finish" }, message: "the connection test did not finish" };
    const { daemon, heard } = daemonOf([], { extensions: { packages: [connectorOf("c1", "files", local), connectorOf("c2", "other", local)], testRefused: { c1: refusal } } });
    await expect(daemon.request({ type: "test_connector", extension: "c1" })).rejects.toMatchObject({ code: refusal.code, params: refusal.params });
    expect(heard).toHaveLength(0);
    await expect(daemon.request({ type: "test_connector", extension: "c2" })).resolves.toMatchObject({ type: "connector_tested", extension: "c2" });
    expect(heard).toHaveLength(1);
  });

  it("never answers a test while one is staged as pending", async () => {
    const { daemon } = daemonOf([], { extensions: { packages: [connectorOf("c1", "files", local)], testPending: true } });
    const outcome = await Promise.race([daemon.request({ type: "test_connector", extension: "c1" }).then(() => "answered"), new Promise((resolve) => setTimeout(() => resolve("pending"), 20))]);
    expect(outcome).toBe("pending");
  });
});

describe("the fixture daemon's import sources", () => {
  const extensions = {
    importable: { "/Users/dev/Downloads/pr-summary": { kind: "skill" as const, name: "pr-summary", description: "Summarizes a pull request." } },
    collections: {
      "acme/agent-skills": { skills: [{ path: "skills/pdf", name: "pdf", description: "Fills PDF forms." }, { path: "skills/xlsx", name: "xlsx" }], marketplace: true },
      "acme/agent-plugins": { marketplace: true },
    },
  };

  it("inspects a path as the one package it holds, and a collection as its skills and whether it is a marketplace", async () => {
    const { daemon } = daemonOf([], { extensions });
    await expect(daemon.request({ type: "inspect_extension_source", source: "/Users/dev/Downloads/pr-summary" })).resolves.toMatchObject({ type: "extension_source_inspected", package: { kind: "skill", name: "pr-summary" }, skills: [], marketplace: false });
    await expect(daemon.request({ type: "inspect_extension_source", source: " acme/agent-skills " })).resolves.toMatchObject({ skills: [{ path: "skills/pdf" }, { path: "skills/xlsx" }], marketplace: true });
    const plugins = await daemon.request({ type: "inspect_extension_source", source: "acme/agent-plugins" });
    expect(plugins).toMatchObject({ skills: [], marketplace: true });
    expect(plugins.type === "extension_source_inspected" && plugins.package).toBeUndefined();
    await expect(daemon.request({ type: "inspect_extension_source", source: "./skills" })).rejects.toMatchObject({ code: "path_not_absolute" });
    await expect(daemon.request({ type: "inspect_extension_source", source: "acme/unknown" })).rejects.toMatchObject({ code: "extension_marketplace_fetch_failed", params: { source: "acme/unknown" } });
    await expect(daemon.request({ type: "inspect_extension_source", source: "/nowhere" })).rejects.toMatchObject({ code: "path_not_found" });
  });

  it("imports the chosen skills of a collection as skill packages with the default rule, broadcasting the library", async () => {
    const { daemon, heard } = daemonOf([], { extensions });
    const reply = await daemon.request({ type: "import_extension_skills", source: "acme/agent-skills", skills: ["skills/xlsx", "skills/pdf"] });
    expect(reply).toMatchObject({ type: "extension_skills_imported", extensions: [{ kind: "skill", origin: "import", name: "xlsx" }, { kind: "skill", origin: "import", name: "pdf", description: "Fills PDF forms." }] });
    expect(heard.at(-1)).toMatchObject({ type: "extension_list", extensions: [{ name: "xlsx" }, { name: "pdf" }] });
    const id = reply.type === "extension_skills_imported" ? reply.extensions[0]!.id : "";
    await expect(daemon.request({ type: "get_extension_rules", extension: id })).resolves.toMatchObject({ rules: [{ session_kinds: "both" }] });
  });

  it("refuses a skill the source does not hold, importing none, and a source that holds no skills", async () => {
    const { daemon } = daemonOf([], { extensions });
    await expect(daemon.request({ type: "import_extension_skills", source: "acme/agent-skills", skills: ["skills/pdf", "skills/gone"] })).rejects.toMatchObject({ code: "path_not_found", params: { path: "skills/gone" } });
    await expect(daemon.request({ type: "list_extensions" })).resolves.toMatchObject({ extensions: [] });
    await expect(daemon.request({ type: "import_extension_skills", source: "acme/elsewhere", skills: ["skills/pdf"] })).rejects.toMatchObject({ code: "path_not_found" });
  });
});

describe("the fixture daemon's pasted connector sign-in callbacks", () => {
  const CALLBACK = { scheme: "http", host: "127.0.0.1", port: 33418, path: "/oauth/callback" };
  const PASTED = "http://localhost:33418/oauth/callback?code=c&state=s";
  const linear = connectorOf("c1", "linear", remote, { connector_sign_in: { state: "signed_out" } });
  const submit = (daemon: FixtureDaemon, address: string, server?: string) => daemon.request({ type: "submit_connector_sign_in_callback", extension: "c1", ...(server !== undefined && { server }), address });
  /** A daemon with `extensions` staged as given, and the events it broadcast. */
  const staged = (extensions: Partial<NonNullable<Fixture["extensions"]>> = { signInCallback: CALLBACK }) => {
    const daemon = createFixtureDaemon({ extensions: { packages: [linear], ...extensions } });
    const heard: ExtensionChangeEvent[] = [];
    daemon.onExtensionChange?.((event) => heard.push(event));
    return { daemon, heard };
  };

  it("answers a sign-in with the staged callback, or with none where none is staged", async () => {
    expect(await staged().daemon.request({ type: "sign_in_connector", extension: "c1" })).toMatchObject({ type: "connector_sign_in_started", callback: CALLBACK });
    const plain = await staged({}).daemon.request({ type: "sign_in_connector", extension: "c1" });
    expect(plain).toMatchObject({ type: "connector_sign_in_started" });
    expect("callback" in plain).toBe(false);
  });

  it("refuses an address for a sign-in that is not waiting, one that is not an http loopback address and one that is not the callback's", async () => {
    const { daemon } = staged();
    await expect(submit(daemon, PASTED)).rejects.toMatchObject({ code: "connector_sign_in_not_running" });
    await daemon.request({ type: "sign_in_connector", extension: "c1" });
    await expect(submit(daemon, "http://example.com:33418/oauth/callback")).rejects.toMatchObject({ code: "sign_in_callback_not_loopback" });
    await expect(submit(daemon, "http://localhost:33418/elsewhere")).rejects.toMatchObject({ code: "sign_in_callback_mismatch" });
    const unstaged = staged({});
    await unstaged.daemon.request({ type: "sign_in_connector", extension: "c1" });
    await expect(submit(unstaged.daemon, PASTED)).rejects.toMatchObject({ code: "sign_in_callback_mismatch" });
  });

  it("answers ack for an address of the callback, and the sign-in succeeds shortly after", async () => {
    fakeTimers();
    const { daemon, heard } = staged();
    const started = (await daemon.request({ type: "sign_in_connector", extension: "c1" })) as { run: number };
    await expect(submit(daemon, ` ${PASTED} `)).resolves.toMatchObject({ type: "ack" });
    expect(heard.at(-1)).not.toMatchObject({ type: "connector_sign_in_ended" });
    await vi.runOnlyPendingTimersAsync();
    expect(heard.at(-1)).toEqual({ type: "connector_sign_in_ended", extension: "c1", run: started.run, outcome: "succeeded" });
    expect(heard.at(-2)).toMatchObject({ type: "extension_list", extensions: [{ connector_sign_in: { state: "signed_in" } }] });
    // Nothing waits any more.
    await expect(submit(daemon, PASTED)).rejects.toMatchObject({ code: "connector_sign_in_not_running" });
  });

  it("keeps the sign-in waiting where the scenario stages an ack, and answers the failure it stages", async () => {
    fakeTimers();
    const kept = staged({ signInCallback: CALLBACK, signInCallbackAnswer: "ack" });
    await kept.daemon.request({ type: "sign_in_connector", extension: "c1" });
    await expect(submit(kept.daemon, PASTED)).resolves.toMatchObject({ type: "ack" });
    await vi.runOnlyPendingTimersAsync();
    expect(kept.heard.some((event) => event.type === "connector_sign_in_ended")).toBe(false);
    const refused = staged({ signInCallback: CALLBACK, signInCallbackAnswer: { code: "sign_in_callback_not_answered", params: {}, message: "nothing answered" } });
    await refused.daemon.request({ type: "sign_in_connector", extension: "c1" });
    await expect(submit(refused.daemon, PASTED)).rejects.toMatchObject({ code: "sign_in_callback_not_answered" });
  });
});
