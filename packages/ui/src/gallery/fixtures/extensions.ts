import { DEFAULT_SETTINGS } from "../../store/defaultSettings";
import type { ExtensionsFixture } from "../../fixtures/fixtureExtensions";
import { describing, type Step } from "../../fixtures/interact";
import type { ConnectionCheck, ConnectorServer, LoopbackCallback, ExtensionPackage, ExtensionSkill, InspectedSkill, PluginServer } from "../../protocol";
import { workspaceOf, SAMPLE, snapshotState } from "../../fixtures/builders";
import type { Scenario } from "../scenario";
import { ORCHESTRATE_CHILD_SESSIONS_SKILL, PLUGIN_ICON_PNG, WRITE_PRODUCT_DOCS_SKILL } from "./extensionFiles";

const GROUP = "Settings";

const { workspace: workspace_, web, api, sessions } = SAMPLE;
const clients = workspaceOf("c-clients", "Client work");
const internal = workspaceOf("c-internal", "Internal tools");
/** A workspace a rule still names after it was deleted. */
const RETIRED_WORKSPACE = "c-retired";

const state: Scenario["state"] = {
  ...snapshotState({ workspaces: [workspace_, clients, internal], projects: [web, api], sessions }),
  settings: { ...DEFAULT_SETTINGS, added_agents: ["claude", "codex", "copilot"] },
};

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 1, 9, 0);

/** A skill or plugin of the library, with its stored versions oldest first, the last of them current. */
/** A skill a plugin holds, in its own folder `skills/<name>` as a plugin keeps them. */
function skillOf(name: string, description: string): ExtensionSkill {
  return { name, dir: `skills/${name}`, description };
}

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
/** The directory a plugin's current version is unpacked to, which a server's definition names for `${CLAUDE_PLUGIN_ROOT}`. */
const pluginRoot = (id: string, version: string) => `/Users/dev/.octoboard/extensions/${id}/${id}-${version}`;
/** A connection test that ended `ago` ago. */
const testedAgo = (ago: number, check: Omit<ConnectionCheck, "at">): ConnectionCheck => ({ ...check, at: Date.now() - ago });
/** One MCP server of a plugin as the library lists it: its definition and what the user gave it; the revision is not what
 * a scenario is about. */
function pluginServerOf(name: string, fields: Omit<PluginServer, "name" | "revision"> & { revision?: number }): PluginServer {
  return { name, revision: 0, ...fields };
}

function packageOf(id: string, fields: Omit<ExtensionPackage, "id" | "created_at" | "current_version" | "versions" | "auto_update" | "skills" | "enabled"> & { auto_update?: boolean; enabled?: boolean; skills?: ExtensionPackage["skills"] }, versions: readonly (string | undefined)[]): ExtensionPackage {
  const stored = versions.map((version, index) => ({ id: `${id}-v${index + 1}`, ...(version !== undefined && { version }), path: `/Users/dev/.octoboard/extensions/${id}/${id}-v${index + 1}`, installed_at: NOW - (versions.length - index) * 7 * DAY }));
  return { id, auto_update: false, enabled: true, skills: fields.kind === "skill" ? [{ name: fields.name, dir: "", ...(fields.description !== undefined && { description: fields.description }) }] : [], ...fields, created_at: stored[0]!.installed_at, current_version: stored[stored.length - 1]!.id, versions: stored };
}

const builtIn = packageOf(
  "ext-octoboard",
  {
    kind: "plugin",
    origin: "built_in",
    name: "octoboard-orchestration",
    description: "Octoboard's built-in guidance for a session that coordinates child sessions: their branches are gathered on a temporary integration branch, which is delivered into the target branch once all their work is in.",
    version: "1.4.0",
    skills: [skillOf("orchestrate-child-sessions", "How a session that splits one requirement across several child sessions of its own, each on its own git branch, gathers their work on a temporary integration branch and delivers it into the target branch in one piece. Use when you are about to open child sessions to develop parts of one requirement in parallel, while they deliver, and when wrapping the requirement up. Not for a session working on its own, or a child session, which follows its parent's brief.")],
  },
  ["1.4.0"],
);
/** The built-in plugin's `plugin.json`, as the daemon writes it for every provider's format. */
const BUILT_IN_MANIFEST = `${JSON.stringify({ name: builtIn.name, version: builtIn.version, description: builtIn.description }, null, 2)}\n`;
const reviewSkill = packageOf("ext-review", { kind: "skill", origin: "import", name: "code-review", description: "Reviews the current diff for correctness bugs and broken project rules." }, [undefined]);
const docsPlugin = packageOf(
  "ext-docs",
  {
    kind: "plugin",
    origin: "marketplace",
    name: "docs-writer",
    description: "Writes and checks product documentation against the code.",
    version: "2.1.0",
    auto_update: true,
    disabled_skills: ["update-changelog"],
    servers: ["docs-index", "link-checker"],
    disabled_servers: ["link-checker"],
    plugin_servers: [
      // A local server whose arguments and environment name variables: one has no value (and no default), so a launch leaves
      // the server out; one is given a plain value, one a secret, one still left to the environment, and one value
      // is for a variable the plugin no longer names.
      pluginServerOf("docs-index", {
        definition: {
          type: "local",
          command: "node",
          args: [`${pluginRoot("ext-docs", "v2")}/servers/index.js`, "--root", "${DOCS_ROOT}", "--workspace", "${WORKSPACE_ID}", "--token", "${INDEX_TOKEN}"],
          env: { LOG_LEVEL: { kind: "env", text: "info" }, INDEX_REGION: { kind: "env", text: "${INDEX_REGION:-eu}" }, CACHE_DIR: { kind: "env", text: "${DOCS_ROOT}/.cache" } },
        },
        named_variables: [
          { name: "DOCS_ROOT", places: ["args", "env"] },
          { name: "INDEX_REGION", places: ["env"] },
          { name: "INDEX_TOKEN", places: ["args"] },
          { name: "WORKSPACE_ID", places: ["args"] },
        ],
        variables: { DOCS_ROOT: { kind: "plain", text: "/Users/dev/docs" }, INDEX_TOKEN: { kind: "secret", set: true }, OLD_FLAG: { kind: "plain", text: "1" } },
        env: { INDEX_REGION: { kind: "plain", text: "us" }, NO_COLOR: { kind: "plain", text: "1" } },
        revision: 2,
        missing_variables: ["WORKSPACE_ID"],
        connection: testedAgo(12 * MINUTE, { result: "left_out", reason: "variable_not_set" }),
      }),
      pluginServerOf("link-checker", {
        definition: { type: "local", command: "npx", args: ["-y", "link-checker-mcp", "--timeout", "30"], env: {} },
        connection: testedAgo(3 * HOUR, { result: "failed", failure: "process_exited", exit_code: 1 }),
      }),
    ],
    marketplace: "mkt-acme",
    marketplace_name: "acme-plugins",
    skills: [
      skillOf("check-docs-against-code", "Finds statements in the docs that the code no longer bears out."),
      skillOf("update-changelog", "Adds the merged changes to the changelog in the project's own wording."),
      skillOf("write-product-docs", "Writes the product page for a feature from its code and its tests."),
    ],
  },
  ["2.0.0", "2.1.0"],
);
const lintPlugin = packageOf(
  "ext-lint",
  {
    kind: "plugin",
    origin: "marketplace",
    name: "lint-fixer",
    description: "Runs the project's linters and fixes what they report.",
    version: "0.9.2",
    servers: ["lint-rules", "lint-service"],
    plugin_servers: [
      pluginServerOf("lint-rules", {
        definition: { type: "local", command: "uvx", args: ["lint-rules-mcp"], env: {} },
        connection: testedAgo(2 * HOUR, { result: "connected", tools: 1 }),
      }),
      // A remote server the app signs in to, whose address names a variable with no value: the sign-in it made expired because
      // the address is no longer the one it was made for, and cannot be made again until the variable has a value.
      pluginServerOf("lint-service", {
        definition: {
          type: "remote",
          url: "https://${LINT_HOST}/mcp",
          transport: "streamable_http",
          headers: { Authorization: { kind: "env", text: "Bearer ${LINT_TOKEN}" }, "X-Client": { kind: "env", text: "octoboard" } },
        },
        named_variables: [
          { name: "LINT_HOST", places: ["url"] },
          { name: "LINT_TOKEN", places: ["headers"] },
        ],
        variables: { LINT_TOKEN: { kind: "secret", set: true } },
        oauth: { client_id: "lint-client-33a1" },
        sign_in: { state: "expired", signed_in_at: Date.now() - 6 * 24 * HOUR, expiry: "address_changed", address_changed_through: "variable" },
        revision: 1,
        missing_variables: ["LINT_HOST"],
      }),
    ],
    marketplace: "mkt-acme",
    marketplace_name: "acme-plugins",
    skills: [
      skillOf("fix-lint-errors", "Runs the linter and fixes every error it reports."),
      skillOf("explain-lint-rule", "Says why a rule fired and how the code can satisfy it."),
    ],
  },
  ["0.9.2"],
);
const teamPlugin = packageOf(
  "ext-team",
  {
    kind: "plugin",
    origin: "marketplace",
    name: "team-conventions",
    description: "Gives sessions the team's branch, commit and review conventions.",
    version: "1.2.0",
    enabled: false,
    servers: ["team-wiki"],
    plugin_servers: [
      // A server over SSE that three agents keep their own server of its name in place of.
      pluginServerOf("team-wiki", {
        definition: { type: "remote", url: "https://wiki.example.com/sse", transport: "sse", headers: { "X-Team": { kind: "env", text: "platform" } } },
        overridden_by: [
          { agent: "claude", source: "account_config" },
          { agent: "codex", source: "project_config", project: web.id },
          { agent: "copilot", source: "account_config" },
        ],
      }),
    ],
    marketplace: "mkt-local",
    marketplace_name: "team-tools",
    skills: [skillOf("follow-team-conventions", "Applies the team's branch naming, commit style and review checklist.")],
  },
  ["1.2.0"],
);
const orphan = packageOf("ext-orphan", { kind: "skill", origin: "marketplace", name: "release-notes", description: "Drafts release notes from the merged pull requests.", version: "1.0.0", enabled: false }, ["1.0.0"]);

