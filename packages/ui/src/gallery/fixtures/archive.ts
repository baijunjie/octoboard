import { DEFAULT_SETTINGS } from "../../store/defaultSettings";
import { FIXTURE_AGENTS } from "../../fixtures/fixtureProviders";
import type { Ui } from "../../fixtures/interact";
import type { Session } from "../../protocol";
import type { Scenario } from "../scenario";
import { archiveProject as project, archivedCoordinator, boundArchived, boundConsoleSession, console_, otherConsoleSession, otherOwnerArchived, unboundArchived, underArchivedCoordinator } from "../../fixtures/archiveSessions";
import { accountOf, branchItemOf, contextOf, minutesAgo, projectOf, sessionOf, snapshotState, worktreeItemOf } from "../../fixtures/builders";

const GROUP = "Archive view";


/** The model each archived session last ran, as its records named it: Claude Code's by the id (a version and a dated one)
 * or the alias it was chosen by, Codex's and Grok Build's as they are. Other rows have no recorded model. */
const OBSERVED_MODELS: Partial<Record<string, string[]>> = {
  claude: ["claude-opus-5-5", "claude-haiku-4-5-20251001", "sonnet"],
  codex: ["gpt-6.1-sol"],
  grok: ["grok-4.7"],
};

/** The model of the `i`th archived session, the models of its agent in turn. */
const observedModel = (i: number) => {
  const models = OBSERVED_MODELS[FIXTURE_AGENTS[i % FIXTURE_AGENTS.length]];
  return models ? models[Math.floor(i / FIXTURE_AGENTS.length) % models.length] : undefined;
};

const archived = Array.from({ length: 70 }, (_, i) =>
  sessionOf(`s-a${i}`, console_.id, project.id, i % 7 === 3 ? `Audit the retry path ${i}` : i % 11 === 5 ? `A very long archived session title that does not fit one row ${i}` : `Archived session ${i}`, "archived", {
    agent: FIXTURE_AGENTS[i % FIXTURE_AGENTS.length],
    observed_model: observedModel(i),
    ...(i === 0 ? { terminal_title: "Explain the differences between the three galleries" } : i === 1 ? { terminal_title: "Review a very long archived agent task title and preserve its original session name" } : {}),
    started_at: minutesAgo(120 + i * 400),
    ended_at: minutesAgo(20 + i * 400),
    ...(i === 0 ? { context: contextOf(43, 1_000_000) } : i === 1 ? { context: { tokens: 0 } } : {}),
  }),
);
const consoleSessions = Array.from({ length: 8 }, (_, i) =>
  sessionOf(`s-c${i}`, console_.id, undefined, i === 0 ? "Hub" : `Hub ${i + 1}`, "archived", {
    ...(i === 0 ? { terminal_title: "Coordinate the search service release" } : i === 1 ? { terminal_title: "Review release readiness across projects" } : {}),
    started_at: minutesAgo(60 * (i + 2)),
    ended_at: minutesAgo(60 * (i + 1)),
    ...(i === 0 ? { context: { tokens: 192_345 } } : {}),
  }),
);

const state = snapshotState({
  consoles: [console_],
  projects: [project],
  sessions: [sessionOf("s-live", console_.id, project.id, "Live session", "idle"), ...archived, ...consoleSessions],
});

// Archived sessions of the three agents in a project, for the row's Open in the agent's app button: Codex's and Claude
// Code's conversations are on record, Grok Build has no desktop application, and Claude Code's second has no
// conversation yet.
const appLive = sessionOf("s-app-live", console_.id, project.id, "Live session", "idle");
const appCodex = sessionOf("s-app-codex", console_.id, project.id, "Tune the ranking weights", "archived", { agent: "codex", agent_session_id: "019a2c5e-7b43-7d10-9c1e-4f6a8d2b0e31", started_at: minutesAgo(180), ended_at: minutesAgo(20) });
const appClaude = sessionOf("s-app-claude", console_.id, project.id, "Review the release checklist", "archived", { agent_session_id: "0b1f6c7e-5d1a-4c52-9a77-3f0d2f9a1c10", started_at: minutesAgo(240), ended_at: minutesAgo(60) });
const appGrok = sessionOf("s-app-grok", console_.id, project.id, "Probe the cache layer", "archived", { agent: "grok", agent_session_id: "grok-session-17", started_at: minutesAgo(300), ended_at: minutesAgo(100) });
const appEmpty = sessionOf("s-app-empty", console_.id, project.id, "Plan the search rollout", "archived", { has_conversation: false, started_at: minutesAgo(30), ended_at: minutesAgo(10) });
const appState = snapshotState({ consoles: [console_], projects: [project], sessions: [appLive, appCodex, appClaude, appGrok] });
const appEmptyState = snapshotState({ consoles: [console_], projects: [project], sessions: [appLive, appEmpty, appGrok] });
/** The names of an archived row's icon buttons, which carry the session's title. */
const deleteButton = (ui: Ui, session: { title: string }) => ui.t("sidebar.session.deleteItem", { title: session.title });
const openInAppButton = (ui: Ui, agent: "claude" | "codex", session: { title: string }) => ui.t("sidebar.session.openInAppItem", { label: ui.t(`provider.${agent}.openInApp`), title: session.title });

