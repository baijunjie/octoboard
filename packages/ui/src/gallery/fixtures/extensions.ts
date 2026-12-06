import { DEFAULT_SETTINGS } from "../../store/defaultSettings";
import type { ExtensionsFixture } from "../../fixtures/fixtureExtensions";
import { describing, type Step } from "../../fixtures/interact";
import type { ConnectorServer, ExtensionPackage, ExtensionSkill } from "../../protocol";
import { consoleOf, SAMPLE, snapshotState } from "../../fixtures/builders";
import type { Scenario } from "../scenario";
import { ORCHESTRATE_CHILD_SESSIONS_SKILL, PLUGIN_ICON_PNG, WRITE_PRODUCT_DOCS_SKILL } from "./extensionFiles";

const GROUP = "Settings";

const { console: console_, web, api, sessions } = SAMPLE;
const clients = consoleOf("c-clients", "Client work");

const state: Scenario["state"] = {
  ...snapshotState({ consoles: [console_, clients], projects: [web, api], sessions }),
  settings: { ...DEFAULT_SETTINGS, added_agents: ["claude", "codex", "copilot"] },
};

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 1, 9, 0);

/** A skill or plugin of the library, with its stored versions oldest first, the last of them current. */
/** A skill a plugin holds, in its own folder `skills/<name>` as a plugin keeps them. */
function skillOf(name: string, description: string): ExtensionSkill {
  return { name, dir: `skills/${name}`, description };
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
    marketplace: "mkt-local",
    marketplace_name: "team-tools",
    skills: [skillOf("follow-team-conventions", "Applies the team's branch naming, commit style and review checklist.")],
  },
  ["1.2.0"],
);
const orphan = packageOf("ext-orphan", { kind: "skill", origin: "marketplace", name: "release-notes", description: "Drafts release notes from the merged pull requests.", version: "1.0.0", enabled: false }, ["1.0.0"]);

/** The library as the section shows it in use: the built-in plugin, an imported skill, three plugins from two
 * marketplaces (one with an update, one turned off), a skill whose marketplace was removed and that is turned off, rules on most, and four marketplaces: one
 * offering plugins that are not installed beside installed ones, one whose plugins are all installed, one offering none
 * and one with a long source whose catalogue cannot be read. */
const library: ExtensionsFixture = {
  packages: [builtIn, reviewSkill, docsPlugin, lintPlugin, teamPlugin, orphan],
  rules: {
    // The orchestration plugin is first given project sessions only (a coordinator branches a project; a console session never does).
    [builtIn.id]: [{ session_kinds: "project" }],
    [reviewSkill.id]: [{ console_id: console_.id, session_kinds: "project", agents: ["claude", "codex"] }],
    [docsPlugin.id]: [{ session_kinds: "project" }, { console_id: clients.id, session_kinds: "console", agents: ["claude"] }],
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
      { name: "docs-writer", description: "Writes and checks product documentation against the code.", version: "2.2.0", installable: true, extension: docsPlugin.id },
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
  importable: {
    "/Users/dev/Downloads/pr-summary": { kind: "skill", name: "pr-summary", description: "Summarizes a pull request for its reviewers." },
    "/Users/dev/Downloads/pr-summary.zip": { kind: "skill", name: "pr-summary", description: "Summarizes a pull request for its reviewers." },
  },
  addable: { "openai/codex-plugins": { name: "codex-plugins", format: "codex", revision: "a81d3f0" } },
};

/** A connector of the library: it has no stored versions, and its server is the package's content. */
function connectorOf(id: string, name: string, connector: ConnectorServer, fields: Partial<Pick<ExtensionPackage, "description" | "enabled" | "connector_sign_in">> = {}): ExtensionPackage {
  return { id, kind: "connector", origin: "created", name, skills: [], auto_update: false, enabled: true, created_at: NOW - 3 * DAY, current_version: "", versions: [], connector, connector_revision: 1, ...fields };
}

const HOUR = 60 * 60 * 1000;
/** A local server whose environment holds a value of each kind, with a working directory. */
const filesystem = connectorOf(
  "con-files",
  "filesystem",
  {
    type: "local",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "/Users/dev/code"],
    env: { LOG_LEVEL: { kind: "plain", text: "info" }, ROOT_DIRECTORY: { kind: "env", text: "${HOME}/code" }, API_TOKEN: { kind: "secret", set: true } },
    cwd: "/Users/dev/code",
  },
  { description: "Reads and writes the files of the code folder." },
);
/** Remote servers that sign in with OAuth: signed in, expired and signed out. */
const linear = connectorOf("con-linear", "linear", { type: "remote", url: "https://mcp.linear.app/mcp", transport: "streamable_http", headers: {}, oauth: {} }, { description: "Issues and projects of the team.", connector_sign_in: { state: "signed_in", signed_in_at: Date.now() - 2 * HOUR } });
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
  { description: "Errors and releases of the production projects.", connector_sign_in: { state: "expired", signed_in_at: Date.now() - 9 * 24 * HOUR, error: "The refresh token was revoked by the server." } },
);
const notion = connectorOf("con-notion", "notion", { type: "remote", url: "https://mcp.notion.com/mcp", transport: "streamable_http", headers: {}, oauth: {} }, { connector_sign_in: { state: "signed_out" } });
/** A local server turned off, and a remote one over SSE, which cannot sign in with OAuth. */
const postgres = connectorOf("con-postgres", "postgres", { type: "local", command: "uvx", args: ["mcp-server-postgres", "--read-only"], env: { DATABASE_URL: { kind: "secret", set: false } } }, { description: "Reads the staging database.", enabled: false });
const internalDocs = connectorOf(
  "con-docs",
  "internal-docs",
  { type: "remote", url: "https://docs.internal.example.com/sse", transport: "sse", headers: { Authorization: { kind: "secret", set: true }, "X-Team": { kind: "plain", text: "platform" } } },
  { description: "Searches the internal handbook." },
);

