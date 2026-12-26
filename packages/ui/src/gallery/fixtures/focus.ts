import { DEFAULT_SETTINGS } from "../../store/defaultSettings";
import { FIXTURE_AGENTS, FIXTURE_PROVIDERS } from "../../fixtures/fixtureProviders";
import { providerLabel } from "../../agents/providers";
import { type Workspace, type Project, type Session, type SessionContext } from "../../protocol";
import type { Ui } from "../../fixtures/interact";
import type { Scenario } from "../scenario";
import { accountOf, workspaceOf, contextOf, gitStatusOf, minutesAgo, projectOf, projectWith, sessionOf, snapshotState, switchingAccount } from "../../fixtures/builders";

const GROUP = "Focus mode";

const workspace_ = workspaceOf("c-1", "Main");
const project = projectOf("p-1", workspace_.id, "Search API");
const other = projectOf("p-2", workspace_.id, "Website");
const third = projectOf("p-3", workspace_.id, "Docs");

// The switch strip lists hub sessions by when they started, in the order they are named here.
const hub1 = sessionOf("s-workspace", workspace_.id, undefined, "Hub", "idle", { colour: "teal", started_at: minutesAgo(400) });
const hub2 = sessionOf("s-workspace-2", workspace_.id, undefined, "Hub 2", "working", { colour: "pink", started_at: minutesAgo(300) });
const hub3 = sessionOf("s-workspace-3", workspace_.id, undefined, "Hub 3", "idle", { colour: "lime", started_at: minutesAgo(200) });
// A fourth hub session with nothing going on, even with an idle and an archived session bound to it.
const hub4 = sessionOf("s-workspace-4", workspace_.id, undefined, "Release notes", "idle", { colour: "violet", started_at: minutesAgo(100) });

// A named account exposed through agent icon tooltips and accessible session labels.
const settings = {
  ...DEFAULT_SETTINGS,
  added_agents: [...FIXTURE_AGENTS],
  default_clone_dir: "/Users/dev/Projects",
  accounts: [accountOf("a-work", "claude", "Work", "/Users/dev/.claude-work")],
};

// The sessions of `project` are bound to one of three hub sessions or to none, so the project's
// focus mode has something to leave out; `hub1`'s focus mode has two projects of its own, a bound
// session of another owner and an unbound one to leave out, and archived sessions of its own. `coordinator`
// is a session of `project` bound to `hub1` that has three sessions of its own, which the project's
// focus mode summarizes by default or shows with hub-colored dots when included; `hub1`'s nests
// them under it. Its archived child stays in project archives in both modes. `s-3`, unbound, has one of its own,
// which the project's focus mode nests under it. `s-workspace-old` is an archived hub session, which the
// switch strip leaves out. A chip marks the top status among its hub session and the sessions bound to it, by the
// sidebar's status order: `hub1` waits through `s-2`, `hub2` is working itself but Done through the idle sessions bound
// to it (`workspaceFocusState` has them working), `hub4` is Done and `hub3` is delegating while `s-3d` works
// (in `workspaceFocusState`, `hub3` itself works and `s-3d` is idle with a watcher still running, which shows as
// background work and outranks the Working of `hub3`).
const coordinator = sessionOf("s-coordinator", workspace_.id, project.id, "Rework the result ranking", "idle", { bound_to: hub1.id, account_id: "a-work", terminal_title: "Compare ranking strategies", context: { tokens: 846_209 } });
const sessions = [
  hub1,
  hub2,
  hub3,
  hub4,
  sessionOf("s-workspace-old", workspace_.id, undefined, "Archived hub session", "archived", { colour: "cyan", started_at: minutesAgo(60 * 25), ended_at: minutesAgo(60 * 24) }),
  sessionOf("s-1", workspace_.id, project.id, "Add idempotency keys", "working", { started_at: minutesAgo(3), pinned: true, bound_to: hub1.id, account_id: "a-work", terminal_title: "Prevent duplicate API requests", context: { tokens: 200_704 } }),
  sessionOf("s-2", workspace_.id, project.id, "Fix the rounding of partial results", "waiting_user", { bound_to: hub1.id }),
  sessionOf("s-3", workspace_.id, project.id, "Write the migration", "idle", { terminal_title: "Plan the database migration", started_at: minutesAgo(180), background_tasks: [{ id: "task-migration", type: "shell", description: "cargo watch -x check" }], context: { tokens: 0 } }),
  sessionOf("s-3a", workspace_.id, project.id, "Check the index sizes", "interrupted", { bound_to: "s-3" }),
  coordinator,
  sessionOf("s-coordinator-1", workspace_.id, project.id, "Chase the flaky test", "working", { bound_to: coordinator.id, started_at: minutesAgo(5) }),
  sessionOf("s-coordinator-watch", workspace_.id, project.id, "Watch the ranking build", "idle", { bound_to: coordinator.id, started_at: minutesAgo(180), background_tasks: [{ id: "task-ranking", type: "shell", description: "pnpm build --watch" }] }),
  sessionOf("s-coordinator-2", workspace_.id, project.id, "Measure the first paint", "waiting_user", { bound_to: coordinator.id }),
  sessionOf("s-coordinator-archived-child", workspace_.id, project.id, "Archived work of the active coordinator", "archived", { bound_to: coordinator.id, ended_at: minutesAgo(70) }),
  sessionOf("s-coordinator-archived", workspace_.id, project.id, "An archived bound coordinator", "archived", { bound_to: hub1.id, ended_at: minutesAgo(90) }),
  sessionOf("s-coordinator-archived-1", workspace_.id, project.id, "A session of the archived bound coordinator", "archived", { bound_to: "s-coordinator-archived", ended_at: minutesAgo(80) }),
  sessionOf("s-3b", workspace_.id, project.id, "Profile the slow query", "interrupted", { account_id: "a-work" }),
  sessionOf("s-3c", workspace_.id, project.id, "Rework the retry loop", "idle", { bound_to: hub2.id }),
  sessionOf("s-3d", workspace_.id, project.id, "Document the retry policy", "working", { bound_to: hub3.id, started_at: minutesAgo(5) }),
  sessionOf("s-4", workspace_.id, project.id, "Older investigation", "archived", {
    started_at: minutesAgo(60 * 6),
    ended_at: minutesAgo(60 * 5),
    bound_to: hub1.id,
  }),
  sessionOf("s-5", workspace_.id, project.id, "Last week's spike", "archived", {
    started_at: minutesAgo(60 * 24 * 7),
    ended_at: minutesAgo(60 * 24 * 6),
  }),
  sessionOf("s-6", workspace_.id, other.id, "Refresh the landing page", "working", { bound_to: hub1.id }),
  sessionOf("s-7", workspace_.id, other.id, "Compress the hero images", "idle", { bound_to: hub2.id }),
  sessionOf("s-8", workspace_.id, other.id, "Check the dark theme", "idle"),
  sessionOf("s-9", workspace_.id, third.id, "Proofread the guide", "idle", { bound_to: hub2.id }),
  sessionOf("s-9a", workspace_.id, third.id, "Update the changelog", "idle", { bound_to: hub4.id }),
  sessionOf("s-9b", workspace_.id, third.id, "An archived session of the fourth", "archived", { bound_to: hub4.id, ended_at: minutesAgo(60) }),
];