/** The sources the import dialog is given in the scenarios that list a repository's skills or find only a marketplace. */
const SKILLS_REPOSITORY = "acme/agent-skills";
const MARKETPLACE_REPOSITORY = "acme/agent-plugins";
const HUGE_REPOSITORY = "acme/huge-monorepo";

/** The skills of a repository, in the order the daemon lists them: some with a long description that wraps, some with none,
 * and one deep in the tree, so the list is long enough to scroll and its rows differ in height. */
const repositorySkills: InspectedSkill[] = [
  { path: "skills/api-design-review", name: "api-design-review", description: "Reviews a new or changed HTTP API for naming, versioning, pagination, error shape and backwards compatibility, and lists what a client would have to change." },
  { path: "skills/branch-hygiene", name: "branch-hygiene", description: "Keeps a branch small and current: rebases it onto its target, splits unrelated changes out and clears what a merge left behind." },
  { path: "skills/changelog-entry", name: "changelog-entry", description: "Writes the changelog line for a merged change in the wording the changelog already uses." },
  { path: "skills/commit-message", name: "commit-message", description: "Drafts a Conventional Commits message from the staged diff." },
  { path: "skills/dependency-audit", name: "dependency-audit", description: "Checks the project's dependencies for known vulnerabilities, abandoned packages and licences the project cannot ship, and proposes the smallest upgrade that clears each finding. Use when a dependency changes and before a release." },
  { path: "skills/docs-sync", name: "docs-sync", description: "Finds statements in the docs that the code no longer bears out." },
  { path: "skills/error-handling", name: "error-handling", description: "Checks that every failure path reports something a person can act on." },
  { path: "skills/flaky-test-triage", name: "flaky-test-triage", description: "Reruns a failing test in isolation and in the full suite, tells an intermittent failure from a real one, and says which change introduced it." },
  { path: "skills/git-bisect-guide", name: "git-bisect-guide" },
  { path: "skills/incident-timeline", name: "incident-timeline", description: "Builds a timeline of an incident from the deploys, alerts and chat messages around it, marking what is known and what is a guess." },
  { path: "skills/migration-planner", name: "migration-planner", description: "Plans a database migration as steps that can each be deployed and rolled back on their own, with the order they must run in and the check that tells each one worked." },
  { path: "skills/onboarding-tour", name: "onboarding-tour", description: "Walks a new contributor through the repository: what each top-level folder is for, how to run it, and where to look first." },
  { path: "skills/performance-profile", name: "performance-profile", description: "Profiles a slow path, finds the dominant cost and proposes a change with the measurement that would show it worked." },
  { path: "skills/pr-description", name: "pr-description", description: "Writes the description of a pull request from its commits: what changed, why, and how to check it." },
  { path: "skills/pr-review", name: "pr-review", description: "Reviews the current diff for correctness bugs and broken project rules." },
  { path: "skills/refactor-safely", name: "refactor-safely", description: "Changes structure without changing behaviour: pins the current behaviour with tests first, then moves in steps that each keep them green." },
  { path: "skills/release-notes", name: "release-notes", description: "Drafts release notes from the merged pull requests since the last tag, grouped by what a user would notice." },
  { path: "skills/secrets-scan", name: "secrets-scan", description: "Looks for credentials in the diff and in the history it adds." },
  { path: "skills/security-review", name: "security-review", description: "Reviews the pending changes for injection, unsafe deserialisation, missing authorisation checks and secrets, and says how each could be exploited." },
  { path: "skills/test-plan", name: "test-plan", description: "Turns a requirement into the cases that must be covered, including the empty, the failed and the extreme." },
  { path: "skills/type-tightening", name: "type-tightening", description: "Replaces loose types (any, unknown casts, optional fields that are always set) with ones the compiler can check." },
  { path: "skills/ui-accessibility", name: "ui-accessibility", description: "Checks a screen against keyboard use, focus order, names for controls, contrast and what a screen reader says." },
  { path: "skills/writing/technical-blog-post", name: "technical-blog-post", description: "Shapes a write-up of a change for readers outside the team." },
  { path: "plugins/data-tools/skills/sql-explain/skills/query-plan-reader", name: "query-plan-reader", description: "Reads the plan of a slow query and says which scan, join or sort costs the most." },
];

/** The library as the section shows it in use: the built-in plugin, an imported skill, three plugins from two
 * marketplaces (one with an update, one turned off), a skill whose marketplace was removed and that is turned off, rules on most, and four marketplaces: one
 * offering plugins that are not installed beside installed ones, one whose plugins are all installed, one offering none
 * and one with a long source whose catalogue cannot be read. */
const library: ExtensionsFixture = {
  packages: [builtIn, reviewSkill, docsPlugin, lintPlugin, teamPlugin, orphan],
  rules: {
    // The orchestration plugin is first given project sessions only (a coordinator branches a project; a hub session never does).
    [builtIn.id]: [{ session_kinds: "project" }],
    [reviewSkill.id]: [{ workspace_ids: [workspace_.id], session_kinds: "project", agents: ["claude", "codex"] }],
    [docsPlugin.id]: [{ session_kinds: "project" }, { workspace_ids: [clients.id, internal.id, RETIRED_WORKSPACE], session_kinds: "hub", agents: ["claude"] }],
    [teamPlugin.id]: [{ session_kinds: "both" }],
  },
  files: {
    // As the daemon writes the plugin: its manifest in the place of each provider's plugin format, then its skill.
    [builtIn.id]: [
      { path: ".claude-plugin/plugin.json", content: BUILT_IN_MANIFEST },
      { path: ".codex-plugin/plugin.json", content: BUILT_IN_MANIFEST },
      { path: "plugin.json", content: BUILT_IN_MANIFEST },
      { path: "skills/orchestrate-child-sessions/SKILL.md", content: ORCHESTRATE_CHILD_SESSIONS_SKILL },
    ],
    [reviewSkill.id]: [
      { path: "SKILL.md", content: "---\nname: code-review\ndescription: Reviews the current diff for correctness bugs and broken project rules.\n---\n\n# Code review\n\n1. Read the diff against the target branch.\n2. Check each change against the project's conventions.\n3. Report each finding with the file, the line and a failure scenario.\n" },
      { path: "references/checklist.md", content: "# Checklist\n\n- Error paths handled\n- Tests cover the change\n- No unrelated edits\n" },
      { path: "assets/inter.woff2", size: 48_213 },
    ],
    [docsPlugin.id]: [
      { path: ".claude-plugin/plugin.json", content: "{\n  \"name\": \"docs-writer\",\n  \"description\": \"Writes and checks product documentation against the code.\",\n  \"version\": \"2.1.0\"\n}\n" },
      { path: "README.md", content: "# docs-writer\n\nWrites and checks product documentation against the code.\n\n## Skills\n\n- write-product-docs\n- check-docs-against-code\n- update-changelog\n" },
      { path: "assets/icon.png", mediaType: "image/png", data: PLUGIN_ICON_PNG },
      { path: "skills/check-docs-against-code/SKILL.md", content: "---\nname: check-docs-against-code\ndescription: Finds statements in the docs that the code no longer bears out.\n---\n\n# Checking docs against code\n\nRead each statement of the page and find the code that decides it.\n" },
      { path: "skills/update-changelog/SKILL.md", content: "---\nname: update-changelog\ndescription: Adds the merged changes to the changelog in the project's own wording.\n---\n\n# Updating the changelog\n\nAdd one line for each merged change, in the wording the changelog already uses.\n" },
      { path: "skills/write-product-docs/SKILL.md", content: WRITE_PRODUCT_DOCS_SKILL },
      { path: "skills/write-product-docs/references/style-guide.md", content: "# Style guide\n\n- Present tense, active voice.\n- One name for one thing.\n- Numbers with their unit.\n" },
    ],
  },
  marketplaces: [
    { id: "mkt-acme", name: "acme-plugins", format: "claude", source: "acme/agent-plugins", revision: "4f2c9e1", refreshed_at: NOW - 2 * 60 * 60 * 1000, created_at: NOW - 30 * DAY },
    { id: "mkt-local", name: "team-tools", format: "codex", source: "/Users/dev/code/team-tools", refreshed_at: NOW - DAY, created_at: NOW - 10 * DAY },
    { id: "mkt-labs", name: "labs-plugins", format: "claude", source: "https://git.example.com/labs/plugins.git", refreshed_at: NOW - 5 * DAY, created_at: NOW - 15 * DAY },
    { id: "mkt-partner", name: "partner-plugins", format: "claude", source: "https://git.example.com/partner-programme/shared-engineering/agent-extensions/marketplace/plugins.git", refreshed_at: NOW - 3 * DAY, created_at: NOW - 20 * DAY },
  ],
  plugins: {
    "mkt-acme": [
      { name: "docs-writer", description: "Writes and checks product documentation against the code: drafts the page for a feature from its code and its tests, finds statements the code no longer bears out, and adds the merged changes to the changelog in the project's own wording.", version: "2.2.0", installable: true, extension: docsPlugin.id },
      { name: "lint-fixer", description: "Runs the project's linters and fixes what they report.", version: "0.9.2", installable: true, extension: lintPlugin.id },
      {
        name: "test-writer",
        description: "Adds unit tests for the files a change touches.",
        version: "1.3.0",
        installable: true,
        installs: {
          kind: "plugin",
          name: "test-writer",
          description: "Adds unit tests for the files a change touches.",
          version: "1.3.0",
          skills: [skillOf("write-unit-tests", "Adds unit tests for the files a change touches.")],
        },
      },
      { name: "cloud-deploy", description: "Deploys the project to the cloud account its configuration names, from a package published on npm: it builds the project, uploads the build, switches traffic to it once its health checks pass and rolls back when they do not.", version: "3.0.1", installable: false },
    ],
    "mkt-local": [{ name: "team-conventions", description: "Gives sessions the team's branch, commit and review conventions.", version: "1.2.0", installable: true, extension: teamPlugin.id }],
    "mkt-labs": [],
    "mkt-partner": [],
  },
  catalogue: { "mkt-partner": { code: "extension_marketplace_manifest_invalid", params: { manifest: ".claude-plugin/marketplace.json" }, message: "The marketplace's catalogue .claude-plugin/marketplace.json could not be read" } },
  updates: [{ extension: docsPlugin.id, version: "2.1.0", latest_version: "2.2.0" }],
  // Opening the section tests again every enabled server whose latest result is not Connected, so each finds what its
  // library entry already shows: the two servers with a variable that has no value are left out of a launch.
  connectionTests: {
    [`${docsPlugin.id}/docs-index`]: { result: "left_out", reason: "variable_not_set" },
    [`${lintPlugin.id}/lint-service`]: { result: "left_out", reason: "variable_not_set" },
  },
  importable: {
    "/Users/dev/Downloads/pr-summary": { kind: "skill", name: "pr-summary", description: "Summarizes a pull request for its reviewers." },
    "/Users/dev/Downloads/pr-summary.zip": { kind: "skill", name: "pr-summary", description: "Summarizes a pull request for its reviewers." },
  },
  collections: {
    // A repository of many skills that is also a plugin marketplace, and too large to search fully: the list step with
    // both notes above the list.
    [SKILLS_REPOSITORY]: { skills: repositorySkills, marketplace: true, truncated: true },
    // A repository that is a plugin marketplace and holds no skill: the source step with its note.
    [MARKETPLACE_REPOSITORY]: { marketplace: true },
    // A repository too large to search that is no marketplace and where the search found no skill: the source step with
    // the truncation note.
    [HUGE_REPOSITORY]: { truncated: true },
  },
  addable: { "openai/codex-plugins": { name: "codex-plugins", format: "codex", revision: "a81d3f0" } },
};

