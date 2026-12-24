// What the fixture daemon answers for the extension library: its packages, their files, their assignment rules and their
// updates, and the plugin marketplaces packages are installed from. Every change is broadcast to the window (`extension_list`,
// `extension_marketplace_list`, `extension_rules` with no `id`), as the daemon broadcasts it to every client.
import type { Agent, ConnectionCheck, LoopbackCallback, ConnectorOAuth, ConnectorOAuthInput, ConnectorServer, ConnectorSignIn, ConnectorServerInput, ConnectorValue, ConnectorValueInput, ExtensionFile, ExtensionKind, ExtensionMarketplace, ExtensionPackage, ExtensionRule, ExtensionSkill, ExtensionUpdate, InspectedSkill, MarketplacePlugin, PluginServer } from "../protocol";
import type { ExtensionChangeEvent } from "../store";
import { neverReplied, normalizedPath, type FixtureContext, type Handlers } from "./fixtureContext";
import { CONNECTOR_NAME, RESERVED_CONNECTOR_NAME } from "../values/connectorName";
import { parsedMcpServers } from "./mcpJson";
import type { FixtureError } from "./sampleFiles";
import { refusedCallbackAddress, type CallbackAnswer } from "./fixtureCallbacks";

/** One file of a package as the fixture holds it: its path below the package, and its text (none for a file that is not
 * text, whose `size` is then given, and for a recognised image its `mediaType` and base64 `data`). The directories above
 * it are listed from the paths. */
export interface ExtensionFixtureFile {
  path: string;
  content?: string;
  size?: number;
  mediaType?: string;
  data?: string;
}

/** What a source that is not one package holds: the skills it keeps below its top (as `inspect_extension_source` lists them,
 * each with the folder it sits in, which `import_extension_skills` names), and whether it is also, or only, a plugin
 * marketplace. A source with no skill and `marketplace` set is a marketplace and nothing else. */
export interface ExtensionFixtureCollection {
  skills?: readonly InspectedSkill[];
  marketplace?: boolean;
  /** The search of the source stopped on its budget, so `skills` is only what was found. */
  truncated?: boolean;
}

/** What a folder or archive on the daemon's host holds as a package, for `import_extension` and for what a marketplace's
 * plugin installs as. */
export interface ExtensionFixtureSource {
  kind: ExtensionKind;
  name: string;
  description?: string;
  version?: string;
  /** The skills a plugin holds, each with the `dir` it keeps its files in; a skill package holds its one skill. */
  skills?: readonly ExtensionSkill[];
  files?: readonly ExtensionFixtureFile[];
}

/** The extension library and its marketplaces. Without it the library is empty and nothing can be imported or added. */
export interface ExtensionsFixture {
  /** The packages, oldest first, as `list_extensions` answers. */
  packages?: readonly ExtensionPackage[];
  /** `list_extensions` is never answered (`"pending"`) or refused with this error. */
  listing?: FixtureError | "pending";
  /** Each package's assignment rules, by package id; a package left out has none. */
  rules?: Readonly<Record<string, readonly ExtensionRule[]>>;
  /** `get_extension_rules` for a package, by package id, is never answered (`"pending"`) or refused with this error, for as
   * long as the scenario runs (Try again fails again). */
  rulesReading?: Readonly<Record<string, FixtureError | "pending">>;
  /** The rules another client sets on a package, by package id, the moment this window first saves that package's rules:
   * the rules are then at a revision this window has not seen, so a save that names the revision it read is refused with
   * `extension_rules_changed`, as the daemon refuses it, and every window is told of the new rules. */
  rulesChangedElsewhere?: Readonly<Record<string, readonly ExtensionRule[]>>;
  /** What another client changes on a connector, by package id, the moment this window first saves that connector: the
   * connector is then at a revision this window has not read, so a save that names the revision it read is refused with
   * `connector_changed`, as the daemon refuses it, and every window is told of the changed connector. */
  connectorChangedElsewhere?: Readonly<Record<string, Partial<Pick<ExtensionPackage, "description" | "enabled" | "connector">>>>;
  /** What another client changes on a plugin's MCP server, by `<plugin id>/<server name>`, the moment this window first saves
   * that server's values: the server is then at a revision this window has not read, so a save that names the revision it
   * read is refused with `plugin_server_changed`, as the daemon refuses it, and every window is told of the changed server. */
  pluginServerChangedElsewhere?: Readonly<Record<string, Partial<Pick<PluginServer, "variables" | "env" | "headers">>>>;
  /** The packages another client installs from a marketplace, by marketplace id, the moment this window first removes that
   * marketplace with its plugins: they are not among the ones the request names, so it is refused with
   * `extension_marketplace_plugins_changed`, as the daemon refuses it, and every window is told of them. */
  pluginsInstalledElsewhere?: Readonly<Record<string, readonly ExtensionPackage[]>>;
  /** What `test_connector` finds, by connector id or `<plugin id>/<server name>`, without the time it ran; a server left out
   * connects, listing three tools. */
  connectionTests?: Readonly<Record<string, Omit<ConnectionCheck, "at">>>;
  /** The loopback callback `sign_in_connector` answers with, the `redirect_uri` the sign-in waits on. Left out, the answer
   * has none. */
  signInCallback?: LoopbackCallback;
  /** What `submit_connector_sign_in_callback` answers for an address the daemon would request (`CallbackAnswer`). Left
   * out, it is answered `ack` and the sign-in succeeds a moment later. An address the daemon refuses as it stands (not an
   * `http` loopback address, or not `signInCallback`) and a sign-in that is not waiting are refused whatever this says. */
  signInCallbackAnswer?: CallbackAnswer;
  /** `test_connector` is never answered, so a server whose Test connection is pressed stays testing. */
  testPending?: boolean;
  /** `test_connector` is refused with this error, by connector id or `<plugin id>/<server name>`, so the server keeps the
   * result it had, or none. */
  testRefused?: Readonly<Record<string, FixtureError>>;
  /** Each package's files, by package id; a package left out holds its manifest and the `SKILL.md` of each skill, made from the package itself. */
  files?: Readonly<Record<string, readonly ExtensionFixtureFile[]>>;
  /** The marketplaces, oldest first. */
  marketplaces?: readonly ExtensionMarketplace[];
  /** What each marketplace's catalogue offers, by marketplace id, with what each plugin installs as. */
  plugins?: Readonly<Record<string, readonly (MarketplacePlugin & { installs?: ExtensionFixtureSource })[]>>;
  /** `list_marketplace_plugins` for a marketplace, by marketplace id, is never answered (`"pending"`) or refused with this error. */
  catalogue?: Readonly<Record<string, FixtureError | "pending">>;
  /** What `check_extension_updates` finds: the packages whose marketplace offers another version. */
  updates?: readonly ExtensionUpdate[];
  /** The folders and archives on the daemon's host that hold a package, by their path. Any other path is not found. */
  importable?: Readonly<Record<string, ExtensionFixtureSource>>;
  /** The sources that hold several skills, or a plugin marketplace, rather than one package, by source as typed (a repository,
   * a URL, a path). `inspect_extension_source` lists what one holds and `import_extension_skills` imports the chosen skills
   * from it as skill packages. A source left out is looked up in `importable`. */
  collections?: Readonly<Record<string, ExtensionFixtureCollection>>;
  /** The marketplace sources that can be added, by source as typed, with the catalogue's name and the provider whose format
   * it is in. */
  addable?: Readonly<Record<string, { name: string; format: Agent; revision?: string }>>;
  /** `check_extension_updates` is never answered. */
  checkPending?: boolean;
  /** `install_extension_update` is never answered, so a package whose Update is pressed stays updating. */
  installPending?: boolean;
}