// Names that test a narrow layout: a long hub-session name and a redesign coordinator.
const longHub = sessionOf("s-long-hub", workspace_.id, undefined, "Release coordinator مرحبا 東京 UnbrokenOwnerNameForProductionDeploymentCompatibilityReview", "idle", { colour: "cyan", terminal_title: "Review release readiness مرحبا 東京 across the entire production deployment pipeline" });
const redesignHub = sessionOf("s-redesign-hub", workspace_.id, undefined, "Website redesign coordinator", "idle", { colour: "yellow" });
const searchProject = projectOf("p-search", workspace_.id, "Search interface service");



// Many hub sessions, some with long titles, so the strip has to scroll; started in the
// order they are listed here, which is the strip's order.
const crowd = [
  sessionOf("o-1", workspace_.id, undefined, "Website redesign", "working", { colour: "teal" }),
  sessionOf("o-2", workspace_.id, undefined, "A hub session titled at a length no chip fits", "idle", { colour: "cyan" }),
  sessionOf("o-3", workspace_.id, undefined, "Website redesign coordinator", "waiting_user", { colour: "yellow" }),
  sessionOf("o-4", workspace_.id, undefined, "Release notes", "idle", { colour: "pink" }),
  sessionOf("o-5", workspace_.id, undefined, "Billing migration", "idle", { colour: "violet" }),
  sessionOf("o-6", workspace_.id, undefined, "Docs", "idle", { colour: "lime" }),
  sessionOf("o-7", workspace_.id, undefined, "Search tuning", "working", { colour: "teal" }),
].map((s, i) => ({ ...s, started_at: minutesAgo(700 - i * 10), status_changed_at: minutesAgo(700 - i * 10) }));

// Empty and overflow cases belong to separate entities in the same workspace.
const loneWorkspace = workspaceOf("c-lone", "One hub session");
const projectlessWorkspace = workspaceOf("c-projectless", "No projects");
const crowdedWorkspace = workspaceOf("c-crowded", "Many hub sessions");
const fittingWorkspace = workspaceOf("c-fitting", "Two short hubs");
const emptyProject = projectOf("p-empty", workspace_.id, "Archived only");
const freshProject = projectOf("p-fresh", workspace_.id, "No sessions yet");
const longProject = projectOf("p-long", workspace_.id, "Search interface مرحبا 東京 UnbrokenProjectNameForProductionCompatibilityReview");
const state = snapshotState({
  workspaces: [workspace_, loneWorkspace, projectlessWorkspace, crowdedWorkspace, fittingWorkspace],
  projects: [project, other, third, searchProject, longProject, emptyProject, freshProject, projectOf("p-lone", loneWorkspace.id, "No bound sessions"), projectOf("p-fitting", fittingWorkspace.id, "Short strip")],
  sessions: [
    ...sessions, longHub, redesignHub,
    sessionOf("s-long-latin", workspace_.id, longProject.id, "Check the build", "working", { bound_to: longHub.id, terminal_title: "Review build failures and dependency upgrade compatibility" }),
    sessionOf("s-long-dependencies", workspace_.id, searchProject.id, "Check the build and update dependencies", "idle", { bound_to: longHub.id, terminal_title: "Explain the differences between the three galleries and check how long task titles are clipped" }),
    sessionOf("s-redesign-bound", workspace_.id, project.id, "Check the build", "idle", { bound_to: redesignHub.id }),
    sessionOf("s-long-project-bound", workspace_.id, project.id, "Check long names", "idle", { bound_to: longHub.id }),
    sessionOf("s-empty-old", workspace_.id, emptyProject.id, "Older investigation", "archived", { bound_to: hub1.id, started_at: minutesAgo(400), ended_at: minutesAgo(300) }),
    sessionOf("s-lone", loneWorkspace.id, undefined, "Only hub", "idle"),
    sessionOf("s-projectless", projectlessWorkspace.id, undefined, "Projectless hub", "idle"),
    sessionOf("s-fitting-a", fittingWorkspace.id, undefined, "A", "idle"),
    sessionOf("s-fitting-b", fittingWorkspace.id, undefined, "B", "working"),
    ...crowd.map((session) => ({ ...session, workspace_id: crowdedWorkspace.id })),
  ],
  settings,
});

// The same workspace with a name too long for any header, for the long-names scenario alone.
const longNameState = {
  ...state,
  workspaces: new Map<string, Workspace>([...state.workspaces!].map(([id, item]) => [id, id === workspace_.id ? { ...item, name: "Release workspace مرحبا 東京 UnbrokenWorkspaceNameForProductionCompatibilityReview" } : item] as const)),
};

// The long-names workspace with the long-named project and the short-named one both pushing, the first
// on a long branch with both counts, for the scenario showing the Git badge in a project group's heading.
const pushingGroupsState = {
  ...longNameState,
  gitStatuses: new Map([
    gitStatusOf(longProject.id, { branch: "feature/a-long-local-branch-name-to-check-badge-width-and-overflow", activity: "pushing", ahead: 3, behind: 2 }),
    gitStatusOf(searchProject.id, { activity: "pushing", ahead: 1 }),
  ].map((status) => [status.project, status] as const)),
};

// The existing focus views share enough cards to scroll even with the hub-bound cards
// hidden. Keep the hierarchy and empty-state scenarios on their smaller original workspace.
const scrollingFocusState = {
  ...state,
  sessions: new Map<string, Session>([
    ...state.sessions!,
    ...Array.from({ length: 6 }, (_, i) => {
      const session = sessionOf(`s-scroll-unbound-${i}`, workspace_.id, project.id, `Review search improvement ${i + 1}`, "idle", i === 0 ? { pinned: true } : {});
      return [session.id, session] as const;
    }),
    // Nothing was ever said in it, so its shortcut and menu offer Delete in place of Archive.
    ["s-scroll-unused", sessionOf("s-scroll-unused", workspace_.id, project.id, "Draft the release notes", "idle", { has_conversation: false })] as const,
    ...Array.from({ length: 6 }, (_, i) => {
      const session = sessionOf(`s-scroll-bound-${i}`, workspace_.id, project.id, `Investigate ranking result ${i + 1}`, "idle", { bound_to: hub1.id });
      return [session.id, session] as const;
    }),
    ...Array.from({ length: 3 }, (_, i) => {
      const session = sessionOf(`s-scroll-archive-${i}`, workspace_.id, project.id, `Completed search investigation ${i + 1}`, "archived", { bound_to: hub1.id, started_at: minutesAgo(500 + i * 10), ended_at: minutesAgo(400 + i * 10) });
      return [session.id, session] as const;
    }),
  ]),
};

