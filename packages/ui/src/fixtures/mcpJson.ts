// What `parse_mcp_json` makes of a text, as the daemon reads one (`apps/daemon/PROTOCOL.md`, `parse_mcp_json`): the servers
// an MCP JSON holds as connector definitions, each the definition `create_connector` would be given or the reason it would
// be skipped. Nothing is stored.
import { CONNECTOR_NAME } from "../values/connectorName";
import type { ConnectorServer, ConnectorTransport, ConnectorValue, McpJsonSkip, ParsedMcpServer } from "../protocol";

const LOCAL_TYPES = new Set(["stdio", "local"]);
const STREAMABLE_TYPES = new Set(["http", "streamable_http", "streamable-http", "streamable"]);

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

/** One value of an environment or header map: a string (a number or a boolean written as one), `${VAR}` read as an
 * environment reference and anything else as plain text; `undefined` for a value of another form. */
function valueOf(value: unknown): ConnectorValue | undefined {
  const text = typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : undefined;
  if (text === undefined) return undefined;
  return { kind: text.includes("${") ? "env" : "plain", text };
}

function valuesOf(map: unknown): Record<string, ConnectorValue> | undefined {
  if (map === undefined) return {};
  if (!isObject(map)) return undefined;
  const values: Record<string, ConnectorValue> = {};
  for (const [name, value] of Object.entries(map)) {
    const read = valueOf(value);
    if (!read) return undefined;
    values[name] = read;
  }
  return values;
}

/** What one entry of the JSON comes to: its server, or why it gives none. */
function entryOf(entry: Json): { server: ConnectorServer } | { skip: McpJsonSkip } {
  const type = String(entry.type ?? entry.transport ?? "").toLowerCase();
  const url = entry.url ?? entry.httpUrl ?? entry.serverUrl;
  const local = LOCAL_TYPES.has(type) || (type === "" && entry.command !== undefined && url === undefined);
  const remote = STREAMABLE_TYPES.has(type) || type === "sse" || (type === "" && url !== undefined);
  if (!local && !remote) return { skip: { reason: type === "" ? "no_command_or_url" : "unsupported_transport" } };
  if (local) {
    if (typeof entry.command !== "string" || entry.command.trim() === "") return { skip: { reason: "invalid_field", field: "command" } };
    const args = entry.args ?? [];
    if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string")) return { skip: { reason: "invalid_field", field: "args" } };
    const env = valuesOf(entry.env);
    if (!env) return { skip: { reason: "invalid_field", field: "env" } };
    if (entry.cwd !== undefined && typeof entry.cwd !== "string") return { skip: { reason: "invalid_field", field: "cwd" } };
    return { server: { type: "local", command: entry.command, args: args as string[], env, ...(entry.cwd !== undefined && { cwd: entry.cwd as string }) } };
  }
  if (typeof url !== "string" || !/^https?:\/\/[^/\s]\S*$/iu.test(url)) return { skip: { reason: "invalid_field", field: "url" } };
  const headers = valuesOf(entry.headers);
  if (!headers) return { skip: { reason: "invalid_field", field: "headers" } };
  const transport: ConnectorTransport = type === "sse" ? "sse" : "streamable_http";
  return { server: { type: "remote", url, transport, headers } };
}

/**
 * The servers `text` holds, in its order, or `undefined` for text that is not JSON or holds no map of servers (an object
 * holding `mcpServers`, or that map itself, each entry an object). A server whose name is taken (by `taken`, the names of
 * the library's connectors lowercased, or by an earlier server of the JSON that would be created) or ill-formed is skipped, with no definition.
 */
export function parsedMcpServers(text: string, taken: ReadonlySet<string>): ParsedMcpServer[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/u, ""));
  } catch {
    return undefined;
  }
  if (!isObject(parsed)) return undefined;
  const map = parsed.mcpServers !== undefined ? parsed.mcpServers : parsed;
  if (!isObject(map) || !Object.values(map).every(isObject)) return undefined;
  const seen = new Set(taken);
  return Object.entries(map).map(([name, entry]) => {
    const read = entryOf(entry as Json);
    const skip = !CONNECTOR_NAME.test(name)
      ? { reason: "name_invalid" as const }
      : seen.has(name.toLowerCase())
        ? { reason: "name_taken" as const }
        : "skip" in read
          ? read.skip
          : undefined;
    // As the daemon does, a skipped entry carries no definition, and only a server that would be created takes its name.
    if (skip || !("server" in read)) return { name, ...(skip && { skip }) };
    seen.add(name.toLowerCase());
    return { name, server: read.server };
  });
}
