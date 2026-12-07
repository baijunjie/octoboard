// What the connector editor edits, and how it turns into the server `create_connector` and `update_connector` take.
import type { ConnectorOAuthInput, ConnectorServer, ConnectorServerInput, ConnectorTransport, ConnectorValue, ConnectorValueInput } from "../../protocol";
import { CONNECTOR_NAME, RESERVED_CONNECTOR_NAME } from "../../values/connectorName";
import { knownValues } from "../../values/knownValue";
import { isKnownServer } from "./connectorWords";

/** How a value of an environment variable or a request header is kept: as written, with its `${VAR}` references filled
 * in from the launch's environment, or in the system's credential store. */
export type ValueKind = "plain" | "env" | "secret";

export const VALUE_KINDS: readonly ValueKind[] = ["plain", "env", "secret"];

/** One environment variable or request header as the editor holds it. */
export interface EntryDraft {
  /** The entry's identity for the list, never sent. */
  key: string;
  name: string;
  kind: ValueKind;
  /** The plain or `${VAR}` text, or for a secret the new value typed (blank keeps or leaves it unset). */
  text: string;
  /** A secret the connector already holds is set and not cleared: kept unless a new value is typed (Replace). It is kept
   * only under the name it was stored under (`storedName`): see `holdsStored`. */
  stored: boolean;
  /** The name the stored secret is kept under; blank for an entry that holds none. */
  storedName: string;
  /** Replace was pressed on a stored secret: a new value is typed in its place. */
  replacing: boolean;
}

/** What the OAuth fields edit: whether the app signs in to the server, and the client the server's operator issued. */
export interface OAuthDraft {
  /** The remote server signs in with OAuth (streamable HTTP only). */
  oauth: boolean;
  /** The client id its operator issued; blank to register a client at each sign-in. */
  clientId: string;
  /** That client's secret, always of the secret kind; sent only with a client id. */
  clientSecret: EntryDraft;
}

export interface ConnectorDraft extends OAuthDraft {
  name: string;
  description: string;
  type: "local" | "remote";
  command: string;
  /** The arguments, one to a line. */
  args: string;
  /** The arguments the connector had and the text they were shown as: sent as they were while the text is as shown, since a
   * blank argument or one holding a line break cannot be told apart in the text. */
  keptArgs: { text: string; list: readonly string[] } | undefined;
  cwd: string;
  env: EntryDraft[];
  url: string;
  transport: ConnectorTransport;
  headers: EntryDraft[];
}

let nextKey = 0;

/** A new, blank entry. */
export function blankEntry(): EntryDraft {
  nextKey += 1;
  return { key: `entry-${nextKey}`, name: "", kind: "plain", text: "", stored: false, storedName: "", replacing: false };
}

const isKnownTransport = knownValues<ConnectorTransport>({ streamable_http: true, sse: true });

/** The entry named `name` holding `value`, as the editor holds it; a value of a kind this build does not know is held as an
 * unset secret, so that saving cannot write a guess in its place. */
export function entryOf(name: string, value: ConnectorValue | undefined, scope: "env" | "header" | "variable"): EntryDraft {
  // Keyed by the name it is stored under, so that rebuilding the draft from the same record keeps every card mounted.
  const entry = { ...blankEntry(), key: `${scope}:${name}`, name };
  if (value?.kind === "plain" || value?.kind === "env") return { ...entry, kind: value.kind, text: value.text };
  const stored = value?.kind === "secret" && value.set;
  return { ...entry, kind: "secret", stored, storedName: stored ? name : "" };
}

/** The entries of a server's map, as the editor holds them. */
function entriesOf(values: Record<string, ConnectorValue | undefined>, scope: "env" | "header"): EntryDraft[] {
  return Object.entries(values).map(([name, value]) => entryOf(name, value, scope));
}

/** A blank draft for a new connector. */
export function blankDraft(): ConnectorDraft {
  return {
    name: "",
    description: "",
    type: "local",
    command: "",
    args: "",
    keptArgs: undefined,
    cwd: "",
    env: [],
    url: "",
    transport: "streamable_http",
    headers: [],
    oauth: false,
    clientId: "",
    clientSecret: { ...blankEntry(), kind: "secret" },
  };
}

/** The draft of a connector named `name` whose server is `server` (a stored one, one read from an MCP JSON, or a copy of an
 * account's server). */
export function draftOf(name: string, description: string | undefined, server: ConnectorServer): ConnectorDraft {
  const draft = { ...blankDraft(), name, description: description ?? "" };
  // A kind of server this build does not know is never edited; the blank draft keeps this total.
  if (!isKnownServer(server)) return draft;
  if (server.type === "local") {
    const args = server.args.join("\n");
    return { ...draft, type: "local", command: server.command, args, keptArgs: { text: args, list: server.args }, cwd: server.cwd ?? "", env: entriesOf(server.env, "env") };
  }
  const { oauth } = server;
  return {
    ...draft,
    type: "remote",
    url: server.url,
    transport: isKnownTransport(server.transport) ? server.transport : "streamable_http",
    headers: entriesOf(server.headers, "header"),
    oauth: oauth !== undefined,
    clientId: oauth?.client_id ?? "",
    clientSecret: { ...draft.clientSecret, stored: oauth?.client_secret?.kind === "secret" && oauth.client_secret.set },
  };
}

