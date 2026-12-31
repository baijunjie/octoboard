import { DEFAULT_SETTINGS } from "../../store/defaultSettings";
import { FOLLOWING_GIT_WORKFLOW } from "../../git/gitWorkflow";
import { type Agent, type AgentAvailability, type Workspace, type Session, type SessionBranchState, type Settings } from "../../protocol";
import { FIXTURE_AGENTS } from "../../fixtures/fixtureProviders";
import { type RelocationCause } from "../../errors/causes";
import { describing, type Ui, type Step } from "../../fixtures/interact";
import type { FixtureError } from "../../fixtures/sampleFiles";
import type { Scenario } from "../scenario";
import { accountOf, SAMPLE, branchItemOf, workspaceOf, workspaceWith, keptOf, leftoverOf, minutesAgo, processTreeOf, projectOf, projectWith, queuedMessage, sessionOf, snapshotState, switchingAccount, unknownFolderWorktreeOf, worktreeItemOf, sessionNoticeNotification, WINDOWS_MACHINE } from "../../fixtures/builders";
import { WINDOWS_HOST } from "../../test/hosts";
import { agentAvailability, settingsUpdated } from "./liveChanges";
import { SAMPLE_CLAUDE_MODELS_PRO, SAMPLE_CODEX_MODELS } from "../../fixtures/agentModels";
import { IMAGES } from "../../fixtures/viewerImages";

const { workspace: workspace_, web, api, sessions } = SAMPLE;

// A conversation ID as an agent writes it, typed into the Session ID field the dialog's Resume conversation tab shows.
const RESUME_ID = "3f2b8c1e-7a4d-4e9b-9c55-0d6a1b2e4f70";

// Two projects carrying tags, so the edited one has some of its own and the field suggests the rest.
// Each also carries a description: a short one of a few lines, and one longer than the field is tall.
const tagged = [
  projectOf("p-docs", workspace_.id, "Docs Site", {
    tags: ["x", "frontend", "a-long-tag-for-checking-project-interface-layout-مرحبا-发布"],
    description: "The public documentation site, built with Astro.\nGuides live under src/content/guides.",
  }),
  projectOf("p-billing", workspace_.id, "Billing Service", {
    tags: ["backend", "payments"],
    description: [
      "Handles subscriptions, invoices and payment provider webhooks for every Octoboard product.",
      "",
      "Layout: the HTTP API is under api/, background jobs (invoice generation, dunning, usage metering) under jobs/, and the provider adapters under providers/. Each adapter implements the same trait, so a new provider only adds a module there.",
      "",
      "Conventions: amounts are integer minor units, never floats; every webhook handler is idempotent and keyed by the provider's event id; migrations are forward-only and reviewed by the payments owners.",
      "",
      "Testing: run cargo test for unit tests; the integration suite needs the local Postgres from docker compose up and the provider sandbox keys in .env.test.",
      "",
      "Deploys go through the staging environment first; production deploys are manual and announced in the payments channel.",
    ].join("\n"),
  }),
];
const taggedState = snapshotState({ workspaces: [workspace_], projects: tagged, sessions: [] });

// A second live hub session beside the sample's, and an archived one the dialog must not offer.
const twoHubsState = snapshotState({
  workspaces: [workspace_],
  projects: [web, api],
  sessions: [
    ...sessions.map((s) => (s.id === SAMPLE.hubSession.id ? { ...s, title: "Hub", ordinal: 1 } : s)),
    sessionOf("s-workspace-2", workspace_.id, undefined, "A release coordinator with a hub session name too long for the owner picker", "working", { colour: "pink", ordinal: 2, started_at: minutesAgo(20) }),
    sessionOf("s-workspace-old", workspace_.id, undefined, "Hub 3", "archived", { colour: "cyan", ordinal: 3 }),
  ],
});

// Two accounts of one agent, so the workspace dialog has something for its account picker to offer.
const accountsState = snapshotState({
  workspaces: [workspace_],
  projects: [web, api],
  sessions,
  settings: {
    ...DEFAULT_SETTINGS,
    added_agents: [...FIXTURE_AGENTS],
    default_clone_dir: "/Users/dev/Projects",
    accounts: [
      accountOf("a-work", "claude", "Work account for release coordination across all production services مرحبا 发布", "/Users/dev/.claude-work"),
      accountOf("a-personal", "claude", "Personal account for documentation and experimental development مرحبا 发布", "/Users/dev/.claude-personal"),
    ],
  },
});

// Manually bound running sessions and a coordinator with its own child all join the archive confirmation.
const cascadeHub = sessionOf("s-hub-4", workspace_.id, undefined, "Hub 4", "idle", { colour: "cyan", ordinal: 4 });
const cascadeState = snapshotState({
  workspaces: [workspace_],
  projects: [web, api],
  sessions: [
    cascadeHub,
    sessionOf("s-web-3", workspace_.id, web.id, "Tidy the changelog", "working", { bound_to: cascadeHub.id, origin: "user" }),
    sessionOf("s-api-3", workspace_.id, api.id, "Rename the index", "waiting_user", { bound_to: cascadeHub.id, account_id: "a-work" }),
    sessionOf("s-api-4", workspace_.id, api.id, "Review the migration", "interrupted", { bound_to: "s-api-3" }),
  ],
  settings: accountsState.settings,
});

// A project whose running sessions are on the default account, on a stored one, and on one that has
// since been removed (its sessions keep the directory they recorded).
const removeState = snapshotState({
  workspaces: [workspace_],
  projects: [web, api],
  sessions: [
    ...sessions,
    sessionOf("s-web-4", workspace_.id, web.id, "Check the release notes", "waiting_user", {
      account_id: "a-removed",
      config_dir: "/Users/dev/.claude-removed",
    }),
  ].map((session) => (session.id === "s-web-2" ? { ...session, account_id: "a-work" } : session)),
  settings: accountsState.settings,
});

// A model the agent no longer lists, long enough to be clipped in a picker.
const RETIRED_MODEL = "retired-model-for-production-release-coordination-and-compatibility-review-مرحبا-发布";
// The daemon found no binary for the agent, so it has no model list to offer.
const CLAUDE_NOT_FOUND: Scenario["agentModels"] = {
  claude: {
    models: [],
    unavailable: {
      code: "models_binary_not_found",
      params: { binary: "claude" },
      message: "claude was not found on the login shell's PATH",
    },
  },
};
const RETIRED_EFFORT = "retired-effort-for-production-release-coordination-مرحبا-发布";

// A workspace that carries a stored model and effort for its default agent: the model is one the
// dialog's list no longer names, so it is offered on the end, marked.
const launchSettingsState = snapshotState({
  workspaces: [workspaceWith(workspace_, { launch: { claude: { model: RETIRED_MODEL, effort: RETIRED_EFFORT } } })],
  projects: [web, api],
  sessions,
});

// A workspace with a custom avatar, so the dialog shows the image and its delete button.
const avatarState = snapshotState({
  workspaces: [{ ...workspace_, icon: `data:${IMAGES.photo_jpg.mediaType};base64,${IMAGES.photo_jpg.data}` }],
  projects: [web, api],
  sessions,
});

// A project that carries a stored account and launch settings for its agent, beside a workspace that
// refers to another account, so the project's account picker names what "Same as workspace" resolves to.
const configured = projectOf("p-configured", workspace_.id, "Configured Site", {
  default_agent: "claude",
  accounts: { claude: { kind: "account", id: "a-work" } },
  launch: { claude: { model: RETIRED_MODEL, effort: RETIRED_EFFORT } },
});
const configuredState = snapshotState({
  workspaces: [workspaceWith(workspace_, { accounts: { claude: "a-personal" } })],
  projects: [configured],
  sessions: [],
  settings: accountsState.settings,
});

// The workspace pins a named account while the project is on the agent's default account, the state
// the account picker's second entry exists for.
const onDefault = projectOf("p-default-account", workspace_.id, "Default Account Site", {
  default_agent: "claude",
  accounts: { claude: { kind: "default" } },
});
const onDefaultState = snapshotState({
  workspaces: [workspaceWith(workspace_, { accounts: { claude: "a-personal" } })],
  projects: [onDefault],
  sessions: [],
  settings: accountsState.settings,
});

// A project that sets nothing of its own, under a workspace that names an account and carries a long
// project session model and effort: everything it shows resolves through "Same as workspace".
const inheriting = projectOf("p-inheriting", workspace_.id, "Inheriting Site");
const inheritingState = snapshotState({
  workspaces: [workspaceWith(workspace_, { accounts: { claude: "a-personal" }, project_session_launch: { claude: { model: RETIRED_MODEL, effort: RETIRED_EFFORT } } })],
  projects: [inheriting],
  sessions: [],
  settings: accountsState.settings,
});

// A project that sets nothing under a workspace that sets nothing, so its launch pickers are all unset and name what an
// unset one resolves to: the model the daemon launches with when nothing names one.
const plainProject = projectOf("p-plain", "c-plain", "Plain Site");
const plainState = snapshotState({ workspaces: [workspaceOf("c-plain", "Plain workspace")], projects: [plainProject], sessions: [] });

// A project that holds its own squashing, delivery and revert gate, while development and rebase follow global values.
const gitWorkflowProject = projectOf("p-git-workflow", workspace_.id, "Workflow Site", {
  git_workflow: { ...FOLLOWING_GIT_WORKFLOW, squash_before_delivery: false, delivery: "merge", revert_gate: false },
});
const gitWorkflowState = snapshotState({
  workspaces: [workspace_],
  projects: [gitWorkflowProject],
  sessions: [],
  settings: { ...accountsState.settings!, git_workflow: { development: "branch", squash_before_delivery: true, rebase_before_delivery: false, delivery: "pull_request", revert_gate: true } },
});

// A project that develops on the current branch for itself while the application-wide setting has worktrees, and holds a
// value of its own for squashing, rebase and delivery: all three stay as stored, out of sight.
const inPlaceProject = projectOf("p-in-place", workspace_.id, "Scratch Site", {
  git_workflow: { ...FOLLOWING_GIT_WORKFLOW, development: "in_place", squash_before_delivery: true, rebase_before_delivery: true, delivery: "merge" },
});
const inPlaceState = snapshotState({
  workspaces: [workspace_],
  projects: [inPlaceProject],
  sessions: [],
  settings: accountsState.settings,
});

// A project whose default agent is Grok Build, holding its own Codex compatibility value (Off) while its Claude
// compatibility follows the workspace, whose project sessions hold Claude compatibility On for Grok Build.
const compatibilityProject = projectOf("p-compatibility", workspace_.id, "Compat Site", {
  default_agent: "grok",
  launch: { grok: { compatibility: { codex_compatibility: false } } },
});
const compatibilityState = snapshotState({
  workspaces: [workspaceWith(workspace_, { project_session_launch: { grok: { compatibility: { claude_compatibility: true } } } })],
  projects: [compatibilityProject],
  sessions: [],
  settings: accountsState.settings,
});

// Detection has settled: the listed agents are not on the machine, the rest are.
const detected = (missing: Agent[]) =>
  new Map<Agent, AgentAvailability>(
    FIXTURE_AGENTS.map((agent) => [
      agent,
      { agent, availability: missing.includes(agent) ? "unavailable" : "available", default_account_dir: `/Users/dev/.${agent}` },
    ]),
  );

// Only the `added` agents are added, in that order, over a machine that has all of them installed.
const withAddedAgents = <S extends { settings?: Settings }>(state: S, added: Agent[]) => ({
  ...state,
  settings: { ...state.settings!, added_agents: added },
  agentAvailability: detected([]),
});

// A workspace that was set up while Codex was installed: its project sessions run on Codex, where its
// hub sessions run on Claude Code, and it still pins a named account for each. Claude Code has
// a second account to choose between; Grok Build has only its default account.
const mixedSettings = {
  ...accountsState.settings!,
  accounts: [...accountsState.settings!.accounts, accountOf("a-codex", "codex", "Codex personal", "/Users/dev/.codex-personal")],
};
const mixedState = (missing: Agent[]) => ({
  ...snapshotState({
    workspaces: [workspaceWith(workspace_, { project_session_agent: "codex", accounts: { claude: "a-work", codex: "a-codex" }, project_session_launch: { codex: { model: SAMPLE_CODEX_MODELS[0].id } } })],
    projects: [web, api],
    sessions,
    settings: mixedSettings,
  }),
  agentAvailability: detected(missing),
});

const workspaceActions = (ui: Ui) =>
  ui.press(ui.t("sidebar.workspace.actions", { name: workspace_.name }));
const projectActions = (ui: Ui, name: string) =>
  ui.press(ui.t("sidebar.project.actions", { name }));
const editTaggedProject = [
  (ui: Ui) => projectActions(ui, tagged[0].name),
  (ui: Ui) => ui.press(ui.t("sidebar.project.edit")),
];
const migrationProject = projectWith(tagged[0], { remote_url: "https://github.com/example/docs-site.git" });
const migrationState = snapshotState({ workspaces: [workspace_], projects: [migrationProject, tagged[1]], sessions: [] });
const existingMigrationDirectory = "/Users/dev/Projects/docs-site";
const newMigrationDirectory = "/Users/dev/Projects/moved-docs-site";
const emptyMigrationDirectory = "/Users/dev/Projects/docs-empty";
const unknownMigrationDirectory = "/Users/dev/Projects/docs-working-copy";
const physicalMigrationDirectory = "/Users/dev/Work/docs-site";
const otherVolumeDirectory = "/Volumes/Archive/Projects/docs-site";
const emptyOtherVolumeDirectory = "/Volumes/Archive/Projects/docs-empty";
const migrateTaggedProject = (directory: string): Step[] => [
  (ui) => projectActions(ui, migrationProject.name),
  (ui) => ui.press(ui.t("sidebar.project.migrate")),
  (ui) => ui.focus(ui.t("dialog.project.targetDirectory")),
  (ui) => ui.type(directory),
];

// Long fields share one view: the textarea scrolls while both counters approach their limits.
const nearLimitProject = projectOf("p-near-limit", workspace_.id,
  "Release coordination for documentation billing subscriptions deployment and support tools".padEnd(90, "."), {
    description: tagged[1].description!.repeat(3).slice(0, 1_800).trimEnd().padEnd(1_800, "."),
  });
const legacyProject = projectOf("p-legacy-text", workspace_.id, `${nearLimitProject.name} before limits`, {
  description: `${nearLimitProject.description}\n${"Earlier project notes. ".repeat(10)}`,
});
const textProjectState = (project: typeof nearLimitProject) => snapshotState({ workspaces: [workspace_], projects: [project], sessions: [] });
const editTextProject = (project: typeof nearLimitProject) => [
  (ui: Ui) => ui.press((name) => name === ui.t("sidebar.project.actions", { name: project.name })),
  (ui: Ui) => ui.press(ui.t("sidebar.project.edit")),
];

const removeDocsSite = [
  (ui: Ui) => projectActions(ui, tagged[0].name),
  (ui: Ui) => ui.press(ui.t("sidebar.project.remove")),
  (ui: Ui) => ui.press(ui.t("dialog.removeProject.trash")),
];