/** A value a client sends, as the daemon reports it: a secret only as set (a value given, or kept with `set`) or not. */
function connectorValueOf(input: ConnectorValueInput): ConnectorValue {
  if (input.kind !== "secret") return input;
  return { kind: "secret", set: (input.value !== undefined && input.value !== "") || input.set === true };
}

function connectorValuesOf(inputs: Readonly<Record<string, ConnectorValueInput>> | undefined): Record<string, ConnectorValue> {
  return Object.fromEntries(Object.entries(inputs ?? {}).map(([name, input]) => [name, connectorValueOf(input)]));
}

/** Refuses a secret sent as kept (`set: true`) that the connector holds no set secret for under that name, as the daemon
 * does; `held` is the server the connector has now, none for a new connector. */
function refuseUnheldSecrets(fail: FixtureContext["fail"], server: ConnectorServerInput, held: ConnectorServer | undefined): void {
  const heldValues = (name: "env" | "headers", of: ConnectorServer | undefined): Readonly<Record<string, ConnectorValue | undefined>> =>
    (of?.type === "local" && name === "env" ? of.env : of?.type === "remote" && name === "headers" ? of.headers : undefined) ?? {};
  const check = (field: string, inputs: Readonly<Record<string, ConnectorValueInput>> | undefined, kept: Readonly<Record<string, ConnectorValue | undefined>>) => {
    for (const [name, input] of Object.entries(inputs ?? {})) {
      const current = kept[name];
      if (input.kind === "secret" && input.set === true && !(input.value !== undefined && input.value !== "") && !(current?.kind === "secret" && current.set)) {
        fail({ code: "connector_invalid", params: { field }, message: `${name} has no secret that is set to keep` });
      }
    }
  };
  if (server.type === "local") check("env", server.env, heldValues("env", held));
  else {
    check("headers", server.headers, heldValues("headers", held));
    const secret = server.oauth?.client_secret;
    const keptSecret = held?.type === "remote" ? held.oauth?.client_secret : undefined;
    if (secret?.kind === "secret" && secret.set === true && !(secret.value !== undefined && secret.value !== "") && !(keptSecret?.kind === "secret" && keptSecret.set)) {
      fail({ code: "connector_invalid", params: { field: "oauth" }, message: "the client has no secret that is set to keep" });
    }
  }
}

/** The server a client sends, as the daemon reports it. */
function connectorServerOf(input: ConnectorServerInput): ConnectorServer {
  if (input.type === "local") return { type: "local", command: input.command, args: input.args ?? [], env: connectorValuesOf(input.env), ...(input.cwd !== undefined && { cwd: input.cwd }) };
  const { oauth } = input;
  return {
    type: "remote",
    url: input.url,
    transport: input.transport,
    headers: connectorValuesOf(input.headers),
    ...(oauth && { oauth: { ...(oauth.client_id && { client_id: oauth.client_id }), ...(oauth.client_secret && { client_secret: connectorValueOf(oauth.client_secret) }) } }),
  };
}

/** The MCP server `name` of the plugin `plugin`, if it declares one. */
const pluginServerOf = (plugin: ExtensionPackage, name: string): PluginServer | undefined => plugin.plugin_servers?.find((entry) => entry.name === name);

/** The sign-in a client asks for, as the daemon reports it: the client id, and a secret only as set or not. */
function pluginOAuthOf(input: ConnectorOAuthInput): ConnectorOAuth {
  return { ...(input.client_id && { client_id: input.client_id }), ...(input.client_secret && { client_secret: connectorValueOf(input.client_secret) }) };
}

/** Whether `server` signs in with OAuth. */
const signsIn = (server: ConnectorServer): boolean => server.type === "remote" && server.oauth !== undefined;

/** The authorization page a sign-in to the connector's server sends the browser to. */
const authorizationUrlOf = (server: ConnectorServer): string => `${server.type === "remote" ? new URL(server.url).origin : "https://auth.example.com"}/oauth/authorize?response_type=code&client_id=octoboard`;