/** A connector of the library: it has no stored versions, and its server is the package's content. */
function connectorOf(id: string, name: string, connector: ConnectorServer, fields: Partial<Pick<ExtensionPackage, "description" | "enabled" | "connector_sign_in" | "connector_missing_variables" | "connection" | "overridden_by">> = {}): ExtensionPackage {
  return { id, kind: "connector", origin: "created", name, skills: [], auto_update: false, enabled: true, created_at: NOW - 3 * DAY, current_version: "", versions: [], connector, connector_revision: 1, ...fields };
}

/** A local server whose environment holds a value of each kind, with a working directory. */
const filesystem = connectorOf(
  "con-files",
  "filesystem",
  {
    type: "local",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "/Users/dev/code"],
    env: { LOG_LEVEL: { kind: "plain", text: "info" }, ROOT_DIRECTORY: { kind: "env", text: "${CODE_ROOT}/code" }, API_TOKEN: { kind: "secret", set: true } },
    cwd: "/Users/dev/code",
  },
  // CODE_ROOT is not set in the login shell's environment, so a launch leaves the connector out of sessions.
  { description: "Reads and writes the files of the code folder.", connector_missing_variables: ["CODE_ROOT"] },
);
/** Remote servers that sign in with OAuth: signed in, expired and signed out. */
const linear = connectorOf("con-linear", "linear", { type: "remote", url: "https://mcp.linear.app/mcp", transport: "streamable_http", headers: {}, oauth: {} }, { description: "Issues and projects of the team.", connector_sign_in: { state: "signed_in", signed_in_at: Date.now() - 2 * HOUR }, connection: testedAgo(5 * MINUTE, { result: "connected", tools: 18 }) });
const sentry = connectorOf(
  "con-sentry",
  "sentry",
  {
    type: "remote",
    url: "https://mcp.sentry.dev/mcp",
    transport: "streamable_http",
    headers: { Authorization: { kind: "secret", set: true }, "X-Api-Key": { kind: "secret", set: true } },
    oauth: { client_id: "sentry-client-8f2a41", client_secret: { kind: "secret", set: true } },
  },
  {
    description: "Errors and releases of the production projects.",
    connector_sign_in: { state: "expired", signed_in_at: Date.now() - 9 * 24 * HOUR, error: "The refresh token was revoked by the server." },
    connection: testedAgo(HOUR, { result: "auth_required", failure: "http_status", status: 401 }),
    // Two agents keep their own server of its name: one from a project's configuration, one from its account's.
    overridden_by: [
      { agent: "codex", source: "project_config", project: web.id },
      { agent: "copilot", source: "account_config" },
    ],
  },
);
const notion = connectorOf("con-notion", "notion", { type: "remote", url: "https://mcp.notion.com/mcp", transport: "streamable_http", headers: {}, oauth: {} }, { connector_sign_in: { state: "signed_out" } });
/** A local server turned off, and a remote one over SSE, which cannot sign in with OAuth. */
const postgres = connectorOf("con-postgres", "postgres", { type: "local", command: "uvx", args: ["mcp-server-postgres", "--read-only"], env: { DATABASE_URL: { kind: "secret", set: false } } }, { description: "Reads the staging database.", enabled: false });
const internalDocs = connectorOf(
  "con-docs",
  "internal-docs",
  { type: "remote", url: "https://docs.internal.example.com/sse", transport: "sse", headers: { Authorization: { kind: "secret", set: true }, "X-Team": { kind: "plain", text: "platform" } } },
  { description: "Searches the internal handbook.", connection: testedAgo(2 * 24 * HOUR, { result: "unreachable", failure: "connect_failed", message: "Connection refused (os error 61)" }) },
);

/** A remote server whose sign-in expired and that has a secret header not set: its row has one danger mark for both. */
const datadog = connectorOf(
  "con-datadog",
  "datadog",
  { type: "remote", url: "https://mcp.datadoghq.com/mcp", transport: "streamable_http", headers: { "DD-API-KEY": { kind: "secret", set: false } }, oauth: {} },
  { description: "Dashboards and monitors of the production account.", connector_sign_in: { state: "expired", signed_in_at: Date.now() - 20 * 24 * HOUR, error: "invalid_grant: the refresh token has expired" } },
);

/** A connector of a kind of server a newer daemon has: this build lists it neutrally, with no kind, no target and no
 * Configure. */
const bridge = connectorOf("con-bridge", "legacy-bridge", { type: "websocket", url: "wss://bridge.example.com/mcp" } as unknown as ConnectorServer, { description: "A server of a kind this version does not know." });

/** The library with its connectors: local and remote ones, one turned off with a secret that is not set, three that sign
 * in with OAuth (signed in, expired with a reason, signed out), one whose expired sign-in comes with a secret not set,
 * one of a kind of server this build does not know, their rules on some. */
export const connectorLibrary: ExtensionsFixture = {
  ...library,
  packages: [...library.packages!, filesystem, linear, sentry, notion, postgres, datadog, internalDocs, bridge],
  // What the test that opening the section runs finds for each enabled connector that is not connected: the same as the
  // library shows. legacy-bridge's test ends without a result, which the daemon refuses as the untyped failure of a test
  // that did not finish, so it keeps no result.
  connectionTests: {
    ...library.connectionTests,
    [filesystem.id]: { result: "left_out", reason: "variable_not_set" },
    [sentry.id]: { result: "auth_required", failure: "http_status", status: 401 },
    [notion.id]: { result: "auth_required", failure: "sign_in_needed" },
    [datadog.id]: { result: "left_out", reason: "secret_not_set" },
    [internalDocs.id]: { result: "unreachable", failure: "connect_failed", message: "Connection refused (os error 61)" },
  },
  testRefused: { [bridge.id]: { code: "internal_error", params: { detail: "the connection test did not finish" }, message: "the connection test did not finish" } },
  rules: { ...library.rules, [filesystem.id]: [{ session_kinds: "project" }], [linear.id]: [{ session_kinds: "both" }, { workspace_ids: [clients.id], session_kinds: "hub", agents: ["claude"] }], [sentry.id]: [{ session_kinds: "both" }], [datadog.id]: [{ session_kinds: "project" }], [internalDocs.id]: [] },
};

/** The loopback address notion's sign-in waits on, on the daemon's machine, which the sign-in that is started answers with. */
export const NOTION_CALLBACK: LoopbackCallback = { scheme: "http", host: "localhost", port: 33418, path: "/callback" };

/** The library with notion's sign-in carrying that callback. */
export const callbackConnectorLibrary: ExtensionsFixture = { ...connectorLibrary, signInCallback: NOTION_CALLBACK };

/** Starts notion's sign-in from its row, which this window then waits on. */
export const signInToNotion: Step = (ui) => ui.press(ui.t("settings.extensions.connector.signIn.signInLabel", { name: "notion" }));
/** Waits for notion's Paste address button, which comes with the daemon's answer to the sign-in. */
export const waitForPasteAddress: Step = (ui) => ui.waitForControl(ui.t("settings.signInCallback.openLabel", { name: "notion" }));

/** A server name of the full length a connector may have, which wraps in the import dialog. */
const LONG_SERVER = "weather-forecasts-and-storm-warnings-for-the-field-service-teams";

/** The MCP JSON the import dialog's review is made from: two servers that can be created, one whose name the library has
 * (without regard to case) and one of a transport no connector has. */
const MCP_JSON = JSON.stringify({
  mcpServers: {
    github: { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"], env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" } },
    [LONG_SERVER]: { type: "http", url: "https://weather.example.com/mcp" },
    Linear: { url: "https://mcp.linear.app/mcp" },
    socket: { type: "ws", url: "wss://socket.example.com/mcp" },
  },
});

const openSection: Step[] = [(ui) => ui.press(ui.t("rail.settings")), (ui) => ui.press(ui.t("settings.section.extensions"))];
const openSkills: Step[] = [...openSection, (ui) => ui.pressTab(ui.t("settings.extensions.tab.skills"))];
const openPlugins: Step[] = [...openSection, (ui) => ui.pressTab(ui.t("settings.extensions.tab.plugins"))];
/** The section opens on its Connectors tab. */
export const openConnectors: Step[] = openSection;
const configureServer = (name: string): Step => (ui) => ui.press(ui.t("settings.extensions.pluginServer.configureLabel", { name }));
/** Presses the status badge of the row of `name`, which opens the details popover; `status` words what the badge reads. */
const openStatusOf = (name: string, status: (t: Parameters<Step>[0]["t"]) => string): Step => (ui) =>
  ui.press(ui.t("settings.extensions.serverStatus.label", { status: status(ui.t), name }));