/** A home directory with more subdirectories than the picker's list is tall, some of them repositories. */
const HOME_LISTING = [
  "Applications",
  "a-project-directory-with-a-name-too-long-for-the-directory-picker-row",
  "code",
  "Desktop",
  "Documents",
  "Downloads",
  "dotfiles",
  "Library",
  "Movies",
  "Music",
  "Pictures",
  "Projects",
  "repos",
  "scratch",
  "work",
].map((name) => ({ name, path: `/Users/dev/${name}`, is_git_repo: ["code", "dotfiles", "repos", "scratch"].includes(name) }));

/** A directory on the daemon host outside its home directory, so no path in it can be written with `~`. */
const OUTSIDE_HOME_LISTING = [
  { name: "api", is_git_repo: true },
  { name: "site", is_git_repo: true },
  { name: "shared-assets", is_git_repo: false },
].map(({ name, is_git_repo }) => ({ name, path: `/srv/projects/${name}`, is_git_repo }));

/** The host's root directory, with more subdirectories than the picker's list is tall. */
const ROOT_LISTING = ["Applications", "Library", "System", "Users", "Volumes", "bin", "cores", "dev", "etc", "home", "opt", "private", "sbin", "srv", "tmp", "usr", "var"]
  .map((name) => ({ name, path: `/${name}`, is_git_repo: false }));

/** Compatible workspace and project cases coexist; menus select the entity to inspect. */
const dialogState = {
  ...accountsState,
  workspaces: new Map([
    [workspace_.id, workspaceWith(launchSettingsState.workspaces!.get(workspace_.id)!, {
      icon: avatarState.workspaces!.get(workspace_.id)!.icon,
      accounts: { claude: "a-personal" },
      project_session_launch: { claude: { model: "sonnet", effort: "low" } },
    })],
    ["c-plain", workspaceOf("c-plain", "Plain workspace")],
  ]),
  projects: new Map([...accountsState.projects!, ...taggedState.projects!, ...configuredState.projects!, ...onDefaultState.projects!]),
  sessions: new Map([...twoHubsState.sessions!, ...removeState.sessions!, ...cascadeState.sessions!]),
};

// The remove-project confirmation's state with a session showing its background agents and one whose last turn
// ended abnormally, so the list of sessions it ends carries the Dormant and Paused glyphs beside the others.
const removeStatusesState = {
  ...dialogState,
  sessions: new Map([
    ...dialogState.sessions!,
    ["s-web-dormant", sessionOf("s-web-dormant", workspace_.id, web.id, "Review the background agents", "dormant")] as const,
    ["s-web-paused", sessionOf("s-web-paused", workspace_.id, web.id, "Retry the failed benchmark", "idle", { paused: true })] as const,
  ]),
};

// A workspace whose agents were removed from the added list after it was set up: its hub sessions run on Grok
// Build and its project sessions on Codex, both installed, with a named account pinned and model stored for each.
const removedAgentsState = (() => {
  const base = withAddedAgents(dialogState, ["claude"]);
  return {
    ...base,
    settings: {
      ...base.settings,
      accounts: [
        ...base.settings.accounts,
        accountOf("a-codex", "codex", "Codex personal", "/Users/dev/.codex-personal"),
        accountOf("a-grok", "grok", "Grok team", "/Users/dev/.grok-team"),
      ],
    },
    workspaces: new Map([[workspace_.id, workspaceWith(workspace_, {
      default_agent: "grok",
      project_session_agent: "codex",
      accounts: { codex: "a-codex", grok: "a-grok" },
      project_session_launch: { codex: { model: SAMPLE_CODEX_MODELS[0].id } },
      launch: { grok: { model: "grok-code-fast-1" } },
    })]]),
  };
})();

// A project that still names an agent the user has since removed.
const removedAgentProject = projectOf("p-removed-agent", workspace_.id, "Grok Site", { default_agent: "grok" });

// An archived session of the Docs Site project: the one whose branches and worktree its removal with
// the folder takes along.
const docsSession = sessionOf("s-docs-1", workspace_.id, tagged[0].id, "Redesign the landing page", "archived");
const removalState = { ...dialogState, sessions: new Map([...dialogState.sessions, [docsSession.id, docsSession]]) };

// The Docs Site removal on a Windows machine: its folder and worktrees at the paths that host spells.
const windowsDocs = projectWith(tagged[0], { path: `${WINDOWS_MACHINE.homeDir}\\code\\docs-site` });
const windowsRemovalState = snapshotState({ workspaces: [workspace_], projects: [windowsDocs], sessions: [docsSession], ...WINDOWS_MACHINE });
const windowsRepository = `${windowsDocs.path}\\.git`;
const windowsWorktreeOf = (name: string, ...rest: [Session | null, string | null, SessionBranchState?, boolean?]) =>
  ({ ...worktreeItemOf(windowsDocs, rest[0], rest[1], `${WINDOWS_MACHINE.homeDir}\\worktrees\\${name}`, rest[2], rest[3]), repository: windowsRepository });
const windowsBranchOf = (branch: string) => ({ ...branchItemOf(windowsDocs, docsSession, branch), repository: windowsRepository });

// The sessions of the Hub 4 archive that the bound branches and worktrees belong to.
const hubSessions = {
  web: cascadeState.sessions!.get("s-web-3")!,
  api: cascadeState.sessions!.get("s-api-3")!,
  review: cascadeState.sessions!.get("s-api-4")!,
};

/** The daemon's refusal to list a directory it was not allowed to read, as a packaged application meets it on a volume
 * macOS asks permission for. */
const DIRECTORY_UNREADABLE = (path: string): FixtureError => ({
  code: "directory_unreadable",
  params: { path, detail: "Operation not permitted (os error 1)" },
  message: `\`${path}\` could not be read. On a volume the application has no file access to, macOS asks for permission per volume \u2014 grant it and try again: Operation not permitted (os error 1)`,
});

const dialogFixture = { state: dialogState, directories: { "/Users/dev": HOME_LISTING }, detections: { ...{ "~/code/slow": "pending" },
  ...{ "~/code/site": { agent: "codex" } },
  ...{ "~/code/new-project": { agent: null, directory_exists: false } },
  ...{
    "~/code/README.md": { code: "path_not_a_directory", params: { path: "/Users/dev/code/README.md" }, message: "`/Users/dev/code/README.md` is not a directory" },
  },
  ...{
    "git@example.com:o/private.git": {
      code: "git_remote_unreachable",
      params: { detail: "Permission denied (publickey)." },
      message: "the repository could not be read: Permission denied (publickey).",
    },
  } } } satisfies Partial<Scenario>;

// The user's own hub session instructions, several paragraphs and a list, longer than the
// field's six rows so that the field scrolls.
const SESSION_INSTRUCTIONS = [
  "Answer in Japanese unless asked otherwise.",
  "",
  "Before starting a project session, check the project's README for its test command and give it in the brief.",
  "",
  "When reporting back:",
  "- lead with the outcome in one sentence",
  "- list what changed, one line per file",
  "- say what was not verified",
  "",
  "Never start a session on the production branch.",
  "Ask me before deleting anything outside the project folder.",
  "Keep the summary under ten lines.",
].join("\n");

// Session settings initially reflect the selected agent's project defaults, each value falling back
// to the workspace's project session value where its project sets none. Both agents have usable
// stored values so changing the agent lets the same view show either model list.
const sessionLaunchState = {
  ...dialogState,
  // The open-session buttons share one label; keep the confirmation target's project alone
  // rather than depending on the first button of the sidebar.
  projects: new Map([[web.id, projectWith(web, {
    launch: { claude: { model: "opus" }, codex: { model: SAMPLE_CODEX_MODELS[0].id, effort: "xhigh" } },
  })]]),
  sessions: new Map([...dialogState.sessions].filter(([, session]) => !session.project_id || session.project_id === web.id)),
};

// What the Resume conversation tab can find: an archived session of the project holding a conversation (to
// reopen), an interrupted one (to resume), a running one (the project's "Fix the summary layout"), and a Codex
// account for a record to sit in.
const resumeState = {
  ...sessionLaunchState,
  sessions: new Map([
    ...sessionLaunchState.sessions,
    ["s-web-archived", sessionOf("s-web-archived", workspace_.id, web.id, "Migrate the build to Vite", "archived", { default_title: "Website session", account_id: "a-work", config_dir: "/Users/dev/.claude-work" })],
    ["s-web-interrupted", sessionOf("s-web-interrupted", workspace_.id, web.id, "Port the importer to the new parser", "interrupted", { default_title: "Website session", account_id: "a-work", config_dir: "/Users/dev/.claude-work" })],
  ]),
  settings: {
    ...accountsState.settings!,
    accounts: [
      ...accountsState.settings!.accounts,
      accountOf("a-codex-team", "codex", "Team Codex for release coordination across production services مرحبا 发布", "/Users/dev/.codex-team"),
    ],
  },
};

// Resume's "held outside this project" wording names the holder and where it is, so the store must have it: a
// session of another project (named to sort after "Website", the project whose first "Open session" button the
// steps press) for the project wording, and the workspace's own "Hub" session for the workspace wording.
const otherProject = { ...SAMPLE.api, name: "Website API" };
const heldElsewhereState = {
  ...resumeState,
  projects: new Map([...resumeState.projects, [otherProject.id, otherProject]]),
  sessions: new Map([
    ...resumeState.sessions,
    ["s-api-held", sessionOf("s-api-held", workspace_.id, otherProject.id, "Add idempotency keys", "waiting_user", { terminal_title: "Prevent duplicate API requests" })],
  ]),
};

// Open the project's new-session dialog on the Resume tab, type a valid ID and let the lookup settle (it waits
// 300 ms after the last keystroke before asking).
const resumeLookup: Step[] = [
  (ui) => ui.press(ui.t("sidebar.project.openSession")),
  (ui) => ui.press(ui.t("dialog.session.conversationResume")),
  (ui) => ui.focus(ui.t("dialog.session.resumeId")),
  (ui) => ui.type(RESUME_ID),
  (ui) => ui.wait(600),
];

const hubSessionLaunchState = {
  ...sessionLaunchState,
  workspaces: new Map([[workspace_.id, workspaceWith(dialogState.workspaces.get(workspace_.id)!, {
    launch: { claude: { model: "opus", effort: "high" }, codex: { model: SAMPLE_CODEX_MODELS[0].id, effort: "xhigh" } },
  })]]),
};

// Three eligible Claude sessions share a workspace: its hub, an independent project session,
// and the hub's bound child. Other-agent, archived, already-target and other-hub sessions stay put.
const switchAccountState = snapshotState({
  workspaces: [workspace_, workspaceOf("c-other", "Personal")],
  projects: [web, api],
  sessions: [
    sessionOf("s-switch-hub", workspace_.id, undefined, "Release coordinator", "idle"),
    sessionOf("s-switch-work", workspace_.id, web.id, "Review the release checklist", "working"),
    sessionOf("s-switch-bound", workspace_.id, api.id, "Verify deployment and database migration compatibility", "waiting_user", { bound_to: "s-switch-hub" }),
    sessionOf("s-switch-already", workspace_.id, web.id, "Already on the work account", "idle", { account_id: "a-work", config_dir: "/Users/dev/.claude-work" }),
    sessionOf("s-switch-codex", workspace_.id, api.id, "Codex deployment review", "idle", { agent: "codex" }),
    sessionOf("s-switch-archived", workspace_.id, web.id, "Earlier release", "archived"),
    sessionOf("s-switch-other", "c-other", undefined, "Personal coordinator", "idle"),
  ],
  settings: accountsState.settings,
});
// Never-conversed sessions from all three agents share the same Delete shortcut, regardless
// of native record presence; the used session keeps Archive instead.
const unusedSession = sessionOf("bb1cf4cb-37e3-4ea1-9907-084ff4104cf8", workspace_.id, web.id, "Draft the migration notes", "idle", { has_conversation: false, started_at: minutesAgo(4) });
const unusedCodex = sessionOf("s-codex-unused", workspace_.id, web.id, "Untouched Codex draft", "idle", { agent: "codex", has_conversation: false });
const unusedGrok = sessionOf("s-grok-unused", workspace_.id, web.id, "Untouched Grok draft", "idle", { agent: "grok", has_conversation: false });
const unusedState = snapshotState({
  workspaces: [workspace_],
  projects: [web],
  sessions: [
    sessionOf("s-web-used", workspace_.id, web.id, "Fix the summary layout", "working"),
    unusedSession,
    unusedCodex,
    unusedGrok,
  ],
});
const openUnusedMenu = (ui: Ui) => ui.press(ui.t("sidebar.session.actions", { title: unusedSession.title }));
const openSwitchAccount = (title: string, account = accountsState.settings!.accounts[0].name) => [
  (ui: Ui) => ui.press(ui.t("sidebar.session.actions", { title })),
  (ui: Ui) => ui.press(ui.t("sidebar.session.switchAccount")),
  (ui: Ui) => ui.press(account),
];
const submitWorkspaceSwitch = [
  ...openSwitchAccount("Review the release checklist"),
  (ui: Ui) => ui.press(ui.t("dialog.switchAccount.scopeWorkspace")),
  (ui: Ui) => ui.confirm(),
];

/** The daemon's `relocation_failed` for a switch into the account whose directory is `path` for every session of the
 * batch, stopped at `stage` for `cause`, with the system's own words `detail`. `kept_staging` also names where the
 * older item is kept, in the staging directory the daemon makes under the account's directory. */
function relocationFailure(path: string, stage: "copy" | "thread_record" | "kept_staging", cause: RelocationCause, detail: string) {
  return {
    code: "relocation_failed",
    params: { path, stage, cause, detail, ...(stage === "kept_staging" ? { kept_in: `${path}/.octoboard-switch/9b1d4e7a-5c3f-4a28-b6d0-1e8f2a7c3d59` } : {}) },
    message: `The conversation could not be copied into ${path}: ${detail}`,
  };
}
const NO_SPACE = "No space left on device (os error 28)";
/** The same, into the Claude Code Work account. */
const claudeRelocationFailure = (stage: "copy" | "kept_staging", cause: RelocationCause, detail: string) =>
  relocationFailure("/Users/dev/.claude-work", stage, cause, detail);
/** The daemon's `switch_did_not_come_up`: the session was relaunched under the new account and its process ended at once. */
const didNotComeUp = (session: string) => ({
  code: "switch_did_not_come_up",
  params: { session },
  message: `${session} ended as soon as it was relaunched under the new account`,
});

/** The refusal of a project's process list, as the daemon answers when it cannot read the process table. */
const PROJECT_LIST_FAILED: FixtureError = { code: "internal_error", params: { detail: "the process table could not be read" }, message: "the process table could not be read" };