// Archive-only views keep the preview boundary and heading counts visible together. The
// ten-root boundary has no hidden children; the eleven-root overflow also has two hidden children.
const previewHub = sessionOf("s-preview-hub", workspace_.id, undefined, "Hub", "idle", { colour: "teal" });
const previewCoordinator = sessionOf("s-preview-coordinator", workspace_.id, emptyProject.id, "Archived bound coordinator", "archived", { bound_to: previewHub.id, agent_session_id: "0b1f6c7e-5d1a-4c52-9a77-3f0d2f9a1c10", ended_at: minutesAgo(8), context: { tokens: 200_704 } });
function archivePreviewState(count: 10 | 11, includeUnused = false) {
  return snapshotState({
    workspaces: [workspace_],
    projects: [emptyProject],
    sessions: [
      previewHub,
      previewCoordinator,
      ...Array.from({ length: count === 11 ? 2 : 0 }, (_, i) => sessionOf(`s-preview-child-${i}`, workspace_.id, emptyProject.id, `Session ${i + 1} of the archived coordinator`, "archived", { bound_to: previewCoordinator.id, agent: i === 1 ? "codex" : "claude", ended_at: minutesAgo(2 + i * 3) })),
      ...Array.from({ length: count - 1 }, (_, i) => {
        const unused = includeUnused && i === 2;
        return sessionOf(`s-preview-${i}`, workspace_.id, emptyProject.id, unused ? "Unused archived draft" : (i === 0 ? "A completed search investigation with a long archived preview title" : i === 1 ? "A completed search investigation whose long archived title scrolls only when hovering the text" : `Bound archived session ${i + 1}`), "archived", { bound_to: unused ? undefined : previewHub.id, has_conversation: !unused, ended_at: i === 7 ? undefined : minutesAgo(10 + i * 5), ...(i === 0 ? { context: { tokens: 0 } } : {}) });
      }),
    ],
  });
}
const archivePreviewTen = archivePreviewState(10);
const archivePreviewEleven = archivePreviewState(11);
const projectArchivePreviewTen = archivePreviewState(10, true);
const projectArchivePreviewEleven = archivePreviewState(11, true);

// What each card's line beside the agent's mark reads in the project's focus mode: the model and
// effort observed for a Claude, a Codex and a Grok session; a Claude model named with a release
// date and no effort known; a Codex session whose records name a model but no effort, which reads
// the level the daemon resolved as the agent's own (`default_effort`); and a session whose launch
// overrides leave both to the agent's default.
// The cards left out follow the project's setting.
const observedLaunches: Record<string, Partial<Session>> = {
  "s-1": { observed_model: "claude-opus-5-5", observed_effort: "high" },
  "s-coordinator-1": { agent: "codex", observed_model: "gpt-6.1-sol", observed_effort: "xhigh" },
  "s-coordinator-watch": { agent: "codex", observed_model: "gpt-6.1-sol", default_effort: "medium" },
  "s-3d": { agent: "grok", observed_model: "grok-4.7", observed_effort: "high" },
  "s-3c": { observed_model: "claude-haiku-4-5-20251001", effort: null },
  "s-3a": { model: null, effort: null },
};

// The account "Profile the slow query" ran under is no longer stored, so its line beside the agent's
// mark opens with the directory the session recorded, a path far longer than the line is wide.
const REMOVED_ACCOUNT_DIR = "/Users/dev/.claude-accounts/production-release-coordination-and-regression-review-account";

// Long bound titles exercise the single-line fade and full-title hover without displacing the owner badge.
const combinedState = {
  ...scrollingFocusState,
  settings: { ...settings, accounts: [...settings.accounts,
    accountOf("a-long", "claude", "Release coordination مرحبا 東京 UnbrokenAccountNameForProductionCompatibilityReview", "/Users/dev/.claude-release"),
    accountOf("a-release", "claude", "Production release coordination and regression review account", "/Users/dev/.claude-regression"),
  ] },
  // The project's own setting is what a card with nothing observed or overridden follows.
  projects: new Map<string, Project>([...scrollingFocusState.projects!].map(([id, item]) => [id, id === project.id ? projectWith(item, { launch: { claude: { model: "sonnet", effort: "medium" } } }) : item])),
  sessions: new Map<string, Session>([...scrollingFocusState.sessions].map(([id, session]) => [id, {
    ...session,
    ...observedLaunches[id],
    context: id === "s-1" ? contextOf(30) : id === coordinator.id ? contextOf(65) : id === "s-2" ? contextOf(90) : id === "s-coordinator-1" ? coordinator.context : session.context,
    account_id: id === "s-2" ? "a-long" : id === "s-coordinator-2" ? "a-release" : id === "s-3b" ? "a-removed" : session.account_id,
    config_dir: id === "s-3b" ? REMOVED_ACCOUNT_DIR : session.config_dir,
    terminal_title: id === "s-2"
      ? "Fix the rounding of partial search results and preserve precision across every supported currency"
      : id === "s-coordinator-2"
        ? "Review search result first paint timing and verify long regional task titles and workspace binding marks remain readable"
        : session.terminal_title,
  }])),
};

// The account the sidebar row's tooltip names is no longer stored, so it falls back to the directory
// the session recorded, a path far longer than the tooltip is wide. The session launched with the
// agent's defaults, so the tooltip's model and effort both read Default.
const removedAccountState = {
  ...state,
  sessions: new Map<string, Session>([...state.sessions!].map(([id, session]) => [id, id === coordinator.id ? { ...session, account_id: "a-removed", config_dir: REMOVED_ACCOUNT_DIR, model: null, effort: null } : session])),
};

// The sidebar row of Rework the result ranking, which runs under Work, reports the model and effort it ran with.
const observedModelState = {
  ...state,
  sessions: new Map<string, Session>([...state.sessions!].map(([id, session]) => [id, id === coordinator.id ? { ...session, observed_model: "claude-opus-5-5", observed_effort: "high" } : session])),
};

// "Add idempotency keys" is a Claude session. A session's context size comes with a window only once its agent
// has reported one, which a Claude session may not have yet (nor on an older Claude Code, or with managed status
// line settings); the tooltip that draws a usage bar is the same for every agent that does report it.
const withContext = (context: SessionContext) => ({
  ...scrollingFocusState,
  sessions: new Map<string, Session>([...scrollingFocusState.sessions].map(([id, session]) => [id, id === "s-1" ? { ...session, context } : session])),
});
const limitContextState = withContext({ tokens: 90_227, window: 200_000, used_percent: 45 });
const warningContextState = withContext({ tokens: 126_450, window: 200_000, used_percent: 63 });
const dangerContextState = withContext({ tokens: 182_400, window: 200_000, used_percent: 91 });