const openProjectArchive = (name: string) => [
  (ui: Ui) => ui.press(ui.t("sidebar.project.actions", { name })),
  (ui: Ui) => ui.press(ui.t("sidebar.project.archive")),
  (ui: Ui) => ui.press(ui.t("sidebar.archive.viewAll")),
];

const liveCoordinator = sessionOf("s-live-coordinator", console_.id, project.id, "Active bound coordinator", "idle", { bound_to: boundConsoleSession.id });
const underLiveCoordinator = sessionOf("s-under-live-coordinator", console_.id, project.id, "Archived child of active coordinator", "archived", { bound_to: liveCoordinator.id, ended_at: minutesAgo(1) });

const boundSessions = [
  liveCoordinator,
  underLiveCoordinator,
  boundConsoleSession,
  otherConsoleSession,
  otherOwnerArchived,
  unboundArchived,
  ...boundArchived,
  archivedCoordinator,
  ...underArchivedCoordinator,
];

// The same sessions, the second of those under the archived bound coordinator now a Codex session on an
// account that has since been removed and recorded no directory: its agent icon falls back to the
// agent's own name.
const deleteState = snapshotState({
  consoles: [console_],
  projects: [project],
  sessions: boundSessions.map((session) =>
    session.id === underArchivedCoordinator[1].id ? { ...session, agent: "codex" as const, account_id: "a-removed" } : session,
  ),
});

// A second project keeps the bound archive separate from the seventy-entry project archive.
const boundProject = projectOf("p-bound", console_.id, "Bound archive for release coordination across all production services");
const preservedTaskTitles: Record<string, string> = {
  [otherOwnerArchived.id]: "Review deployment retry handling across production environments and regional release pipelines before the next search service rollout",
  [unboundArchived.id]: "Review regional search releases and retry policies, and verify archived task titles remain readable after account migration",
  [boundArchived[0].id]: "Fix search result pagination",
  [boundArchived[1].id]: "Audit retry handling",
  [boundArchived[2].id]: "Verify search index migration",
};
const archiveState = {
  ...state,
  settings: {
    ...DEFAULT_SETTINGS,
    added_agents: ["claude" as const, "codex" as const],
    default_clone_dir: "/Users/dev/Projects",
    accounts: [
      accountOf("a-long", "claude", "Release coordination across every production environment, regional deployment pipeline and supported customer account for the next scheduled release", "/Users/dev/.claude-release"),
      accountOf("a-release", "claude", "Production release coordination and regression review account for regional deployment pipelines and customer support, for the next scheduled regional release", "/Users/dev/.claude-regression"),
    ],
  },
  projects: new Map([...state.projects!, [boundProject.id, boundProject]]),
  sessions: new Map<string, Session>([
    ...state.sessions!,
    ...Array.from(deleteState.sessions!, ([id, session]) => [id, { ...session, terminal_title: preservedTaskTitles[session.id] ?? session.terminal_title, project_id: session.project_id === null ? null : boundProject.id, account_id: session.id === otherOwnerArchived.id ? "a-long" : session.id === unboundArchived.id ? "a-release" : session.account_id, title: session.id === otherOwnerArchived.id ? "Archived session bound elsewhere with a long title for the archive menu, covering release coordination across all production environments and regional deployment pipelines" : session.id === unboundArchived.id ? "Coordinate the next regional deployment across all production pipelines and review customer support migration records before the scheduled release" : session.title }] as const),
  ]),
};