const removeProjectTrash: Scenario = {
  ...dialogFixture,
  id: "dialog-remove-project-trash",
  group: "Projects",
  category: "normal",
  title: "Remove project and move its folder to the Trash",
  description: "The Trash option is checked: the message and the hint under the option say the folder goes too, while the confirming button still reads \"Remove\". With no sessions or processes to list, \"Project folder\" is the only section and carries a heading of its own. Under the option, the disclosure \"What goes with it (4)\" is closed, and the locked-worktree option \"Also move the locked worktrees to the Trash (4)\" follows as a plain block, unchecked, with its own closed Details. Under the options, consequence lines have appeared because the Trash option is checked: with no sessions to list they stand as plain text, one for the worktrees moved to the Trash and one for the branches deleted permanently.",
  state: removalState,
  projectRemovalBranches: {
    [tagged[0].id]: [
      worktreeItemOf(tagged[0], docsSession, "feat/redesign", "/Users/dev/worktrees/docs-site-redesign"),
      branchItemOf(tagged[0], docsSession, "fix/footer-links"),
      branchItemOf(tagged[0], docsSession, "feat/search-box"),
      worktreeItemOf(tagged[0], null, null, "/Users/dev/worktrees/docs-site-scratch", "removable"),
      worktreeItemOf(tagged[0], docsSession, "feat/old-nav", "/Users/dev/worktrees/docs-site-old-nav", "locked"),
      worktreeItemOf(tagged[0], docsSession, "feat/new-footer", "/Users/dev/worktrees/docs-site-new-footer", "locked", true),
      worktreeItemOf(tagged[0], null, null, "/Users/dev/worktrees/docs-site-hotfix", "locked"),
      worktreeItemOf(tagged[0], null, null, "/Users/dev/worktrees/docs-site-spike", "locked", true),
      branchItemOf(tagged[0], docsSession, "feat/old-nav"),
    ],
  },
  steps: removeDocsSite,
};

const archiveHubSession: Scenario = {
  ...dialogFixture,
  id: "dialog-archive-hub-session",
  group: "Archive view",
  category: "normal",
  title: "Archive hub session and its bound sessions",
  description: "The first sentence names the session. Thin dividers separate three sections. Archived with it (3) lists the running session, the waiting coordinator and its interrupted child. Queued messages warns that five messages will be discarded and lists the hub's two excerpts before the bound session's three. Attachment counts stay fixed outside the scrolling excerpts, even when the last image is out of view. Hover over the long file chip in the second row to scroll the chip first and then the whole line. Worktrees and branches offers two unchecked options for removing five items Git would keep and one locked worktree. Each disclosure triangle starts in line with the checkbox text. The Details label and the expanded list align with each other just past the triangle. Selecting either option adds a consequence and changes Archive to the destructive Archive and delete.",
  sessionBranches: [
    worktreeItemOf(web, hubSessions.web, "feat/changelog-tidy", "/Users/dev/worktrees/website-changelog-tidy"),
    worktreeItemOf(web, hubSessions.web, null, "/Users/dev/worktrees/website-changelog-scratch"),
    worktreeItemOf(api, hubSessions.api, "feat/replace-the-vendored-parser-and-preserve-backwards-compatible-search-index-migrations", "/Users/dev/Documents/Work/Projects/search-platform/.worktrees/replace-the-vendored-parser-and-preserve-search-index-migrations", "submodules"),
    worktreeItemOf(api, hubSessions.api, null, "/Users/dev/worktrees/search-api-fixtures", "submodules"),
    branchItemOf(api, hubSessions.api, "fix/rename-index"),
    worktreeItemOf(api, hubSessions.review, "feat/migration-review", "/Users/dev/worktrees/search-api-migration-review", "locked", true),
  ],
  steps: [
    (ui) => ui.press(ui.t("sidebar.session.actions", { title: "Hub 4" })),
    (ui) => ui.press(ui.t("sidebar.session.archive")),
  ],
};

// The processes the Hub 4 archive would stop, one or more for the hub and each running session under it (the
// interrupted one has none). The second tree's command is empty: the daemon could not read it.
const hubTrees = [
  processTreeOf("500:1", cascadeHub, "caddy run --config /Users/dev/Caddyfile --watch", 180, { cwd: "/Users/dev", process_count: 2, memory_bytes: 64_000_000, ports: [2019, 8443] }),
  processTreeOf("501:1", hubSessions.web, "", 25, { process_count: 2, memory_bytes: 88_000_000 }),
  processTreeOf("502:1", hubSessions.api, "cargo watch -x check -x test", 50, { cwd: "/Users/dev/code/search-api", process_count: 8, memory_bytes: 540_000_000 }),
];

// An idle session sitting at its prompt after its turn, with the dev server and the watchers it started still
// running: nothing else keeps its archive from going through at once.
const serving = sessionOf("s-web-serving", workspace_.id, web.id, "Preview the release build", "idle");
const servingState = snapshotState({ workspaces: [workspace_], projects: [web], sessions: [serving] });
// The dev server's command is long enough to be cut at the end of its one-line label.
const servingTrees = [
  processTreeOf("510:1", serving, "node /Users/dev/code/website/node_modules/.bin/vite --host 0.0.0.0 --port 5173 --config /Users/dev/code/website/vite.config.ts --mode development --clearScreen false --logLevel info", 95, { process_count: 4, memory_bytes: 310_000_000, ports: [5173] }),
  processTreeOf("511:1", serving, "vitest --watch --reporter=dot", 40, { process_count: 3, memory_bytes: 150_000_000 }),
  processTreeOf("512:1", serving, "python3 -m http.server 8000", 12, { cwd: "/Users/dev/code/website/dist", memory_bytes: 18_000_000, ports: [8000] }),
];

// A watcher running inside one of the agent's still-running shell commands, whose process group the agent CLI kills when
// it exits: it ends with the session whatever keeps it, so the archive lists it without a choice. (The Windows reason,
// a process on the agent's own console, lays out the same and differs only in its wording.)
const unkeepableTree = processTreeOf("513:1", serving, "node scripts/export-report.mjs --watch", 25, { process_count: 2, memory_bytes: 64_000_000, keepable: false, unkeepable_reason: "agent_command_group" });

// An idle session whose turn ended with a dev server still running, beside one sitting at its prompt
// with nothing left running, which archives without asking.
const watcher = sessionOf("s-web-watch", workspace_.id, web.id, "Serve the preview", "idle", { background_tasks: [{ id: "task-dev", type: "shell", description: "pnpm dev" }] });
const backgroundArchiveState = snapshotState({
  workspaces: [workspace_],
  projects: [web],
  sessions: [watcher, sessionOf("s-web-quiet", workspace_.id, web.id, "Fix the summary layout", "idle")],
});