/** A remote server whose sign-in expired and that has a secret header not set: its row has one danger mark for both. */
const datadog = connectorOf(
  "con-datadog",
  "datadog",
  { type: "remote", url: "https://mcp.datadoghq.com/mcp", transport: "streamable_http", headers: { "DD-API-KEY": { kind: "secret", set: false } }, oauth: {} },
  { description: "Dashboards and monitors of the production account.", connector_sign_in: { state: "expired", signed_in_at: Date.now() - 20 * 24 * HOUR, error: "invalid_grant: the refresh token has expired" } },
);

/** A connector of a kind of server a newer daemon has: this build lists it neutrally, with no kind, no target and no
 * Edit. */
const bridge = connectorOf("con-bridge", "legacy-bridge", { type: "websocket", url: "wss://bridge.example.com/mcp" } as unknown as ConnectorServer, { description: "A server of a kind this version does not know." });

/** The library with its connectors: local and remote ones, one turned off with a secret that is not set, three that sign
 * in with OAuth (signed in, expired with a reason, signed out), one whose expired sign-in comes with a secret not set,
 * one of a kind of server this build does not know, their rules on some. */
const connectorLibrary: ExtensionsFixture = {
  ...library,
  packages: [...library.packages!, filesystem, linear, sentry, notion, postgres, datadog, internalDocs, bridge],
  rules: { ...library.rules, [filesystem.id]: [{ session_kinds: "project" }], [linear.id]: [{ session_kinds: "both" }, { console_id: clients.id, session_kinds: "console", agents: ["claude"] }], [sentry.id]: [{ session_kinds: "both" }], [datadog.id]: [{ session_kinds: "project" }], [internalDocs.id]: [] },
};

/** The MCP JSON the import dialog's review is made from: two servers that can be created, one whose name the library has
 * (without regard to case) and one of a transport no connector has. */
const MCP_JSON = JSON.stringify({
  mcpServers: {
    github: { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"], env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" } },
    weather: { type: "http", url: "https://weather.example.com/mcp" },
    Linear: { url: "https://mcp.linear.app/mcp" },
    socket: { type: "ws", url: "wss://socket.example.com/mcp" },
  },
});