// Project focus also shows a newer unbound foreground session behind the older migration watcher, and an unbound
// dormant session and a paused one, which rank ahead of every Done card.
const runningInBackgroundState = {
  ...scrollingFocusState,
  sessions: new Map<string, Session>([
    ...scrollingFocusState.sessions,
    ["s-query-working", sessionOf("s-query-working", workspace_.id, project.id, "Optimize the query plan", "working", { started_at: minutesAgo(5) })],
    ["s-query-dormant", sessionOf("s-query-dormant", workspace_.id, project.id, "Review the background agents", "dormant", { started_at: minutesAgo(6) })],
    ["s-query-paused", sessionOf("s-query-paused", workspace_.id, project.id, "Retry the failed benchmark", "idle", { started_at: minutesAgo(7), paused: true })],
  ]),
};

const rankingRow = (ui: Ui) => ui.session(ui.t("session.displayTitle", { title: "Compare ranking strategies", name: "Rework the result ranking" }));
const addIdempotencyKeys = (ui: Ui) => ui.session(ui.t("session.displayTitle", { title: "Prevent duplicate API requests", name: "Add idempotency keys" }));

const hierarchyState = {
  ...state,
  projects: new Map<string, Project>([...state.projects!].map(([id, item]) => [id, id === project.id ? { ...item, pinned: true } : item])),
  sessions: new Map<string, Session>([
    ...[...state.sessions!].map(([id, session]) => {
      const row = id === "s-3b" ? { ...session, pinned: true, locked: true }
        : id === "s-3" ? { ...session, pinned: true }
          : id === "s-2" ? { ...session, terminal_title: "Review search result accuracy and verify long session row titles scroll only while hovering their text" }
            : session;
      // The badges led by a ring in each of its three tones, at about 30%, 65% and 90%, and the number-only
      // badge of a size whose agent reported no window, beside the sizes `s-1` and `coordinator` carry.
      const context = id === longHub.id ? contextOf(30) : id === hub1.id ? contextOf(65) : id === "s-coordinator-1" ? contextOf(90) : id === "s-2" ? coordinator.context : undefined;
      return [id, context ? { ...row, context } : row] as const;
    }),
    // Locking also protects an unused session that would otherwise offer immediate deletion.
    ["s-unused", sessionOf("s-unused", workspace_.id, project.id, "Draft the release notes", "idle", { has_conversation: false, locked: true })] as const,
  ]),
};

// Two sessions bound to `hub1` in which nothing was ever said: one the user opened in its focus mode
// and one an agent started with `open_session`. Only the first is deleted outright; the second was
// dispatched by its owner, which expects it to exist, so it is archived. Started most recently, so
// they sit at the top of the idle cards, within sight without scrolling.
const unusedBoundSessions = [
  sessionOf("s-bound-unused-user", workspace_.id, project.id, "Draft the changelog", "idle", { bound_to: hub1.id, origin: "user", has_conversation: false, started_at: minutesAgo(3) }),
  sessionOf("s-bound-unused-agent", workspace_.id, project.id, "Start the benchmark run", "idle", { bound_to: hub1.id, origin: "session", has_conversation: false, started_at: minutesAgo(4) }),
];

// No native records exist for the unused bound sessions.
const unusedBoundRecords = Object.fromEntries(unusedBoundSessions.map((session) => [session.id, "absent" as const]));

// The strip's other statuses: `hub2` is working through everything bound to it, and two more hub sessions
// are Dormant and Paused themselves, started right after Hub, so that the first chips already differ.
const stripWorking = new Set(["s-3c", "s-7", "s-9"]);
const stripExtra = [
  sessionOf("s-workspace-dormant", workspace_.id, undefined, "Nightly", "dormant", { colour: "orange", started_at: minutesAgo(350) }),
  sessionOf("s-workspace-paused", workspace_.id, undefined, "Bench", "idle", { colour: "blue", paused: true, started_at: minutesAgo(320) }),
];

// `hub1`'s own card in its focus mode: locked, with a context-size badge beside its agent. `s-1` is locked too.
const workspaceFocusState = {
  ...scrollingFocusState,
  sessions: new Map<string, Session>([
    ...[...scrollingFocusState.sessions].map(([id, session]) => [
      id,
      // `hub3` works itself, but its only bound session is idle with a watcher still running, and background work
      // outranks Working, so its chip shows background work.
      id === hub3.id ? { ...session, status: "working" as const }
        : id === "s-3d" ? { ...session, status: "idle" as const, background_tasks: [{ id: "task-watch", type: "shell", description: "cargo watch -x test" }] }
          : stripWorking.has(id) ? { ...session, status: "working" as const }
            : id === hub1.id ? { ...session, locked: true, context: { tokens: 612_480 } }
              : id === "s-1" ? { ...session, locked: true }
                : session,
    ] as const),
    ...unusedBoundSessions.map((session) => [session.id, session] as const),
    ...stripExtra.map((session) => [session.id, session] as const),
  ]),
};

// Search API's archive holds more than Hub's own: an archived session bound to Hub 2, next to the
// unbound one and the archived child of a live coordinator that the workspace already has. Hub's own archived
// sessions for the project, two of them with a context size, are what its heading menu previews.
const projectArchiveInWorkspaceState = {
  ...workspaceFocusState,
  sessions: new Map<string, Session>([
    ...[...workspaceFocusState.sessions].map(([id, session]) => [
      id,
      id === "s-coordinator-archived" ? { ...session, context: contextOf(65) }
        : id === "s-scroll-archive-1" ? { ...session, context: { tokens: 12_345 } }
          : session,
    ] as const),
    ["s-hub2-archived", sessionOf("s-hub2-archived", workspace_.id, project.id, "Archived work for Hub 2", "archived", { bound_to: hub2.id, ended_at: minutesAgo(30) })] as const,
  ]),
};