const openMarketplace: Step[] = [...openSection, (ui) => ui.pressTab(ui.t("settings.extensions.tab.marketplace"))];
/** The Add menu of the Connectors tab, where the section opens: New connector and Import MCP JSON. */
const openAddMenu: Step[] = [...openConnectors, (ui) => ui.press(ui.t("settings.extensions.add.label"))];
/** On the Skills and Plugins tabs Add is one button that opens the import dialog, with no menu. */
const openImport: Step[] = [...openSkills, (ui) => ui.press(ui.t("settings.extensions.add.import"))];
/** On the Marketplace tab Add is one button that opens the Add marketplace dialog, with no menu. */
const openAddMarketplace: Step[] = [...openMarketplace, (ui) => ui.press(ui.t("settings.extensions.marketplace.add.title"))];
/** The Remove marketplace confirmation of acme-plugins, which docs-writer and lint-fixer are installed from. */
const openRemovalOfAcme: Step[] = [...openMarketplace, (ui) => ui.press(ui.t("settings.extensions.marketplace.actions", { marketplace: "acme-plugins" })), (ui) => ui.pressMenuItem(ui.t("common.remove"))];
const tickWithPlugins: Step = (ui) => ui.press(ui.t("settings.extensions.marketplace.remove.withPlugins.label", { count: 2 }));
const openCatalogueOf = (marketplace: string): Step => (ui) => ui.press(ui.t("settings.extensions.marketplace.plugins.open", { marketplace }));
const openFilesOf = (name: string): Step => (ui) => ui.press(ui.t("settings.extensions.files.openLabel", { name }));
const openMenuOf = (name: string): Step[] => [(ui) => ui.press(ui.t("settings.extensions.actions", { name }))];