// The project menu's "View archive" submenu shows ten at most: older archived sessions, a few
// with a recorded context size, join the project so its preview has more rows than fit.
const longArchiveState = {
  ...archiveState,
  sessions: new Map([
    ...archiveState.sessions,
    ...Array.from({ length: 6 }, (_, i) => {
      const session = sessionOf(`s-older${i}`, console_.id, boundProject.id, `Older archived session ${i + 1}`, "archived", {
        agent: FIXTURE_AGENTS[i % FIXTURE_AGENTS.length],
        ended_at: minutesAgo(200 + i * 30),
        ...(i === 0 ? { context: contextOf(91) } : i % 2 === 0 ? { context: { tokens: 12_345 + i * 98_000 } } : {}),
      });
      return [session.id, session] as const;
    }),
  ]),
};

// The console archive with an archived session bound to one of its archived console sessions, which
// "Delete all" takes along.
const deleteAllState = {
  ...archiveState,
  sessions: new Map([
    ...archiveState.sessions,
    [
      "s-under-hub",
      sessionOf("s-under-hub", console_.id, project.id, "Session under the archived hub", "archived", { bound_to: consoleSessions[0].id, ended_at: minutesAgo(70) }),
    ] as const,
  ]),
};

// The console's menu with nothing archived under it.
const emptyConsoleArchiveState = snapshotState({
  consoles: [console_],
  projects: [project],
  sessions: [sessionOf("s-live", console_.id, project.id, "Live session", "idle")],
});

const deleteBoundSessions: Scenario = {
  id: "archive-delete-bound-sessions",
  group: GROUP,
  category: "normal",
  title: "Delete an archived bound coordinator",
  state: archiveState,
  sessionRecords: Object.fromEntries([...archiveState.sessions.keys()].map((id) => [id, id === underArchivedCoordinator[0].id ? "present" as const : "absent" as const])),
  preferences: { sidebarConsole: console_.id, sidebarFocus: `consoleSession:${boundConsoleSession.id}` },
  description: "A warning modal (warning icon in the header, the plain title Delete session) whose body opens with the sentence naming the session, then says the project's files are kept. Native files exist for a child, so the agent-records Trash option stays, unchecked, with a short note, under two plain options with closed Details: \"Also force-remove the worktrees and branches Git keeps (2)\" for an uncommitted worktree and an unmerged branch, and \"Also delete the locked worktrees (4)\", each unchecked. Under the options the plain line \"2 archived sessions under it are deleted with it\" heads the list of both archived children, with no consequence line yet. The confirming button reads \"Delete\" until an option is ticked.",
  sessionBranches: [
    worktreeItemOf(boundProject, underArchivedCoordinator[0], "feat/pagination", "/Users/dev/worktrees/search-api-pagination"),
    branchItemOf(boundProject, archivedCoordinator, "release/retry-policy"),
    worktreeItemOf(boundProject, underArchivedCoordinator[0], "feat/ranking", "/Users/dev/worktrees/search-api-ranking", "locked"),
    worktreeItemOf(boundProject, underArchivedCoordinator[1], "feat/synonyms", "/Users/dev/worktrees/search-api-synonyms", "locked", true),
    worktreeItemOf(boundProject, underArchivedCoordinator[1], null, "/Users/dev/worktrees/search-api-spike", "locked"),
    worktreeItemOf(boundProject, archivedCoordinator, null, "/Users/dev/worktrees/search-api-profiling", "locked", true),
  ],
  steps: [
    (ui) => ui.press(ui.t("sidebar.archive.viewAll")),
    (ui) => ui.pressInRow((name) => name.startsWith(archivedCoordinator.title), deleteButton(ui, archivedCoordinator)),
  ],
};