export const focusScenarios: Scenario[] = [
  {
    id: "sidebar-session-hierarchy",
    group: "Sidebar sessions",
    category: "normal",
    title: "Project session hierarchy",
    state: hierarchyState,
    sessionRecords: { "s-unused": "absent" },
    preferences: { sidebarWidth: 260, sidebarWorkspace: workspace_.id },
    description: "At the sidebar’s 260px minimum width, context marks follow workspace, project and nested session titles, staying visible beside long clipped titles; a zero or missing size leaves no mark. Every mark is a badge with the compact size; where the agent reported a window a small ring filled to the share used leads the number, in the accent colour at about 30% (Review release readiness), warning at about 65% (Hub) and danger at about 90% (Chase the flaky test); where it did not, the badge is the number alone (Prevent duplicate API requests, Compare ranking strategies, Review search result accuracy). Hover a mark for its Context window card. The workspace header keeps New hub session immediately before its actions menu. Scroll the sidebar: Hub sessions stays clear while pinned, then fades at its pinned boundary as Projects pushes it away. The incoming Projects heading and its controls stay clear above the fade, on an opaque background that keeps the rows underneath out of view. Rounded branches join each project session to its nested sessions and end at the last child. Binding dots and pins stay visible while action menus hide. Hover or focus a row to compare the evenly spaced controls, then unpin a session to see the remaining controls close together. An Archive button precedes the menu only on a session that archives without confirmation: Done, Awaiting instructions or interrupted, with no unarchived session bound under it, like Rework the retry loop. The pinned, locked Profile the slow query shows a persistent Unlock icon without a lock border, and its menu offers Unlock with Archive disabled. The unused but locked Draft the release notes has no Delete shortcut, and its menu offers Unlock with Delete disabled. Set Modifier to Held to see the workspace header's and each project row's new-session buttons as the bolt that creates with defaults.",
  },
  {
    id: "sidebar-session-agent-tooltip",
    group: "Sidebar sessions",
    category: "normal",
    title: "Session row agent mark tooltip",
    description: "The pointer rests on the Claude Code mark of Rework the result ranking. The tooltip names the agent, then lists the account the session runs under, its model and its effort, each under its label: Work, Opus 5.5 and high. Compare the labels' muted colour with the values.",
    state: observedModelState,
    preferences: { sidebarWorkspace: workspace_.id },
    steps: [(ui) => ui.hoverSessionAgent(rankingRow(ui), providerLabel(ui.t, FIXTURE_PROVIDERS, "claude"), { account: "Work", model: "Opus 5.5", effort: "high" })],
  },
  {
    id: "sidebar-session-agent-tooltip-removed-account",
    group: "Sidebar sessions",
    category: "normal",
    title: "Session row agent mark tooltip with a removed account",
    description: "The pointer rests on the Claude Code mark of Rework the result ranking, whose account was removed and which was launched with the agent's defaults. The tooltip names the agent, then lists the directory the session recorded as its account, with Default as both model and effort; the long path breaks onto further lines under its label instead of running past the tooltip's edge.",
    state: removedAccountState,
    preferences: { sidebarWorkspace: workspace_.id },
    steps: [(ui) => ui.hoverSessionAgent(rankingRow(ui), providerLabel(ui.t, FIXTURE_PROVIDERS, "claude"), { account: REMOVED_ACCOUNT_DIR, model: ui.t("session.modelEffort.unknownItem"), effort: ui.t("session.modelEffort.unknownItem") })],
  },
  {
    id: "focus-project",
    group: GROUP,
    category: "normal",
    title: "Project focus",
    state: runningInBackgroundState,
    sessionRecords: { "s-scroll-unused": "absent" },
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `project:${project.id}` },
    description: "The switch beside the Sessions count starts off. Hover or focus it for its tooltip. The cards of project sessions bound to hub sessions (Rework the result ranking and the working and waiting ones) join the list once it is on. Colored summary chips and gray count badges sit above archives. Scroll to confirm Sessions stays clear above the fade. At a 200px window height Archived pushes it away at the top, its preview listing Archived work of the active coordinator on its own, since its owner is not archived, while A session of the archived bound coordinator stays in View all. Done, Awaiting instructions and interrupted cards show an Archive button beside the menu, the pinned Review search improvement 1 after its pin. Write the migration, selected, has none, as an unarchived session is bound under it and its build watcher is still running: its card reads Working in background with a pinging hollow green ring, unlike the filled accent dot of Optimize the query plan and the working cards that join once the switch is on, as does the glyph at the end of the top bar's breadcrumb, whose tooltip says the same. Scroll down to it: it sits below the Done reviews and the Awaiting instructions Draft the release notes, and above the newer working Optimize the query plan, followed by the interrupted Profile the slow query. The unused Draft the release notes has a Delete shortcut instead. Review the background agents (Dormant, orange zz, Zs growing as they rise from the bottom left to the top right, or a still pair under reduced motion) and Retry the failed benchmark (Paused, green circled pause sign) follow the pinned card and lead the rest, ahead of the Done ones; select either to see the same glyph at the end of the breadcrumb. Compare the selected card's and the project header's actions buttons at rest, with muted glyphs, then hover or open each menu for the subtle tint every actions button shares. Hover the header's new-session button for its platform modifier + N hint; set Modifier to Held to see the bolt and its modifier + Shift + N quick-create hint. The same keys open the dialog or create with defaults while this project is focused.",
    steps: [
      (ui) => ui.press(ui.session(ui.t("session.displayTitle", { title: "Plan the database migration", name: "Write the migration" }))),
    ],
  },
  {
    id: "focus-project-switching-account",
    group: GROUP,
    category: "normal",
    title: "Project focus, sessions switching their account",
    state: switchingAccount(state, ["s-3", "s-3b"]),
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `project:${project.id}` },
    description: "Profile the slow query and Write the migration show \"Switching account\" with grey spinners. They share a rank, so Write the migration, which entered it earlier, comes first. Check the index sizes stays nested under Write the migration and reads Interrupted.",
  },
  {
    id: "focus-project-menu",
    hostActions: true,
    group: GROUP,
    category: "normal",
    title: "Project focus, header menu",
    state,
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `project:${project.id}` },
    description: "The header's menu starts with Copy project name and Copy absolute path in their own group, followed by the Open in and Open panel submenus and Git when available. It has no View archive: the Archived list below the sessions already lists the archive and opens it in full with View all.",
    steps: [(ui) => ui.press(ui.t("sidebar.project.actions", { name: project.name }))],
  },
  {
    id: "focus-project-hub-sessions",
    group: GROUP,
    category: "normal",
    title: "Project focus including hub sessions",
    state: combinedState,
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `project:${project.id}`, projectFocusIncludeHubSessions: true },
    description: "The metadata line shows the agent's mark, the account, model and effort at its start, and the context mark and the creation age at its end: always a compact-size badge (80% foreground on a light tint with a hairline ring), led by a small ring filled to the share of the window used where the agent reported one (30% accent on Add idempotency keys, 65% warning on the selected Rework the result ranking, where the ring's track stays visible on the selected card, 90% danger on Fix the rounding of partial search results) and the number alone where it did not (Chase the flaky test). A zero or missing context size omits the mark without adding a row. The account, model and effort, not the agent's name, follow the mark (hovering the mark lists them under labels), the account first and a card on an agent's default account reading Default: Add idempotency keys reads Work · Opus 5.5 · high, the Codex session under Rework the result ranking Default · gpt-6.1-sol · xhigh, Watch the ranking build (also Codex, its records naming a model but no effort) Default · gpt-6.1-sol · medium rather than a Default effort, Document the retry policy (Grok) Default · grok-4.7 · high, and Rework the retry loop Default · Haiku 4.5 with a Default effort. Write the migration follows the project's own setting, Default · Sonnet · medium, as do the other cards left unchanged; Check the index sizes, launched with the agent's defaults, reads Default · Default model. Where the account name is long (Fix the rounding of partial results, Review search result first paint timing) or a removed account leaves a recorded directory (Profile the slow query), the line fades out before the model; the directory reads left to right. Bound cards keep status, owner and agent marks in one column, with owner badges before long single-line titles. Hover a badge for the owner's name. Titles scroll only when their text is hovered, and titles without a badge start at the content edge. Nested cards inherit their owner's colour. Rounded branches connect the single child under Write the migration and the three under Rework the result ranking. A vertical rail crosses the card gaps and stops at the last child's centre, with none beside top-level cards. Arabic mirrors the branches. Pinned cards come first, then Waiting for you, Done, Awaiting instructions, Child sessions working (Rework the result ranking, whose working child is nested under it), Working in background, Working and Interrupted. The older migration watcher precedes the newer Document the retry policy, while pinned Add idempotency keys stays above the unpinned cards. Under Rework the result ranking, the older Watch the ranking build precedes the newer Chase the flaky test.",
    steps: [
      (ui) => ui.press(ui.session(ui.t("session.displayTitle", { title: "Compare ranking strategies", name: "Rework the result ranking" }))),
    ],
  },
  {
    id: "focus-hub-session",
    group: GROUP,
    category: "normal",
    title: "Hub session focus",
    state: {
      ...workspaceFocusState,
      sessions: new Map([...workspaceFocusState.sessions].map(([id, session]) => [
        id,
        id === "s-workspace-dormant" || id === "s-6" ? { ...session, holder_link: "pending" } : session,
      ])),
    },
    sessionRecords: unusedBoundRecords,
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `hubSession:${hub1.id}` },
    description: "The header holds the back button, the workspace name Main as a single-line heading, Hub's teal colour dot immediately after the title and the plus menu. Below the switch strip, fixed above the scrolling list, Hub's own card is not selected: its title starts at the content edge without a colour dot, alongside its status, agent, creation time and 612K context-size badge, and its persistent Unlock control before the actions menu, whose items have no Pin or Focus mode. The pinned Add idempotency keys card has a persistent Unlock control too, without lock borders; unlocking either keeps their order. Draft the changelog and Start the benchmark run are both bound to Hub and were never used; the first was opened by the user, so its shortcut and menu offer Delete, while the second was started by an agent and keeps Archive. Within Rework the result ranking, the older Watch the ranking build sits after the waiting child and before the newer working Chase the flaky test. The pinned working Add idempotency keys stays above the waiting and background cards. Every chip of the switch strip ends in the glyph of the top status among its hub session and the sessions bound to it, and its accessible name ends with that status; hover a marker to read it, and scroll the strip to reach the later chips. Hub waits (waving hand, through Fix the rounding of partial results), Nightly is Reconnecting (compact grey spinner), Bench is Paused (green circled pause sign), Hub 2 is Working (pinging blue dot, through every session bound to it), Hub 3 is Working in background (pinging hollow green ring, since its only bound session, Document the retry policy, is idle with a test watcher still running, which outranks Hub 3's own Working) and Release notes is Done (green circled check mark). The Refresh the landing page card shows the grey spinner beside Reconnecting. The strip is ordered by when the hub sessions started, not by status. Set Modifier to Held to see the header plus menu and each project group's new-session button as the bolt; choosing a project from the menu then creates with defaults.",
    steps: [
      (ui) => ui.press(addIdempotencyKeys(ui)),
    ],
  },
  {
    id: "focus-hub-session-project-archive-menu",
    group: GROUP,
    category: "normal",
    title: "Hub session focus, project archive menu",
    state: projectArchiveInWorkspaceState,
    sessionRecords: unusedBoundRecords,
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `hubSession:${hub1.id}` },
    description: "Search API's heading menu is open on View archive. The submenu lists only that project's archived sessions in Hub's archive: the archived bound coordinator and the older, completed ones bound to Hub, with a localized relative archive time at the end of every row, including the archived bound coordinator and older sessions with recorded context sizes. Archived work for Hub 2, Last week's spike (unbound) and Archived work of the active coordinator stay out, as does the archived coordinator's own child, which View all keeps. View all opens Hub's archive, the same as View all under the Archived list.",
    steps: [
      (ui) => ui.press(ui.t("sidebar.project.actions", { name: project.name })),
      (ui) => ui.press(ui.t("sidebar.project.archive")),
    ],
  },
  {
    id: "focus-hub-session-selected",
    group: GROUP,
    category: "normal",
    title: "Hub session card selected",
    state: workspaceFocusState,
    sessionRecords: unusedBoundRecords,
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `hubSession:${hub1.id}` },
    description: "Pressing Hub's card in the sidebar selects the hub session: the card takes the selected highlight, the breadcrumb and the conversation view switch to Hub, and no card in the list is selected. Compare it with the unselected card of Hub session focus.",
    steps: [
      (ui) => ui.press(ui.session("Hub")),
    ],
  },
  {
    id: "focus-hub-session-drawer",
    group: GROUP,
    category: "normal",
    title: "Hub session focus in the mobile sidebar card",
    width: 390,
    state: workspaceFocusState,
    sessionRecords: unusedBoundRecords,
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `hubSession:${hub1.id}` },
    description: "At phone width the sidebar is a floating card whose header is 40px tall instead of 48px. The back button, the single-line workspace name Main with Hub's teal colour dot immediately after it and the plus menu fit without clipping. The switch strip and Hub's own card follow it; the card's title starts at the content edge without a colour dot.",
    steps: [
      (ui) => ui.press(ui.t("titleBar.sidebar.show")),
    ],
  },
  {
    id: "focus-project-drawer",
    group: GROUP,
    category: "normal",
    title: "Project focus in the mobile sidebar card",
    width: 390,
    state: scrollingFocusState,
    sessionRecords: { "s-scroll-unused": "absent" },
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `project:${project.id}` },
    description: "At phone width the sidebar is a floating card whose header is 40px tall instead of 48px. The project header keeps both lines inside it, the workspace name Main over Search API with the gap between them no larger than the margins above and below, beside the back button, the + button and the actions menu without clipping.",
    steps: [
      (ui) => ui.press(ui.t("titleBar.sidebar.show")),
    ],
  },
  {
    id: "focus-exit-shortcut-tooltip",
    group: GROUP,
    category: "normal",
    title: "Leave focus mode shortcut tooltip",
    description: "The focused back button's tooltip says Leave focus mode and shows the current Leave focus mode shortcut (⌥⌘← by default) as key caps; Enter focus mode, which a selected session's menu shows, has a key of its own.",
    state: workspaceFocusState,
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `hubSession:${hub1.id}` },
    steps: [
      (ui) => ui.focusControl(ui.t("sidebar.focus.exit")),
      (ui) => ui.wait(1000),
    ],
  },
  {
    id: "focus-context-tooltip",
    group: GROUP,
    category: "normal",
    title: "Context window tooltip without a limit",
    description: "The pointer rests on the context-size badge of Add idempotency keys, a Claude session whose agent has not reported a window. The Context window card has its muted title at the start and just the compact size, 200.7K, at the end: no bar and no line beneath. The badge's accessible name is one plain phrase with the exact count of 200,704 tokens, not the compact number.",
    state: scrollingFocusState,
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `hubSession:${hub1.id}` },
    steps: [(ui) => ui.hoverSessionContext(addIdempotencyKeys(ui))],
  },
  {
    id: "focus-context-tooltip-limit",
    group: GROUP,
    category: "normal",
    title: "Context window tooltip, plenty of room",
    description: "The same mark once the agent has reported the window, 45% used: the badge is now led by a small ring filled to just under half in the accent colour, before the number 90.2K. The card's size reads 90.2K / 200K at the end of the title row; an 8px bar below it is filled to just under half in the accent colour on its track; the muted line beneath has 45% used at the start and 109.8K left at the end (mirrored under right-to-left).",
    state: limitContextState,
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `hubSession:${hub1.id}` },
    steps: [(ui) => ui.hoverSessionContext(addIdempotencyKeys(ui))],
  },
  {
    id: "focus-context-tooltip-warning",
    group: GROUP,
    category: "normal",
    title: "Context window tooltip, filling up",
    description: "The window is 63% used, 126.5K / 200K: the badge's ring and the bar's fill are the warning colour, not the accent, about two thirds of the circle and of the track.",
    state: warningContextState,
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `hubSession:${hub1.id}` },
    steps: [(ui) => ui.hoverSessionContext(addIdempotencyKeys(ui))],
  },
  {
    id: "focus-context-tooltip-danger",
    group: GROUP,
    category: "normal",
    title: "Context window tooltip, nearly full",
    description: "The window is 91% used, 182.4K / 200K, with 17.6K left: the badge's ring and the bar's fill are the danger colour and almost fill the circle and the track.",
    state: dangerContextState,
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `hubSession:${hub1.id}` },
    steps: [(ui) => ui.hoverSessionContext(addIdempotencyKeys(ui))],
  },
  {
    id: "focus-session-time-tooltip",
    group: GROUP,
    category: "normal",
    title: "Session card creation time tooltip",
    description: "The pointer rests on the relative time at the end of Add idempotency keys' agent line, 3 minutes ago. The tooltip has one line, Created, then the full local date and time of the minute the session started (month, day and year in the viewing language's order, with the hour and minute), and no Archived line. The card's context size stays beside the time with a tooltip of its own.",
    state: scrollingFocusState,
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `hubSession:${hub1.id}` },
    steps: [(ui) => ui.hoverSessionDates(addIdempotencyKeys(ui), false)],
  },
  {
    id: "focus-archived-time-tooltip",
    group: GROUP,
    category: "normal",
    title: "Archived row dates tooltip",
    description: "The pointer rests on the relative archive time at the end of the Archived bound coordinator row. The tooltip has two lines: Archived above Created, each with the full local date and time; the archive minute is later than the creation minute. The row's context size is hidden in favour of the time.",
    state: archivePreviewTen,
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `hubSession:${previewHub.id}` },
    steps: [(ui) => ui.hoverSessionDates(ui.session(previewCoordinator.title), true)],
  },
  {
    id: "focus-hub-session-long",
    group: GROUP,
    category: "normal",
    title: "Long hub session and project names",
    state: longNameState,
    preferences: { sidebarWidth: 280, sidebarWorkspace: workspace_.id, sidebarFocus: `hubSession:${longHub.id}` },
    description: "A long workspace name clips in the single-line header while the cyan colour dot stays visible immediately after it. The hub session's own card above the list clips its long agent task title and original name without a colour dot; long session names and project headings follow in the list. Hover the clipped workspace name, the card's title or a session heading to run only that text's marquee: after a 600-millisecond initial pause it rests three seconds at the far end, returns in about 200 milliseconds, waits three seconds and runs again, resetting as soon as the pointer leaves. Hovering header controls leaves the workspace name still.",
  },
  {
    id: "focus-hub-session-project-pushing",
    group: GROUP,
    category: "normal",
    title: "Hub session focus, project groups pushing",
    state: pushingGroupsState,
    preferences: { sidebarWidth: 280, sidebarWorkspace: workspace_.id, sidebarFocus: `hubSession:${longHub.id}` },
    description: "Two project headings carry their Git badge with the spinning pushing loader beside the name; Search API, which has no repository status, shows none. At this 280px sidebar Search interface service stays readable beside main and the upward 1. The long project's branch track shrinks while the loader and both counts stay whole. Its actions menu is open on the Git submenu: Push current branch is dimmed with no reason beside it, and the badge's loader explains it. Close the menu and move the pointer away: the plus and actions controls disappear without reserving width, leaving more room for the project name. Hover or focus a heading to reveal them again; a pinned project's unpin control stays visible. Widen the sidebar to see the names and branches regain room.",
    steps: [
      (ui) => ui.press(ui.t("sidebar.project.actions", { name: longProject.name })),
      (ui) => ui.press(ui.t("sidebar.project.git")),
      (ui) => ui.wait(300),
    ],
  },
  {
    id: "focus-project-long",
    group: GROUP,
    category: "normal",
    title: "Project focus with long workspace and project names",
    state: longNameState,
    preferences: { sidebarWidth: 280, sidebarWorkspace: workspace_.id, sidebarFocus: `project:${longProject.id}`, projectFocusIncludeHubSessions: true },
    description: "The two-line header clips both the long workspace name above and the long project name below, each fading at its end. Hover either line to run only that line's marquee and see its tooltip; hovering header controls leaves both still.",
  },
  {
    id: "focus-project-no-sessions",
    group: GROUP,
    category: "normal",
    title: "Project archive preview, exactly ten parents",
    state: projectArchivePreviewTen,
    sessionRecords: { "s-preview-2": "absent" },
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `project:${emptyProject.id}`, projectFocusIncludeHubSessions: true },
    description: "The headings count zero live sessions and ten archived parents, all shown without View all; the Show all project sessions switch is absent even when its saved preference is on. Compact archive rows end in a localized relative archive time, including the archived coordinator with its recorded context size and the session with zero context; hover a time to see both dates written out. Bound archived session 8 has no recorded archive time, so its row leaves the time out. Hover or focus Unused archived draft to see its Delete shortcut before the menu: it has no conversation, so it deletes and moves any native records to the Trash without confirmation, while used rows have only their menu, where Delete still asks. Delete the unused draft or reopen a row, then archive it again: the remaining rows slide into place.",
  },
  {
    id: "focus-archived-session-menu",
    group: GROUP,
    category: "normal",
    title: "Archived session actions",
    state: archivePreviewTen,
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `hubSession:${previewHub.id}` },
    nativeApps: ["claude"],
    description: "The headings count zero live sessions and ten directly bound archived parents, all shown without View all. The menu opens with Reopen and Open in Claude app together in one group, then Copy session ID, whose ID shows beneath its label inside the same item, alone in its group, and a destructive Delete closes the menu in a group of its own; there is no Hand off. Processes is a right-panel toggle rather than a session-menu entry. Used archived rows have no Delete shortcut, because deleting needs confirmation. Archived rows have no lock controls. Reopen selects the session and moves it from Archived to Sessions.",
    steps: [(ui) => ui.press(ui.t("sidebar.session.actions", { title: previewCoordinator.title }))],
  },
  {
    id: "focus-project-archive-overflow",
    group: GROUP,
    category: "normal",
    title: "Project archive preview, eleven parents with children",
    state: projectArchivePreviewEleven,
    sessionRecords: { "s-preview-2": "absent" },
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `project:${emptyProject.id}` },
    description: "The heading counts thirteen archived sessions: eleven parents and two hidden children. Ten parent rows precede View all, and the archived coordinator's children appear only in the full archive. Delete the unused draft to bring the eleventh parent into the preview; View all remains while archived children are hidden.",
  },
  {
    id: "focus-workspace-archive-overflow",
    group: GROUP,
    category: "normal",
    title: "Workspace archive preview, eleven parents with children",
    state: archivePreviewEleven,
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `hubSession:${previewHub.id}` },
    description: "The heading counts thirteen bound archived sessions, two of them hidden children. Only ten of the eleven parent rows appear before View all; the full archive keeps children under their archived coordinator.",
  },
  {
    id: "focus-project-empty",
    group: GROUP,
    category: "normal",
    title: "Project with no sessions yet",
    state,
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `project:${freshProject.id}` },
    description: "With no sessions or archive, the Show all project sessions switch is absent. The sidebar keeps one compact clickable empty row and the main area offers New session for the focused project.",
  },
  {
    id: "focus-project-empty-no-agent-added",
    group: GROUP,
    category: "normal",
    title: "Project with no sessions yet, no agent added",
    state: { ...state, settings: { ...settings, added_agents: [] } },
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `project:${freshProject.id}` },
    description: "The sidebar's compact empty row says \"No agent added\" beside a bot glyph with no action, matching the workspace's empty row. The header's \"+\" is disabled, and the main area, under a bot glyph, says no agent is added with an Add agent button instead of offering New session.",
  },
  {
    id: "focus-hub-session-empty",
    group: GROUP,
    category: "normal",
    title: "No bound sessions or switch strip",
    state: state,
    preferences: { sidebarWorkspace: loneWorkspace.id, sidebarFocus: "hubSession:s-lone" },
    description: "No bound sessions appears as a quiet row. The header's plus button opens a project chooser to create a bound session. The main area asks for selection; the focused hub session's own card, fixed above the list, is how to select it, with no switch strip above it. Only hub, Done with nothing bound under it, shows an Archive shortcut before its actions menu, as its row in the main sidebar list does.",
  },
  {
    id: "focus-hub-session-no-projects",
    group: GROUP,
    category: "normal",
    title: "Hub session with no projects",
    state: state,
    preferences: { sidebarWorkspace: projectlessWorkspace.id, sidebarFocus: "hubSession:s-projectless" },
    description: "The sidebar offers Add project as a compact row and keeps New session disabled. The main area asks for selection; the focused hub session's own card remains selectable above the list.",
  },
  {
    id: "focus-hub-session-overflow",
    group: GROUP,
    category: "normal",
    title: "Overflowing hub session strip",
    description: "Archive a hub session from its menu: the remaining markers slide horizontally. Scroll the strip to reveal other sessions without triggering list motion.",
    state: state,
    preferences: { sidebarWorkspace: crowdedWorkspace.id, sidebarFocus: `hubSession:${crowd[5].id}` },
  },
  {
    id: "focus-hub-session-fit",
    group: GROUP,
    category: "normal",
    title: "Hub session strip that fits",
    state: state,
    preferences: { sidebarWorkspace: fittingWorkspace.id, sidebarFocus: "hubSession:s-fitting-a" },
  },
  {
    id: "focus-project-new-session",
    group: GROUP,
    category: "normal",
    title: "New session from project focus",
    state: longNameState,
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `project:${longProject.id}` },
    description: "The dialog references the long mixed-script project in its title and offers no owner choice.",
    steps: [
      (ui) => ui.press(ui.t("sidebar.project.openSession")),
    ],
  },
  {
    id: "focus-workspace-new-session",
    group: GROUP,
    category: "normal",
    title: "New session from workspace focus",
    state: state,
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `hubSession:${longHub.id}` },
    description: "The chosen owner is a fixed line with a long agent task title and original name; it fades and runs as a marquee on hover.",
    steps: [
      (ui) => ui.press(ui.t("sidebar.focus.newSession")),
      (ui) => ui.press(third.name),
    ],
  },
  {
    id: "focus-workspace-new-session-owner-gone",
    group: GROUP,
    category: "exceptional",
    title: "New session from workspace focus, the hub session archived meanwhile",
    state: { ...state, sessions: new Map<string, Session>([...state.sessions!].map(([id, session]) => [id, id === hub1.id ? { ...session, title: "Release coordinator مرحبا 東京 UnbrokenOwnerNameForProductionCompatibilityReview", terminal_title: "Review release readiness مرحبا 東京" } : session])) },
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `hubSession:${hub1.id}` },
    description: "The fixed hub session was archived from another window while New session was open. The dialog itself turns into a failure modal: a danger icon in the header, the title Cannot open a session, a sentence naming the unavailable owner, and OK as its only footer button, which takes focus, with a close button in the header that does what OK does (Escape and a click outside do nothing). The focus view and its New session went with the archived session, so OK hands focus to the sidebar's first control, New hub session, rather than leaving it on the page.",
    steps: [
      (ui) => ui.press(ui.t("sidebar.focus.newSession")),
      (ui) => ui.press(third.name),
      (ui) => ui.archiveSession(hub1.id),
    ],
  },
];