const openSection: Step[] = [(ui) => ui.press(ui.t("rail.settings")), (ui) => ui.press(ui.t("settings.section.extensions.menu"))];
const openPlugins: Step[] = [...openSection, (ui) => ui.pressTab(ui.t("settings.extensions.tab.plugins"))];
const openConnectors: Step[] = [...openSection, (ui) => ui.pressTab(ui.t("settings.extensions.tab.connectors"))];
const editConnector = (name: string): Step => (ui) => ui.press(ui.t("settings.extensions.connector.editLabel", { name }));
const openMarketplace: Step[] = [...openSection, (ui) => ui.pressTab(ui.t("settings.extensions.tab.marketplace"))];
const openAddMenu: Step[] = [...openSection, (ui) => ui.press(ui.t("settings.extensions.add.label"))];
const openCatalogueOf = (marketplace: string): Step => (ui) => ui.press(ui.t("settings.extensions.marketplace.plugins.open", { marketplace }));
const openFilesOf = (name: string): Step => (ui) => ui.press(ui.t("settings.extensions.files.openLabel", { name }));
const openMenuOf = (name: string): Step[] => [(ui) => ui.press(ui.t("settings.extensions.actions", { name }))];

export const extensionsScenarios: Scenario[] = [
  {
    id: "settings-extensions",
    group: GROUP,
    category: "normal",
    title: "Skills, plugins and connectors, Skills tab",
    description:
      "The section after Memory, led by a sentence that rule changes reach only new and restarted sessions, then one underline tab strip, Skills (selected), Plugins, Connectors and Marketplace, with three icon buttons at its end (Support by agent, Update all and the Add menu) and the search field on its own row below; the strip and the buttons stay on one row in a narrow window. Under it the skills in three groups with sticky headings, each with its count: Built in (orchestrate-child-sessions, with a Plugin: octoboard-orchestration badge), Imported (code-review) and From marketplaces (the skills of docs-writer, lint-fixer and team-conventions with their plugin's badge, and release-notes, from a removed marketplace). Every row reads source · description on one line that truncates, and is pressable: it opens the files of its package. A skill of a plugin carries only what is its own, its name, the Plugin: badge, a Disabled badge where it applies, that line and a switch (Enable plus its name); it has no rules, no automatic-update line and no menu, and an empty space where the menu would be keeps its switch in one column with those of the rows that have a menu. update-changelog of docs-writer is turned off on its own, so its row has a Disabled badge and its switch off while its siblings are on, and the skills of team-conventions, whose plugin is turned off, carry a Disabled badge with their switches off and unavailable. Pressing one opens the files of that skill alone. A standalone skill keeps its rules and its menu: code-review, imported, and release-notes, from a removed marketplace, which also shows its own version, end with a switch and then the menu, and under the line say the Rules: label with one rule a line, or that there are no rules and it reaches no session. The menu of code-review has Rules and Delete, that of release-notes Rules, Versions and Delete. release-notes is turned off, so its row carries a Disabled badge and its switch is off (turning a switch on or off reaches new and restarted sessions only).",
    state,
    extensions: library,
    steps: openSection,
  },
  {
    id: "settings-extensions-plugins",
    group: GROUP,
    category: "normal",
    title: "Skills, plugins and connectors, Plugins tab",
    description:
      "The Plugins tab: the same three groups, now of plugins, each row, pressable to open the plugin's files, with its version badge, an N skills badge and a switch (Enable plus its name) before the menu. A plugin that declares MCP servers lists them under its rules, below an \"MCP servers\" label on a line of its own, each server on a line (at least as tall as a switch) with its name at the left and its switch of its own in the same column as the row's switch above it: docs-writer's docs-index is on and link-checker is off, while team-conventions, which is turned off, lists team-wiki with its switch off and unavailable, the way its skills' switches are. octoboard-orchestration is built in with a long description that truncates and no Delete in its menu; docs-writer, lint-fixer and team-conventions come from marketplaces, docs-writer updating automatically, lint-fixer with no rules so its line says it reaches no session; team-conventions is turned off, so its row carries a Disabled badge and its switch is off. Skill-only items are not listed here. Update all, the second icon button of the strip, checks the marketplaces and installs what is newer: pressing it installs 2.2.0 of docs-writer, which the row's version badge then shows, and a success notice says Updated 1 skill or plugin (a second press says everything is up to date). The notice goes away by itself, so it is not part of the initial view.",
    state,
    extensions: library,
    steps: openPlugins,
  },
  {
    id: "settings-extensions-row-menu",
    group: GROUP,
    category: "normal",
    title: "Skills, plugins and connectors, menu of a plugin from a marketplace",
    description: "The menu of docs-writer on the Plugins tab, open under its icon: Rules, Update, Versions and, after a separator, a red Delete, each with its icon. Update checks its marketplace and installs what is newer, saying so in a notice; it is only in the menu of a skill or plugin whose marketplace is still added, so neither an imported package nor release-notes (on the Skills tab) have it, and a built-in plugin has no Delete. A plugin's own skills have no menu at all.",
    state,
    extensions: library,
    steps: [...openPlugins, ...openMenuOf("docs-writer")],
  },
  {
    id: "settings-extensions-updating",
    group: GROUP,
    category: "normal",
    title: "Skills, plugins and connectors, a plugin being updated",
    description: "Update was chosen in the menu of docs-writer on the Plugins tab and its install has not finished: a small spinner stands after the name and badges of the row, in the row's own line, and the rest of the row reads as before. The notice that says what the update did comes with the answer.",
    state,
    extensions: { ...library, installPending: true },
    steps: [...openPlugins, ...openMenuOf("docs-writer"), (ui) => ui.pressMenuItem(ui.t("settings.extensions.update.button"))],
  },
  {
    id: "settings-extensions-connectors",
    group: GROUP,
    category: "normal",
    title: "Skills, plugins and connectors, Connectors tab",
    description:
      "The Connectors tab, selected, with a search field that names connectors and the strip's icon buttons (Support by agent and the Add menu; there is no Update all here). One group, Connectors, with its count, holds eight rows, each pressable to edit the connector: a name with a Local or Remote badge, the target in one line that truncates (the command with its arguments, or the URL) and the description, then the Rules: label with one rule a line, or that there are none and it reaches no session (internal-docs), a switch (Enable plus its name) and a menu with Edit, Rules and Delete. The four remote servers that sign in with OAuth also carry a sign-in badge and a line saying where the sign-in stands, with a button beside the switch: linear is Signed in (a green badge, \"Signed in 2 hours ago\", Sign out), sentry is Sign-in expired (a red badge followed by a red mark whose popover says to sign in again and gives the server's reason, the refresh token was revoked; the reason is not written in the row; the button reads Sign in again); datadog is Sign-in expired too but also has a secret header that is not set, so it has one red mark after its badge, named \"Sign-in expired and a secret is not set\", whose popover lists both (the expiry with the server's reason, and that sessions do not get the connector until the secret is set) and ends in an Edit button; and notion is Not signed in (a warning badge, saying that sessions cannot use it until it is signed in, Sign in). postgres is turned off, so its row has a Disabled badge and its switch is off, and a warning mark after its badges (its popover says a secret is not set, so sessions do not get this connector, and ends in an Edit button); a secret that is not set marks an enabled connector the same way. legacy-bridge is of a kind of server this version does not know: its row has no Local or Remote badge and no target (only the description, with no separator dot before it), its menu has Rules and Delete but no Edit, and pressing the row opens its Rules instead of the editor. The target of each row reads left to right whatever the language. A server that does not sign in with OAuth has no sign-in line. The list scrolls inside the dialog, so postgres, datadog, internal-docs and legacy-bridge are below the first screen in a short window. The section's entry in the settings menu reads Extensions (a short label), while the page's own title stays Skills, plugins and connectors.",
    state,
    extensions: connectorLibrary,
    steps: openConnectors,
  },
  {
    id: "settings-extensions-connectors-empty",
    group: GROUP,
    category: "normal",
    title: "Skills, plugins and connectors, no connectors",
    description: "The Connectors tab with no connector (the library holds a skill and a plugin only, which this tab does not list): an empty state, \"No connectors yet\", saying how one is added, with New connector as its primary button and Import MCP JSON beside it. The search field and the strip stay as on the other tabs.",
    state,
    extensions: { packages: [reviewSkill, docsPlugin], importable: library.importable, addable: library.addable },
    steps: openConnectors,
  },
  {
    id: "settings-extensions-connector-signing-in",
    group: GROUP,
    category: "normal",
    title: "Connector waiting for its sign-in in the browser",
    description: "The daemon's listing reports a browser sign-in to notion as waiting, begun before this window looked (nothing here finishes it): the row's badge still reads Not signed in, its line is a spinner with \"Waiting for the sign-in in your browser…\" in place of the sign-in note, and beside the switch stand Cancel and Sign in, which is pending. Cancel ends the wait and puts the row back as it was, saying nothing.",
    state,
    extensions: { ...connectorLibrary, packages: connectorLibrary.packages!.map((held) => (held.id === notion.id ? { ...held, connector_sign_in: { state: "signed_out" as const, waiting_run: 1 } } : held)) },
    steps: openConnectors,
  },
  {
    id: "settings-extensions-connector-edit-local",
    group: GROUP,
    category: "normal",
    title: "Connector editor, a local server with its environment",
    description: "Edit of the local connector filesystem: its name, description, Command, Arguments one to a line and Working directory filled in, with the note under the working directory naming the agents that start a server there (Codex, GitHub Copilot CLI, Qwen Code and Pi). The Environment variables section, which scrolls into view in a short window, holds three cards, each with a name, a Value type select and a value: LOG_LEVEL as written (plain text), ROOT_DIRECTORY as a ${VAR} reference filled in from the session's environment (with the reference's own placeholder) and API_TOKEN as a secret the connector keeps, which is never shown: it reads Set with Clear and Replace.",
    state,
    extensions: connectorLibrary,
    steps: [...openConnectors, editConnector("filesystem")],
  },
  {
    id: "settings-extensions-connector-edit-remote",
    group: GROUP,
    category: "normal",
    title: "Connector editor, a remote server with OAuth and stored secrets",
    description: "Edit of the remote connector sentry: its Server select reads Remote server, then URL and the Transport select (Streamable HTTP), then the OAuth section, whose switch is on, with the explanation that one sign-in serves every session and that the sign-in is done from the connector's row once saved, then the optional Client ID (its empty placeholder says it is registered automatically) and, since one is given, the client's secret as a stored one reading Set with Clear and Replace. Under it the Request headers section holds two cards whose values are stored secrets that are never shown, Authorization and X-Api-Key, each reading Set with Clear and Replace.",
    state,
    extensions: connectorLibrary,
    steps: [...openConnectors, editConnector("sentry")],
  },
  {
    id: "settings-extensions-connector-edit-sse",
    group: GROUP,
    category: "normal",
    title: "Connector editor, a remote server over SSE",
    description: "Edit of the remote connector internal-docs, whose Transport is SSE: the OAuth switch is off and unavailable, and the sentence under the OAuth heading is the explanation that only a server over streamable HTTP can sign in with OAuth (there is no hint besides it); the OAuth fields are not shown. In the Request headers section Replace was pressed on the stored secret of Authorization, so it shows a password field named New secret value, whose placeholder says the current value is kept if left blank, with Keep current beside it, in place of Set; the second header, X-Team, is plain text.",
    state,
    extensions: connectorLibrary,
    steps: [...openConnectors, editConnector("internal-docs"), (ui) => ui.press(ui.t("settings.extensions.connector.secret.replace"))],
  },
  {
    id: "settings-extensions-connector-new",
    group: GROUP,
    category: "normal",
    title: "Connector editor, a new connector",
    description: "New connector, chosen in the Add menu: the Name field is focused and the Server select reads Local command. Every field is empty and shows what leaving it empty means: the examples of the name, command and arguments, Description (No description) and Working directory (the agent's default); the Environment variables section says there are none and offers Add variable. Create is the confirm button; nothing is checked until it is pressed.",
    state,
    extensions: connectorLibrary,
    steps: [...openConnectors, (ui) => ui.press(ui.t("settings.extensions.add.label")), (ui) => ui.pressMenuItem(ui.t("settings.extensions.connector.newTitle"))],
  },
  {
    id: "settings-extensions-import-json",
    group: GROUP,
    category: "normal",
    title: "Import MCP JSON dialog, review of what it holds",
    description: "The second step of Import MCP JSON, after Read: the sentence says how many servers the JSON holds and a muted line how many are skipped, then a list with a checkbox each. github (a local command) and weather (a remote server) are checked, each with its target under the name and a Local or Remote badge; Linear, which differs from the connector linear in case only, has a Skipped badge after its badges and an unavailable checkbox, since a connector of that name exists already; socket, a WebSocket server, is Skipped as a form no connector has, so it has no target and no Local or Remote badge, and its checkbox is unavailable too (the reason of each is the checkbox's unavailable hint). Create 2 connectors, the button, counts the checked servers; Back returns to the JSON.",
    state,
    extensions: connectorLibrary,
    steps: [
      ...openConnectors,
      (ui) => ui.press(ui.t("settings.extensions.add.label")),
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
      ...openConnectors,
      (ui) => ui.press(ui.t("settings.extensions.add.label")),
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
    title: "Skills, plugins and connectors, Marketplace",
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
      "The dialog titled Marketplace plugins, opened from the row of acme-plugins, with the subtitle naming it. It lists all four plugins it offers: docs-writer and lint-fixer with an Installed badge, test-writer with Install, and cloud-deploy, whose long description truncates and whose Install is unavailable since the app cannot install from its source. Installing test-writer closes the dialog, switches to the Plugins tab, says Installed test-writer in a notice and gives it the default rule, every session of every agent, with no Rules dialog.",
    state,
    extensions: library,
    steps: [...openMarketplace, openCatalogueOf("acme-plugins")],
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
    description: "The confirmation titled Remove marketplace, opened from the menu of acme-plugins on the Marketplace tab: it names acme-plugins, says the plugins installed from it stay but can no longer be updated, with a destructive Remove button. Removing drops its row.",
    state,
    extensions: library,
    steps: [...openMarketplace, (ui) => ui.press(ui.t("settings.extensions.marketplace.actions", { marketplace: "acme-plugins" })), (ui) => ui.pressMenuItem(ui.t("common.remove"))],
  },
  {
    id: "settings-extensions-marketplace-empty",
    group: GROUP,
    category: "normal",
    title: "Skills, plugins and connectors, Marketplace with no marketplace",
    description: "No marketplace is added: the Marketplace tab is an empty state saying so, with an Add marketplace button. Add marketplace with openai/codex-plugins adds a Codex marketplace and lists its row here.",
    state,
    extensions: { importable: library.importable, addable: library.addable },
    steps: openMarketplace,
  },
  {
    id: "settings-extensions-search-none",
    group: GROUP,
    category: "normal",
    title: "Skills, plugins and connectors, search with no match",
    description: "A search that matches no marketplace by name or source, on the Marketplace tab: the rows are gone and a short line says nothing matches. The Skills and Plugins tabs say the same for a search that matches none of their rows.",
    state,
    extensions: library,
    steps: [...openMarketplace, (ui) => ui.focus(ui.t("settings.extensions.search.marketplaceLabel")), (ui) => ui.type("zzzz")],
  },
  {
    id: "settings-extensions-add-menu",
    group: GROUP,
    category: "normal",
    title: "Skills, plugins and connectors, Add menu",
    description: "The icon-only Add button at the end of the tab strip with its menu open under it: Import a folder or zip archive and Add marketplace, then after a separator New connector and Import MCP JSON, each with its icon.",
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
      "The dialog titled \"Support by agent\", opened by the table icon on the tab strip: a table with a row for each added agent (Claude Code, Codex and GitHub Copilot CLI) and a column each for skills, a plugin's MCP servers, connectors and whole plugins, every cell a Native, Fallback or Not supported badge (Codex takes skills through the fallback; connectors follow the MCP servers' column), and under it a note explaining the three words. The last column, \"Overrides account\" (a short header that stays on one line), says whether a server the library gives (a connector's or a plugin's) is used in place of the account's own server of the same name: a green Yes for Claude Code and GitHub Copilot CLI, a neutral No for Codex, which keeps the account's, with a second note under the first explaining it. The table is wide (six columns), so wherever the dialog is narrower than it the table scrolls sideways inside the dialog.",
    state,
    extensions: library,
    steps: [...openSection, (ui) => ui.press(ui.t("settings.extensions.group.support"))],
  },
  {
    id: "settings-extensions-import",
    group: GROUP,
    category: "normal",
    title: "Import a skill or plugin dialog",
    description: "The dialog titled \"Import a skill or plugin\" with one field, \"Folder or zip archive\", its example placeholder, a Browse button that picks a folder, and a description naming SKILL.md and plugin.json in monospace and saying an archive's path is typed. Import with an empty field says to type a path. /Users/dev/Downloads/pr-summary imports a skill, shown on the Skills tab with the default rule (every session of every agent), and says Imported pr-summary in a notice; any other path is refused in the error alert as not found, and a relative one as not absolute.",
    state,
    extensions: library,
    steps: [...openAddMenu, (ui) => ui.pressMenuItem(ui.t("settings.extensions.add.import"))],
  },
  {
    id: "settings-extensions-import-browse",
    group: GROUP,
    category: "normal",
    title: "Import dialog, Browse waiting on the system's dialog",
    description: "The Import dialog in the desktop app's window of the local daemon, where Browse is a menu (a folder, or a zip archive) rather than a button: Folder was chosen and the system's dialog has not been closed, so the Browse trigger shows a spinner over its word and chevron, cannot open its menu and stays focusable. Its description says an archive can be chosen with Browse. In a browser the same dialog has a plain Browse button for a folder.",
    state,
    desktopApp: true,
    systemPickers: true,
    extensions: library,
    steps: [
      ...openAddMenu,
      (ui) => ui.pressMenuItem(ui.t("settings.extensions.add.import")),
      (ui) => ui.press(ui.t("common.browse")),
      (ui) => ui.pressMenuItem(ui.t("settings.extensions.import.browseFolder")),
    ],
  },
  {
    id: "settings-extensions-add-marketplace",
    group: GROUP,
    category: "normal",
    title: "Add marketplace dialog",
    description: "The dialog titled \"Add marketplace\": a \"Folder or repository\" field with Browse and an example placeholder, and a Format select with its list open: Detect automatically (selected) and then one option for each agent that defines a marketplace format, by the agent's own name (Claude Code, Codex). openai/codex-plugins adds a Codex marketplace and switches to the Marketplace tab, which lists it; any other source is refused in the error alert.",
    state,
    extensions: library,
    steps: [...openAddMenu, (ui) => ui.pressMenuItem(ui.t("settings.extensions.marketplace.add.title")), (ui) => ui.press(describing("the Format select, still on its automatic choice", (name) => name.includes(ui.t("settings.extensions.marketplace.format.detect"))))],
  },
  {
    id: "settings-extensions-rules",
    group: GROUP,
    category: "normal",
    title: "Rules dialog",
    description: "The rules of docs-writer: a note that changes reach only new and restarted sessions, then two rule cards. Rule 1 takes project sessions in every console from every agent; rule 2 takes console sessions in Client work from Claude Code only, its agent checkboxes shown. Each card has a Console, a Sessions and an Agents select and a remove button. Add rule adds a card taking every session; choosing Chosen agents with none ticked says to choose at least one. Save sends the rules and the row's rule lines follow.",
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
      editConnector("filesystem"),
      (ui) => ui.focus(ui.t("settings.extensions.connector.description")),
      (ui) => ui.type(" Read only outside the code folder."),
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
    steps: [...openSection, openFilesOf("write-product-docs")],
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
    steps: [...openSection, openFilesOf("code-review"), (ui) => ui.press(describing("the assets/inter.woff2 file", (name) => name.startsWith("assets/inter.woff2")))],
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
    description: "The confirmation titled Delete skill names code-review, says it is deleted with every version it holds and that sessions launched from now on are no longer given it, with a destructive Delete button. Deleting removes the row; a plugin's confirmation reads the same, titled Delete plugin.",
    state,
    extensions: library,
    steps: [...openSection, ...openMenuOf("code-review"), (ui) => ui.pressMenuItem(ui.t("common.delete"))],
  },
  {
    id: "settings-extensions-empty",
    group: GROUP,
    category: "normal",
    title: "Skills, plugins and connectors, nothing added",
    description: "Nothing imported or installed and no marketplace: the Skills tab says \"No skills yet\", that a skill or a plugin can be imported or installed from a marketplace, with Import and Marketplace buttons; the Plugins tab says the same of plugins. Import with /Users/dev/Downloads/pr-summary.zip imports a skill, shown on the Skills tab with the default rule, and says Imported pr-summary in a notice.",
    state,
    extensions: { importable: library.importable, addable: library.addable },
    steps: openSection,
  },
  {
    id: "settings-extensions-loading",
    group: GROUP,
    category: "normal",
    title: "Skills, plugins and connectors loading",
    description: "The skills and plugins are still being asked for: the tab strip and search are shown as usual and the list is a single loading line, \"Loading skills and plugins\".",
    state,
    extensions: { ...library, listing: "pending" },
    steps: openSection,
  },
  {
    id: "settings-extensions-failed",
    group: GROUP,
    category: "exceptional",
    title: "Skills, plugins and connectors that could not be listed",
    description: "The listing was refused, so the Skills tab shows a failure, \"Could not load skills and plugins\", with the reason in the app's own words and Try again, which fails again here.",
    state,
    extensions: { ...library, listing: { code: "store_write_failed", params: { cause: "other", detail: "disk I/O error: Error code 10: SQLITE_IOERR" }, message: "The app could not read or write its own data: disk I/O error: Error code 10: SQLITE_IOERR" } },
    steps: openSection,
  },
];