const deleteAll: Scenario = {
  id: "archive-delete-all",
  group: GROUP,
  category: "normal",
  title: "Delete all archived console sessions",
  description: "A warning modal whose plain title is Delete archived sessions and whose body opens with the count of archived sessions deleted permanently. Plain options come first: the force-remove option counting the worktree with uncommitted changes and the unmerged branch left by the sessions deleted (Details closed, unchecked), then the unchecked option to also move the agents' own session records to the Trash with its short note. Under them stands the plain line \"1 archived session under a console session in the view is deleted too\", with nothing else under it yet. The confirming button reads \"Delete all\". Ticking the agent-records Trash option alone adds only its consequence line under the options.",
  sessionBranches: [
    worktreeItemOf(project, deleteAllState.sessions.get("s-under-hub")!, "feat/hub-handoff", "/Users/dev/worktrees/search-api-hub-handoff"),
    branchItemOf(project, deleteAllState.sessions.get("s-under-hub")!, "fix/stale-cache"),
  ],
  state: deleteAllState,
  sessionRecords: { "s-under-hub": "present" },
  steps: [
    (ui) => ui.press(ui.t("sidebar.console.actions", { name: console_.name })),
    (ui) => ui.press(ui.t("sidebar.archive.consoleSessions")),
    (ui) => ui.press(ui.t("sidebar.archive.viewAll")),
    (ui) => ui.press(ui.t("archive.deleteAll")),
  ],
};

