// What the fixture daemon answers for the extension library: its packages, their files, their assignment rules and their
// updates, and the plugin marketplaces packages are installed from. Every change is broadcast to the window (`extension_list`,
// `extension_marketplace_list`, `extension_rules` with no `id`), as the daemon broadcasts it to every client.
import type { Agent, ExtensionFile, ExtensionKind, ExtensionMarketplace, ExtensionPackage, ExtensionRule, ExtensionSkill, ExtensionUpdate, MarketplacePlugin } from "../protocol";
import type { ExtensionChangeEvent } from "../store";
import { neverReplied, normalizedPath, type FixtureContext, type Handlers } from "./fixtureContext";
import type { FixtureError } from "./sampleFiles";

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
  /** The marketplace sources that can be added, by source as typed, with the catalogue's name and the provider whose format
   * it is in. */
  addable?: Readonly<Record<string, { name: string; format: Agent; revision?: string }>>;
  /** `check_extension_updates` is never answered. */
  checkPending?: boolean;
  /** `install_extension_update` is never answered, so a package whose Update is pressed stays updating. */
  installPending?: boolean;
}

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
  const files = new Map<string, readonly ExtensionFixtureFile[]>(Object.entries(staged?.files ?? {}));
  let updates: ExtensionUpdate[] = [...(staged?.updates ?? [])];
  let serial = 0;
  const newId = (prefix: string) => `${prefix}-new-${++serial}`;

  const announcePackages = () => deliver({ type: "extension_list", id: null, extensions: packages });
  const announceMarketplaces = () => deliver({ type: "extension_marketplace_list", id: null, marketplaces });
  const unknownExtension = (extension: string): never => fail({ code: "unknown_extension", params: { extension }, message: `unknown extension ${extension}` });
  const packageOf = (extension: string): ExtensionPackage => packages.find((held) => held.id === extension) ?? unknownExtension(extension);
  const marketplaceOf = (marketplace: string): ExtensionMarketplace =>
    marketplaces.find((held) => held.id === marketplace) ?? fail({ code: "unknown_extension_marketplace", params: { marketplace }, message: `unknown marketplace ${marketplace}` });
  const filesOf = (held: ExtensionPackage) => files.get(held.id) ?? defaultFilesOf(held, marketplaces);
  const rulesOf = (extension: string) => rules.get(extension) ?? { rules: [], revision: 0 };
  const rulesReply = (extension: string, id: string | null = null) => ({ type: "extension_rules" as const, id, extension, rules: [...rulesOf(extension).rules], revision: rulesOf(extension).revision, max_rules: MAX_RULES });

  /** A new package of `origin` from `source`, refused while one of the same name and origin (and marketplace) is held. */
  const add = (source: ExtensionFixtureSource, origin: "import" | "marketplace", marketplace?: ExtensionMarketplace): ExtensionPackage => {
    const taken = packages.some((held) => held.origin === origin && held.marketplace_name === marketplace?.name && held.name.toLowerCase() === source.name.toLowerCase());
    if (taken) fail({ code: "extension_name_taken", params: { name: source.name }, message: `a package named ${source.name} is held` });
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

  return {
    list_extensions: () => {
      const listing = staged?.listing;
      if (listing === "pending") return neverReplied();
      if (listing) return fail(listing);
      return { type: "extension_list", id: null, extensions: packages };
    },
    import_extension: ({ path }) => {
      if (!path.startsWith("/") && !path.startsWith("~")) fail({ code: "path_not_absolute", params: { path, tilde: "~" }, message: `${path} is not absolute` });
      const source = Object.entries(staged?.importable ?? {}).find(([at]) => normalizedPath(at) === normalizedPath(path))?.[1];
      if (!source) fail({ code: "path_not_found", params: { path }, message: `${path} does not exist` });
      return { type: "extension_imported", id: null, extension: add(source!, "import") };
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
    set_extension_enabled: ({ extension, skill, enabled }) => {
      const held = packageOf(extension);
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