/** Whether the entry's secret is still the one the connector stores: not cleared, and not renamed, as a secret is kept
 * under its entry's name. A client secret has no name to change. */
export function holdsStored(entry: EntryDraft): boolean {
  return entry.stored && entry.name === entry.storedName;
}

/** The value `entry` holds, as the daemon takes it: a stored secret not replaced, cleared or renamed is kept (`set: true`). */
export function valueOf(entry: EntryDraft): ConnectorValueInput {
  if (entry.kind !== "secret") return { kind: entry.kind, text: entry.text };
  const held = holdsStored(entry);
  if ((!held || entry.replacing) && entry.text !== "") return { kind: "secret", value: entry.text };
  return { kind: "secret", set: held };
}

function valuesOf(entries: readonly EntryDraft[]): Record<string, ConnectorValueInput> {
  return Object.fromEntries(entries.map((entry) => [entry.name, valueOf(entry)]));
}

/** The server `draft` describes, as the daemon takes it: a stored secret not replaced, cleared or renamed is kept
 * (`set: true`), a typed one sent as its value. The arguments are those the connector had while their text is as it was
 * shown, else the draft's non-blank lines. */
export function serverInput(draft: ConnectorDraft): ConnectorServerInput {
  if (draft.type === "local") {
    const args = draft.keptArgs?.text === draft.args ? [...draft.keptArgs.list] : draft.args.split("\n").filter((line) => line.trim() !== "");
    return { type: "local", command: draft.command, args, env: valuesOf(draft.env), ...(draft.cwd !== "" && { cwd: draft.cwd }) };
  }
  return { type: "remote", url: draft.url, transport: draft.transport, headers: valuesOf(draft.headers), ...(draft.oauth && draft.transport === "streamable_http" && { oauth: oauthInput(draft) }) };
}

/** How the remote server of `draft` signs in with OAuth: its client id where one is given, and that client's secret where
 * it is kept or typed (left out, a secret the connector held is removed). */
export function oauthInput(draft: OAuthDraft): ConnectorOAuthInput {
  const clientId = draft.clientId;
  if (clientId === "") return {};
  const secret = draft.clientSecret;
  const kept = holdsStored(secret) || secret.text !== "";
  return { client_id: clientId, ...(kept && { client_secret: valueOf(secret) }) };
}

/** An environment variable's name: letters, digits and `_`, not starting with a digit. */
export const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;
/** A request header's name: an HTTP token. */
export const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/u;

/** A remote server's URL: `http` or `https` with a host. */
const CONNECTOR_URL = /^https?:\/\/[^/\s]\S*$/iu;

/** What is wrong with a connector's `name`: blank, ill-formed, or the reserved one (compared without regard to case). */
export function nameProblem(name: string): "nameRequired" | "nameInvalid" | "nameReserved" | undefined {
  if (name === "") return "nameRequired";
  if (!CONNECTOR_NAME.test(name)) return "nameInvalid";
  if (name.toLowerCase() === RESERVED_CONNECTOR_NAME) return "nameReserved";
  return undefined;
}

/** Whether `url` is one a remote connector can have. */
export function isConnectorUrl(url: string): boolean {
  return CONNECTOR_URL.test(url);
}

/** What is wrong with the name of the entry of `entries` at `index`, by its rule `pattern`: blank, ill-formed, or one an
 * earlier entry has. A secret with no value is no problem: it is a secret that is not set. */
export function entryProblem(entries: readonly EntryDraft[], index: number, pattern: RegExp): "nameRequired" | "nameInvalid" | "nameRepeated" | undefined {
  const name = entries[index]!.name;
  // A header's name is compared without regard to case, as HTTP does; a variable's as it is.
  const same = (other: string) => (pattern === HEADER_NAME ? other.toLowerCase() === name.toLowerCase() : other === name);
  if (name === "") return "nameRequired";
  if (!pattern.test(name)) return "nameInvalid";
  if (entries.slice(0, index).some((other) => same(other.name))) return "nameRepeated";
  return undefined;
}

/** The server of a parsed MCP JSON as `create_connector` takes it, as written: its values as they are, its secrets (there
 * are none to keep) not set, and its arguments as they are. */
export function serverInputOf(server: ConnectorServer): ConnectorServerInput {
  // Deliberately unexpected: callers filter with `creatable` (`ImportMcpJsonDialog`) and never pass an unknown type.
  if (!isKnownServer(server)) throw new Error(`a server of the type ${server.type} cannot be turned into a connector`);
  const values = (held: Record<string, ConnectorValue | undefined>): Record<string, ConnectorValueInput> =>
    Object.fromEntries(Object.entries(held).map(([name, value]) => [name, value?.kind === "plain" || value?.kind === "env" ? { kind: value.kind, text: value.text } : { kind: "secret" as const, set: false }]));
  if (server.type === "local") return { type: "local", command: server.command, args: [...server.args], env: values(server.env), ...(server.cwd !== undefined && { cwd: server.cwd }) };
  const oauth = server.oauth;
  return {
    type: "remote",
    url: server.url,
    transport: isKnownTransport(server.transport) ? server.transport : "streamable_http",
    headers: values(server.headers),
    ...(oauth !== undefined && { oauth: { ...(oauth.client_id !== undefined && { client_id: oauth.client_id }) } }),
  };
}