export const archiveScenarios: Scenario[] = [
  {
    id: "archive-project-preview",
    group: GROUP,
    category: "normal",
    title: "Project archive menu, ten newest",
    state: longArchiveState,
    description: "The menu lists the ten newest of thirteen archived rows, with their last active task titles, then View all; the three oldest are left to the full archive. Each item ends in a localized relative archive time, including sessions with a recorded context size; hovering the time writes out both dates (see the archived row's date tooltip in Focus mode). The archived child of the active coordinator is listed on its own, while the two children of the archived coordinator stay out. Long archived names fade at the menu edge and run as a marquee when their row is hovered.",
    steps: [
      (ui) => ui.press(ui.t("sidebar.project.actions", { name: boundProject.name })),
      (ui) => ui.press(ui.t("sidebar.project.archive")),
    ],
  },
  {
    id: "archive-project-family",
    group: GROUP,
    category: "normal",
    title: "Project archive with live and archived owners",
    state: archiveState,
    description: "The full archive shows each last active task title beside the original session name, the archived coordinator's children nested under it and the archived child of the active coordinator as a standalone row. A compact-size badge follows the agent name, hidden for a zero or absent size, and led by a small ring of the share used where the agent reported a window (the archived bound coordinator, selected, on the selected row's background); hover a badge for its Context window card with the meter at 65% in warning; only dates sit at the end, archived above created. Each row is a button. Hover or Tab to it to compare its background and focus ring with the Reopen and Delete fills. The archived coordinator is the selected session. Pressing another row closes the archive and shows that session's history. Delete an entry or a nested child to watch the rows slide into place, then close the archive and reopen it through the project menu to review both transitions.",
    steps: [
      // Selecting the archived coordinator from the menu, then opening the full archive, marks its row.
      (ui) => ui.press(ui.t("sidebar.project.actions", { name: boundProject.name })),
      (ui) => ui.press(ui.t("sidebar.project.archive")),
      (ui) => ui.press((name) => name.startsWith(archivedCoordinator.title)),
      (ui) => ui.press(ui.t("sidebar.project.actions", { name: boundProject.name })),
      (ui) => ui.press(ui.t("sidebar.project.archive")),
      (ui) => ui.press(ui.t("sidebar.archive.viewAll")),
    ],
  },
  {
    id: "archive-many",
    group: GROUP,
    category: "normal",
    title: "Project archive, many entries",
    state: archiveState,
    description: "Seventy entries are loaded thirty at a time, with a spinner at the end while more are available. The newest keep their last active task titles (one of them long) and the first shows a compact-size badge (430K, led by a small accent ring as the agent reported a window; hover it for the card with the meter at 43%, accent) and the second, whose size is zero, no mark. The line under each title names the account, the model and the effort, the model worded by its provider's display rule: Claude Code's ids as \"Opus 5.5\" and \"Haiku 4.5\" and its alias as \"Sonnet\", while Codex's gpt-6.1-sol and Grok Build's grok-4.7 stay as they are. Rows offer Reopen and Delete as icon buttons, without lock controls. Delete an entry: it fades out to the right by a quarter of its own width over 300ms while the remaining rows slide into place, and the reduced-motion preference keeps the change immediate.",
    steps: [
      (ui) => ui.press(ui.t("sidebar.project.actions", { name: project.name })),
      (ui) => ui.press(ui.t("sidebar.project.archive")),
      (ui) => ui.press(ui.t("sidebar.archive.viewAll")),
    ],
  },
  {
    id: "archive-open-in-app",
    group: GROUP,
    category: "normal",
    title: "Archived rows, Open in the agent's app",
    description: "A row's actions are three icon-only buttons, which show while the row is hovered or holds focus, in the order Open in the agent's app (the window icon, leftmost), Reopen and Delete. Each button's accessible name carries the session's title, while its tooltip stays short. Focus is on the Codex row's Open in Codex app, whose tooltip is headed: the action name as its heading, a divider, and under it the sentence that the agent's app may not see this conversation; the button is still enabled. Hover the Claude Code row's for the plain tooltip, the action name alone, and the Grok Build row, whose agent has no desktop application, for a pair of buttons, Reopen then Delete, with no Open in app.",
    state: appState,
    nativeApps: ["claude", "codex"],
    nativeAppsUnseen: [appCodex.id],
    steps: [...openProjectArchive(project.name), (ui) => ui.focusControl(openInAppButton(ui, "codex", appCodex))],
  },
  {
    id: "archive-open-in-app-row",
    group: GROUP,
    category: "normal",
    title: "Archived rows, actions on hover",
    description: "Nothing is hovered or focused, so every row shows only its dates. Hover the Claude Code row to see its three icon buttons beside the dates: Open in Claude app (the window icon, leftmost), Reopen and Delete, with no focus ring. Unlike Archived rows, Open in the agent's app, which holds focus on a button and has its tooltip open, this one shows the buttons by pointer hover alone.",
    state: appState,
    nativeApps: ["claude", "codex"],
    steps: openProjectArchive(project.name),
  },
  {
    id: "archive-open-in-app-unavailable",
    group: GROUP,
    category: "normal",
    title: "Archived row with no conversation, Open in the agent's app unavailable",
    description: "The Claude Code row has no conversation yet, so its Open in Claude app button is dimmed but still focusable. Focus is on it, so the row's actions show, with Open in app leftmost and Reopen and Delete after it as usual, and its tooltip is the reason alone, one plain sentence with no heading: that the session has no conversation so there is nothing to open. Pressing the dimmed button does nothing.",
    state: appEmptyState,
    nativeApps: ["claude"],
    steps: [...openProjectArchive(project.name), (ui) => ui.focusControl(openInAppButton(ui, "claude", appEmpty))],
  },
  {
    id: "archive-console-menu",
    group: GROUP,
    category: "normal",
    title: "Console menu, grouped actions",
    description: "The console's menu (the same one opens from its avatar in the rail) groups Add project and View archive first, then Console settings, then Delete console, with separators between the groups. Open View archive to see eight archived console sessions, newest first, with their last active task titles and a localized relative archive time at the end of each row, then View all.",
    state: archiveState,
    steps: [
      (ui) => ui.press(ui.t("sidebar.console.actions", { name: console_.name })),
    ],
  },
  {
    id: "archive-console-menu-empty",
    group: GROUP,
    category: "normal",
    title: "Console menu, no archived console sessions",
    description: "The View archive submenu holds one greyed-out item, No archived sessions, with the empty-data (inbox) icon in place of the archive icon, and no View all.",
    state: emptyConsoleArchiveState,
    steps: [
      (ui) => ui.press(ui.t("sidebar.console.actions", { name: console_.name })),
      (ui) => ui.press(ui.t("sidebar.archive.consoleSessions")),
    ],
  },
  {
    id: "archive-console-sessions",
    group: GROUP,
    category: "normal",
    title: "Archived console sessions",
    description: "Console sessions (2) counts the live sidebar rows; the eight archived console sessions appear in the archive view, retaining their last active task titles beside their original names.",
    state: archiveState,
    steps: [
      (ui) => ui.press(ui.t("sidebar.console.actions", { name: console_.name })),
      (ui) => ui.press(ui.t("sidebar.archive.consoleSessions")),
      (ui) => ui.press(ui.t("sidebar.archive.viewAll")),
    ],
  },
  {
    id: "archive-bound-sessions",
    group: GROUP,
    category: "normal",
    title: "Bound archive with nested bound coordinators",
    description: "The full console-session archive retains the archived coordinator and its nested children. The archived child of the active project coordinator belongs to that project's archive.",
    state: archiveState,
    preferences: { sidebarConsole: console_.id, sidebarFocus: `consoleSession:${boundConsoleSession.id}` },
    steps: [
      (ui) => ui.press(ui.t("sidebar.archive.viewAll")),
    ],
  },
  deleteBoundSessions,
  {
    ...deleteBoundSessions,
    id: "archive-delete-bound-sessions-ticked",
    title: "Delete an archived bound coordinator, every option ticked",
    description: "All three options are ticked and the two Details disclosures opened: the force-remove list (the uncommitted worktree and the unmerged branch), the locked worktrees in each wording, and the agent-records Trash option. The dialog scrolls, so look at its bottom: under the options the line \"2 archived sessions under it are deleted with it\" heads the list of both archived children first and, under it, a consequence line as plain text for each ticked option, among them that the agent's records of this session and of the sessions deleted with it are moved to the Trash. The confirming button reads \"Delete all\" because options are ticked. The opened lists sit under their Details labels, indented to start under the label's text and with no panel behind them, and each worktree has a folder icon before its path and a branch icon on the line below, with both icon and text columns aligned. Wrapped paths stay indented to the text column, and detached HEAD notes start in that same column.",
    steps: [
      ...deleteBoundSessions.steps!,
      (ui) => ui.pressEach(ui.t("branchCleanup.details")),
      (ui) => ui.press(ui.t("dialog.sessionBranches.force", { count: 2 })),
      (ui) => ui.press(ui.t("dialog.lockedWorktrees.remove", { count: 4 })),
      (ui) => ui.press(ui.t("dialog.deleteSession.trashRecords")),
    ],
  },
  {
    id: "archive-delete-bound-sessions-no-records",
    group: GROUP,
    category: "normal",
    title: "Delete used archived sessions without native files",
    state: archiveState,
    sessionRecords: Object.fromEntries([...archiveState.sessions.keys()].map((id) => [id, "absent" as const])),
    preferences: { sidebarConsole: console_.id, sidebarFocus: `consoleSession:${boundConsoleSession.id}` },
    description: "The used archived coordinator still requires confirmation: under the sentence naming it, the plain line \"2 archived sessions under it are deleted with it\" heads the list of its two archived children. No native files exist for any of them, so the Trash checkbox and hint are absent.",
    steps: [
      (ui) => ui.press(ui.t("sidebar.archive.viewAll")),
      (ui) => ui.pressInRow((name) => name.startsWith(archivedCoordinator.title), deleteButton(ui, archivedCoordinator)),
    ],
  },
  {
    ...deleteBoundSessions,
    id: "archive-delete-session-no-bound-ticked",
    title: "Delete an archived session with none under it, options ticked",
    description: "Nothing is deleted along with the session, so there is no list and no heading: the consequence lines for the two ticked options (the force-remove option and the agent-records Trash option, Details closed) stand as plain text under the options.",
    sessionBranches: [
      worktreeItemOf(boundProject, underArchivedCoordinator[0], "feat/pagination", "/Users/dev/worktrees/search-api-pagination"),
      branchItemOf(boundProject, underArchivedCoordinator[0], "release/retry-policy"),
    ],
    steps: [
      (ui) => ui.press(ui.t("sidebar.archive.viewAll")),
      (ui) => ui.pressInRow((name) => name.startsWith(underArchivedCoordinator[0].title), deleteButton(ui, underArchivedCoordinator[0])),
      (ui) => ui.press(ui.t("dialog.sessionBranches.force", { count: 2 })),
      (ui) => ui.press(ui.t("dialog.deleteSession.trashRecords")),
    ],
  },
  deleteAll,
  {
    id: "archive-emptied",
    group: GROUP,
    category: "normal",
    title: "Archive emptied while open",
    state: archiveState,
    steps: [
      (ui) => ui.press(ui.t("sidebar.project.actions", { name: project.name })),
      (ui) => ui.press(ui.t("sidebar.project.archive")),
      (ui) => ui.press(ui.t("sidebar.archive.viewAll")),
      (ui) => ui.press(ui.t("archive.deleteAll")),
      (ui) => ui.confirm(),
      (ui) => ui.wait(400),
    ],
  },
];