export const dialogScenarios: Scenario[] = [
  {
    ...dialogFixture,
    state: hubSessionLaunchState,
    id: "toast-centered-dialog",
    group: "Trust prompts and toasts",
    category: "normal",
    title: "Notice below a centered dialog",
    description: "The notice stays at the window's bottom end when there is room below the dialog, even if its horizontal span reaches the footer. Resize the window to compare genuine overlap with the clear space below a centered dialog.",
    steps: [(ui) => ui.press(ui.t("sidebar.hubSessions.new"))],
    notifications: [sessionNoticeNotification("s-web-1", "provider.claude.workspace_untrusted")],
  },
  {
    ...dialogFixture,
    state: hubSessionLaunchState,
    id: "toast-centered-dialog-stack",
    group: "Trust prompts and toasts",
    category: "normal",
    title: "Notice stack beside a centered dialog",
    description: "The stack clears the footer even while collapsed, since spreading its notices would otherwise cover the buttons. Hover to expand it, then move away: the stack's anchor stays steady in both states.",
    steps: [(ui) => ui.press(ui.t("sidebar.hubSessions.new"))],
    notifications: [
      sessionNoticeNotification("s-web-1", "provider.claude.workspace_untrusted"),
      { kind: "notice", message: (t) => t("common.pathCopied") },
    ],
  },
  {
    ...dialogFixture,
    state: { ...dialogState, settings: { ...accountsState.settings!, accounts: [] } },
    id: "toast-tall-dialog",
    group: "Trust prompts and toasts",
    category: "normal",
    title: "Notice above a tall dialog's footer",
    description: "Expanded workspace settings reach the window's bottom corner, so the notice rises to clear the footer. Cancel and Create remain available without being covered by the notice.",
    steps: [
      (ui) => ui.press(ui.t("rail.newWorkspace")),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
    ],
    notifications: [sessionNoticeNotification("s-web-1", "provider.claude.workspace_untrusted")],
  },
  {
    id: "sidebar-session-menu-unused",
    group: "Sidebar sessions",
    category: "normal",
    title: "Menu of a session that was never used",
    description: "Dividers separate Lock and Pin, Copy session ID, Hand off, Rename, and the final Delete, with Copy session ID in its own group and no group headings. Lock, Pin and Copy session ID show the fixed single-letter shortcuts L, P and C at the end edge; Delete has no archive shortcut hint. Copy session ID has its own group, with the UUID in smaller muted monospace text on one line beneath its label; overflow fades at the end without wrapping, and the pointer rests on the ID line, whose tooltip shows the full ID, left to right (hovering the line also scrolls it while the label and icon stay still, inside the same clickable item). Rename is its own group immediately above the destructive Delete, which takes the place of Archive, with a divider between them. Close the menu and hover or focus the unused row: its Delete shortcut sits immediately before the actions menu, and the untouched Claude Code, Codex and Grok sessions all delete immediately, moving any native records to the Trash without confirmation.",
    state: unusedState,
    sessionRecords: { [unusedSession.id]: "absent", [unusedCodex.id]: "unknown", [unusedGrok.id]: "present" },
    steps: [openUnusedMenu, (ui) => ui.hoverMenuLabel(ui.t("sidebar.session.copyId"), unusedSession.id, unusedSession.id)],
  },
  {
    id: "dialog-switch-account",
    group: "Sidebar sessions",
    category: "normal",
    title: "Switch account confirmation",
    description: "Opened from the hub, which has a bound session. Under the message, a radio group \"Sessions to switch\" starts on \"This session and its child sessions\", its note counting 2 sessions that can switch (the hub and its bound session); the other option, \"Every session in this workspace\", counts 3 (the independent project session joins). Below the group, one line says only Claude Code sessions are switched and archived sessions and sessions already on this account are skipped; sessions of other workspaces are not counted either. There is no progress bar: Confirm closes the dialog at once.",
    state: switchAccountState,
    steps: openSwitchAccount("Release coordinator"),
  },
  {
    id: "dialog-switch-account-single",
    group: "Sidebar sessions",
    category: "normal",
    title: "Switch account for one session",
    description: "Only one session can switch, so there are no scope options or count summary. The confirmation keeps the session and target account, the restart explanation, and the eligibility note.",
    state: {
      ...switchAccountState,
      sessions: new Map([...switchAccountState.sessions!].filter(([id]) => id === "s-switch-hub")),
    },
    steps: openSwitchAccount("Release coordinator"),
  },
  {
    id: "dialog-switch-account-single-plain-name",
    group: "Sidebar sessions",
    category: "normal",
    title: "Switch account for one session, a short account name",
    description: "The same confirmation as Switch account for one session, but the target account has the plain name Work in place of that scenario's long right-to-left and CJK name, so it shows whole in the account chip with no clipping.",
    state: {
      ...switchAccountState,
      sessions: new Map([...switchAccountState.sessions!].filter(([id]) => id === "s-switch-hub")),
      settings: {
        ...switchAccountState.settings!,
        accounts: switchAccountState.settings!.accounts.map((account) => (account.id === "a-work" ? { ...account, name: "Work" } : account)),
      },
    },
    steps: openSwitchAccount("Release coordinator", "Work"),
  },
  {
    id: "dialog-switch-account-children-only",
    group: "Sidebar sessions",
    category: "normal",
    title: "Switch account for a session and its children",
    description: "All eligible sessions belong to this session's tree, so both scopes would switch the same two sessions. A plain scope and count summary replaces the radio options; other agents, archived sessions, sessions already on the target account and other workspaces do not add a choice.",
    state: {
      ...switchAccountState,
      sessions: new Map([...switchAccountState.sessions!].filter(([id]) => id !== "s-switch-work")),
    },
    steps: openSwitchAccount("Release coordinator"),
  },
  {
    id: "dialog-switch-account-partial-failure",
    group: "Sidebar sessions",
    category: "exceptional",
    title: "Workspace account switch partial failure",
    description: "The dialog has closed and the batch has finished: one alert titled \"Could not switch account\", whose first line, \"2 sessions could not move to\" and the Work account's chip, is followed by a line saying they stay on their current account. One row per failed session, its name in bold over a short reason: the copy failure's sentence for one, and for the other only the application's \"Failed unexpectedly.\", with no daemon text in the row. The remedy for the full disk follows the list once, then the paragraph about a possible bug, which is there because one failure is unexpected. Error details is open, with a heading per session and under it that session's raw text in a block of its own: the system's own words for the copy and the daemon's text for the unexpected failure. The footer holds Report issue and OK; the session that did switch stays on the new account.",
    state: switchAccountState,
    sessionAccountSwitches: {
      "s-switch-bound": {
        code: "internal_error",
        params: { detail: "The session's agent exited during the restart" },
        message: "The session's agent exited during the restart",
      },
      "s-switch-work": claudeRelocationFailure("copy", "no_space", NO_SPACE),
    },
    steps: [...submitWorkspaceSwitch, (ui) => ui.press(ui.t("error.diagnostics"))],
  },
  {
    id: "dialog-switch-account-relocation-failed",
    group: "Sidebar sessions",
    category: "exceptional",
    title: "Workspace account switch, the conversation could not be copied",
    description: "Three Claude Code failures, each for a cause the daemon names, so no paragraph about a bug and no Report issue. Each row words where the copy stopped (the conversation could not be copied, twice; and, for the third, that an older item could not be put back and is kept in a named folder). After the rows come the remedies, each once and always in this order: copy the older item out of the named folder before it is cleared and try the switch again (that failure was a full disk too); replace or remove the symbolic link named in the details; and free disk space, once for the two disk-full failures. Error details is closed but present, holding the system's own text per session; the footer holds OK alone. The failures of a Codex switch, after the copy, use the same layout.",
    state: switchAccountState,
    sessionAccountSwitches: {
      "s-switch-bound": claudeRelocationFailure("copy", "no_space", NO_SPACE),
      "s-switch-hub": claudeRelocationFailure("copy", "symlink", "`/Users/dev/.claude/projects/-Users-dev-code-hub/7d2f6c1e-8a43-4b0e-9c15-2e6b0f5a9d34/notes` is a symbolic link"),
      "s-switch-work": claudeRelocationFailure("kept_staging", "not_restored", NO_SPACE),
    },
    steps: submitWorkspaceSwitch,
  },
  {
    id: "dialog-switch-account-did-not-come-up",
    group: "Sidebar sessions",
    category: "exceptional",
    title: "Workspace account switch, process stop and relaunch failures",
    description: "Two sessions could not switch to Work: the first line names that account once and says they stay on their current account. Each row names its session only in the heading, followed by a short reason: one process ended as soon as it was relaunched, while the other did not stop in time. Neither reason repeats the session name or the unchanged account. The remedies follow the list once each: resume the interrupted session to carry on, and exit the other session's agent using its quit command before retrying. There is no paragraph about a bug, no Report issue and no Error details; the footer holds OK alone. A refusal for a usage limit that is reached reads alike.",
    state: switchAccountState,
    sessionAccountSwitches: {
      "s-switch-bound": didNotComeUp("s-switch-bound"),
      "s-switch-work": { code: "session_did_not_stop", params: { session: "s-switch-work" }, message: "the session's process did not end in time" },
    },
    steps: submitWorkspaceSwitch,
  },
  {
    id: "dialog-switch-account-shared-recovery",
    group: "Sidebar sessions",
    category: "exceptional",
    title: "Workspace account switch, every failure shares one remedy",
    description: "Both failed sessions say the target account no longer exists, so the alert gives that one remedy once, under the two rows, and its footer carries a Manage accounts button, before OK; the rows carry no button of their own. The alert has no Error details and no paragraph about a bug. Compare the partial failure above, whose different remedies each come once after the list and whose footer has no Manage accounts.",
    state: switchAccountState,
    sessionAccountSwitches: {
      "s-switch-bound": { code: "unknown_account", params: { account: "a-removed" }, message: "unknown account a-removed" },
      "s-switch-work": { code: "unknown_account", params: { account: "a-removed" }, message: "unknown account a-removed" },
    },
    steps: submitWorkspaceSwitch,
  },
  {
    ...dialogFixture,
    state: hubSessionLaunchState,
    id: "dialog-new-hub-session",
    group: "Sidebar sessions",
    category: "normal",
    title: "New hub session",
    description: "The optional Name prefix field starts empty and asks for a prefix for the session name. Joined agent and inherited account pickers follow; Advanced starts collapsed and there is no report-to field.",
    steps: [
      (ui) => ui.press(ui.t("sidebar.hubSessions.new")),
    ],
  },
  {
    ...dialogFixture,
    state: hubSessionLaunchState,
    id: "dialog-new-hub-session-advanced",
    group: "Sidebar sessions",
    category: "normal",
    title: "New hub session advanced settings",
    description: "Advanced shows the workspace's Opus model and high reasoning effort for Claude Code; changes apply to this new session.",
    steps: [
      (ui) => ui.press(ui.t("sidebar.hubSessions.new")),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-new-workspace-accounts",
    group: "Workspaces",
    category: "normal",
    title: "New workspace with accounts",
    description: "Project sessions start on Same as hub sessions, followed by a grey Claude Code badge naming the agent it stands for, beside the faded Claude Code icon. The \"Agent default accounts\" section has the same picker on every agent's row: Claude Code, which has named accounts, offers them with its default account under the name the user gave it (Studio laptop); Codex and Grok Build have only their default account, so their pickers hold that one option, Codex under its renamed name (Team seat) and Grok Build as \"Default\". One icon-only key button named \"Manage accounts\" (with a tooltip) sits beside the section title.",
    state: { ...dialogState, settings: { ...dialogState.settings!, default_account_names: { claude: "Studio laptop", codex: "Team seat" } } },
    steps: [
      (ui) => ui.press(ui.t("rail.newWorkspace")),
    ],
  },
  {
    ...dialogFixture,
    state: {
      ...dialogState,
      settings: {
        ...dialogState.settings!,
        disabled_default_accounts: ["claude"],
        accounts: dialogState.settings!.accounts.map((account) => (account.id === "a-work" ? { ...account, disabled: true } : account)),
      },
    },
    id: "dialog-new-workspace-accounts-disabled",
    group: "Workspaces",
    category: "normal",
    title: "New workspace, account picker with accounts turned off",
    description: "The open Claude Code account picker in the \"Agent default accounts\" section lists Default and Personal. Default, turned off, is the account the workspace holds, so it stays listed and selected with the short reason \"Disabled\" under its name, since a workspace keeps its account as a lasting preference and only opening a session on a disabled account is refused; Work, also turned off but not held, is not listed.",
    steps: [
      (ui) => ui.press(ui.t("rail.newWorkspace")),
      (ui) => ui.press(ui.t("dialog.agentSettings.account", { agent: "Claude Code" })),
    ],
  },
  {
    ...dialogFixture,
    state: { ...dialogState, settings: { ...accountsState.settings!, accounts: [] } },
    id: "dialog-new-workspace-advanced",
    group: "Workspaces",
    category: "normal",
    title: "New workspace advanced settings",
    description: "Without named accounts every agent in the \"Agent default accounts\" section has a picker holding only its default account, as \"Default\", with the icon-only key button named \"Manage accounts\" beside the section title. Advanced opens on the hub sessions' agent among tabs for every agent, each with a Hub sessions and a Project sessions group of model and reasoning effort settings; on Claude Code both unset Model fields read Best available followed by a grey badge naming Fable 5.1, the model sessions launch with when nothing names one. At its foot the empty Hub session instructions field with its placeholder and note. No line about each agent having its own models sits above the tabs. \"Codex uninstalled\" among the \"Live changes\" buttons is the machine finding it missing while the dialog is open: its tab fades out and the one after it slides into its place, and \"Codex installed\" brings it back. With reduced motion the tab goes and returns at once.",
    steps: [
      (ui) => ui.press(ui.t("rail.newWorkspace")),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
    ],
    liveChanges: [
      agentAvailability("uninstall-codex", "Codex uninstalled", "codex", "unavailable"),
      agentAvailability("install-codex", "Codex installed", "codex", "available"),
    ],
  },
  {
    ...dialogFixture,
    state: mixedState(["codex"]),
    id: "dialog-edit-workspace-agents",
    group: "Workspaces",
    category: "normal",
    title: "Workspace settings with differing default agents",
    description: "Hub sessions run on Claude Code and project sessions on Codex, which is no longer installed: that picker keeps it, with a grey Not installed badge after the name. The \"Agent default accounts\" rows sit on the same two columns as the Default agent pickers above, each agent's name at the start and its account picker at the end: Claude Code (with its named accounts), Grok Build (only \"Default\") and Codex with the badge, which stays because the workspace still pins its account. In Advanced the agent tabs include Codex with the badge, which stays while the workspace stores a project session model for it. \"Codex installed\" among the \"Live changes\" buttons is the machine finding it: its tab loses the badge and moves up to its own place before Grok Build, the tabs sliding to make room, and \"Codex uninstalled\" puts the badge back and the tab at the end again.",
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.edit")),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
    ],
    liveChanges: [
      agentAvailability("install-codex", "Codex installed", "codex", "available"),
      agentAvailability("uninstall-codex", "Codex uninstalled", "codex", "unavailable"),
    ],
  },
  {
    ...dialogFixture,
    state: mixedState(["codex", "grok"]),
    id: "dialog-edit-workspace-project-agent-picker",
    group: "Workspaces",
    category: "normal",
    title: "Project sessions agent choices",
    description: "The list offers Same as hub sessions (a grey Claude Code badge after it, beside the faded icon), Claude Code, and Codex as the held value, with its name in the secondary text colour, as an option that cannot be chosen, and a grey Not installed badge centred on the line after it (the badge shows in the field as well as in the option; the name is muted only in the option); Grok Build, also missing, is left out.",
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.edit")),
      (ui) => ui.press(ui.t("dialog.workspace.defaultAgentProject")),
    ],
  },
  {
    ...dialogFixture,
    state: withAddedAgents(dialogState, ["codex", "claude"]),
    id: "dialog-new-workspace-added-agents",
    group: "Workspaces",
    category: "normal",
    title: "New workspace with only some agents added",
    description: "Codex was added before Claude Code and Grok Build is not added. The open Project sessions list offers Same as hub sessions, then Codex and Claude Code; the \"Agent default accounts\" rows and the agent tabs under Advanced follow the same order, and Grok Build appears nowhere.",
    steps: [
      (ui) => ui.press(ui.t("rail.newWorkspace")),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
      (ui) => ui.press(ui.t("dialog.workspace.defaultAgentProject")),
    ],
  },
  {
    ...dialogFixture,
    state: removedAgentsState,
    id: "dialog-edit-workspace-agents-not-added",
    group: "Workspaces",
    category: "normal",
    title: "Workspace settings with agents that are no longer added",
    description: "Only Claude Code is added. Hub sessions still run on Grok Build and project sessions on Codex, so both pickers hold their agent with a grey Not added badge after the name. The \"Agent default accounts\" rows list Claude Code first, then Codex and Grok Build badged the same way and dimmed (the name in the secondary colour, the icon faded, against Claude Code's foreground-coloured name), because the workspace still pins an account for each; Advanced does the same for the agent tabs, which keep Codex and Grok Build while the workspace stores a model for each.",
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.edit")),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
    ],
  },
  {
    ...dialogFixture,
    state: { ...dialogState, agentAvailability: detected(["codex"]) },
    id: "dialog-new-workspace-manage-accounts",
    group: "Workspaces",
    category: "normal",
    title: "Manage accounts from the workspace dialog",
    description: "Settings opens on Agent accounts, reached from the icon-only key button named \"Manage accounts\" beside the title of the new workspace dialog's default-accounts section.",
    steps: [
      (ui) => ui.press(ui.t("rail.newWorkspace")),
      (ui) => ui.press(ui.t("dialog.workspace.manageAccounts")),
    ],
  },
  {
    ...dialogFixture,
    state: { ...dialogState, workspaces: new Map<string, Workspace>([...dialogState.workspaces, [workspace_.id, workspaceWith({ ...dialogState.workspaces.get(workspace_.id)!, hub_session_prompt: SESSION_INSTRUCTIONS }, { launch: { claude: { compatibility: { codex_compatibility: true } } } })]]) },
    id: "dialog-edit-workspace-launch-settings",
    group: "Workspaces",
    category: "normal",
    title: "Workspace settings with avatar, stored launch settings and session instructions",
    description: "The Claude Code tab holds different values for its two groups: the retired hub session model and effort are retained with status badges, while project sessions have Sonnet at Low. Below them, Codex compatibility, Claude Code's one compatibility switch, has a row of its own headed by its name and a \"?\" tip, with a picker in each column: Hub sessions reads On, the workspace's own value with no badge, and Project sessions reads Same as agent setting followed by a grey Off badge. The Codex and Grok Build tabs have their own switch rows (Grok Build's two). The avatar and its remove control are visible. At the foot of Advanced, the Hub session instructions field holds the workspace's own multi-line text, longer than the field is tall, so it scrolls inside the field.",
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.edit")),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-delete-workspace",
    group: "Workspaces",
    category: "normal",
    title: "Delete workspace confirmation",
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.delete")),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-delete-workspace-processes",
    group: "Workspaces",
    category: "normal",
    title: "Delete workspace with project processes",
    description: "The confirmation gains a Project processes section under the message, with no hairline above it: one plain row for each process no session owns, across every project of the workspace (the kept one and the two left behind in a deleted directory under Docs Site, the one under Billing Service), each with the stop glyph and a Details disclosure, ending with the line \"4 processes are stopped.\". The section is absent when no project of the workspace has any (Delete workspace confirmation).",
    processes: {
      projectProcesses: {
        [tagged[0].id]: [keptOf("610:1", "node scripts/serve-docs.mjs --port 4000", 300, { ports: [4000] }), leftoverOf("611:1", "vite --port 5180", 600), leftoverOf("612:1", "esbuild --service=0.21.5 --ping", 610)],
        [tagged[1].id]: [keptOf("613:1", "cargo watch -x check", 120, { cwd: "/Users/dev/code/billing" })],
      },
    },
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.delete")),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-delete-workspace-processes-partial",
    group: "Workspaces",
    category: "exceptional",
    title: "Delete workspace, one project's processes could not be listed",
    description: "The Project processes section holds a warning Alert titled \"Could not list all the project processes\", saying any that are running will still be stopped, with a Details disclosure for the daemon's own text, and under it the rows of the project whose list was read (the kept one and the two left behind in a deleted directory under Docs Site), each with the stop glyph and a Details disclosure. No \"processes are stopped\" line ends the section, since a count of only those rows would read as the total.",
    processes: {
      projectProcesses: {
        [tagged[0].id]: [keptOf("620:1", "node scripts/serve-docs.mjs --port 4000", 300, { ports: [4000] }), leftoverOf("621:1", "vite --port 5180", 600), leftoverOf("622:1", "esbuild --service=0.21.5 --ping", 610)],
      },
      projectList: { [tagged[1].id]: PROJECT_LIST_FAILED },
    },
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.delete")),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-add-project",
    group: "Projects",
    category: "normal",
    title: "Add project",
    description: "The new Directory path is accepted without a field error or detected agent, with Add enabled and a note below Directory saying an empty project will be created there. Description follows Name, empty, with the placeholder Describe the project and a note explaining that agent sessions read it. Advanced shows agent tabs in a frame above a separate Git workflow group: its five pickers, in the order Where sessions develop, Squash commits before delivery, Rebase before delivery, Delivery and Revert gate, all read Same as global setting, each followed by a grey badge with the current global value (In a worktree of its own, Off, On, Ask each time, Off), and the note on how the items follow the global setting ends the group. The window is tall enough for the whole dialog, which scrolls in a shorter one.",
    height: 1400,
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.addProject")),
      (ui) => ui.focus(ui.t("dialog.project.directory")),
      (ui) => ui.type("~/code/new-project"),
      (ui) => ui.wait(700),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-add-project-invalid",
    group: "Projects",
    category: "exceptional",
    title: "Required project fields",
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.addProject")),
      (ui) => ui.press(ui.t("common.add")),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-add-project-git-missing",
    group: "Projects",
    category: "exceptional",
    title: "Adding a new folder on a machine without Git",
    description: "Add was pressed for a folder that does not exist yet, which Octoboard creates with git init, and the machine has no Git: the danger error alert is titled \"Could not add the project\", says Git is not installed or not on PATH, then the remedy to install it where sessions run, put it on PATH and try again, with no Report issue link. Its footer holds a Download Git link button (external-link icon), before OK; the Add dialog stays behind it.",
    directories: {
      ...dialogFixture.directories,
      "/Users/dev/code/new-project": {
        code: "binary_not_found",
        params: { binary: "git" },
        message: "git was not found on the login shell's PATH",
      },
    },
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.addProject")),
      (ui) => ui.focus(ui.t("dialog.project.directory")),
      (ui) => ui.type("~/code/new-project"),
      (ui) => ui.wait(700),
      (ui) => ui.press(ui.t("common.add")),
    ],
  },
  {
    ...dialogFixture,
    state: sessionLaunchState,
    id: "dialog-new-session-advanced",
    group: "Sidebar sessions",
    category: "normal",
    title: "New session advanced settings",
    description: "New conversation is selected. The optional Name prefix field below the tabs asks for a prefix for the session name. Claude Code and its long inherited account name share the joined field; expanded Advanced shows the project's Opus model with the workspace's Low project session reasoning effort, with Report to still offered above. Codex compatibility, the switch Claude Code has, follows under them, reading Same as project followed by a grey Off badge. Switch to Codex to see the same joined field with only Default in the account picker, the project model and xhigh reasoning effort. Choose Remove all agents under Live changes to see the open form replaced by a failure dialog with only OK in the footer.",
    steps: [
      (ui) => ui.press(ui.t("sidebar.project.openSession")),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
    ],
    liveChanges: [
      {
        id: "remove-all-agents",
        label: "Remove all agents",
        steps: [settingsUpdated((settings) => ({ ...settings, added_agents: [] }))],
      },
    ],
  },
  {
    ...dialogFixture,
    state: sessionLaunchState,
    id: "dialog-new-session-resume-invalid",
    group: "Sidebar sessions",
    category: "exceptional",
    title: "Session resume, conversation ID not valid",
    description: "On the Resume conversation tab, a session title typed instead of an ID is marked invalid under the Session ID field once Open is pressed, with an example ID as code in the danger tone and the field focused; nothing else appears below it, the dialog stays as typed and nothing is sent.",
    steps: [
      (ui) => ui.press(ui.t("sidebar.project.openSession")),
      (ui) => ui.press(ui.t("dialog.session.conversationResume")),
      (ui) => ui.focus(ui.t("dialog.session.resumeId")),
      (ui) => ui.type("my-title"),
      (ui) => ui.confirm(),
    ],
  },
  {
    ...dialogFixture,
    state: resumeState,
    id: "dialog-new-session-resume-record",
    group: "Sidebar sessions",
    category: "normal",
    title: "Session resume, conversation found in an agent's default account",
    description: "On the Resume conversation tab, once the conversation is found in an agent's record, the empty Name prefix field and the Agent and Account field appear under the Session ID. Agent and Account is disabled and shows the record's own agent and account (Claude Code, default account), not the project's choice. Advanced is open below, with Model and Reasoning effort and, under them, the one compatibility switch of the record's agent, Codex compatibility, following the project; the footer button reads Open. A conversation found in a named account of another agent shows that agent and account in the same disabled field.",
    conversationLocation: { kind: "record", agent: "claude", account: null },
    steps: [...resumeLookup, (ui) => ui.press(ui.t("dialog.agentSettings.advanced"))],
  },
  {
    ...dialogFixture,
    state: resumeState,
    id: "dialog-new-session-resume-archived",
    group: "Sidebar sessions",
    category: "normal",
    title: "Session resume, conversation held by an archived session",
    description: "Name prefix contains the editable prefix Migrate the build to Vite. Clear it to reopen the session without a prefix. The Agent and Account field is disabled with the session's agent and its account; there is no Advanced section, since reopening changes no settings; the footer button reads Reopen.",
    conversationLocation: { kind: "archived_session", session: "s-web-archived" },
    steps: resumeLookup,
  },
  {
    ...dialogFixture,
    state: resumeState,
    id: "dialog-new-session-resume-interrupted",
    group: "Sidebar sessions",
    category: "normal",
    title: "Session resume, conversation held by an interrupted session",
    description: "The session keeps its prefix. Name prefix is disabled and its text cannot be selected, even by dragging across it. Agent and Account is also disabled. There is no Advanced section and the footer button reads Resume. A session that is already running shows the same disabled fields, and Go to session as its button.",
    conversationLocation: { kind: "live_session", session: "s-web-interrupted" },
    steps: resumeLookup,
  },
  {
    ...dialogFixture,
    state: resumeState,
    id: "dialog-new-session-resume-pending",
    group: "Sidebar sessions",
    category: "normal",
    title: "Session resume, looking for the conversation",
    description: "With a valid ID typed and no answer yet, a small spinner sits at the end of the Session ID field, nothing else appears under it, and the footer button is disabled.",
    conversationLocation: "pending",
    steps: resumeLookup,
  },
  {
    ...dialogFixture,
    state: heldElsewhereState,
    id: "dialog-new-session-resume-outside-project",
    group: "Sidebar sessions",
    category: "exceptional",
    title: "Session resume, conversation held by a session of another project",
    description: "A danger Alert directly under the Session ID, titled \"Could not resume this conversation\", says the conversation is already held by a session in Website API, named by its task and its own name, \"Prevent duplicate API requests | Add idempotency keys\", as one chip, with the project as a chip of its own; nothing else appears below the field and the footer button is disabled. A conversation held by a hub session, by an account no longer offered, or a lookup the daemon refused, puts its own sentence in the same alert.",
    conversationLocation: { kind: "outside_project", session: "s-api-held" },
    steps: resumeLookup,
  },
  {
    ...dialogFixture,
    state: resumeState,
    conversationLocation: { kind: "not_found" },
    id: "dialog-new-session-resume-nowhere",
    group: "Sidebar sessions",
    category: "exceptional",
    title: "Session resume, conversation found in no account",
    description: "No session or account holds the typed ID, which is no refusal: a warning Alert directly under the Session ID, titled \"Conversation not found\", says no conversation with this ID was found in any account and asks for the agent and account it was started in, as the agent will be asked to resume it and the terminal shows what it finds. Below it the Name prefix field, the enabled Agent and Account pickers, opening on the project's choice (Claude Code with its long account name), and Advanced follow, as for a new session, and the footer button reads Open, enabled.",
    steps: resumeLookup,
  },
  {
    ...dialogFixture,
    state: withAddedAgents(sessionLaunchState, ["codex", "claude"]),
    id: "dialog-new-session-added-agents",
    group: "Sidebar sessions",
    category: "normal",
    title: "New session with only some agents added",
    description: "The open Agent list offers Codex then Claude Code, the order the agents were added in; Grok Build is not added and is absent. The session opens on the project's own agent, Claude Code.",
    steps: [
      (ui) => ui.press(ui.t("sidebar.project.openSession")),
      (ui) => ui.press(ui.t("dialog.session.agent")),
    ],
  },
  {
    ...dialogFixture,
    state: sessionLaunchState,
    id: "dialog-new-session-agent-not-added",
    group: "Sidebar sessions",
    category: "exceptional",
    title: "Session launch refused, the agent is not added",
    description: "The daemon finds Claude Code off the added list, which the window has not heard yet. The danger alert says the session cannot be opened with it, with the remedy in words and an Add agent button in the footer, before OK; the dialog stays behind it. An account removed meanwhile is refused in the same alert, with Manage accounts as its button.",
    sessionOpenError: { code: "agent_not_added", params: { agent: "Claude Code" }, message: "Claude Code is not added. Add it in Settings → Agent accounts to open a session with it." },
    steps: [
      (ui) => ui.press(ui.t("sidebar.project.openSession")),
      (ui) => ui.confirm(),
    ],
  },
  {
    ...dialogFixture,
    state: sessionLaunchState,
    id: "dialog-new-session-owner",
    group: "Sidebar sessions",
    category: "normal",
    title: "New session owner choices",
    description: "Short and long owner names appear together below the joined agent and account field. Hover the long option to read it as a marquee; the selected long account label uses the same fade.",
    steps: [
      (ui) => ui.press(ui.t("sidebar.project.openSession")),
      (ui) => ui.press(ui.t("dialog.session.reportDirectlyToUser")),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-remove-project-running",
    group: "Projects",
    category: "normal",
    title: "Remove project with running sessions",
    state: removeStatusesState,
    description: "A warning modal (warning icon in the header, the plain title Remove project, the project named in the first sentence of the body). The confirming button reads \"End and remove\" because sessions are running. Three sections stand under the message, divided by hairlines: \"Sessions that will be ended (6)\" lists the running sessions, where default, named and removed-directory account cases coexist (hover each agent mark) and the status glyphs include the orange zz of a Dormant session (Zs growing as they rise to the top right, still under reduced motion) and the green circled pause sign of a Paused one; \"Project folder\" holds the Trash option, unchecked as first opened, with no consequence line yet; \"Project processes\" shows one plain row for each process no session owns (one kept, two left behind in a deleted directory), each with the stop glyph and a Details disclosure, and ends with the line \"3 processes are stopped.\".",
    processes: { projectProcesses: { [web.id]: [keptOf("600:1", "node scripts/serve-docs.mjs --port 4000", 300, { ports: [4000] }), leftoverOf("601:1", "vite --port 5180", 600), leftoverOf("602:1", "esbuild --service=0.21.5 --ping", 610)] } },
    steps: [
      (ui) => projectActions(ui, web.name),
      (ui) => ui.press(ui.t("sidebar.project.remove")),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-remove-project-processes-failed",
    group: "Projects",
    category: "exceptional",
    title: "Remove project, its processes could not be listed",
    description: "With no sessions or rows to list, \"Project processes\" holds only a warning Alert titled \"Could not list the project processes\", saying any that are running will still be stopped, with a Details disclosure for the daemon's own text, closed here; no row and no \"processes are stopped\" line stand under it. \"Project folder\" stands above it, and Remove stays available.",
    processes: { projectList: { [tagged[0].id]: PROJECT_LIST_FAILED } },
    steps: [
      (ui) => projectActions(ui, tagged[0].name),
      (ui) => ui.press(ui.t("sidebar.project.remove")),
    ],
  },
  removeProjectTrash,
  {
    ...removeProjectTrash,
    id: "dialog-remove-project-trash-expanded",
    title: "Remove project to the Trash, lists opened",
    description: "Both disclosures are open (What goes with it, Details), and the locked-worktree option is ticked: in the Project folder section, under the Trash option, the worktrees moved to the Trash with the folder (one on a detached HEAD) and the branches deleted permanently; under the locked option, the four locked worktrees in each wording, those with uncommitted changes ending in a soft warning \"uncommitted changes\" badge. The consequence lines under the options include one for the locked worktrees moved to the Trash; the locked worktree's branch, now going with it, joins the branches. The opened lists sit under their Details labels, indented to start under the label's text and with no panel behind them, and each worktree has a folder icon before its path and a branch icon on the line below, with both icon and text columns aligned. Wrapped paths stay indented to the text column, and detached HEAD notes start in that same column.",
    steps: [...removeDocsSite, (ui) => ui.press(ui.t("branchCleanup.along", { count: 4 })), (ui) => ui.pressEach(ui.t("branchCleanup.details")), (ui) => ui.press(ui.t("dialog.removeProject.alongLockedRemove", { count: 4 }))],
  },
  {
    ...removeProjectTrash,
    id: "dialog-remove-project-trash-windows",
    title: "Remove project to the Recycle Bin, Windows host",
    description: "The same confirmation as on macOS with every Trash word read as Recycle Bin: the option, its hint (\"You can recover it from the Recycle Bin.\"), the locked-worktree option and the consequence lines. Both disclosures are open, so the worktrees list their paths as Windows writes them, C:\\Users\\dev\\worktrees\\\u2026, whole, not shortened to ~, and a long one wraps at its dashes; choose 560px for the narrow layout.",
    state: windowsRemovalState,
    host: WINDOWS_HOST,
    projectRemovalBranches: {
      [windowsDocs.id]: [
        windowsWorktreeOf("docs-site-redesign", docsSession, "feat/redesign"),
        windowsBranchOf("fix/footer-links"),
        windowsBranchOf("feat/search-box"),
        windowsWorktreeOf("docs-site-scratch", null, null, "removable"),
        windowsWorktreeOf("docs-site-old-nav", docsSession, "feat/old-nav", "locked"),
        windowsWorktreeOf("docs-site-new-footer", docsSession, "feat/new-footer", "locked", true),
        windowsWorktreeOf("docs-site-hotfix", null, null, "locked"),
        windowsWorktreeOf("docs-site-spike", null, null, "locked", true),
        windowsBranchOf("feat/old-nav"),
      ],
    },
    steps: [...removeDocsSite, (ui) => ui.press(ui.t("branchCleanup.along", { count: 4 })), (ui) => ui.pressEach(ui.t("branchCleanup.details")), (ui) => ui.press(ui.t("dialog.removeProject.alongLockedRemove", { count: 4 }))],
  },
  {
    ...removeProjectTrash,
    id: "dialog-remove-project-trash-stays",
    group: "Projects",
    category: "exceptional",
    title: "Remove project to the Trash, a worktree stays",
    description: "The daemon could not tell whether one worktree is or holds another project's folder, so it is held back and stays. In the Project folder section, under the Trash option, \"What goes with it (2)\" is closed and counts only the worktree and the branch that go; below it, still in the Project folder section, \"What stays\" is open, and its lead says this worktree stays as whether it is or holds another project's folder could not be checked, over its path and branch with no git text. The consequence lines count only the worktree that goes, and the branch.",
    projectRemovalBranches: {
      [tagged[0].id]: {
        items: [
          worktreeItemOf(tagged[0], docsSession, "feat/redesign", "/Users/dev/worktrees/docs-site-redesign"),
          branchItemOf(tagged[0], docsSession, "fix/footer-links"),
          unknownFolderWorktreeOf(tagged[0], docsSession, "feat/mounted-share", "/Users/dev/worktrees/docs-site-mounted-share"),
        ],
        inspection: "inspection-folder-unknown",
      },
    },
    steps: [...removeDocsSite, (ui) => ui.press(ui.t("branchCleanup.stays", { count: 1 }))],
  },
  {
    ...removeProjectTrash,
    id: "dialog-remove-project-trash-stays-only",
    group: "Projects",
    category: "exceptional",
    title: "Remove project to the Trash, only a worktree stays",
    description: "Nothing goes along except the folder: the only item the daemon found is a worktree held back because whether it is or holds another project's folder could not be told. In the Project folder section, under the Trash option, there is no \"What goes with it\" and no consequence line; \"What stays\" alone is open, with its lead over that worktree.",
    projectRemovalBranches: {
      [tagged[0].id]: {
        items: [unknownFolderWorktreeOf(tagged[0], null, null, "/Users/dev/worktrees/docs-site-mounted-share")],
        inspection: "inspection-folder-unknown",
      },
    },
    steps: [...removeDocsSite, (ui) => ui.press(ui.t("branchCleanup.stays", { count: 1 }))],
  },
  {
    ...dialogFixture,
    projectRemovalBranches: {
      [tagged[0].id]: { code: "internal_error", params: { detail: "git could not be run" }, message: "git could not be run" },
    },
    id: "dialog-remove-project-trash-inspection-failed",
    group: "Projects",
    category: "exceptional",
    title: "Remove project to the Trash, what goes along unknown",
    description: "The Trash option in the Project folder section is checked but the daemon could not say what else goes: a warning mark named \"Other worktrees unknown\" sits beside the option's checkbox, after its label and outside it, and its popover, opened here, says that worktrees of the repository outside the project folder may be moved to the Trash with the project and its branches deleted permanently. There is no disclosure, locked-worktree option or loose line, and Confirm stays available.",
    steps: [...removeDocsSite, (ui) => ui.hoverStatusMark(ui.t("dialog.removeProject.alongUnknownMark"))],
  },
  {
    ...dialogFixture,
    projectRemovalBranches: {
      [tagged[0].id]: { code: "binary_not_found", params: { binary: "git" }, message: "git was not found on the login shell's PATH" },
    },
    id: "dialog-remove-project-trash-inspection-no-git",
    group: "Projects",
    category: "exceptional",
    title: "Remove project to the Trash, what goes along unknown, Git missing",
    description: "The warning mark \"Other worktrees unknown\" beside the Trash option's checkbox is hovered, and its popover says what the plain one does (worktrees of the repository outside the project folder may be moved to the Trash with the project and its branches deleted permanently), then that Git is not installed or not on PATH and the remedy to install it where sessions run and try again, with no raw message, and Download Git (external-link icon) then Try again at the trailing edge.",
    steps: [...removeDocsSite, (ui) => ui.hoverStatusMark(ui.t("dialog.removeProject.alongUnknownMark"))],
  },
  {
    ...dialogFixture,
    projectDeleteError: {
      code: "project_directory_shared",
      params: { project: tagged[1].name },
      message: "The folder is shared with another project",
    },
    // The inspection is refused for the same reason, so the dialog lists nothing and shows no warning.
    projectRemovalBranches: {
      [tagged[0].id]: { code: "project_directory_shared", params: { project: tagged[1].name }, message: "The folder is shared with another project" },
    },
    id: "dialog-remove-project-folder-shared",
    group: "Projects",
    category: "exceptional",
    title: "Project folder shared with another project",
    description: "With Trash checked the Project folder section lists nothing and shows no warning about what goes along. The daemon refuses to move the folder to the Trash; the error shows in the dialog and nothing is changed.",
    steps: [...removeDocsSite, (ui) => ui.confirm()],
  },
  {
    ...dialogFixture,
    projectDeleteError: {
      code: "project_directory_protected",
      params: { path: tagged[0].path },
      message: "This folder is too important to move to the Trash from here",
    },
    projectRemovalBranches: {
      [tagged[0].id]: { code: "project_directory_protected", params: { path: tagged[0].path }, message: "This folder is too important to move to the Trash from here" },
    },
    id: "dialog-remove-project-folder-protected",
    group: "Projects",
    category: "exceptional",
    title: "Project folder protected from the Trash",
    description: "With Trash checked the Project folder section lists nothing and shows no warning about what goes along. The daemon refuses to move a protected folder (the home directory, the root of a disk, or one holding Octoboard's data); a separate error alert names why, and the project is kept.",
    steps: [...removeDocsSite, (ui) => ui.confirm()],
  },
  {
    ...dialogFixture,
    projectDeleteError: {
      code: "project_directory_trash_failed",
      params: { path: tagged[0].path, detail: "Operation not permitted (os error 1)" },
      message: "The folder could not be moved to the Trash",
    },
    id: "dialog-remove-project-trash-failed",
    group: "Projects",
    category: "exceptional",
    title: "Project folder could not be moved to the Trash",
    description: "The move to the Trash failed; a separate error alert requires acknowledgement and the project is kept. It says only that the folder could not be moved and what to check; the system's own text (Operation not permitted, os error 1) is in its Error details disclosure, closed here, and in no sentence. A folder that did not answer in time or could not be read puts its own sentence in the same alert.",
    steps: [...removeDocsSite, (ui) => ui.confirm()],
  },
  {
    ...archiveHubSession,
    state: {
      ...dialogState,
      messageQueues: new Map([
        [cascadeHub.id, [
          queuedMessage({ id: "q-screenshot", mode: "manual", segments: [
            { kind: "text", text: "Check the spacing in " },
            { kind: "image", path: "/design/archive.png" },
            { kind: "text", text: " against the mockup." },
          ] }),
          queuedMessage({ id: "q-document", mode: "manual", segments: [
            { kind: "file", path: "/Users/dev/Documents/Octoboard/Design reviews/Session archiving and worktree cleanup interaction guidelines - revised edition.pdf" },
            { kind: "text", text: " Review the rules for queued messages, worktree cleanup and bound sessions, and flag any discrepancies." },
          ] }),
        ]],
        [hubSessions.web.id, [
          queuedMessage({ id: "q-attachments", segments: [
            { kind: "image", path: "/design/expanded.png" },
            { kind: "file", path: "/docs/checklist.md" },
          ] }),
          queuedMessage({ id: "q-long", text: "Before archiving, check every bound session for unsent messages, uncommitted changes and unmerged branches. If the user cancels, preserve the message order and all attachments." }),
          queuedMessage({ id: "q-trailing-image", segments: [
            { kind: "text", text: "Compare the expanded list and its alignment with the checkbox labels in the final mockup " },
            { kind: "image", path: "/design/final.png" },
          ] }),
        ]],
      ]),
    },
  },
  {
    id: "dialog-delete-unused-session-queued",
    group: "Archive view",
    category: "normal",
    title: "Delete an unused session with a queued message",
    description: "Queued messages warns that one message will be discarded without being sent and shows its excerpt as a single bullet. Delete is destructive and there are no cleanup options.",
    state: snapshotState({
      workspaces: [workspace_],
      projects: [web],
      sessions: [unusedSession],
      messageQueues: { [unusedSession.id]: [queuedMessage({ id: "q-draft", mode: "manual", text: "Draft the migration notes." })] },
    }),
    steps: [openUnusedMenu, (ui) => ui.press(ui.t("sidebar.session.delete"))],
  },
  {
    ...archiveHubSession,
    id: "dialog-archive-hub-session-expanded",
    title: "Archive hub session, lists opened",
    description: "Both Details disclosures are open and both options ticked: under the force-remove option, the worktrees with uncommitted changes and with initialized submodules (including one on a detached HEAD) and the unmerged branch, each group under its lead line; under the locked option, the locked worktree with its row ending in a soft warning \"uncommitted changes\" badge. The \"Archived with it (3)\" section keeps the affected sessions, and the consequence lines, one as plain text for each ticked option saying it also permanently deletes them, stand inside the \"Worktrees and branches\" section directly under its options. The confirming button reads \"Archive and delete\" in the danger colour because deletion options are ticked. The opened lists sit under their Details labels, indented to start under the label's text and with no panel behind them, and each worktree has a folder icon before its path and a branch icon on the line below, with both icon and text columns aligned. The initialized-submodule worktree has a long path and branch name: both wrap within the text column, where detached HEAD notes also start.",
    steps: [
      ...archiveHubSession.steps!,
      (ui) => ui.pressEach(ui.t("branchCleanup.details")),
      (ui) => ui.press(ui.t("dialog.sessionBranches.force", { count: 5 })),
      (ui) => ui.press(ui.t("dialog.lockedWorktrees.remove", { count: 1 })),
    ],
  },
  {
    ...archiveHubSession,
    id: "dialog-archive-hub-session-processes",
    title: "Archive hub session, a process kept running beside a branch cleanup",
    description: "Three sections, set apart by hairlines: \"Archived with it (3)\" over the list of sessions; \"Worktrees and branches\" over the two branch options (Details closed) and, directly under them, the line that the ticked option also permanently deletes them; and \"Background processes\", which holds the three processes the hub and the two running sessions under it started. The line \"Selected processes will be stopped. Uncheck any to keep them running.\" leads the two the project sessions started, each a checkbox labelled by its single-line command alone, with overflow fading (hover a cut one for its tooltip); the one whose command the daemon could not read reads \"Unknown command\" instead. Under them, the line \"A hub session's processes are always stopped.\" leads the hub's own, Caddy: no checkbox, a plain row with a danger-coloured PlayOff icon and the command, so there is nothing to uncheck. Each has a closed Details disclosure holding the working directory and facts, not the command again; the interrupted session under the hub started none. The project sessions' options start ticked for stopping, with a danger-coloured PlayOff icon when ticked and a success-green Play icon when unticked; here the cargo watch one is unticked to keep it running, the other stays ticked, and the option to force-remove the worktrees and branches Git keeps is ticked. The consequence lines sit in the section of the options they follow: under the branch options, the branch cleanup's own; under the processes, \"2 processes are stopped.\" (Caddy included) and \"The process you keep stays running.\" The confirming button reads \"Archive and delete\" in the danger colour because a deletion option is ticked.",
    processes: { trees: hubTrees },
    steps: [
      ...archiveHubSession.steps!,
      (ui) => ui.press(ui.t("dialog.sessionBranches.force", { count: 5 })),
      (ui) => ui.press(hubTrees[2].command),
    ],
  },
  {
    ...dialogFixture,
    sessionBranches: "pending",
    id: "dialog-archive-hub-session-inspecting",
    group: "Archive view",
    category: "normal",
    title: "Archive confirmation while the bound branches are inspected",
    description: "Only the message and the \"Archived with it (3)\" section of sessions are shown at once, with no \"Worktrees and branches\" or \"Background processes\" section while the inspection runs, and Confirm is pending and cannot be pressed until the inspection of bound branches and worktrees answers, so nothing is archived before the user has seen what would be left. The same hold applies to every archive, delete and remove-project confirmation.",
    steps: [
      (ui) => ui.press(ui.t("sidebar.session.actions", { title: "Hub 4" })),
      (ui) => ui.press(ui.t("sidebar.session.archive")),
    ],
  },
  {
    id: "dialog-archive-session-background",
    group: "Archive view",
    category: "normal",
    title: "Archive a session running in the background",
    description: "The session is idle, yet archiving it asks first, as it does a working one, and the message explains that its background work stops and how to continue the conversation: The work it is running in the background is stopped. To continue the conversation, restore the session from the archive. The row behind the dialog shows the pinging hollow green ring, listed below the Done Fix the summary layout; that one, with nothing running, has an Archive shortcut that archives at once, and this one has none.",
    state: backgroundArchiveState,
    steps: [
      (ui) => ui.press(ui.t("sidebar.session.actions", { title: watcher.title })),
      (ui) => ui.press(ui.t("sidebar.session.archive")),
    ],
  },
  {
    id: "dialog-archive-session-processes",
    group: "Archive view",
    category: "normal",
    title: "Archive an idle session that left processes running",
    description: "The session is idle with nothing else to ask about, yet archiving it opens this confirmation instead of archiving at once, because of the four processes it started. Under the message, a single \"Background processes\" section, with no divider and no other section, has the line \"Selected processes will be stopped. Uncheck any to keep them running.\" over them, oldest first, as checkboxes, each labelled by its single-line command alone; the checkboxes start ticked for stopping, and here the first, the dev server, is unticked to keep it running while the other two remain ticked. Its long command stays on one line and fades at the end (hover it for a tooltip with the whole command), and each option has a closed Details disclosure under it, which holds no command. Selected stop options carry a danger-coloured PlayOff icon, while the unchecked option kept running carries a success-green Play icon. The fourth, a script running inside one of the agent's running commands, cannot be kept: it is the last row of the checkbox list, a checkbox that stays ticked and is faded, with the same danger-coloured PlayOff icon and its command, and under the command nothing but its own closed Details disclosure: hovering its box (not the command label) opens a tooltip saying why (it runs inside a command the agent is still running, and the agent ends it when it exits, so it cannot be kept), the reason written nowhere else, and pressing it does not untick it (the next scenario shows that tooltip open). Directly under the options in that section, two consequence lines say that \"3 processes will be stopped.\" and that \"The process you keep stays running.\" The confirming button reads \"Archive\" in the normal colour.",
    state: servingState,
    processes: { trees: [...servingTrees, unkeepableTree] },
    steps: [
      (ui) => ui.press(ui.t("sidebar.session.actions", { title: serving.title })),
      (ui) => ui.press(ui.t("sidebar.session.archive")),
      (ui) => ui.press(servingTrees[0].command),
    ],
  },
  {
    id: "dialog-archive-session-processes-unkeepable",
    group: "Archive view",
    category: "exceptional",
    title: "Archive a session whose only process cannot be kept",
    description: "The single \"Background processes\" section has no line inviting to uncheck, as there is nothing to keep: only a ticked, faded checkbox for a script running inside one of the agent's running commands, with its PlayOff icon, its command and a closed Details disclosure, and the mouse rests on its box (not the command label): its tooltip says why it cannot be kept, as it runs inside a command the agent is still running. One consequence line says \"1 process will be stopped.\", with none about a kept process. The confirming button reads \"Archive\".",
    state: servingState,
    processes: { trees: [unkeepableTree] },
    steps: [
      (ui) => ui.press(ui.t("sidebar.session.actions", { title: serving.title })),
      (ui) => ui.press(ui.t("sidebar.session.archive")),
      (ui) => ui.hoverTooltip(unkeepableTree.command, ui.t("daemon.process_in_agent_command_group")),
    ],
  },
  {
    id: "dialog-archive-session-processes-details",
    group: "Archive view",
    category: "normal",
    title: "Archive an idle session, a process's details opened",
    description: "The Background processes options as in the archive that leaves processes running, with the Details disclosure of the first, unticked dev server open (its triangle turned down): under its label, indented and with no panel, the working directory beside a folder icon and the line of facts (memory, the port it listens on, its age and its several processes), without the command repeated; the whole command is only in the tooltip of the checkbox's one-line label, where the line cuts it. The other two options keep Details closed.",
    state: servingState,
    processes: { trees: servingTrees },
    steps: [
      (ui) => ui.press(ui.t("sidebar.session.actions", { title: serving.title })),
      (ui) => ui.press(ui.t("sidebar.session.archive")),
      (ui) => ui.press(servingTrees[0].command),
      (ui) => ui.press(ui.t("processes.details")),
    ],
  },
  {
    id: "dialog-archive-session-switching",
    group: "Archive view",
    category: "normal",
    title: "Archive a session switching its account",
    description: "Release coordinator and its bound session are both mid account switch, as the daemon reports it. The \"Archived with it (1)\" section lists the bound session that goes with the archive, its status glyph the grey spinner of \"Switching account\" in place of its waiting status, the same as in its own row and the hub's row behind the dialog.",
    state: switchingAccount(switchAccountState, ["s-switch-hub", "s-switch-bound"]),
    steps: [
      (ui) => ui.press(ui.t("sidebar.session.actions", { title: "Release coordinator" })),
      (ui) => ui.press(ui.t("sidebar.session.archive")),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-archive-session-failed",
    group: "Archive view",
    category: "exceptional",
    title: "Archive failed after confirmation",
    description: "The danger error alert is titled \"Could not archive the session\" and opens with the sentence \"The app could not read or write its own data.\", then the remedy: free space on the disk holding the application's data folder, then retry; SQLite's text, \"database or disk is full: Error code 13: Insertion failed because database is full\", is only in the Error details disclosure, closed here. After OK, the archive confirmation remains open and usable, with the original sessions intact.",
    sessionArchiveError: { code: "store_write_failed", params: { cause: "disk_full", detail: "database or disk is full: Error code 13: Insertion failed because database is full" }, message: "The app could not read or write its own data: database or disk is full: Error code 13: Insertion failed because database is full" },
    steps: [
      (ui) => ui.press(ui.t("sidebar.session.actions", { title: "Hub 4" })),
      (ui) => ui.press(ui.t("sidebar.session.archive")),
      (ui) => ui.confirm(),
    ],
  },
  {
    id: "dialog-migrate-project-existing-directory",
    group: "Projects",
    category: "normal",
    title: "Relink a project to a matching repository",
    description: "The project was moved outside Octoboard. The new directory has the same repository remote and the confirmation updates the path.",
    state: migrationState,
    detections: {
      [migrationProject.path]: { agent: null, directory_exists: false },
      [existingMigrationDirectory]: { agent: null, directory_exists: true, migration: "matched" },
    },
    steps: [...migrateTaggedProject(existingMigrationDirectory), (ui) => ui.waitForControl(ui.t("dialog.project.relink"))],
  },
  {
    id: "dialog-migrate-project-same-directory",
    group: "Projects",
    category: "normal",
    title: "Use the physical path of the same directory",
    description: "Both paths lead to the same project directory. The confirmation updates the path spelling.",
    state: migrationState,
    detections: { [physicalMigrationDirectory]: { agent: null, directory_exists: true, migration: "same" } },
    steps: [...migrateTaggedProject(physicalMigrationDirectory), (ui) => ui.waitForText(ui.t("dialog.project.sameHint"))],
  },
  {
    id: "dialog-migrate-project-move-directory",
    group: "Projects",
    category: "normal",
    title: "Move a project into a new directory",
    description: "The destination is available and the confirm button moves the project directory. The dialog names the effect on the files before saving.",
    state: migrationState,
    detections: { [newMigrationDirectory]: { agent: null, directory_exists: false, migration: "missing" } },
    steps: [...migrateTaggedProject(newMigrationDirectory), (ui) => ui.waitForControl(ui.t("dialog.project.moveFiles"))],
  },
  {
    id: "dialog-migrate-project-empty-directory",
    group: "Projects",
    category: "normal",
    title: "Move a project into an existing empty directory",
    description: "The selected directory is empty. The move uses this exact path.",
    state: migrationState,
    detections: { [emptyMigrationDirectory]: { agent: null, directory_exists: true, migration: "empty" } },
    steps: [...migrateTaggedProject(emptyMigrationDirectory), (ui) => ui.waitForText(ui.t("dialog.project.emptyHint"))],
  },
  {
    id: "dialog-migrate-project-copy-directory",
    group: "Projects",
    category: "normal",
    title: "Copy a project into a new directory on another volume",
    description: "The dialog describes creating missing directories and copying the files before moving the original directory to the system Trash.",
    state: migrationState,
    detections: { [otherVolumeDirectory]: { agent: null, directory_exists: false, migration: "copy" } },
    steps: [
      ...migrateTaggedProject(otherVolumeDirectory),
      (ui) => ui.waitForText(ui.t("dialog.project.moveHint")),
      (ui) => ui.waitForText(ui.t("dialog.project.copyHint")),
    ],
  },
  {
    id: "dialog-migrate-project-copy-empty-directory",
    group: "Projects",
    category: "normal",
    title: "Copy a project into an existing empty directory on another volume",
    description: "The dialog shows that the copy uses the selected empty directory and sends the original to the system Trash after verification.",
    state: migrationState,
    detections: { [emptyOtherVolumeDirectory]: { agent: null, directory_exists: true, migration: "copy_empty" } },
    steps: [
      ...migrateTaggedProject(emptyOtherVolumeDirectory),
      (ui) => ui.waitForText(ui.t("dialog.project.emptyHint")),
      (ui) => ui.waitForText(ui.t("dialog.project.copyHint")),
    ],
  },
  {
    id: "dialog-migrate-project-running-session",
    group: "Projects",
    category: "exceptional",
    title: "A project with a running session",
    description: "The target is available. The dialog explains why the Move files button is disabled while the project has an active session.",
    state: snapshotState({
      workspaces: [workspace_],
      projects: [migrationProject, tagged[1]],
      sessions: [sessionOf("s-docs-running", workspace_.id, migrationProject.id, "Review the guide", "working")],
    }),
    detections: { [newMigrationDirectory]: { agent: null, directory_exists: false, migration: "missing" } },
    steps: [
      ...migrateTaggedProject(newMigrationDirectory),
      (ui) => ui.waitForText(ui.t("dialog.project.moveHint")),
      (ui) => ui.waitForText(ui.t("daemon.project_has_running_sessions")),
    ],
  },
  {
    id: "dialog-migrate-project-occupied-directory",
    group: "Projects",
    category: "exceptional",
    title: "A destination already associated with a project",
    description: "The selected directory belongs to Billing Service in this workspace. The dialog prevents the migration.",
    state: migrationState,
    steps: [...migrateTaggedProject(tagged[1].path), (ui) => ui.waitForText(ui.t("dialog.project.occupiedHint"))],
  },
  {
    id: "dialog-migrate-project-unknown-directory",
    group: "Projects",
    category: "exceptional",
    title: "A destination with unverified contents",
    description: "The directory contains files and could not be verified. Updating the path requires explicit confirmation.",
    state: migrationState,
    detections: { [unknownMigrationDirectory]: { agent: null, directory_exists: true, migration: "unknown" } },
    steps: [...migrateTaggedProject(unknownMigrationDirectory), (ui) => ui.waitForText(ui.t("dialog.project.unknownHint"))],
  },
  {
    ...dialogFixture,
    id: "dialog-edit-project-long-description",
    group: "Projects",
    category: "normal",
    title: "Project fields approaching their character limits",
    description: "Name shows 90 / 100 and Description 1800 / 2000. The long description keeps its three-row height and scrolls inside, with its note, counter and Tags still below it. A description of two lines sits in the same field.",
    state: textProjectState(nearLimitProject),
    steps: editTextProject(nearLimitProject),
  },
  {
    ...dialogFixture,
    id: "dialog-edit-project-legacy-text",
    group: "Projects",
    category: "normal",
    title: "Existing project fields beyond the character limits",
    description: "Both counters exceed their limits, but unchanged stored text has no validation error. Other project settings remain editable without shortening the original name or description.",
    state: textProjectState(legacyProject),
    steps: editTextProject(legacyProject),
  },
  {
    ...dialogFixture,
    id: "dialog-edit-project-text-too-long",
    group: "Projects",
    category: "exceptional",
    title: "Project name and description beyond their limits",
    description: "After Save, both fields show their own length errors and counters together. The full input remains editable.",
    state: textProjectState(nearLimitProject),
    steps: [
      ...editTextProject(nearLimitProject),
      (ui) => ui.focus(ui.t("common.name")),
      (ui) => ui.type(`${nearLimitProject.name} extended name`),
      (ui) => ui.focus(ui.t("dialog.project.description")),
      (ui) => ui.type(legacyProject.description!),
      (ui) => ui.confirm(),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-rename-project",
    group: "Projects",
    category: "normal",
    title: "Rename an existing project",
    description: "The required Name starts with the current project name. Clearing it reveals the prompt to name the project.",
    steps: [
      (ui) => projectActions(ui, tagged[0].name),
      (ui) => ui.press(ui.t("sidebar.project.rename")),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-rename-project-text-too-long",
    group: "Projects",
    category: "exceptional",
    title: "Rename project beyond the name limit",
    description: "The compact rename dialog shows the name error and character counter after Save, keeping the complete name editable.",
    steps: [
      (ui) => projectActions(ui, tagged[0].name),
      (ui) => ui.press(ui.t("sidebar.project.rename")),
      (ui) => ui.focus(ui.t("common.name")),
      (ui) => ui.type(legacyProject.name),
      (ui) => ui.confirm(),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-edit-project-tag-suggestions",
    group: "Projects",
    category: "normal",
    title: "Project tag suggestions",
    description: "Short and long tags share the field with the input. The short tag fits its content until hover or keyboard focus makes room for its remove button; unused project tags appear below. Pick a suggestion or type a new tag and press Enter, then remove a chip to see the chips fade and slide between wrapped lines.",
    steps: [
      ...editTaggedProject,
      (ui) => ui.press(ui.t("dialog.project.tagsSuggestions")),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-edit-project-launch-settings",
    group: "Projects",
    category: "normal",
    title: "Stored project account and launch settings",
    description: "Long selected account and retained model labels fade at the field edge and scroll on hover; the retained model, which the agent no longer lists, keeps a grey Not in the list badge after its name that stays clear of the fade. Advanced shows the Claude Code tab above Model and Reasoning effort, with Codex compatibility, Claude Code's one compatibility switch, below them following the workspace. Open either picker to inspect the matching option labels.",
    steps: [
      (ui) => projectActions(ui, configured.name),
      (ui) => ui.press(ui.t("sidebar.project.edit")),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
    ],
  },
  {
    ...dialogFixture,
    state: gitWorkflowState,
    id: "dialog-edit-project-git-workflow",
    group: "Projects",
    category: "normal",
    title: "Project git workflow, some its own",
    description: "Below the agent tabs in Advanced, Git workflow holds a picker for each setting in the order Where sessions develop, Squash commits before delivery, Rebase before delivery, Delivery, Revert gate (last). Squash commits before delivery reads Off, Delivery reads Merge locally and Revert gate reads Off, the project's own values with no badge; Where sessions develop and Rebase before delivery read Same as global setting, followed by a grey badge with the global value (On a branch of its own and Off). The window is tall enough for the whole dialog, which scrolls in a shorter one.",
    height: 1200,
    steps: [
      (ui) => projectActions(ui, gitWorkflowProject.name),
      (ui) => ui.press(ui.t("sidebar.project.edit")),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
    ],
  },
  {
    ...dialogFixture,
    state: inPlaceState,
    id: "dialog-edit-project-git-workflow-in-place",
    group: "Projects",
    category: "normal",
    title: "Project git workflow, developing on the current branch for the project",
    description: "In the Git workflow group below the agent tabs, Where sessions develop reads On the current branch, the project's own value, while the global value is In a worktree of its own. Squash commits before delivery, Rebase before delivery and Delivery are not shown, though the project's own values for them are kept and come back with another choice; Revert gate is still shown, reading Same as global setting with its grey badge. The window is tall enough for the whole dialog, which scrolls in a shorter one.",
    height: 1200,
    steps: [
      (ui) => projectActions(ui, inPlaceProject.name),
      (ui) => ui.press(ui.t("sidebar.project.edit")),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
    ],
  },
  {
    ...dialogFixture,
    state: compatibilityState,
    id: "dialog-edit-project-launch-compatibility",
    group: "Projects",
    category: "normal",
    title: "Project launch settings with compatibility switches, one its own",
    description: "Grok Build is the default agent, so Advanced opens on the Grok Build tab with Model and Reasoning effort followed by one picker for each of the agent's two compatibility switches, Claude compatibility and Codex compatibility, each headed by its name and a \"?\" tip. Claude compatibility reads Same as workspace followed by a grey badge with the workspace's value, On; Codex compatibility reads Off, the project's own value, with no badge. The window is tall enough for the whole dialog, which scrolls in a shorter one.",
    height: 1100,
    steps: [
      (ui) => projectActions(ui, compatibilityProject.name),
      (ui) => ui.press(ui.t("sidebar.project.edit")),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-edit-project-models-unavailable",
    group: "Projects",
    category: "exceptional",
    title: "Edit a project whose agent cannot list its models",
    description: "In Advanced, on the selected agent tab, the project's Model picker offers the stored model alone, which stays readable and is clipped at the field edge, and a warning mark named \"Could not load the models\" stands right after the \"Model\" label, with nothing drawn inside the field, so the clear button is uncovered; the stored model carries no Not in the list badge, since with no list nothing is known of whether it is listed. The effort picker below is unchanged. The popover is in the next scenario.",
    agentModels: CLAUDE_NOT_FOUND,
    steps: [
      (ui) => projectActions(ui, configured.name),
      (ui) => ui.press(ui.t("sidebar.project.edit")),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-edit-project-models-unavailable-details",
    group: "Projects",
    category: "exceptional",
    title: "Why a project's model list could not be loaded, in the mark's popover",
    description: "The mark after the Model label is pressed, so its popover is open with focus inside it. It reads that the agent was not found, with claude as inline code, then the remedy to check it is installed and on the shell's PATH. This failure has no raw diagnostic and no Try again: the dialog goes on without the list.",
    agentModels: CLAUDE_NOT_FOUND,
    steps: [
      (ui) => projectActions(ui, configured.name),
      (ui) => ui.press(ui.t("sidebar.project.edit")),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
      (ui) => ui.touchPressStatusMark(ui.t("dialog.agentSettings.modelsFailedMark")),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-edit-project-model-choices",
    group: "Projects",
    category: "normal",
    title: "Project model choices with a retained model",
    description: "The open Model list names Fable, Opus, Sonnet and Haiku, best first, each with its version on a smaller line under the name and no Best available option, then ends with the model the project still stores but the agent no longer lists, selected, with a grey Not in the list badge after its name in the option as well as in the field. The Reasoning effort list keeps its stored value the same way.",
    steps: [
      (ui) => projectActions(ui, configured.name),
      (ui) => ui.press(ui.t("sidebar.project.edit")),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
      // The picker is named by the model it holds, followed by the badge.
      (ui) => ui.press(describing("the Model picker holding the retired model", (name) => name.startsWith(RETIRED_MODEL))),
    ],
  },
  {
    ...dialogFixture,
    state: plainState,
    agentModels: { claude: { models: SAMPLE_CLAUDE_MODELS_PRO } },
    id: "dialog-edit-project-model-choices-unavailable",
    group: "Projects",
    category: "normal",
    title: "Project model choices on an account without the best models",
    description: "For an account that cannot use Fable and Opus, the open Model list still names all four with their versions, but Fable and Opus carry a grey Unavailable badge after the name, while Sonnet and Haiku carry none; the options stay selectable.",
    steps: [
      (ui) => projectActions(ui, plainProject.name),
      (ui) => ui.press(ui.t("sidebar.project.edit")),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
      // The unset picker is named by its placeholder and the badge after it, which names the model it resolves to.
      (ui) => ui.press(describing("the unset Model picker", (name) => name.startsWith(ui.t("dialog.agentSettings.sameAsWorkspace")) && name.includes("Sonnet"))),
    ],
  },
  {
    ...dialogFixture,
    state: plainState,
    id: "dialog-edit-project-launch-settings-unset",
    group: "Projects",
    category: "normal",
    title: "Project launch settings with nothing set anywhere",
    description: "Advanced is open on the default agent tab of a project whose workspace sets no model either. The Model field reads Same as workspace followed by a grey badge naming Fable 5.1, the model a session launches with when nothing names one.",
    steps: [
      (ui) => projectActions(ui, plainProject.name),
      (ui) => ui.press(ui.t("sidebar.project.edit")),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
    ],
  },
  {
    ...dialogFixture,
    state: inheritingState,
    id: "dialog-edit-project-inherited-launch-settings",
    group: "Projects",
    category: "normal",
    title: "Project settings that follow the workspace throughout",
    description: "Default agent and its account, side by side, both read Same as workspace with a grey badge after it naming what it stands for (Claude Code; the workspace's long account name). The field is too narrow for either whole: the badge fades out with the label at the clipped edge rather than standing apart. Advanced does the same on its Claude Code tab: Model and Reasoning effort read Same as workspace followed by a grey badge holding the workspace's long retained value, mixing scripts and keeping its own reading order.",
    steps: [
      (ui) => projectActions(ui, inheriting.name),
      (ui) => ui.press(ui.t("sidebar.project.edit")),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-edit-project-account-choices",
    state: { ...dialogState, settings: { ...dialogState.settings!, account_order: { claude: ["a-personal", "a-work", null] } } },
    group: "Projects",
    category: "normal",
    title: "Project account choices",
    description: "Same as workspace stays first, followed by Personal, Work and Default in the saved account order. The first option's grey badge names the workspace's account and is too long for the list: it fades out with the label at the clipped edge. Hover a clipped account option to reveal its text as a marquee.",
    steps: [
      (ui) => projectActions(ui, onDefault.name),
      (ui) => ui.press(ui.t("sidebar.project.edit")),
      (ui) => ui.press(ui.t("dialog.agentSettings.account", { agent: "Claude Code" })),
    ],
  },
  {
    ...dialogFixture,
    state: {
      ...dialogState,
      settings: {
        ...dialogState.settings!,
        accounts: dialogState.settings!.accounts.map((account) => (account.id === "a-work" ? { ...account, disabled: true } : account)),
      },
    },
    id: "dialog-edit-project-account-choices-disabled",
    group: "Projects",
    category: "normal",
    title: "Project account choices with an account turned off",
    description: "Configured Site's project settings hold Work, which is turned off. The open Claude Code account picker lists Same as workspace, Default, Work and Personal; Work, the account the project holds, stays listed and selected with the short reason \"Disabled\" under its name, since a project keeps its account as a lasting preference and only opening a session on a disabled account is refused.",
    steps: [
      (ui) => projectActions(ui, configured.name),
      (ui) => ui.press(ui.t("sidebar.project.edit")),
      (ui) => ui.press(ui.t("dialog.agentSettings.account", { agent: "Claude Code" })),
    ],
  },
  {
    ...dialogFixture,
    state: {
      ...snapshotState({
        workspaces: [{ ...workspace_, project_session_agent: "codex" as const }],
        projects: [web, api],
        sessions,
        settings: accountsState.settings,
      }),
      agentAvailability: detected(["grok"]),
    },
    id: "dialog-add-project-inherit-project-agent",
    group: "Projects",
    category: "normal",
    title: "Add project in a workspace with its own project session agent",
    description: "Same as workspace carries a grey Codex badge, the workspace's project session agent rather than its Claude Code hub sessions, beside a faded Codex icon. Grok Build, missing, is not offered.",
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.addProject")),
      (ui) => ui.press(ui.t("dialog.project.defaultAgent")),
    ],
  },
  {
    ...dialogFixture,
    state: (() => {
      const base = withAddedAgents(dialogState, ["codex", "claude"]);
      return { ...base, projects: new Map([...base.projects, [removedAgentProject.id, removedAgentProject]]) };
    })(),
    id: "dialog-edit-project-agent-not-added",
    group: "Projects",
    category: "normal",
    title: "Project default agent with only some agents added",
    description: "The open Default agent list offers Codex then Claude Code, the order the agents were added in, after Same as workspace and Detect from files. The project still names Grok Build, which is not added, so it stays selected at the foot, with a grey Not added badge after its name in the option as well as in the field, and unselectable.",
    steps: [
      (ui) => projectActions(ui, removedAgentProject.name),
      (ui) => ui.press(ui.t("sidebar.project.edit")),
      (ui) => ui.press(ui.t("dialog.project.defaultAgent")),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-directory-picker",
    group: "Projects",
    category: "normal",
    title: "Directory picker",
    description: "Each row shows the directory's name with its full path beneath in small muted text, the home directory written as ~, and a repository ends in a neutral \"git\" badge. On the long row the name fades and runs as a marquee on hover, and the path is cut from its start so the directory's own name at its end stays visible, with the folder icon level with the name. Browse pressed with a relative path typed opens the same listing.",
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.addProject")),
      (ui) => ui.press(ui.t("common.browse")),
    ],
  },
  {
    ...dialogFixture,
    directories: { "/Users/dev": DIRECTORY_UNREADABLE("/Users/dev") },
    id: "dialog-directory-picker-failed",
    group: "Projects",
    category: "exceptional",
    title: "Directory picker, the first listing could not be read",
    description: "The picker opens with no listing to show, so the failure is its own state: one danger Alert under the path field says Could not list this directory, then that the path could not be read and the remedy of granting the application access to the volume, a Details button holding the macOS explanation and then the system's reason, and Try again inside it.",
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.addProject")),
      (ui) => ui.press(ui.t("common.browse")),
    ],
  },
  {
    ...dialogFixture,
    directories: { "/Users/dev": DIRECTORY_UNREADABLE("/Users/dev") },
    id: "dialog-directory-picker-retry-failed",
    group: "Projects",
    category: "exceptional",
    title: "Directory picker, Try again failed before any listing",
    description: "The first listing could not be read and Try again, pressed here, failed again. Pressing it is the user's own action, so its failure is an error alert dialog over the picker, with the path that could not be read, the macOS remedy and OK as its only button; the first-listing Alert with its Try again stays in the picker behind it.",
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.addProject")),
      (ui) => ui.press(ui.t("common.browse")),
      (ui) => ui.press(ui.t("error.tryAgain")),
    ],
  },
  {
    ...dialogFixture,
    directories: { ...dialogFixture.directories, "/Users/dev/Documents": DIRECTORY_UNREADABLE("/Users/dev/Documents") },
    id: "dialog-directory-picker-navigation-failed",
    group: "Projects",
    category: "exceptional",
    title: "Directory picker, a directory entered later could not be read",
    description: "Documents was entered from the home listing and refused. The failure is an error alert dialog over the picker, with the path that could not be read, the macOS remedy and OK as its only button; no Alert stands in the picker. The home listing and its path stay as they were behind the alert.",
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.addProject")),
      (ui) => ui.press(ui.t("common.browse")),
      (ui) => ui.press("Documents"),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-directory-picker-outside-home",
    group: "Projects",
    category: "normal",
    title: "Directory picker outside the home directory",
    description: "A listing that does not sit under the home directory: each row's path is written in full, with no ~, and carries no tooltip.",
    directories: { ...dialogFixture.directories, "/srv/projects": OUTSIDE_HOME_LISTING },
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.addProject")),
      (ui) => ui.focus(ui.t("dialog.project.directory")),
      (ui) => ui.type("/srv/projects"),
      (ui) => ui.press(ui.t("common.browse")),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-directory-picker-scrolled",
    group: "Projects",
    category: "normal",
    title: "Directory picker scrolled",
    description: "The list is scrolled partway: the Parent directory row stays pinned at the top of the list, fully opaque and not faded, while the rows pass under it and the list's top fade starts just below it.",
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.addProject")),
      (ui) => ui.press(ui.t("common.browse")),
      (ui) => ui.scrollCollection(ui.t("directoryPicker.subdirectories"), 126),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-directory-picker-root-scrolled",
    group: "Projects",
    category: "normal",
    title: "Directory picker at the root directory, scrolled",
    description: "The root has no parent, so the list has no Parent directory row and reserves nothing at its top: scrolled partway, rows run up to the list's edge under the top fade.",
    directories: { ...dialogFixture.directories, "/": ROOT_LISTING },
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.addProject")),
      (ui) => ui.focus(ui.t("dialog.project.directory")),
      (ui) => ui.type("/"),
      (ui) => ui.press(ui.t("common.browse")),
      (ui) => ui.scrollCollection(ui.t("directoryPicker.subdirectories"), 126),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-directory-picker-empty",
    group: "Projects",
    category: "normal",
    title: "Directory picker, a directory with no subdirectories",
    description: "The pinned Parent directory row is followed by one muted compact row, a crossed-out folder glyph beside \"No subdirectories\": no git badge, no path line, no button, and it does not highlight on hover or take the keyboard's focus.",
    directories: { ...dialogFixture.directories, "/home/me": [] },
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.addProject")),
      (ui) => ui.focus(ui.t("dialog.project.directory")),
      (ui) => ui.type("/home/me"),
      (ui) => ui.press(ui.t("common.browse")),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-directory-picker-root-empty",
    group: "Projects",
    category: "normal",
    title: "Directory picker at the root directory, no subdirectories",
    description: "The root has no Parent directory row, so the compact \"No subdirectories\" row is the list's only option, with the crossed-out folder glyph and no git badge or path line, inside the list's frame; the dialog around it is as with any listing.",
    directories: { ...dialogFixture.directories, "/": [] },
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.addProject")),
      (ui) => ui.focus(ui.t("dialog.project.directory")),
      (ui) => ui.type("/"),
      (ui) => ui.press(ui.t("common.browse")),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-add-project-checking",
    group: "Projects",
    category: "normal",
    title: "Directory detection pending",
    description: "While the directory is checked, Name and Description are disabled along with the fields below them.",
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.addProject")),
      (ui) => ui.focus(ui.t("dialog.project.directory")),
      (ui) => ui.type("~/code/slow"),
      (ui) => ui.wait(700),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-add-project-detected",
    group: "Projects",
    category: "normal",
    title: "Detected project agent",
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.addProject")),
      (ui) => ui.focus(ui.t("dialog.project.directory")),
      (ui) => ui.type("~/code/site"),
      (ui) => ui.wait(700),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-add-project-path-refused",
    group: "Projects",
    category: "exceptional",
    title: "Project path refused",
    description: "The Directory field itself is marked invalid, its label and border in the danger colour, and its own error under it says the path is not a directory, with the file path as code in it; no Alert stands under the field, since the lookup found the path wrong rather than failing to run.",
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.addProject")),
      (ui) => ui.focus(ui.t("dialog.project.directory")),
      (ui) => ui.type("~/code/README.md"),
      (ui) => ui.wait(700),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-add-project-parent",
    group: "Projects",
    category: "normal",
    title: "Parent directory source",
    description: "Default agent is a single field with a \"?\" at the end of its label and the visible line that an agent chosen here applies to every repository; the way Detect from files decides is in the tip. There are no Name and Description fields: both apply to a single project only. Advanced is open with no frame or tab row, since Detect from files offers no model or effort and the Git workflow is all it holds: five pickers in the order Where sessions develop, Squash commits before delivery, Rebase before delivery, Delivery and Revert gate, all reading Same as global setting with a grey badge showing the global value, and the note on how the items follow the global setting. The Git workflow heading appears above the pickers.",
    height: 1000,
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.addProject")),
      (ui) => ui.press((name) => name.includes(ui.t("dialog.project.source.local"))),
      (ui) => ui.press((name) => name.includes(ui.t("dialog.project.source.parent"))),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-add-project-parent-detect-help",
    group: "Projects",
    category: "normal",
    title: "Parent directory source, Detect help popover open",
    description: "The \"?\" at the end of Default agent has been touched with a finger, so its popover stays open: Detect from files is a chip within the sentence, and the six agent file and folder names (CLAUDE.md, .claude, .codex, AGENTS.md, .agents, .grok; none repeated) are set as code in chips, joined as a list; the sentence ends with what is inherited from the workspace.",
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.addProject")),
      (ui) => ui.press((name) => name.includes(ui.t("dialog.project.source.local"))),
      (ui) => ui.press((name) => name.includes(ui.t("dialog.project.source.parent"))),
      (ui) => ui.touchPress(ui.t("dialog.project.agentDetectHelp")),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-add-project-parent-account",
    group: "Projects",
    category: "normal",
    title: "Parent directory with a chosen agent and account",
    description: "The line that an agent chosen here applies to every repository remains below the joined agent and account fields when Detect from files is replaced by a chosen agent, with the \"?\" still at the end of the label.",
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.addProject")),
      (ui) => ui.press((name) => name.includes(ui.t("dialog.project.source.local"))),
      (ui) => ui.press((name) => name.includes(ui.t("dialog.project.source.parent"))),
      (ui) => ui.press(ui.t("dialog.project.defaultAgent")),
      (ui) => ui.press("Claude Code"),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-add-project-git",
    group: "Projects",
    category: "normal",
    title: "Git repository with a derived project name",
    description: "The source selector reads Git repository, with Git capitalized as elsewhere in the window. The repository URL is populated and Clone into retains the configured directory. Name stays empty, showing the actual repository-derived default; clearing the URL exposes its required example.",
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.addProject")),
      (ui) => ui.press((name) => name.includes(ui.t("dialog.project.source.local"))),
      (ui) => ui.press((name) => name.includes(ui.t("dialog.project.source.git"))),
      (ui) => ui.focus(ui.t("dialog.project.repositoryUrl")),
      (ui) => ui.type("https://example.com/team/release-workspace.git"),
      (ui) => ui.wait(1100),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-add-project-git-unreachable",
    group: "Projects",
    category: "exceptional",
    title: "Unreadable Git source",
    description: "The probe of the repository failed: a danger Alert directly under the Repository URL, titled \"Could not check the location\", says it could not be read, with Git's diagnostic behind its Details button, then a Try again button at its trailing edge, and the fields below stay locked.",
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.addProject")),
      (ui) => ui.press((name) => name.includes(ui.t("dialog.project.source.local"))),
      (ui) => ui.press((name) => name.includes(ui.t("dialog.project.source.git"))),
      (ui) => ui.focus(ui.t("dialog.project.repositoryUrl")),
      (ui) => ui.type("git@example.com:o/private.git"),
      (ui) => ui.wait(1100),
    ],
  },
  {
    ...dialogFixture,
    id: "dialog-add-project-git-no-git",
    group: "Projects",
    category: "exceptional",
    title: "Git source checked on a machine without Git",
    description: "The probe of the repository could not run because the machine has no Git: the danger Alert directly under the Repository URL, titled \"Could not check the location\", says Git is not installed or not on PATH, then the remedy to install it where sessions run, put it on PATH and try again, with no Details button, and two buttons at its trailing edge: Download Git (external-link icon), then Try again. The fields below stay locked.",
    detections: { ...dialogFixture.detections, "https://example.com/team/release-workspace.git": {
      code: "binary_not_found",
      params: { binary: "git" },
      message: "git was not found on the login shell's PATH",
    } },
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.addProject")),
      (ui) => ui.press((name) => name.includes(ui.t("dialog.project.source.local"))),
      (ui) => ui.press((name) => name.includes(ui.t("dialog.project.source.git"))),
      (ui) => ui.focus(ui.t("dialog.project.repositoryUrl")),
      (ui) => ui.type("https://example.com/team/release-workspace.git"),
      (ui) => ui.wait(1100),
    ],
  },
  {
    id: "dialog-new-workspace-models-loading",
    group: "Workspaces",
    category: "normal",
    title: "New workspace while the model list is out",
    description: "All four Model and Reasoning effort pickers are locked. Each empty picker says Loading… inside its trigger, with a spinner in place of its trailing chevron and no loading note underneath.",
    state: dialogState,
    agentModels: { claude: "pending" },
    steps: [
      (ui) => ui.press(ui.t("rail.newWorkspace")),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
    ],
  },
  {
    id: "dialog-edit-workspace-models-unavailable",
    group: "Workspaces",
    category: "exceptional",
    title: "Edit a workspace whose agent cannot list its models",
    description: "The daemon found no binary for the agent, so each Model picker in the launch settings table (Hub sessions and Project sessions) offers its stored model alone, and one warning mark named \"Could not load the models\" stands beside the Model row's name, outside both fields; the long stored workspace model stays readable at the field edge with its clear button uncovered and no Not in the list badge, since with no list nothing is known of whether it is listed. The effort pickers still work over what is stored, likewise without the badge.",
    state: dialogState,
    agentModels: CLAUDE_NOT_FOUND,
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.edit")),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
    ],
  },
  {
    id: "dialog-edit-workspace-models-command-failed",
    group: "Workspaces",
    category: "exceptional",
    title: "Model command failed, raw diagnostics in the mark's popover",
    description: "The warning mark beside the Model row's name is pressed, so its popover is open with focus inside it: the sentence that Claude Code could not list its models, then the command's multiline diagnostics as a raw block that preserves line breaks and indentation without automatic wrapping, with horizontal scrolling for long lines and the right-to-left path kept legible. The height is capped at 40vh, and the floating Copy button copies the complete original text. There is no Try again, and the one mark serves both the Hub sessions and the Project sessions field.",
    state: dialogState,
    agentModels: { claude: { models: [], unavailable: {
      code: "models_command_failed",
      params: { agent: "Claude Code", detail: "Error: failed to load models\n    /Users/dev/.claude/مرحبا/settings.json: permission denied" },
      message: "Claude Code could not list its models",
    } } },
    steps: [
      workspaceActions,
      (ui) => ui.press(ui.t("sidebar.workspace.edit")),
      (ui) => ui.press(ui.t("dialog.agentSettings.advanced")),
      (ui) => ui.touchPressStatusMark(ui.t("dialog.agentSettings.modelsFailedMark")),
    ],
  },

];