/** How long after its callback is delivered a staged connector sign-in succeeds. */
const SIGN_IN_ENDS_MS = 300;

/** The most rules a package can have, as the daemon answers it (`EXTENSION_MAX_RULES`). */
const MAX_RULES = 32;

/** The path of a skill's `SKILL.md`: in its `dir` below the package, which is the package's own for a skill package's. */
function skillPathOf(skill: ExtensionSkill): string {
  return skill.dir === "" ? "SKILL.md" : `${skill.dir}/SKILL.md`;
}

/** The `SKILL.md` of a skill: its front matter names it and says what it is for, and the body is a stub. */
function skillManifestOf(skill: ExtensionSkill): ExtensionFixtureFile {
  const path = skillPathOf(skill);
  const description = skill.description === undefined ? "" : `description: ${skill.description}\n`;
  return { path, content: `---\nname: ${skill.name}\n${description}---\n\n# ${skill.name}\n\n${skill.description ?? ""}\n` };
}

/** Where each provider's plugin format keeps its manifest, by the id of the provider that defines the format. */
const PLUGIN_MANIFESTS: Readonly<Record<string, string>> = { claude: ".claude-plugin/plugin.json", codex: ".codex-plugin/plugin.json", copilot: "plugin.json" };

/** What a package holds when the scenario names no files for it: a skill its `SKILL.md`; a plugin its manifest (a built-in
 * one, as the daemon writes it, at the manifest path of every provider's plugin format (Copilot's is a root `plugin.json`); any other in its marketplace's format, an imported one in
 * Claude Code's) and the `SKILL.md` in the `dir` of each skill it holds. */
function defaultFilesOf(held: ExtensionPackage, marketplaces: readonly ExtensionMarketplace[]): ExtensionFixtureFile[] {
  if (held.kind === "skill") return held.skills.map(skillManifestOf);
  const content = `${JSON.stringify({ name: held.name, ...(held.version !== undefined && { version: held.version }), ...(held.description !== undefined && { description: held.description }) }, null, 2)}\n`;
  const formats = held.origin === "built_in" ? Object.keys(PLUGIN_MANIFESTS) : [marketplaces.find((marketplace) => marketplace.id === held.marketplace)?.format ?? "claude"];
  const manifests = formats.map((format) => ({ path: PLUGIN_MANIFESTS[format] ?? PLUGIN_MANIFESTS.claude!, content }));
  return [...manifests, ...held.skills.map(skillManifestOf)];
}

/** A file's size in bytes: the one given, else that of its image data (base64) or of its text. */
function sizeOf(file: ExtensionFixtureFile): number {
  if (file.size !== undefined) return file.size;
  if (file.data !== undefined) return atob(file.data).length;
  return new TextEncoder().encode(file.content ?? "").length;
}