export const extensionsScenarios: Scenario[] = [
  {
    id: "settings-extensions",
    group: GROUP,
    category: "normal",
    title: "Extensions, Skills tab",
    description:
      "The section after Memory, led by a sentence that rule changes reach only new and restarted sessions, then one underline tab strip, Connectors, Skills (selected), Plugins and Marketplace, with three icon buttons at its end (Support by agent, Update all and Add, a + button that opens the import dialog directly, with no menu) and the search field on its own row below; the strip and the buttons stay on one row in a narrow window. Under it the skills in three groups with sticky headings, each with its count: Built in (orchestrate-child-sessions, with a Plugin: octoboard-orchestration badge), Imported (code-review) and From marketplaces (the skills of docs-writer, lint-fixer and team-conventions with their plugin's badge, and release-notes, from a removed marketplace). Every row reads source · description on one line that truncates, and is pressable: it opens the files of its package. A skill of a plugin carries only what is its own, its name, the Plugin: badge, a Disabled badge where it applies, that line and a switch (Enable plus its name); it has no rules, no automatic-update line and no menu, and an empty space where the menu would be keeps its switch in one column with those of the rows that have a menu. update-changelog of docs-writer is turned off on its own, so its row has a Disabled badge and its switch off while its siblings are on, and the skills of team-conventions, whose plugin is turned off, carry a Disabled badge with their switches off and unavailable. Pressing one opens the files of that skill alone. A standalone skill keeps its rules and its menu: code-review, imported, and release-notes, from a removed marketplace, which also shows its own version, end with a switch and then the menu, and under the line say the Rules: label with one rule a line, or that there are no rules and it reaches no session. The menu of code-review has Rules and Delete, that of release-notes Rules, Versions and Uninstall. release-notes is turned off, so its row carries a Disabled badge and its switch is off (turning a switch on or off reaches new and restarted sessions only).",
    state,
    extensions: library,
    steps: openSkills,
  },
  {
    id: "settings-extensions-plugins",
    group: GROUP,
    category: "normal",
    title: "Extensions, Plugins tab",
    description:
      "The Plugins tab: the same groups, now of plugins, each row, pressable to open the plugin's files, with its version badge, an N skills badge (only when it holds skills) and a switch (Enable plus its name) before the menu. A plugin that declares MCP servers has only a count badge for them, N MCP servers (docs-writer 2, lint-fixer 2, team-conventions 1), after its skills badge: its servers are not listed or switched here but on the Connectors tab. docs-writer's second rule names several workspaces, so its Rules line reads \"Hub sessions · Client work, Internal tools, Deleted workspace · Claude Code\", the workspace that no longer exists named once as Deleted workspace. octoboard-orchestration is built in with a long description that truncates and no Delete in its menu; docs-writer, lint-fixer and team-conventions come from marketplaces, docs-writer updating automatically, lint-fixer with no rules so its line says it reaches no session; team-conventions is turned off, so its row carries a Disabled badge and its switch is off. Skill-only items are not listed here. Update all, the second icon button of the strip, checks the marketplaces and installs what is newer: pressing it installs 2.2.0 of docs-writer, which the row's version badge then shows, and a success notice says Updated 1 skill or plugin (a second press says everything is up to date). The notice goes away by itself, so it is not part of the initial view.",
    state,
    extensions: library,
    steps: openPlugins,
  },
  {
    id: "settings-extensions-row-menu",
    group: GROUP,
    category: "normal",
    title: "Extensions, menu of a plugin from a marketplace",
    description: "The menu of docs-writer on the Plugins tab, open under its icon: Rules, Versions and, after a separator, a red Uninstall, each with its icon; an imported package has Delete there instead. Versions is the entry point for updating the one package (its Update now button, and the auto-update switch); Update all stays in the tab's toolbar. Neither an imported package nor release-notes (on the Skills tab) has Versions' update controls, and a built-in plugin has no Delete. A plugin's own skills have no menu at all.",
    state,
    extensions: library,
    steps: [...openPlugins, ...openMenuOf("docs-writer")],
  },
  {
    id: "settings-extensions-updating",
    group: GROUP,
    category: "normal",
    title: "Extensions, a plugin being updated",
    description: "Update now was pressed in the Versions dialog of docs-writer (opened from its menu on the Plugins tab) and its install has not finished: the Update now button is pending (a spinner over its label) and the dialog stays closable; behind it, once it is closed, the row of docs-writer shows a small spinner after its name and badges. The notice that says what the update did comes with the answer.",
    state,
    extensions: { ...library, installPending: true },
    steps: [...openPlugins, ...openMenuOf("docs-writer"), (ui) => ui.pressMenuItem(ui.t("settings.extensions.versions.open")), (ui) => ui.press(ui.t("settings.extensions.update.now"))],
  },
  {
    id: "settings-extensions-connectors",
    group: GROUP,
    category: "normal",
    title: "Extensions, Connectors tab",
    description: "The Connectors tab, the one the section opens on, with a search field that names connectors and servers and the strip's icon buttons (Support by agent and the Add menu; there is no Update all here). Two groups, each with its count: Connectors, with eight rows, and below them From plugins, with the five MCP servers of the installed plugins (below the first screen in a short window). A connector row is pressable to configure it: a name with a Local or Remote badge and ONE status badge (a button ending in a chevron that opens a details popover), the target in one line that truncates and the description, then the Rules: label with one rule a line, or that there are none (internal-docs), then, at the end, a switch (Enable plus its name) and a menu with Configure, Rules and Delete. A remote connector that signs in with OAuth also has a button beside the switch. The status is the most pressing of what is known: linear Connected, with its own plain \"18 tools\" badge after the pill (Sign out beside the switch), sentry Sign-in expired (Sign in again; its details also hold the Overridden section), datadog Secret not set (its sign-in has expired too, and its details hold both), notion Not signed in (Sign in), internal-docs Unreachable, postgres Disabled (its switch off), filesystem Variables not set (the login shell does not set CODE_ROOT), and legacy-bridge, which has no test result, Not tested in the neutral colour (the test that opening the section starts for every enabled server that is not Connected ended without a result for it; the others were tested again at once and keep the statuses named here). The popover (resting the mouse on the badge, or a tap or the keyboard) holds the sign-in state, the connection test under a Connection test heading with its age (\"5 minutes ago\") at the end of the heading line in smaller muted type, then one result line of the result badge (Connected) and the tool count as a badge of its own (\"18 tools\"), and, for a failure, the account of why in the app's words on a line of its own beneath with the server's or system's own words under it as a diagnostic, an Overridden section under its own heading naming the agents that use their own server of the name instead with where theirs comes from (a project's configuration, named; an account's), the values not set, and the actions Test connection and Configure, standing under a groove across the popover's full width. legacy-bridge is of a kind of server this version does not know: no Local or Remote badge, no target, no Configure, and pressing the row opens its Rules. The From plugins rows are one MCP server each, sorted by plugin then name: its name, a Plugin: badge naming its plugin, Local or Remote, one status badge, the target, and no description or rules line (those are its plugin's). docs-index reads Variables not set (WORKSPACE_ID has no value); link-checker is Disabled; lint-rules is Connected, followed by a \"1 tool\" badge; lint-service is a remote server whose address names a variable with no value, so it reads Variables not set and its Sign in again is unavailable; team-conventions is off, so team-wiki reads Disabled with its switch off and unavailable. A plugin server's menu has Configure and Plugin rules, with no Delete (Test connection is in the status details). The target of each row reads left to right whatever the language.",
    state,
    extensions: connectorLibrary,
    steps: openConnectors,
  },
  {
    id: "settings-extensions-connectors-empty",
    group: GROUP,
    category: "normal",
    title: "Extensions, no connectors",
    description: "The Connectors tab with no connector (the library holds a skill and a plugin that declares no MCP server, which this tab does not list): an empty state, \"No connectors yet\", saying how one is added, with New connector as its primary button and Import MCP JSON beside it. The search field and the strip stay as on the other tabs.",
    state,
    extensions: { packages: [reviewSkill, builtIn], importable: library.importable, addable: library.addable },
    steps: openConnectors,
  },
  {
    id: "settings-extensions-connector-signing-in",
    group: GROUP,
    category: "normal",
    title: "Connector waiting for its sign-in in the browser",
    description: "The daemon's listing reports a browser sign-in to notion as waiting, begun before this window looked (nothing here finishes it): the row's status badge reads Signing in… (accent colour, announced) in place of Not signed in, and beside the switch stand Cancel and Sign in, which is pending. Cancel ends the wait and puts the row back as it was, saying nothing.",
    state,
    extensions: { ...connectorLibrary, packages: connectorLibrary.packages!.map((held) => (held.id === notion.id ? { ...held, connector_sign_in: { state: "signed_out" as const, waiting_run: 1 } } : held)) },
    steps: openConnectors,
  },
  {
    id: "settings-extensions-connector-paste-address",
    group: GROUP,
    category: "normal",
    title: "Connector sign-in, Paste address",
    description: "Sign in was pressed on notion, in a window that is not on the daemon's machine, and its sign-in waits at a loopback address: the row's status reads Signing in…, and before Cancel stands the secondary Paste address button, as the way to finish when the browser cannot reach the page it is sent to. Sign in stays pending.",
    state,
    extensions: callbackConnectorLibrary,
    steps: [...openConnectors, signInToNotion, waitForPasteAddress],
  },
  {
    id: "settings-extensions-connector-paste-address-dialog",
    group: GROUP,
    category: "normal",
    title: "Connector sign-in, the Finish signing in dialog",
    description: "Paste address was pressed on notion's row: the Finish signing in dialog, with a sentence naming notion as a chip and saying its sign-in needs the address the browser is sent to, then the field \"Address from the browser\" focused, empty, with the example address as its placeholder and the line on what to paste. Cancel and Send are in the footer; Send stays available, and pressed with nothing typed it says under the field to paste the address from the browser.",
    state,
    extensions: callbackConnectorLibrary,
    steps: [...openConnectors, signInToNotion, waitForPasteAddress, (ui) => ui.press(ui.t("settings.signInCallback.openLabel", { name: "notion" }))],
  },
  {
    id: "settings-extensions-connector-edit-local",
    group: GROUP,
    category: "normal",
    title: "Connector editor, a local server with its environment",
    description: "Configure connector opens on filesystem, with its command, arguments and working directory. Environment variables has a heading with a help tip and no tab strip. The introduction explains that these variables are passed to the server at startup. A warning names CODE_ROOT, missing from the login shell. The compact rows show LOG_LEVEL as plain text, ROOT_DIRECTORY as a variable reference and API_TOKEN as a stored secret with Clear and Replace. Each row labels Environment variable name and Value type, with an X to remove the row. Plain text and variable references have a visible Value label. Scroll down in a short window to see Add environment variable.",
    state,
    extensions: connectorLibrary,
    steps: [...openConnectors, configureServer("filesystem")],
  },
  {
    id: "settings-extensions-connector-values-help",
    group: GROUP,
    category: "normal",
    title: "Connector editor, the help tip on the kinds of value open",
    description: "The \"?\" beside the Environment variables heading of the local connector filesystem is open on its popover: one entry for each kind of value, Plain text, Variable reference and Secret, each with the line saying when to pick it. Look at the Secret line, the longest, which says the value is kept in the system's credential store or, where the system has none or it refuses, in plain text in the app's secrets file that only the user can read: it wraps within the popover's width without clipping or overflowing, in every language. The popover stays inside the window.",
    state,
    extensions: connectorLibrary,
    steps: [...openConnectors, configureServer("filesystem"), (ui) => ui.touchPress(ui.t("settings.extensions.pluginServer.envHelpLabel"))],
  },
  {
    id: "settings-extensions-connector-edit-remote",
    group: GROUP,
    category: "normal",
    title: "Connector editor, a remote server with OAuth and stored secrets",
    description: "Configure connector opens on sentry. Below a warning about agents with their own server of this name, the editable connection fields lead to Headers and Sign-in. The selected Headers tab explains that each request carries these headers. Authorization and X-Api-Key each show Header name and Value type above the controls and an X to remove the row. Both secrets read Set and offer Clear and Replace. Add header follows the rows. The help tip at the end of the strip explains header values.",
    state,
    extensions: connectorLibrary,
    steps: [...openConnectors, configureServer("sentry")],
  },
  {
    id: "settings-extensions-connector-edit-remote-sign-in",
    group: GROUP,
    category: "normal",
    title: "Connector editor, OAuth client and stored secret",
    description: "The Sign-in tab of sentry shows the OAuth switch on, its help tip, the client ID and a stored client secret with Clear and Replace. The dialog keeps the height of the taller panel when switching between Headers and Sign-in.",
    state,
    extensions: connectorLibrary,
    steps: [...openConnectors, configureServer("sentry"), (ui) => ui.pressTab(ui.t("settings.extensions.pluginServer.tab.signIn"))],
  },
  {
    id: "settings-extensions-connector-new-secret-header",
    group: GROUP,
    category: "normal",
    title: "Connector editor, an empty secret header",
    description: "The Headers tab of linear has one new row. Header name and Value type label the empty name field and the Secret select. Secret value labels the empty password field with its visibility toggle. The X removes the row. The labels stay visible when typing replaces the placeholders.",
    state,
    extensions: connectorLibrary,
    steps: [
      ...openConnectors,
      configureServer("linear"),
      (ui) => ui.press(ui.t("settings.extensions.pluginServer.added.addHeader")),
      (ui) => ui.press(ui.t("settings.extensions.connector.kind.plain")),
      (ui) => ui.press(ui.t("settings.extensions.connector.kind.secret")),
    ],
  },
  {
    id: "settings-extensions-connector-edit-sse",
    group: GROUP,
    category: "normal",
    title: "Connector editor, a remote server over SSE",
    description: "The Headers tab of internal-docs shows a replacement for the stored Authorization secret. The password field is labeled New secret value and has a visibility toggle and an X to cancel replacing. The X beside the value type removes the whole row. The plain text of X-Team appears under Value. On the Sign-in tab, the OAuth switch is unavailable with an explanation because the transport is SSE.",
    state,
    extensions: connectorLibrary,
    steps: [...openConnectors, configureServer("internal-docs"), (ui) => ui.press(ui.t("settings.extensions.connector.secret.replace"))],
  },
  {
    id: "settings-extensions-connector-new",
    group: GROUP,
    category: "normal",
    title: "Connector editor, a new connector",
    description: "New connector, chosen in the Add menu: the Name field is focused and the Server select reads Local command. The empty fields prompt for a name and description, show command and argument syntax examples and give the agent's default for Working directory; the Environment variables section says there are none and offers Add environment variable. Create is the confirm button; nothing is checked until it is pressed.",
    state,
    extensions: connectorLibrary,
    steps: [...openAddMenu, (ui) => ui.pressMenuItem(ui.t("settings.extensions.connector.newTitle"))],
  },
  {
    id: "settings-extensions-connection-testing",
    group: GROUP,
    category: "normal",
    title: "Connection test running, in a connector's status popover",
    description: "Test connection was pressed in the details popover of the status badge of linear's row, and its test has not answered: the button stays in the popover, pending (a spinner over its label, marked busy), and in the Connection test section above it a line of plain text with no spinner of its own says Testing the connection…, in place of the earlier test's result and its age, announced to a screen reader. The same line shows in the popover of a plugin server's row while a test started from this window runs, and in the popover of every enabled server that was not Connected when the section opened, since opening the section tests those again (here none of the tests answers); the automatic test the daemon runs after a save only updates the result when it arrives. The editors show no connection state and no Test connection.",
    state,
    extensions: { ...connectorLibrary, testPending: true },
    steps: [...openConnectors, openStatusOf("linear", (t) => t("settings.extensions.connection.connected")), (ui) => ui.press(ui.t("settings.extensions.connection.test"))],
  },
  {
    id: "settings-extensions-plugin-server-edit-local",
    group: GROUP,
    category: "normal",
    title: "Plugin server editor, plugin variables and their usage tags",
    description: "The Plugin variables tab of docs-index explains how the plugin fills placeholders such as ${NAME}. Usage tags sit beside the Variable name label. Each name ends in a lock. Hover over it to see why the plugin fixes the name. The text keeps its normal contrast and can be selected and copied. DOCS_ROOT has both Argument and Environment variable tags. The Value type select sits beside the name, with the value below. INDEX_REGION has From environment selected, with no value field or explanation below. The same choice for WORKSPACE_ID shows a warning because the variable is missing. INDEX_TOKEN is a stored secret used on the command line. No longer used starts collapsed, with the usual gap and no divider above it.",
    state,
    extensions: connectorLibrary,
    steps: [...openConnectors, configureServer("docs-index")],
  },
  {
    id: "settings-extensions-plugin-server-variables-help",
    group: GROUP,
    category: "normal",
    title: "Plugin server editor, help for plugin variables",
    description: "The help popover at the end of the tab strip explains who defines the variable names, how to read the usage tags and where From environment gets its value. The two remaining choices, Plain text and Secret, each have their own explanation.",
    state,
    extensions: connectorLibrary,
    steps: [...openConnectors, configureServer("docs-index"), (ui) => ui.touchPress(ui.t("settings.extensions.pluginServer.variablesHelpLabel"))],
  },
  {
    id: "settings-extensions-plugin-server-unused",
    group: GROUP,
    category: "normal",
    title: "Plugin server editor, an unused variable with its saved value",
    description: "No longer used is expanded below the active plugin variables of docs-index. OLD_FLAG has a lock inside its name field and no usage tags, a saved plain text value and a focused remove button. The explanation above the row says when a removed value can be set again.",
    state,
    extensions: connectorLibrary,
    steps: [
      ...openConnectors,
      configureServer("docs-index"),
      (ui) => ui.press(ui.t("settings.extensions.pluginServer.unused")),
      (ui) => ui.focusControl(ui.t("settings.extensions.pluginServer.variable.removeLabel", { name: "OLD_FLAG" })),
    ],
  },
  {
    id: "settings-extensions-plugin-server-edit-local-env",
    group: GROUP,
    category: "normal",
    title: "Plugin server editor, inherited, overridden and added environment variables",
    description: "The Environment variables tab of docs-index explains which values the local server receives at startup. All rows share the same labels and columns. The three plugin-defined names and the inherited values of LOG_LEVEL and CACHE_DIR each have a lock at the end of the field. Hover over a name lock for the reason the name is fixed, then a value lock for how to override the plugin’s value. All five fields allow selection and copying. INDEX_REGION has an editable plain text override of us with no lock on the value. Under Added by you, NO_COLOR has an editable name and value and is the only row with a remove button.",
    state,
    extensions: connectorLibrary,
    steps: [...openConnectors, configureServer("docs-index"), (ui) => ui.pressTab(ui.t("settings.extensions.pluginServer.tab.env"))],
  },
  {
    id: "settings-extensions-plugin-server-edit-remote",
    group: GROUP,
    category: "normal",
    title: "Plugin server editor, a remote server with OAuth and a variable in its address",
    description: "The Configure connector subtitle names lint-service, its plugin lint-fixer and the server kind, Remote server. On the selected Plugin variables tab, a lock marks each read-only name. The Variable name label has a URL tag for LINT_HOST and a Header tag for LINT_TOKEN. LINT_TOKEN has a stored secret. Both Plugin variables and Sign-in carry warnings because the server address needs LINT_HOST, which is missing from the environment.",
    state,
    extensions: connectorLibrary,
    steps: [...openConnectors, configureServer("lint-service")],
  },
  {
    id: "settings-extensions-plugin-server-edit-remote-headers",
    group: GROUP,
    category: "normal",
    title: "Plugin server editor, inherited request headers",
    description: "The Headers tab of lint-service explains that the remote server receives these headers with each request. Authorization and X-Client show Header name, Value type and Value. Hover over the lock in Header name to see that the plugin defines the name. The lock in Value explains how to override the inherited text by choosing another value type. The value lock disappears when you do. Neither row has a remove button. You can select and copy the names and values, including the variable reference in Authorization. Add header creates an editable row under Added by you.",
    state,
    extensions: connectorLibrary,
    steps: [...openConnectors, configureServer("lint-service"), (ui) => ui.pressTab(ui.t("settings.extensions.pluginServer.tab.headers"))],
  },
  {
    id: "settings-extensions-plugin-server-edit-single",
    group: GROUP,
    category: "normal",
    title: "Plugin server editor, a local server whose plugin names no variables",
    description: "Configure lint-rules, a local MCP server of the plugin lint-fixer that names no variable: with only the Environment variables part left, no tab strip is drawn (a strip of one tab has nothing to switch), and the part stands directly under the plugin's definition, which is one line (the command, uvx lint-rules-mcp) and so shows inline, with no disclosure, under its own heading, Environment variables, with its \"?\" help tip beside it. The spacing between the disclosure, the heading and the rows is the dialog's own, one step.",
    state,
    extensions: connectorLibrary,
    steps: [...openConnectors, configureServer("lint-rules")],
  },
  {
    id: "settings-extensions-import-json",
    group: GROUP,
    category: "normal",
    title: "Import MCP JSON dialog, review of what it holds",
    description: "The second step of Import MCP JSON, after Read: the sentence says how many servers the JSON holds and a muted line how many are skipped, then a list with a checkbox each. github (a local command) and weather-forecasts-and-storm-warnings-for-the-field-service-teams (a remote server, whose name wraps in a narrow window, its badge on a line of its own midway between the name and the target) are checked, each with its target under the name and a Local or Remote badge; Linear, which differs from the connector linear in case only, has a Skipped badge after its badges and an unavailable checkbox, since a connector of that name exists already; socket, a WebSocket server, is Skipped as a form no connector has, so it has no target and no Local or Remote badge, and its checkbox is unavailable too (the reason of each is the checkbox's unavailable hint). Create 2 connectors, the button, counts the checked servers; Back returns to the JSON.",
    state,
    extensions: connectorLibrary,
    steps: [
      ...openAddMenu,
      (ui) => ui.pressMenuItem(ui.t("settings.extensions.mcpJson.title")),
      (ui) => ui.focus(ui.t("settings.extensions.mcpJson.textLabel")),
      (ui) => ui.type(MCP_JSON),
      (ui) => ui.press(ui.t("settings.extensions.mcpJson.read")),
    ],
  },
  {
    id: "settings-extensions-import-json-invalid",
    group: GROUP,
    category: "exceptional",
    title: "Import MCP JSON dialog, text that is not an MCP JSON",
    description: "The first step of Import MCP JSON with text that is not JSON typed in and Read pressed: the daemon refused it, so the field names the problem under itself (that the text is not an MCP JSON) and the dialog stays on this step with the text kept, the Choose a file button under the field and Read as the confirm button. JSON that parses but holds no servers is refused in the same place (the daemon found no server in it), with its own sentence, that the JSON holds no MCP servers.",
    state,
    extensions: connectorLibrary,
    steps: [
      ...openAddMenu,
      (ui) => ui.pressMenuItem(ui.t("settings.extensions.mcpJson.title")),
      (ui) => ui.focus(ui.t("settings.extensions.mcpJson.textLabel")),
      (ui) => ui.type('{ "mcpServers": '),
      (ui) => ui.press(ui.t("settings.extensions.mcpJson.read")),
    ],
  },
  {
    id: "settings-extensions-marketplace",
    group: GROUP,
    category: "normal",
    title: "Extensions, Marketplace",
    description:
      "The Marketplace tab, selected, lists only the added marketplaces under Added marketplaces with their count, one row each: the name, a format badge (Claude Code or Codex), the source in monospace (partner-plugins' long one fades out at the edge), a Refresh icon button and a menu with Remove; the strip's own icon button is Refresh all marketplaces, where the other tabs have Update all. The format badge names the agent that defines the format. At a phone width (width=390 in the page's width control) the source and a status each clip within their own share of the row, partner-plugins' long source and its failure being the longest. After the source, on the same line, a status says how many plugins are not installed (acme-plugins: 2 not installed), All installed (team-tools), Offers no plugins (labs-plugins), or, in the danger colour, Could not list the plugins (partner-plugins). The whole row is pressable through its name, with a hover tint, and opens the plugins dialog.",
    state,
    extensions: library,
    steps: openMarketplace,
  },
  {
    id: "settings-extensions-marketplace-plugins",
    group: GROUP,
    category: "normal",
    title: "Marketplace plugins dialog",
    description:
      "The dialog titled Marketplace plugins, opened from the row of acme-plugins, with the subtitle naming it. It lists all four plugins it offers: docs-writer and lint-fixer with the version and then an Installed badge after the name, and a red Uninstall button at the end of the row, test-writer with Install there, and cloud-deploy, whose Install is unavailable since the app cannot install from its source. The descriptions of docs-writer and cloud-deploy are long and wrap onto several lines under the name and beside the button, in place of fading out on one line. Installing test-writer keeps the dialog open and its row says Installed after the version with Uninstall in place of Install, so more plugins can be installed; the section behind it stays on the Marketplace tab, an Installed test-writer notice shows, and the plugin gets the default rule, every session of every agent, with no Rules dialog. Keyboard focus moves to the next Install that can be pressed (an unavailable one is skipped), else the previous one, else the dialog's close button, never to the Uninstall that took Install's place. Uninstall asks first; test-writer's confirmation, once it is installed, says only that every version goes, since it has no MCP servers.",
    state,
    extensions: library,
    steps: [...openMarketplace, openCatalogueOf("acme-plugins")],
  },
  {
    id: "settings-extensions-marketplace-uninstall",
    group: GROUP,
    category: "normal",
    title: "Uninstall plugin confirmation, over the Marketplace plugins dialog",
    description:
      "The confirmation titled Uninstall plugin, opened with Uninstall on the row of docs-writer and shown over the Marketplace plugins dialog of acme-plugins: it names docs-writer, says it is uninstalled with every version it holds and the values, secrets and sign-ins of its MCP servers, the longest form of the sentence, which wraps, and that sessions launched from now on are no longer given it, with Cancel and a destructive Uninstall button. Uninstalling returns to the dialog with Install back on the row of docs-writer and focus on it; cancelling returns to its Uninstall.",
    state,
    extensions: library,
    steps: [...openMarketplace, openCatalogueOf("acme-plugins"), (ui) => ui.press(ui.t("settings.extensions.uninstall.label", { name: "docs-writer" }))],
  },
  {
    id: "settings-extensions-marketplace-plugins-failed",
    group: GROUP,
    category: "exceptional",
    title: "Marketplace plugins dialog, catalogue could not be listed",
    description: "The Marketplace plugins dialog of partner-plugins, whose catalogue could not be read: a failure, Could not list the plugins, with the reason in the app's own words and Try again, which fails again here.",
    state,
    extensions: library,
    steps: [...openMarketplace, openCatalogueOf("partner-plugins")],
  },
  {
    id: "settings-extensions-marketplace-remove",
    group: GROUP,
    category: "normal",
    title: "Remove marketplace confirmation",
    description: "The confirmation titled Remove marketplace, opened from the menu of acme-plugins on the Marketplace tab: it names acme-plugins, says the plugins installed from it stay but can no longer be updated, with a destructive Remove button. Under that, an unticked checkbox offers to uninstall the two plugins installed from it too, with a note that says it covers only this marketplace's plugins and what goes with them, their MCP servers' values, secrets and sign-ins included, and a collapsed Details that lists docs-writer and lint-fixer. Removing drops its row.",
    state,
    extensions: library,
    steps: openRemovalOfAcme,
  },
  {
    id: "settings-extensions-marketplace-remove-with-plugins",
    group: GROUP,
    category: "normal",
    title: "Remove marketplace confirmation, uninstalling its plugins",
    description: "The Remove marketplace confirmation of acme-plugins with its checkbox ticked and Details open: the message says the two plugins installed from it will be uninstalled too instead of saying they stay, Details lists docs-writer and lint-fixer, a line under the option says the versions are deleted right away and cannot be recovered, and the destructive button reads Remove and uninstall. Confirming drops the marketplace's row and both plugins from the Plugins tab.",
    state,
    extensions: library,
    steps: [...openRemovalOfAcme, tickWithPlugins, (ui) => ui.press(ui.t("branchCleanup.details"))],
  },
  {
    id: "settings-extensions-marketplace-remove-plugins-changed",
    group: GROUP,
    category: "exceptional",
    title: "Remove marketplace confirmation, plugins changed elsewhere",
    description: "Remove and uninstall was pressed for acme-plugins after another window had installed release-notes from it: nothing was removed and the confirmation stays open with its checkbox ticked, now counting three plugins and listing release-notes under Details, a line says the plugins installed from it have changed, with Use current list beside it, and Remove and uninstall is unavailable. Use current list takes the line away and makes the button available again.",
    state,
    extensions: { ...library, pluginsInstalledElsewhere: { "mkt-acme": [{ ...lintPlugin, id: "ext-release-notes", name: "release-notes" }] } },
    steps: [...openRemovalOfAcme, tickWithPlugins, (ui) => ui.press(ui.t("branchCleanup.details")), (ui) => ui.confirm()],
  },
  {
    id: "settings-extensions-marketplace-empty",
    group: GROUP,
    category: "normal",
    title: "Extensions, Marketplace with no marketplace",
    description: "No marketplace is added: the Marketplace tab is an empty state saying so, with an Add marketplace button. Add marketplace with openai/codex-plugins adds a Codex marketplace and lists its row here.",
    state,
    extensions: { importable: library.importable, addable: library.addable },
    steps: openMarketplace,
  },
  {
    id: "settings-extensions-search-none",
    group: GROUP,
    category: "normal",
    title: "Extensions, search with no match",
    description: "A search that matches no marketplace by name or source, on the Marketplace tab: the rows are gone and a short line says nothing matches. The Skills and Plugins tabs say the same for a search that matches none of their rows.",
    state,
    extensions: library,
    steps: [...openMarketplace, (ui) => ui.focus(ui.t("settings.extensions.search.marketplaceLabel")), (ui) => ui.type("zzzz")],
  },
  {
    id: "settings-extensions-add-menu",
    group: GROUP,
    category: "normal",
    title: "Extensions, Add menu",
    description: "The icon-only Add button at the end of the Connectors tab's strip with its menu open under it: New connector and Import MCP JSON, each with its icon. The other tabs have no menu: on Skills and Plugins the same button imports a folder or zip archive and on Marketplace it adds a marketplace, each opening its dialog at once.",
    state,
    extensions: library,
    steps: openAddMenu,
  },
  {
    id: "settings-extensions-support",
    group: GROUP,
    category: "normal",
    title: "Support by agent dialog",
    description:
      "The dialog titled \"Support by agent\", opened by the table icon on the tab strip: a table with a row for each added agent (Claude Code, Codex and GitHub Copilot CLI) and a column each for skills, MCP servers and connectors, a plugin's agents, a plugin's commands and whole plugins, each cell a glyph with a tooltip: a green check for Native, a grey minus for Not supported (Codex takes everything but a whole plugin). The last column, \"Overrides account\", says whether a server the library gives (a connector's or a plugin's) is used in place of the account's own server of the same name: a green check, Yes, for Claude Code and GitHub Copilot CLI, a grey minus, No, for Codex, which keeps the account's. Under the table a legend says the words of each glyph, with no line for Fallback, which no row has, and a second one explains Overrides account. The table fits the dialog in a desktop window in every language, with nothing to scroll sideways.",
    state,
    extensions: library,
    steps: [...openSection, (ui) => ui.press(ui.t("settings.extensions.group.support"))],
  },
  {
    id: "settings-extensions-import",
    group: GROUP,
    category: "normal",
    title: "Import a skill or plugin dialog",
    description: "The dialog titled \"Import a skill or plugin\" with one field, \"Source\", its example placeholder and a description naming owner/repo, SKILL.md and plugin.json in monospace, and under it a small secondary Choose a folder button with a folder icon. Import with an empty field says to enter a repository, a folder or a zip archive. /Users/dev/Downloads/pr-summary imports a skill, shown on the Skills tab with the default rule (every session of every agent), and says Imported pr-summary in a notice; any other path is refused in the error alert as not found, and a relative one as not absolute.",
    state,
    extensions: library,
    steps: openImport,
  },
  {
    id: "settings-extensions-import-browse",
    group: GROUP,
    category: "normal",
    title: "Import dialog, Choose a folder waiting on the system's dialog",
    description: "The Import dialog in the desktop app's window of the local daemon, where a Choose a zip archive action stands beside Choose a folder under the Source field: Choose a folder was pressed and the system's dialog has not been closed, so that action shows a spinner and stays focusable. In a browser only Choose a folder is offered.",
    state,
    desktopApp: true,
    systemPickers: true,
    extensions: library,
    steps: [
      ...openImport,
      (ui) => ui.press(ui.t("settings.extensions.import.chooseFolder")),
    ],
  },
  {
    id: "settings-extensions-import-skills",
    group: GROUP,
    category: "normal",
    title: "Import dialog, the skills a repository holds",
    description: "The Import dialog after Import was pressed with a repository (acme/agent-skills) that holds 24 skills, is also a plugin marketplace and was too large to search fully: the dialog is wider and shows one sentence saying the source holds 24 skills, then two notes, each with a circled i: that the source is too large to search fully so only some of its skills are listed, with how to narrow the search (a folder inside it, or for a GitHub repository the folder added to the source, written in monospace), and that the source is also a plugin marketplace, with a small secondary Add marketplace button inside the note. Under them Select all stands beside the bare count \"0/24\" and then the list, one checkbox each, none ticked: the name, the description wrapping over as many lines as it needs (git-bisect-guide has none) and the skill's folder in the source in small muted monospace (the last two are nested deeper). The list is longer than the dialog, so it scrolls with the dialog's body while the footer stays: Back and Import 0 skills, which is unavailable until one is ticked. Ticking skills counts them (\"3/24\", Import 3 skills), Select all becomes Deselect all once every one is ticked, and Import adds the ticked skills to the Skills tab with the default rule.",
    state,
    extensions: library,
    steps: [
      ...openImport,
      (ui) => ui.focus(ui.t("settings.extensions.import.pathLabel")),
      (ui) => ui.type(SKILLS_REPOSITORY),
      (ui) => ui.press(ui.t("settings.extensions.import.submit")),
    ],
  },
  {
    id: "settings-extensions-import-marketplace-only",
    group: GROUP,
    category: "normal",
    title: "Import dialog, a source that is only a plugin marketplace",
    description: "The Import dialog after Import was pressed with a repository (acme/agent-plugins) that holds no skill or plugin to import and is a plugin marketplace: the dialog stays on its first step with the source kept in the field, and a note with a circled i directly under the field's description says the source is a plugin marketplace with nothing to import there and that adding it as one installs its plugins. The buttons that fill the field (Choose a folder) are gone and the confirm button reads Add marketplace, which leaves for the Add marketplace dialog with the source already in its field. Editing the source takes the note away, brings the buttons back and the confirm button reads Import again.",
    state,
    extensions: library,
    steps: [
      ...openImport,
      (ui) => ui.focus(ui.t("settings.extensions.import.pathLabel")),
      (ui) => ui.type(MARKETPLACE_REPOSITORY),
      (ui) => ui.press(ui.t("settings.extensions.import.submit")),
    ],
  },
  {
    id: "settings-extensions-import-truncated-none",
    group: GROUP,
    category: "exceptional",
    title: "Import dialog, a source too large to search that held no skill",
    description: "The Import dialog after Import was pressed with a repository (acme/huge-monorepo) that is no plugin marketplace and whose search stopped on its budget before finding any skill: the dialog stays on its first step with the source kept in the field, the Choose a folder button under it, and under that a note with a circled i saying the source is too large to search fully and no skill was found in the part searched, with how to narrow the search (a folder inside it, or for a GitHub repository the folder added to the source, written in monospace). The confirm button still reads Import; editing the source takes the note away. In the desktop app's window of the local daemon a Choose a zip archive button stands beside Choose a folder.",
    state,
    extensions: library,
    steps: [
      ...openImport,
      (ui) => ui.focus(ui.t("settings.extensions.import.pathLabel")),
      (ui) => ui.type(HUGE_REPOSITORY),
      (ui) => ui.press(ui.t("settings.extensions.import.submit")),
    ],
  },
  {
    id: "settings-extensions-add-marketplace",
    group: GROUP,
    category: "normal",
    title: "Add marketplace dialog",
    description: "The dialog titled \"Add marketplace\": a \"Folder or repository\" field with an example placeholder and a description that leads with the repository form (owner/repo in monospace), a git URL and a folder, a small secondary Choose a folder button with a folder icon under the field (no Browse button beside it), and a Format select with its list open: Detect automatically (selected) and then one option for each agent that defines a marketplace format, by the agent's own name (Claude Code, Codex). openai/codex-plugins adds a Codex marketplace, which the Marketplace tab behind the dialog then lists; any other source is refused in the error alert.",
    state,
    extensions: library,
    steps: [...openAddMarketplace, (ui) => ui.press(describing("the Format select, still on its automatic choice", (name) => name.includes(ui.t("settings.extensions.marketplace.format.detect"))))],
  },
  {
    id: "settings-extensions-rules",
    group: GROUP,
    category: "normal",
    title: "Rules dialog",
    description: "The rules of docs-writer: a note that changes reach only new and restarted sessions, then two rule cards. Rule 1 takes project sessions in every workspace from every agent; rule 2 takes hub sessions in chosen workspaces from Claude Code only. Each card has a Workspaces, a Sessions and an Agents select and a remove button. Rule 2's Workspaces select says Chosen workspaces, and under it, in the left column beside the Sessions select, the group \"Workspaces to include\" lists Main (unticked), Client work and Internal tools (ticked) and one ticked Deleted workspace standing for every workspace the rule names that no longer exists; its agent checkboxes are shown below both selects. Add rule adds a card taking every session; choosing Chosen workspaces or Chosen agents with none ticked and pressing Save says to choose at least one under that group. Save sends the rules and the row's rule lines follow.",
    state,
    extensions: library,
    steps: [...openPlugins, ...openMenuOf("docs-writer"), (ui) => ui.pressMenuItem(ui.t("settings.extensions.rules.button"))],
  },
  {
    id: "settings-extensions-rules-loading",
    group: GROUP,
    category: "normal",
    title: "Rules dialog, rules still being read",
    description: "The Rules dialog of docs-writer opened while its rules have not been answered: the intro and the note on new and restarted sessions, then one loading line, \"Loading the rules\", with no rule cards and no Add rule button. Save is unavailable until the rules are known, so no save can replace rules that were never read.",
    state,
    extensions: { ...library, rulesReading: { [docsPlugin.id]: "pending" } },
    steps: [...openPlugins, ...openMenuOf("docs-writer"), (ui) => ui.pressMenuItem(ui.t("settings.extensions.rules.button"))],
  },
  {
    id: "settings-extensions-rules-failed",
    group: GROUP,
    category: "exceptional",
    title: "Rules dialog, rules could not be read",
    description: "The rules of docs-writer were refused when its Rules dialog opened: a failure, \"Could not load the rules\", with Try again, which fails again here. There are no rule cards and no Add rule button, and Save is unavailable.",
    state,
    extensions: { ...library, rulesReading: { [docsPlugin.id]: { code: "internal_error", params: { detail: "the daemon could not read the rules" }, message: "the daemon could not read the rules" } } },
    steps: [...openPlugins, ...openMenuOf("docs-writer"), (ui) => ui.pressMenuItem(ui.t("settings.extensions.rules.button"))],
  },
  {
    id: "settings-extensions-rules-changed",
    group: GROUP,
    category: "exceptional",
    title: "Rules dialog, rules changed elsewhere",
    description: "Rule 2 of docs-writer was removed in the Rules dialog and Save pressed after another window had replaced the rules: the dialog stays open with the removal still in it (one rule card left), a line says the rules were changed elsewhere while editing and that the edits are kept, with Reload beside it, and Save is unavailable. Reload drops the edit for the rules as the other window left them (one rule, every session of every agent).",
    state,
    extensions: { ...library, rulesChangedElsewhere: { [docsPlugin.id]: [{ session_kinds: "both" }] } },
    steps: [
      ...openPlugins,
      ...openMenuOf("docs-writer"),
      (ui) => ui.pressMenuItem(ui.t("settings.extensions.rules.button")),
      (ui) => ui.press(ui.t("settings.extensions.rules.removeLabel", { number: 2 })),
      (ui) => ui.press(ui.t("common.save")),
    ],
  },
  {
    id: "settings-extensions-connector-changed",
    group: GROUP,
    category: "exceptional",
    title: "Connector editor, changed elsewhere",
    description: "The description of filesystem was edited in its editor and Save pressed after another window had changed the connector: the editor stays open with the edit still in it, a line at its top says the connector was changed elsewhere while editing and that the edits are kept, with Reload beside it, and Save is unavailable. Reload drops the edit for the connector as the other window left it (the description it wrote).",
    state,
    extensions: { ...connectorLibrary, connectorChangedElsewhere: { [filesystem.id]: { description: "Reads and writes the files of the shared code folder." } } },
    steps: [
      ...openConnectors,
      configureServer("filesystem"),
      (ui) => ui.focus(ui.t("settings.extensions.connector.description")),
      (ui) => ui.type(" Read only outside the code folder."),
      (ui) => ui.press(ui.t("common.save")),
    ],
  },
  {
    id: "settings-extensions-plugin-server-changed",
    group: GROUP,
    category: "exceptional",
    title: "Plugin server editor, changed elsewhere",
    description: "A variable was added under Environment variables in the Configure dialog of link-checker, a server of docs-writer, and Save pressed after another window had given the server a value: the dialog stays open with the added variable still in it, a line at its top says the MCP server's values were changed elsewhere while editing and that the edits are kept, with Reload beside it, and Save is unavailable. Reload drops the edit for the values as the other window left them (a LOG_LEVEL variable of its own).",
    state,
    extensions: { ...connectorLibrary, pluginServerChangedElsewhere: { [`${docsPlugin.id}/link-checker`]: { env: { LOG_LEVEL: { kind: "plain", text: "debug" } } } } },
    steps: [
      ...openConnectors,
      configureServer("link-checker"),
      (ui) => ui.press(ui.t("settings.extensions.pluginServer.added.addVariable")),
      (ui) => ui.focus(ui.t("settings.extensions.connector.entry.envName")),
      (ui) => ui.type("NO_COLOR"),
      (ui) => ui.focus(ui.t("settings.extensions.connector.entry.value")),
      (ui) => ui.type("1"),
      (ui) => ui.press(ui.t("common.save")),
    ],
  },
  {
    id: "settings-extensions-files",
    group: GROUP,
    category: "normal",
    title: "Files of a plugin, opened from its row",
    description: "Files of the plugin, opened by pressing the row of docs-writer on the Plugins tab: the dialog fills the window edge to edge under its subtitle, with the plugin's seven files listed with their icons on the left in sections: Plugin (.claude-plugin/plugin.json, README.md, assets/icon.png) and one for each skill (check-docs-against-code, update-changelog, write-product-docs, each with its files by path inside the skill's folder), a divider, and on the right the first file, .claude-plugin/plugin.json, preselected, headed by its path and its size. Picking any other file reads it in place.",
    state,
    extensions: library,
    steps: [...openPlugins, openFilesOf("docs-writer")],
  },
  {
    id: "settings-extensions-skill-files",
    group: GROUP,
    category: "normal",
    title: "Files of a plugin's skill",
    description: "Files of the skill, opened by pressing the row of write-product-docs, a skill of docs-writer, on the Skills tab: the title is Files of the skill and the subtitle says the files of write-product-docs in the plugin docs-writer, read only. Only that skill's folder is listed on the left, as its two files by path inside it (SKILL.md and references/style-guide.md) with no sections, and on the right its SKILL.md is preselected, its long text in the code surface scrolling within the pane.",
    state,
    extensions: library,
    steps: [...openSkills, openFilesOf("write-product-docs")],
  },
  {
    id: "settings-extensions-files-image",
    group: GROUP,
    category: "normal",
    title: "Files of a plugin, an image",
    description: "Files of the plugin docs-writer, opened from its row on the Plugins tab, with assets/icon.png picked from the Plugin section: the pane's heading gives its path and size, and under it the image itself, a 64 by 64 icon, is shown in the viewer's image surface in place of the code.",
    state,
    extensions: library,
    steps: [...openPlugins, openFilesOf("docs-writer"), (ui) => ui.press(describing("the assets/icon.png file", (name) => name.startsWith("assets/icon.png")))],
  },
  {
    id: "settings-extensions-files-binary",
    group: GROUP,
    category: "normal",
    title: "Files of a skill, a file that cannot be displayed",
    description: "Files of the skill code-review, opened by pressing its row (a skill's own files, not a plugin's), with assets/inter.woff2, a font, picked from the flat list of the skill's files, each shown by its path in the skill: the pane's heading gives its path and size, and the viewer says the file cannot be displayed.",
    state,
    extensions: library,
    steps: [...openSkills, openFilesOf("code-review"), (ui) => ui.press(describing("the assets/inter.woff2 file", (name) => name.startsWith("assets/inter.woff2")))],
  },
  {
    id: "settings-extensions-versions",
    group: GROUP,
    category: "normal",
    title: "Versions dialog",
    description: "The dialog titled Versions, with docs-writer's versions, newest first: 2.1.0 marked Current and 2.0.0 marked as kept for running sessions. Under them the Update automatically switch is on, and Update now checks its marketplace and installs 2.2.0; the dialog then lists 2.2.0 as current.",
    state,
    extensions: library,
    steps: [...openPlugins, ...openMenuOf("docs-writer"), (ui) => ui.pressMenuItem(ui.t("settings.extensions.versions.open"))],
  },
  {
    id: "settings-extensions-delete",
    group: GROUP,
    category: "normal",
    title: "Delete skill confirmation",
    description: "The confirmation titled Delete skill names code-review, says it is deleted with every version it holds and that sessions launched from now on are no longer given it, with a destructive Delete button. Deleting removes the row; an imported plugin's confirmation reads the same, titled Delete plugin; one from a marketplace says uninstall throughout, titled Uninstall plugin or Uninstall skill.",
    state,
    extensions: library,
    steps: [...openSkills, ...openMenuOf("code-review"), (ui) => ui.pressMenuItem(ui.t("common.delete"))],
  },
  {
    id: "settings-extensions-empty",
    group: GROUP,
    category: "normal",
    title: "Extensions, nothing added",
    description: "Nothing imported or installed and no marketplace: the Skills tab says \"No skills yet\", that a skill or a plugin can be imported or installed from a marketplace, with Import and Marketplace buttons; the Plugins tab says the same of plugins. Import with /Users/dev/Downloads/pr-summary.zip imports a skill, shown on the Skills tab with the default rule, and says Imported pr-summary in a notice.",
    state,
    extensions: { importable: library.importable, addable: library.addable },
    steps: openSkills,
  },
  {
    id: "settings-extensions-loading",
    group: GROUP,
    category: "normal",
    title: "Extensions loading",
    description: "The skills and plugins are still being asked for: the tab strip and search are shown as usual and the list is a single loading line, \"Loading skills and plugins\".",
    state,
    extensions: { ...library, listing: "pending" },
    steps: openSkills,
  },
  {
    id: "settings-extensions-failed",
    group: GROUP,
    category: "exceptional",
    title: "Extensions that could not be listed",
    description: "The listing was refused, so the Skills tab shows a failure, \"Could not load skills and plugins\", with the reason in the app's own words and Try again, which fails again here.",
    state,
    extensions: { ...library, listing: { code: "store_write_failed", params: { cause: "other", detail: "disk I/O error: Error code 10: SQLITE_IOERR" }, message: "The app could not read or write its own data: disk I/O error: Error code 10: SQLITE_IOERR" } },
    steps: openSkills,
  },
];