/** The entries `list_extension_files` answers for `files`: every directory above a file, then the file, sorted by path. */
function treeOf(files: readonly ExtensionFixtureFile[]): ExtensionFile[] {
  const entries = new Map<string, ExtensionFile>();
  for (const file of files) {
    const parts = file.path.split("/");
    for (let depth = 1; depth < parts.length; depth++) {
      const path = parts.slice(0, depth).join("/");
      if (!entries.has(path)) entries.set(path, { path, kind: "directory" });
    }
    entries.set(file.path, { path: file.path, kind: "file", size: sizeOf(file) });
  }
  return [...entries.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** The replies about the extension library. Every change is delivered to `deliver`, the window's listeners, before the
 * request is answered, as the daemon broadcasts it. */
export function createExtensionReplies({ scenario, fail }: FixtureContext, deliver: (event: ExtensionChangeEvent) => void): Handlers {
  const staged = scenario.extensions;
  let packages: ExtensionPackage[] = [...(staged?.packages ?? [])];
  let marketplaces: ExtensionMarketplace[] = [...(staged?.marketplaces ?? [])];
  // Each package's rules with the revision they are at, which every replacement moves on by one.
  const rules = new Map<string, { rules: readonly ExtensionRule[]; revision: number }>(Object.entries(staged?.rules ?? {}).map(([id, held]) => [id, { rules: held, revision: 0 }]));
  const elsewhere = new Map(Object.entries(staged?.rulesChangedElsewhere ?? {}));
  const pluginsElsewhere = new Map(Object.entries(staged?.pluginsInstalledElsewhere ?? {}));
  const connectorElsewhere = new Map(Object.entries(staged?.connectorChangedElsewhere ?? {}));
  const files = new Map<string, readonly ExtensionFixtureFile[]>(Object.entries(staged?.files ?? {}));
  let updates: ExtensionUpdate[] = [...(staged?.updates ?? [])];
  let serial = 0;
  // The run of each server's sign-in that waits for the browser, by `serverKey`; it ends by a cancel or a replacement
  // (nothing here completes one). A server the listing already reports as waiting (`waiting_run` of its sign-in) is one whose
  // sign-in began before this window looked.
  const serverKey = (extension: string, server?: string) => (server === undefined ? extension : `${extension}\u0000${server}`);
  const signingIn = new Map<string, number>(
    packages.flatMap((held) => [
      ...(held.connector_sign_in?.waiting_run === undefined ? [] : [[serverKey(held.id), held.connector_sign_in.waiting_run] as const]),
      ...(held.plugin_servers ?? []).flatMap((server) => (server.sign_in?.waiting_run === undefined ? [] : [[serverKey(held.id, server.name), server.sign_in.waiting_run] as const])),
    ]),
  );
  let lastRun = Math.max(0, ...signingIn.values());
  /** Changes the sign-in a connector (no `server`) or a plugin's server has in the listing. */
  const changeSignIn = (extension: string, server: string | undefined, change: (signIn: ConnectorSignIn) => ConnectorSignIn) => {
    packages = packages.map((held) => {
      if (held.id !== extension) return held;
      if (server === undefined) return held.connector_sign_in ? { ...held, connector_sign_in: change(held.connector_sign_in) } : held;
      return { ...held, plugin_servers: held.plugin_servers?.map((entry) => (entry.name === server && entry.sign_in ? { ...entry, sign_in: change(entry.sign_in) } : entry)) };
    });
  };
  /** Puts `run` in the server's listing as `waiting_run` (none for no run waiting), as the daemon reports a browser
   * sign-in that waits, and tells the window. The daemon ends the waiting before it announces the end. */
  const reportWaiting = (extension: string, server: string | undefined, run: number | undefined) => {
    changeSignIn(extension, server, ({ waiting_run: _was, ...rest }) => ({ ...rest, ...(run !== undefined && { waiting_run: run }) }));
    announcePackages();
  };
  /** Ends the server's waiting sign-in, if one waits: the listing without it (its sign-in changed by `change`, where
   * given), then its end as `outcome` for its run. */
  const endWaiting = (extension: string, server: string | undefined, outcome: "cancelled" | "succeeded", change?: (signIn: ConnectorSignIn) => ConnectorSignIn): boolean => {
    const run = signingIn.get(serverKey(extension, server));
    if (run === undefined) return false;
    signingIn.delete(serverKey(extension, server));
    if (change) changeSignIn(extension, server, change);
    reportWaiting(extension, server, undefined);
    deliver({ type: "connector_sign_in_ended", extension, ...(server !== undefined && { server }), run, outcome });
    return true;
  };
  const newId = (prefix: string) => `${prefix}-new-${++serial}`;
  const pluginElsewhere = new Map(Object.entries(staged?.pluginServerChangedElsewhere ?? {}));
  // The variables each plugin server's launch found missing as staged: a value given to one takes it off the list.
  const missingVariables = new Map<string, readonly string[]>(packages.flatMap((held) => (held.plugin_servers ?? []).map((server) => [`${held.id}/${server.name}`, server.missing_variables ?? []] as const)));

  const announcePackages = () => deliver({ type: "extension_list", id: null, extensions: packages });
  const announceMarketplaces = () => deliver({ type: "extension_marketplace_list", id: null, marketplaces });
  const unknownExtension = (extension: string): never => fail({ code: "unknown_extension", params: { extension }, message: `unknown extension ${extension}` });
  const packageOf = (extension: string): ExtensionPackage => packages.find((held) => held.id === extension) ?? unknownExtension(extension);
  const marketplaceOf = (marketplace: string): ExtensionMarketplace =>
    marketplaces.find((held) => held.id === marketplace) ?? fail({ code: "unknown_extension_marketplace", params: { marketplace }, message: `unknown marketplace ${marketplace}` });
  /** The server a sign-in is to, whose address the sign-in page is of: the connector's, or the plugin server's definition. */
  const oauthTargetOf = (extension: string, server: string | undefined): ConnectorServer => {
    const held = packageOf(extension);
    const notOAuth = () => fail({ code: "connector_invalid", params: { field: "oauth" }, message: "the server does not sign in with OAuth" });
    if (server === undefined) {
      if (held.kind !== "connector") unknownExtension(extension);
      return held.connector && signsIn(held.connector) ? held.connector : notOAuth();
    }
    const entry = pluginServerOf(held, server) ?? unknownExtension(extension);
    return entry.oauth !== undefined && entry.definition ? entry.definition : notOAuth();
  };
  const filesOf = (held: ExtensionPackage) => files.get(held.id) ?? defaultFilesOf(held, marketplaces);
  const rulesOf = (extension: string) => rules.get(extension) ?? { rules: [], revision: 0 };
  const rulesReply = (extension: string, id: string | null = null) => ({ type: "extension_rules" as const, id, extension, rules: [...rulesOf(extension).rules], revision: rulesOf(extension).revision, max_rules: MAX_RULES });

  /** A new package of `origin` from `source`, refused while one of the same name and origin (and marketplace) is held. */
  const add = (source: ExtensionFixtureSource, origin: "import" | "marketplace", marketplace?: ExtensionMarketplace): ExtensionPackage => {
    const taken = packages.some((held) => held.origin === origin && held.marketplace_name === marketplace?.name && held.name.toLowerCase() === source.name.toLowerCase());
    if (taken) fail({ code: "extension_name_taken", params: { name: source.name, kind: source.kind ?? "plugin" }, message: `a package named ${source.name} is held` });
    const now = Date.now();
    const id = newId("ext");
    const version = newId("ver");
    const created: ExtensionPackage = {
      id,
      kind: source.kind,
      origin,
      name: source.name,
      ...(source.description !== undefined && { description: source.description }),
      skills: source.kind === "skill" ? [{ name: source.name, dir: "", ...(source.description !== undefined && { description: source.description }) }] : [...(source.skills ?? [])],
      ...(source.version !== undefined && { version: source.version }),
      auto_update: false,
      enabled: true,
      created_at: now,
      current_version: version,
      versions: [{ id: version, ...(source.version !== undefined && { version: source.version }), path: `~/.octoboard/extensions/${id}/${version}`, installed_at: now }],
      ...(marketplace && { marketplace: marketplace.id, marketplace_name: marketplace.name }),
    };
    packages = [...packages, created];
    // Like the daemon, give a package that is imported or installed the default rule: every session of every agent.
    rules.set(id, { rules: [{ session_kinds: "both" }], revision: 0 });
    if (source.files) files.set(id, source.files);
    announcePackages();
    return created;
  };

  /** What the source holds when it is a folder or archive on the host, or the refusal the daemon gives for it: a source
   * that reads as a repository (a git URL, `owner/repo`, `owner/repo/<folder>`) and is not a staged collection is a clone
   * that fails; any other form that is not absolute is no path. */
  const importable = (path: string): ExtensionFixtureSource => {
    const given = path.trim();
    const absolute = given.startsWith("/") || given.startsWith("~");
    const repository = /^(?:[a-z][a-z0-9+.-]*:\/\/|git@)/i.test(given) || (!absolute && !given.startsWith(".") && given.replace(/\/+$/, "").split("/").length >= 2);
    if (repository) fail({ code: "extension_marketplace_fetch_failed", params: { source: given, detail: `fatal: repository '${given}' not found` }, message: `${given} could not be cloned` });
    if (!absolute) fail({ code: "path_not_absolute", params: { path, tilde: "~" }, message: `${path} is not absolute` });
    const source = Object.entries(staged?.importable ?? {}).find(([at]) => normalizedPath(at) === normalizedPath(path))?.[1];
    if (!source) fail({ code: "path_not_found", params: { path }, message: `${path} does not exist` });
    return source!;
  };

  /** What the source holds when it is one of the staged collections, matched as typed less its surrounding space. */
  const collectionOf = (source: string): ExtensionFixtureCollection | undefined => Object.entries(staged?.collections ?? {}).find(([at]) => at === source.trim())?.[1];

  return {
    list_extensions: () => {
      const listing = staged?.listing;
      if (listing === "pending") return neverReplied();
      if (listing) return fail(listing);
      return { type: "extension_list", id: null, extensions: packages };
    },
    inspect_extension_source: ({ source }) => {
      const collection = collectionOf(source);
      if (collection) return { type: "extension_source_inspected", id: null, skills: [...(collection.skills ?? [])], marketplace: collection.marketplace === true, ...(collection.truncated && { truncated: true }) };
      const found = importable(source);
      return { type: "extension_source_inspected", id: null, package: { kind: found.kind, name: found.name, ...(found.description !== undefined && { description: found.description }) }, skills: [], marketplace: false };
    },
    import_extension: ({ path }) => ({ type: "extension_imported", id: null, extension: add(importable(path), "import") }),
    import_extension_skills: ({ source, skills }) => {
      const held = collectionOf(source)?.skills ?? fail({ code: "path_not_found", params: { path: source }, message: `${source} holds no skills` });
      // Every named skill is checked before one is imported, so a refusal leaves the library as it was.
      const chosen = skills.map((path) => held.find((skill) => skill.path === path) ?? fail({ code: "path_not_found", params: { path }, message: `${source} holds no skill at ${path}` }));
      return { type: "extension_skills_imported", id: null, extensions: chosen.map((skill) => add({ kind: "skill", name: skill.name, ...(skill.description !== undefined && { description: skill.description }) }, "import")) };
    },
    list_extension_files: ({ extension }) => ({ type: "extension_files", id: null, extension, files: treeOf(filesOf(packageOf(extension))) }),
    read_extension_file: ({ extension, path }) => {
      const file = filesOf(packageOf(extension)).find((held) => held.path === path);
      if (!file) return fail({ code: "extension_file_not_found", params: { path }, message: `no file ${path}` });
      const size = sizeOf(file);
      return {
        type: "extension_file_read",
        id: null,
        extension,
        file: { path, truncated: false, size, kind: file.content !== undefined ? "text" : "binary", media_type: file.mediaType ?? null, text: file.content ?? null, data: file.data ?? null },
      };
    },
    delete_extension: ({ extension }) => {
      const held = packageOf(extension);
      if (held.origin === "built_in") fail({ code: "extension_built_in", params: { name: held.name }, message: `${held.name} is built into Octoboard and cannot be deleted` });
      packages = packages.filter((other) => other.id !== extension);
      rules.delete(extension);
      updates = updates.filter((update) => update.extension !== extension);
      announcePackages();
      return { type: "ack", id: null };
    },
    list_extension_marketplaces: () => ({ type: "extension_marketplace_list", id: null, marketplaces }),
    add_extension_marketplace: ({ source, format }) => {
      const found = Object.entries(staged?.addable ?? {}).find(([at]) => at === source.trim())?.[1];
      if (!found || (format !== undefined && format !== found.format)) return fail({ code: "extension_marketplace_not_recognised", params: { source }, message: `${source} holds no catalogue` });
      if (marketplaces.some((held) => held.name.toLowerCase() === found.name.toLowerCase())) {
        fail({ code: "extension_marketplace_name_taken", params: { name: found.name }, message: `a marketplace named ${found.name} is added` });
      }
      const now = Date.now();
      const added: ExtensionMarketplace = { id: newId("mkt"), name: found.name, format: found.format, source: source.trim(), ...(found.revision !== undefined && { revision: found.revision }), refreshed_at: now, created_at: now };
      marketplaces = [...marketplaces, added];
      announceMarketplaces();
      return { type: "extension_marketplace_added", id: null, marketplace: added };
    },
    refresh_extension_marketplace: ({ marketplace }) => {
      const refreshed = { ...marketplaceOf(marketplace), refreshed_at: Date.now() };
      marketplaces = marketplaces.map((held) => (held.id === marketplace ? refreshed : held));
      announceMarketplaces();
      return { type: "extension_marketplace_refreshed", id: null, marketplace: refreshed };
    },
    remove_extension_marketplace: ({ marketplace }) => {
      marketplaceOf(marketplace);
      marketplaces = marketplaces.filter((held) => held.id !== marketplace);
      // Its packages stay, no longer updatable.
      packages = packages.map((held) => {
        if (held.marketplace !== marketplace) return held;
        const { marketplace: _gone, ...kept } = held;
        return kept;
      });
      announceMarketplaces();
      announcePackages();
      return { type: "ack", id: null };
    },
    remove_extension_marketplace_with_plugins: ({ marketplace, extensions }) => {
      const held = marketplaceOf(marketplace);
      // Another client got there first: its plugins are in, and every window is told.
      const others = pluginsElsewhere.get(marketplace);
      if (others) {
        pluginsElsewhere.delete(marketplace);
        packages = [...packages, ...others];
        announcePackages();
      }
      const installed = packages.filter((other) => other.marketplace === marketplace);
      const confirmed = new Set(extensions);
      // All or nothing: a list that is not exactly what is installed from it now removes nothing.
      if (installed.length !== confirmed.size || installed.some((other) => !confirmed.has(other.id))) {
        fail({ code: "extension_marketplace_plugins_changed", params: { marketplace, name: held.name }, message: `the packages installed from ${held.name} are not the ones confirmed` });
      }
      marketplaces = marketplaces.filter((other) => other.id !== marketplace);
      packages = packages.filter((other) => other.marketplace !== marketplace);
      for (const id of confirmed) rules.delete(id);
      updates = updates.filter((update) => !confirmed.has(update.extension));
      announceMarketplaces();
      announcePackages();
      return { type: "ack", id: null };
    },
    list_marketplace_plugins: ({ marketplace }) => {
      const held = marketplaceOf(marketplace);
      const catalogue = staged?.catalogue?.[marketplace];
      if (catalogue === "pending") return neverReplied();
      if (catalogue) return fail(catalogue);
      const plugins = (staged?.plugins?.[marketplace] ?? []).map(({ installs: _installs, ...plugin }): MarketplacePlugin => {
        const installed = packages.find((pkg) => pkg.marketplace === held.id && pkg.name.toLowerCase() === plugin.name.toLowerCase());
        const { extension: _staged, ...rest } = plugin;
        return installed ? { ...rest, extension: installed.id } : rest;
      });
      return { type: "marketplace_plugins_listed", id: null, marketplace, plugins };
    },
    install_marketplace_plugin: ({ marketplace, plugin }) => {
      const held = marketplaceOf(marketplace);
      const offered = staged?.plugins?.[marketplace]?.find((entry) => entry.name === plugin);
      if (!offered) return fail({ code: "unknown_marketplace_plugin", params: { plugin }, message: `no plugin ${plugin}` });
      if (!offered.installable) return fail({ code: "marketplace_plugin_source_unsupported", params: { plugin, kind: "npm" }, message: `${plugin} cannot be installed` });
      const source: ExtensionFixtureSource = offered.installs ?? { kind: "plugin", name: offered.name, description: offered.description, version: offered.version };
      return { type: "extension_installed", id: null, extension: add({ ...source, name: offered.name }, "marketplace", held) };
    },
    check_extension_updates: () => {
      if (staged?.checkPending) return neverReplied();
      return { type: "extension_updates_checked", id: null, updates: updates.filter((update) => packages.some((held) => held.id === update.extension && held.marketplace !== undefined)) };
    },
    install_extension_update: ({ extension }) => {
      if (staged?.installPending) return neverReplied();
      const held = packageOf(extension);
      if (held.marketplace === undefined) fail({ code: "extension_not_updatable", params: {}, message: "not updatable" });
      const update = updates.find((offered) => offered.extension === extension);
      if (!update) return { type: "extension_installed", id: null, extension: held };
      const version = newId("ver");
      const updated: ExtensionPackage = {
        ...held,
        ...(update.latest_version !== undefined && { version: update.latest_version }),
        current_version: version,
        versions: [...held.versions, { id: version, ...(update.latest_version !== undefined && { version: update.latest_version }), path: `~/.octoboard/extensions/${held.id}/${version}`, installed_at: Date.now() }],
      };
      packages = packages.map((other) => (other.id === extension ? updated : other));
      updates = updates.filter((offered) => offered.extension !== extension);
      announcePackages();
      return { type: "extension_installed", id: null, extension: updated };
    },
    set_extension_auto_update: ({ extension, auto_update }) => {
      packageOf(extension);
      packages = packages.map((held) => (held.id === extension ? { ...held, auto_update } : held));
      announcePackages();
      return { type: "ack", id: null };
    },
    set_extension_enabled: ({ extension, skill, server, enabled }) => {
      const held = packageOf(extension);
      if (server !== undefined) {
        // One MCP server of a plugin, kept as a skill is: listed as turned off, sorted; a name the plugin does not declare
        // is refused, unless it is one still listed that is being turned back on.
        const offServers = held.disabled_servers ?? [];
        if (!(held.kind === "plugin" && (held.servers ?? []).includes(server)) && !(enabled && offServers.includes(server))) unknownExtension(extension);
        const disabledServers = [...offServers.filter((name) => name !== server), ...(enabled ? [] : [server])].sort();
        packages = packages.map((other) => {
          if (other.id !== extension) return other;
          const { disabled_servers: _off, ...kept } = other;
          return disabledServers.length > 0 ? { ...kept, disabled_servers: disabledServers } : kept;
        });
        announcePackages();
        return { type: "ack", id: null };
      }
      // One skill of a plugin is listed as turned off, sorted, as the daemon keeps it; a name the plugin does not hold
      // is refused, unless it is one still listed that is being turned back on.
      const off = held.disabled_skills ?? [];
      if (skill !== undefined && !(held.kind === "plugin" && held.skills.some((own) => own.name === skill)) && !(enabled && off.includes(skill))) unknownExtension(extension);
      const disabled = skill === undefined ? off : [...off.filter((name) => name !== skill), ...(enabled ? [] : [skill])].sort();
      // The daemon leaves the list out once no skill is off, rather than sending it empty.
      packages = packages.map((other) => {
        if (other.id !== extension) return other;
        if (skill === undefined) return { ...other, enabled };
        const { disabled_skills: _off, ...kept } = other;
        return disabled.length > 0 ? { ...kept, disabled_skills: disabled } : kept;
      });
      announcePackages();
      return { type: "ack", id: null };
    },
    create_connector: ({ name, description, server }) => {
      const trimmed = name.trim();
      if (!CONNECTOR_NAME.test(trimmed) || trimmed.toLowerCase() === RESERVED_CONNECTOR_NAME) fail({ code: "connector_invalid", params: { field: "name" }, message: `${name} is not a name a connector can have` });
      if (packages.some((held) => held.kind === "connector" && held.name.toLowerCase() === trimmed.toLowerCase())) fail({ code: "extension_name_taken", params: { name: trimmed, kind: "connector" }, message: `a connector named ${trimmed} is held` });
      refuseUnheldSecrets(fail, server, undefined);
      const stored = connectorServerOf(server);
      const now = Date.now();
      const id = newId("ext");
      const created: ExtensionPackage = {
        id,
        kind: "connector",
        origin: "created",
        name: trimmed,
        ...(description?.trim() && { description: description.trim() }),
        skills: [],
        auto_update: false,
        enabled: true,
        created_at: now,
        current_version: "",
        versions: [],
        connector: stored,
        connector_revision: 0,
        ...(signsIn(stored) && { connector_sign_in: { state: "signed_out" as const } }),
      };
      packages = [...packages, created];
      // Like the daemon, give the connector the default rule: every session of every agent.
      rules.set(id, { rules: [{ session_kinds: "both" }], revision: 0 });
      announcePackages();
      return { type: "connector_created", id: null, extension: created };
    },
    update_connector: ({ extension, name, description, server, base_revision }) => {
      let held = packageOf(extension);
      if (held.kind !== "connector") unknownExtension(extension);
      // Another client got there first: its change is in, at a revision this window has not read, and every window is told.
      const other = connectorElsewhere.get(extension);
      if (other) {
        connectorElsewhere.delete(extension);
        held = { ...held, ...other, connector_revision: (held.connector_revision ?? 0) + 1 };
        packages = packages.map((stored) => (stored.id === extension ? held : stored));
        announcePackages();
      }
      if (base_revision !== undefined && base_revision !== (held.connector_revision ?? 0)) fail({ code: "connector_changed", params: { extension }, message: `the connector ${held.name} was changed since revision ${base_revision}` });
      const renamed = name?.trim();
      if (renamed !== undefined) {
        if (!CONNECTOR_NAME.test(renamed) || renamed.toLowerCase() === RESERVED_CONNECTOR_NAME) fail({ code: "connector_invalid", params: { field: "name" }, message: `${name} is not a name a connector can have` });
        if (packages.some((other) => other.id !== extension && other.kind === "connector" && other.name.toLowerCase() === renamed.toLowerCase())) fail({ code: "extension_name_taken", params: { name: renamed, kind: "connector" }, message: `a connector named ${renamed} is held` });
      }
      const { description: _kept, ...rest } = held;
      const text = description === undefined ? held.description : description?.trim() || undefined;
      if (server) refuseUnheldSecrets(fail, server, held.connector);
      const stored = server ? connectorServerOf(server) : held.connector;
      // A change of the server's address or of its OAuth sign-in signs the connector out and ends a sign-in that waits.
      const { connector_sign_in: _signIn, ...unsigned } = rest;
      const changedSignIn = server !== undefined && (JSON.stringify(held.connector?.type === "remote" ? [held.connector.url, held.connector.oauth?.client_id] : null) !== JSON.stringify(stored?.type === "remote" ? [stored.url, stored.oauth?.client_id] : null) || signsIn(held.connector!) !== signsIn(stored!));
      const keptSignIn = !changedSignIn && held.connector_sign_in ? { connector_sign_in: held.connector_sign_in } : {};
      const updated: ExtensionPackage = {
        ...unsigned,
        ...(renamed !== undefined && { name: renamed }),
        ...(text !== undefined && { description: text }),
        ...(stored && { connector: stored }),
        connector_revision: (held.connector_revision ?? 0) + 1,
        ...keptSignIn,
        ...(stored && signsIn(stored) && !keptSignIn.connector_sign_in && { connector_sign_in: { state: "signed_out" as const } }),
      };
      packages = packages.map((other) => (other.id === extension ? updated : other));
      if (changedSignIn) endWaiting(extension, undefined, "cancelled");
      announcePackages();
      return { type: "ack", id: null };
    },
    parse_mcp_json: ({ text, path }) => {
      const taken = new Set(packages.filter((held) => held.kind === "connector").map((held) => held.name.toLowerCase()));
      const servers = text === undefined || path !== undefined ? undefined : parsedMcpServers(text, taken);
      if (!servers) return fail({ code: "mcp_json_invalid", params: {}, message: "the text is not an MCP JSON" });
      return { type: "mcp_json_parsed", id: null, servers };
    },
    sign_in_connector: ({ extension, server }) => {
      const target = oauthTargetOf(extension, server);
      // A sign-in already waiting is replaced: the listing names the new run, then the old run's end comes, before this one
      // is answered, with no listing between that has nothing waiting.
      const replaced = signingIn.get(serverKey(extension, server));
      lastRun += 1;
      signingIn.set(serverKey(extension, server), lastRun);
      reportWaiting(extension, server, lastRun);
      if (replaced !== undefined) deliver({ type: "connector_sign_in_ended", extension, ...(server !== undefined && { server }), run: replaced, outcome: "cancelled" });
      return { type: "connector_sign_in_started", id: null, extension, ...(server !== undefined && { server }), authorization_url: authorizationUrlOf(target), run: lastRun, ...(staged?.signInCallback && { callback: staged.signInCallback }) };
    },
    submit_connector_sign_in_callback: ({ extension, server, address }) => {
      oauthTargetOf(extension, server);
      const key = serverKey(extension, server);
      const run = signingIn.get(key);
      if (run === undefined) fail({ code: "connector_sign_in_not_running", params: {}, message: "no sign-in to the connector waits" });
      const refused = refusedCallbackAddress(address, staged?.signInCallback);
      if (refused) fail(refused);
      const answer = staged?.signInCallbackAnswer;
      if (answer === "pending") return neverReplied();
      if (typeof answer === "object") fail(answer);
      // The daemon's own listener took the callback: unless the scenario keeps it waiting, the sign-in succeeds a moment
      // later, unless it ended meanwhile.
      if (answer === undefined) {
        setTimeout(() => {
          if (signingIn.get(key) !== run) return;
          endWaiting(extension, server, "succeeded", (signIn) => ({ ...signIn, state: "signed_in", signed_in_at: Date.now() }));
        }, SIGN_IN_ENDS_MS);
      }
      return { type: "ack", id: null };
    },
    cancel_connector_sign_in: ({ extension, server }) => {
      packageOf(extension);
      if (!endWaiting(extension, server, "cancelled")) fail({ code: "connector_sign_in_not_running", params: {}, message: "no sign-in to the connector waits" });
      return { type: "ack", id: null };
    },
    sign_out_connector: ({ extension, server }) => {
      oauthTargetOf(extension, server);
      changeSignIn(extension, server, () => ({ state: "signed_out" }));
      announcePackages();
      return { type: "ack", id: null };
    },
    test_connector: ({ extension, server }) => {
      const held = packageOf(extension);
      if (server === undefined ? held.kind !== "connector" : pluginServerOf(held, server) === undefined) unknownExtension(extension);
      if (staged?.testPending) return neverReplied();
      const key = server === undefined ? extension : `${extension}/${server}`;
      const refused = staged?.testRefused?.[key];
      if (refused) return fail(refused);
      const connection: ConnectionCheck = { ...(staged?.connectionTests?.[key] ?? { result: "connected", tools: 3 }), at: Date.now() };
      packages = packages.map((other) => {
        if (other.id !== extension) return other;
        if (server === undefined) return { ...other, connection };
        return { ...other, plugin_servers: other.plugin_servers?.map((entry) => (entry.name === server ? { ...entry, connection } : entry)) };
      });
      announcePackages();
      return { type: "connector_tested", id: null, extension, ...(server !== undefined && { server }), connection };
    },
    update_plugin_server: ({ extension, server: name, variables, env, headers, oauth, base_revision }) => {
      const plugin = packageOf(extension);
      let current = pluginServerOf(plugin, name) ?? unknownExtension(extension);
      const replaceServer = (next: PluginServer) => {
        packages = packages.map((other) => (other.id === extension ? { ...other, plugin_servers: other.plugin_servers?.map((entry) => (entry.name === name ? next : entry)) } : other));
      };
      // Another client got there first: its values are in, at a revision this window has not read, and every window is told.
      const other = pluginElsewhere.get(`${extension}/${name}`);
      if (other) {
        pluginElsewhere.delete(`${extension}/${name}`);
        current = { ...current, ...other, revision: current.revision + 1 };
        replaceServer(current);
        announcePackages();
      }
      if (base_revision !== undefined && base_revision !== current.revision) fail({ code: "plugin_server_changed", params: {}, message: `the server ${name} was changed since revision ${base_revision}` });
      const local = current.definition?.type === "local";
      const given = (inputs: Readonly<Record<string, ConnectorValueInput>> | null | undefined, held: PluginServer["variables"]) => (inputs === undefined ? held : inputs === null ? undefined : connectorValuesOf(inputs));
      const nextVariables = given(variables, current.variables);
      const nextEntries = local ? given(env, current.env) : given(headers, current.headers);
      const { variables: _variables, env: _env, headers: _headers, oauth: _oauth, sign_in: _signIn, missing_variables: _missing, ...rest } = current;
      const stillMissing = (missingVariables.get(`${extension}/${name}`) ?? []).filter((variable) => nextVariables?.[variable] === undefined);
      const nextOAuth = oauth === undefined ? current.oauth : oauth === null ? undefined : pluginOAuthOf(oauth);
      replaceServer({
        ...rest,
        ...(nextVariables && Object.keys(nextVariables).length > 0 && { variables: nextVariables }),
        ...(local && nextEntries && Object.keys(nextEntries).length > 0 && { env: nextEntries }),
        ...(!local && nextEntries && Object.keys(nextEntries).length > 0 && { headers: nextEntries }),
        ...(nextOAuth && { oauth: nextOAuth, sign_in: current.oauth ? current.sign_in : { state: "signed_out" as const } }),
        ...(stillMissing.length > 0 && { missing_variables: stillMissing }),
        revision: current.revision + 1,
      });
      if (!nextOAuth) endWaiting(extension, name, "cancelled");
      announcePackages();
      return { type: "ack", id: null };
    },
    get_extension_rules: ({ extension }) => {
      packageOf(extension);
      const reading = staged?.rulesReading?.[extension];
      if (reading === "pending") return neverReplied();
      if (reading) return fail(reading);
      return rulesReply(extension);
    },
    set_extension_rules: ({ extension, rules: next, base_revision }) => {
      packageOf(extension);
      // Another client got there first: its rules are in, at a revision this window has not read, and every window is told.
      const other = elsewhere.get(extension);
      if (other) {
        elsewhere.delete(extension);
        rules.set(extension, { rules: other, revision: rulesOf(extension).revision + 1 });
        deliver(rulesReply(extension));
      }
      if (next.length > MAX_RULES) fail({ code: "limit_exceeded", params: { limit: "extension_rules" }, message: `a package has at most ${MAX_RULES} rules` });
      if (base_revision !== undefined && base_revision !== rulesOf(extension).revision) {
        fail({ code: "extension_rules_changed", params: { extension }, message: `the rules of ${extension} were changed since revision ${base_revision}` });
      }
      rules.set(extension, { rules: next, revision: rulesOf(extension).revision + 1 });
      deliver(rulesReply(extension));
      return rulesReply(extension);
    },
  };
}
