import { DEFAULT_SETTINGS } from "../../store/defaultSettings";
import { FIXTURE_AGENTS, FIXTURE_PROVIDERS } from "../../fixtures/fixtureProviders";
import type { Ui } from "../../fixtures/interact";
import { sessionAgentLabel, sessionDisplayTitle } from "../../sessions/sessionLabel";
import type { Scenario } from "../scenario";
import { accountOf, SAMPLE, branchItemOf, minutesAgo, processTreeOf, queuedMessage, sessionOf, snapshotState, worktreeItemOf, WINDOWS_MACHINE } from "../../fixtures/builders";
import { WINDOWS_HOST } from "../../test/hosts";

const { workspace: workspace_, web, api, hubSession: hub } = SAMPLE;

// A project session that sits under the hub and takes the whole place along: it owns three sessions,
// one of them archived, and is responsible for two branches, one of them checked out in a worktree.
const coordinator = sessionOf("s-handoff-coordinator", workspace_.id, web.id, "Rework the result ranking", "idle", { bound_to: hub.id, started_at: minutesAgo(50) });
const owned = [
  sessionOf("s-handoff-owned-1", workspace_.id, web.id, "Tidy the changelog", "idle", { bound_to: coordinator.id, started_at: minutesAgo(40) }),
  sessionOf("s-handoff-owned-2", workspace_.id, api.id, "Update the search fixtures", "idle", { bound_to: coordinator.id, started_at: minutesAgo(35) }),
  sessionOf("s-handoff-owned-old", workspace_.id, web.id, "Earlier ranking experiment", "archived", { bound_to: coordinator.id, started_at: minutesAgo(120) }),
];
// A project session bound to no one that owns none and is responsible for no branch: nothing moves.
const bare = sessionOf("s-handoff-bare", workspace_.id, api.id, "Add idempotency keys", "idle", { started_at: minutesAgo(30) });
// What the hub owns besides the coordinator: a live session and an archived one.
// It has a conversation on record, which its agent's desktop application can open although the session is at rest with a process.
const sibling = sessionOf("s-handoff-sibling", workspace_.id, web.id, "Update the dependencies", "idle", {
  bound_to: hub.id,
  agent_session_id: "5c2e9a44-7b0d-4e6f-8a31-0d4b1c7e92aa",
  started_at: minutesAgo(45),
});
// A bound session at work, which a handoff of its owner (`sibling`) does not wait for (it follows the receiving session);
// it can itself still be unbound.
const working = sessionOf("s-handoff-working", workspace_.id, web.id, "Fix the summary layout", "working", { bound_to: sibling.id, started_at: minutesAgo(20) });
// A bound session whose launch has not finished: the menu cannot hand it off or unbind it yet, though it can be archived.
const starting = sessionOf("s-handoff-starting", workspace_.id, web.id, "Set up the search index", "starting", { bound_to: sibling.id, started_at: minutesAgo(1) });
const hubOwned = [
  sibling,
  sessionOf("s-handoff-hub-old", workspace_.id, api.id, "Earlier release check", "archived", { bound_to: hub.id, started_at: minutesAgo(180) }),
];

// Codex has two named accounts beside its default one, which the dialog's joined picker offers.
const settings = {
  ...DEFAULT_SETTINGS,
  added_agents: [...FIXTURE_AGENTS],
  default_clone_dir: "/Users/dev/Projects",
  accounts: [
    accountOf("a-codex-work", "codex", "Work account", "/Users/dev/.codex-work"),
    accountOf("a-codex-personal", "codex", "Personal account", "/Users/dev/.codex-personal"),
  ],
};

const state = snapshotState({
  workspaces: [workspace_],
  projects: [web, api],
  sessions: [hub, coordinator, ...owned, ...hubOwned, bare, working],
  settings,
});

// The session a handoff of `bare` created before archiving the original failed, which the failure names. It carries the
// original's title and, both being idle, is listed after it (it entered the status later), so the original's menu is the first one named so.
const received = sessionOf("s-handoff-received", workspace_.id, api.id, "Add idempotency keys", "idle", { agent: "codex", started_at: minutesAgo(29) });
const receivedState = snapshotState({
  workspaces: [workspace_],
  projects: [web, api],
  sessions: [hub, coordinator, ...owned, ...hubOwned, bare, working, received],
  settings,
});

// The same sessions plus an idle one the user locked, which Hand off and Archive refuse; kept out of `state` so
// the lock mark does not appear in the other scenarios.
const locked = sessionOf("s-handoff-locked", workspace_.id, api.id, "Review the rate limits", "idle", { locked: true, started_at: minutesAgo(25) });
const lockedState = snapshotState({
  workspaces: [workspace_],
  projects: [web, api],
  sessions: [hub, coordinator, ...owned, ...hubOwned, bare, working, locked],
  settings,
});

// The same sessions plus the one still starting, kept out of `state` so it does not appear in the other scenarios.
const startingState = snapshotState({
  workspaces: [workspace_],
  projects: [web, api],
  sessions: [hub, coordinator, ...owned, ...hubOwned, bare, working, starting],
  settings,
});

// Two independent project sessions that left work running in the background, kept out of `state` so they do not appear in
// the other scenarios. `watching` is idle at its prompt with a dev server running, whose menu offers Hand off but not Open
// in the agent's app. `limited` stopped at a usage-limit dialog (shown waiting for the user) with three tasks running,
// which the handoff warning counts.
const watching = sessionOf("s-handoff-watching", workspace_.id, api.id, "Serve the search preview", "idle", {
  background_tasks: [{ id: "task-preview", type: "shell", description: "pnpm dev --port 5173" }],
  started_at: minutesAgo(40),
});
// Idle with only a dev server standing on a port: no work anyone waits on, so its menu gives Open in the agent's app a
// reason of its own, not "Session busy".
const standing = sessionOf("s-handoff-standing", workspace_.id, api.id, "Keep the docs preview up", "idle", {
  background_tasks: [{ id: "task-docs", type: "shell", description: "pnpm docs:dev", command: "pnpm docs:dev --port 4173", standing: true }],
  started_at: minutesAgo(35),
});
const limited = sessionOf("s-handoff-limited", workspace_.id, web.id, "Re-run the ranking benchmarks", "waiting_user", {
  at_usage_limit: true,
  started_at: minutesAgo(55),
  background_tasks: [
    { id: "task-bench", type: "shell", description: "pnpm bench --watch --reporter=verbose" },
    { id: "task-monitor", type: "monitor" },
    { id: "b7c2e91a4f03" },
  ],
});
const backgroundState = snapshotState({
  workspaces: [workspace_],
  projects: [web, api],
  sessions: [hub, coordinator, ...owned, ...hubOwned, bare, working, watching, standing, limited],
  settings,
});

// An independent project session whose status is one a newer daemon sent that this client does not know; kept out of
// `state` so its row does not appear in the other scenarios.
const unknownStatus = sessionOf("s-handoff-unknown", workspace_.id, api.id, "Reindex the archive", "paused_for_review", { started_at: minutesAgo(30) });
const unknownStatusState = snapshotState({
  workspaces: [workspace_],
  projects: [web, api],
  sessions: [hub, coordinator, ...owned, ...hubOwned, working, unknownStatus],
  settings,
});

// A bound session and its owner whose titles run to paragraphs, as a pasted brief does: the unbind confirmation
// names each of them once, and the chips have to wrap inside the dialog.
const longCoordinator = sessionOf(
  "s-unbind-long-coordinator",
  workspace_.id,
  web.id,
  "Rework the result ranking so that exact title matches outrank fuzzy body matches and then re-tune the recency decay and add the per-project boost described in the planning notes and update every search fixture and snapshot that the new ordering changes",
  "idle",
  { bound_to: hub.id, started_at: minutesAgo(50) },
);
const longHub = {
  ...hub,
  title:
    "Release coordinator for the search overhaul that keeps the ranking and indexing and autocomplete work in step and hands the finished branches to review one at a time and reports anything that blocks the Friday cut",
};
const longTitleState = snapshotState({ workspaces: [workspace_], projects: [web, api], sessions: [longHub, longCoordinator], settings });

// A project session that has stopped (interrupted) with its conversation on record, which its agent's desktop
// application can open; kept out of `state` so it does not appear in the other scenarios.
const stopped = sessionOf("s-handoff-stopped", workspace_.id, api.id, "Migrate the search index", "interrupted", {
  agent_session_id: "0b1f6c7e-5d1a-4c52-9a77-3f0d2f9a1c10",
  started_at: minutesAgo(70),
});
const stoppedState = snapshotState({
  workspaces: [workspace_],
  projects: [web, api],
  sessions: [hub, coordinator, ...owned, ...hubOwned, bare, working, stopped],
  settings,
});
// An idle project session at its prompt with a conversation on record, the dev server and the watcher it started still
// running, and a worker bound to it that is at work: opening it in its agent's application archives it with the worker,
// so the confirmation lists the worker and the processes first. Kept out of `state` so it does not appear in the other
// scenarios.
const resting = sessionOf("s-handoff-resting", workspace_.id, web.id, "Preview the ranking change", "idle", {
  agent_session_id: "e3a8d1f0-2c64-4b9e-9f57-6a0c8b21d4e7",
  started_at: minutesAgo(60),
});
const restingWorker = sessionOf("s-handoff-resting-worker", workspace_.id, web.id, "Check the ranking fixtures", "working", { bound_to: resting.id, role: "worker", started_at: minutesAgo(20) });
const restingState = snapshotState({
  workspaces: [workspace_],
  projects: [web, api],
  sessions: [hub, coordinator, ...owned, ...hubOwned, bare, working, resting, restingWorker],
  settings,
  messageQueues: { [restingWorker.id]: [queuedMessage({ id: "q-ranking", text: "Check the tie breakers too." })] },
});
const restingTrees = [
  processTreeOf("700:1", resting, "pnpm dev --port 5173", 45, { process_count: 3, memory_bytes: 142_000_000, ports: [5173] }),
  processTreeOf("701:1", resting, "vitest --watch --reporter=dot", 30, { process_count: 2, memory_bytes: 96_000_000 }),
];
// An independent project session beside what could own it: two hub sessions, and two running coordinators of its
// project. One coordinator has a long title to show how it fits in the picker and the confirmation.
// The other project and the worker give both kinds of ineligible session a row in the sidebar.
const bindable = sessionOf("s-bind-free", workspace_.id, api.id, "Add idempotency keys", "waiting_user", { started_at: minutesAgo(30) });
const bindHubSessions = [
  hub,
  sessionOf("s-bind-hub-codex", workspace_.id, undefined, "Release coordinator", "working", { agent: "codex", ordinal: 2, colour: "blue", started_at: minutesAgo(70) }),
];
const longBindCoordinator = sessionOf(
  "s-bind-coordinator-long",
  workspace_.id,
  api.id,
  "Migrate every endpoint to the new pagination scheme and update the clients, the fixtures and the documentation",
  "working",
  { agent: "codex", account_id: "a-codex-work", started_at: minutesAgo(20) },
);
const bindCoordinators = [
  sessionOf("s-bind-coordinator", workspace_.id, api.id, "Rework the search index", "idle", { bound_to: hub.id, role: "coordinator", started_at: minutesAgo(50) }),
  longBindCoordinator,
];
const bindExcluded = [
  sessionOf("s-bind-worker", workspace_.id, api.id, "Update the search fixtures", "idle", { bound_to: "s-bind-coordinator", started_at: minutesAgo(40) }),
  sessionOf("s-bind-other-project", workspace_.id, web.id, "Tidy the changelog", "idle", { started_at: minutesAgo(35) }),
];
const bindState = snapshotState({
  workspaces: [workspace_],
  projects: [web, api],
  sessions: [...bindHubSessions, ...bindCoordinators, ...bindExcluded, bindable],
  settings,
});
// No running hub session and no other coordinator: nothing can own the session.
const bindNoneState = snapshotState({ workspaces: [workspace_], projects: [web, api], sessions: [bindable], settings });

const GROUP = "Sidebar sessions";

const openMenu = (title: string) => (ui: Ui) => ui.press(ui.t("sidebar.session.actions", { title }));
const openHandoff = (title: string) => [
  openMenu(title),
  (ui: Ui) => ui.press(ui.t("sidebar.session.handoff")),
];
const openBind = [
  openMenu(bindable.title),
  (ui: Ui) => ui.pressMenuItem(ui.t("sidebar.session.bind")),
];
const openUnbind = (title: string) => [
  openMenu(title),
  (ui: Ui) => ui.press(ui.t("sidebar.session.unbind")),
];
// The dialog's confirming button, pressed once the dialog is up.
const confirmHandoff = (title: string) => [...openHandoff(title), (ui: Ui) => ui.confirm()];

const coordinatorBranches = [
  branchItemOf(web, coordinator, "feat/ranking-rework"),
  worktreeItemOf(web, coordinator, "feat/ranking-weights", "/Users/dev/worktrees/website-ranking-weights"),
];

export const handoffScenarios: Scenario[] = [
  {
    id: "sidebar-session-menu-handoff",
    group: GROUP,
    category: "normal",
    title: "Menu of an idle project session, Hand off offered",
    description: "The selected project session's menu offers Focus mode beside Lock and Pin, showing the current global shortcut rather than a single-letter key. Choosing it enters Hub's focus mode, since the session is bound to Hub. Dividers separate that group, Copy session ID, the account and binding actions, Rename, and Archive, with no group headings. Copy session ID has its own group, with the ID in smaller muted monospace text beneath its label inside the same clickable item. Change model, with a chip icon, is enabled and leads the account and binding actions, directly before Hand off. Hand off, which is enabled, has Unbind directly after it, then a divider, then Rename, then a divider, then Archive; Unbind is offered because Hub owns the session. Unbind opens a confirmation first (see the Unbind session dialog); the session keeps its binding badge, the dot in Hub's colour, until that is confirmed.",
    state,
    steps: [(ui) => ui.press(ui.session(coordinator.title)), openMenu(coordinator.title)],
  },
  {
    id: "sidebar-session-menu-windows",
    group: GROUP,
    category: "normal",
    title: "Menu of a project session on Windows",
    description: "The selected project session's menu offers Focus mode with the global shortcut written as text key caps, Ctrl, Alt and →, in place of the symbols of an Apple keyboard. The caps are wider than the symbols: look that the menu's width holds them beside the label and that no item's label is cut. Choose Spanish, Italian or Russian with the language control to see the longest labels (\"Modo de concentración\", \"Modalità concentrazione\", \"Режим фокусирования\") fit, and Arabic to see the caps keep their writing order with a gap between them.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api], sessions: [bare], ...WINDOWS_MACHINE }),
    host: WINDOWS_HOST,
    steps: [(ui) => ui.press(ui.session(bare.title)), openMenu(bare.title)],
  },
  {
    id: "sidebar-session-menu-unbound",
    group: GROUP,
    category: "normal",
    title: "Menu of an unbound project session",
    description: "The selected independent project session's Focus mode entry shows the current global shortcut and enters Search API's focus mode. Bind to sits after Hand off, with a link icon. It opens the Bind session picker. A divider separates these actions from Rename.",
    state,
    steps: [(ui) => ui.press(ui.session(bare.title)), openMenu(bare.title)],
  },
  {
    id: "sidebar-session-menu-bind",
    group: GROUP,
    category: "normal",
    title: "Choose a session to bind to",
    description: "The Bind session picker has a search field above the Hub sessions and Project sessions groups. Each group shows eligible owners newest first. The rows show the session title, agent icon, and agent and account names. The long project session title fades at the edge of its row. Search matches titles and agent or account names. Choosing a row opens the binding confirmation.",
    state: bindState,
    steps: openBind,
  },
  {
    id: "dialog-bind-session",
    group: GROUP,
    category: "normal",
    title: "Confirm binding to a project session",
    description: "The confirmation names the session and its proposed owner, and explains that the session will lose the ability to start and manage other sessions and that its report pages will be withdrawn. The owner's long title wraps inside the confirmation. Cancel returns to the picker. Bind applies the choice.",
    state: bindState,
    steps: [
      ...openBind,
      (ui) => ui.press(ui.t("sidebar.session.bindOwnerName", {
        title: sessionDisplayTitle(ui.t, longBindCoordinator),
        agent: sessionAgentLabel(ui.t, FIXTURE_PROVIDERS, longBindCoordinator, settings.accounts, settings.default_account_names),
      })),
    ],
  },
  {
    id: "sidebar-session-menu-bind-none",
    group: GROUP,
    category: "normal",
    title: "Bind session picker with no eligible owners",
    description: "The Bind session picker keeps its search field visible and shows No possible owners below it. There are no group headings or selectable rows.",
    state: bindNoneState,
    steps: openBind,
  },
  {
    id: "sidebar-hub-session-menu-handoff",
    group: GROUP,
    category: "normal",
    title: "Menu of an idle hub session, Hand off offered",
    description: "Dividers separate Lock and Pin, Colour, Copy session ID, Hand off, Rename, and Archive, with Copy session ID in its own group and no group headings. Colour is its own group after Lock and Pin. Rename sits immediately above Archive, with a divider between them. This hub session is not selected, so its menu has no Focus mode entry. Hand off is enabled. A hub session is never bound and never bound to an owner, so there is neither Unbind nor Bind to.",
    state,
    steps: [openMenu(hub.title)],
  },
  {
    id: "sidebar-session-menu-starting",
    group: GROUP,
    category: "normal",
    title: "Menu of a bound session that is still starting, Hand off and Unbind disabled",
    description: "Change model, Hand off and Unbind are all greyed out with no reason under their names, since the session is only briefly unavailable, where a busy session would say \"Session busy\" under Hand off; Archive stays available.",
    state: startingState,
    steps: [openMenu(starting.title)],
  },
  {
    id: "sidebar-session-menu-open-in-app",
    group: GROUP,
    category: "normal",
    title: "Menu of a stopped session, Open in the agent's app with a note",
    description: "The menu of an interrupted session offers Open in Claude app, with the window icon and the W shortcut, directly after Hand off. The item is enabled, and under its label a short muted line, \"The agent's app may not see this conversation\", warns that the default directory the app reads lacks the conversation's latest record; the line only warns, and the item still opens the app. Without the line the item is a single row like its neighbours.",
    state: stoppedState,
    nativeApps: ["claude", "codex"],
    nativeAppsUnseen: [stopped.id],
    steps: [openMenu(stopped.title)],
  },
  {
    id: "sidebar-session-menu-unknown-status",
    group: GROUP,
    category: "exceptional",
    title: "Menu of a session with a status this client does not know",
    description: "The row reads Status unknown with the muted dashed empty circle. Its menu keeps Lock, Pin, Copy session ID, Rename and Archive, but offers no Change model, Switch account, Hand off, Open in app, Bind to or Unbind, since nothing that depends on the session's status is offered for one the client cannot name.",
    state: unknownStatusState,
    steps: [openMenu(unknownStatus.title)],
  },
  {
    id: "sidebar-session-menu-open-in-app-standing",
    group: GROUP,
    category: "normal",
    title: "Menu of an idle session with only a server running, Open in the agent's app disabled",
    description: "Open in Claude app is greyed out with \"Running in the background\" on a short line under the label, not \"Session busy\", since the session is idle and only a server it started stands on a port: opening it in the agent's app would stop that server. Hand off is enabled. The menu of Serve the search preview has the same single disabled action with the shorter reason “Session busy”.",
    state: backgroundState,
    nativeApps: ["claude", "codex"],
    steps: [openMenu(standing.title)],
  },
  {
    id: "sidebar-session-menu-open-in-app-working",
    group: GROUP,
    category: "normal",
    title: "Menu of a session at work, Open in the agent's app disabled",
    description: "Open in Claude app is greyed out with \"Session busy\" on a short line under the label, in place of a description, and Hand off says the same. Look at how much room the two reason lines take in the menu.",
    state,
    nativeApps: ["claude", "codex"],
    steps: [openMenu(working.title)],
  },
  {
    id: "sidebar-session-menu-handoff-locked",
    group: GROUP,
    category: "normal",
    title: "Menu of a locked session, Hand off disabled",
    description: "Hand off and Archive are both greyed out with \"Session locked\" under their names although the session is idle; Archive shows the reason in place of its menu shortcut. Unlock stays available. A session that is busy (\"Session busy\") or has no other agent to hand off to (\"No other agent\") greys Hand off the same way, with its own reason.",
    state: lockedState,
    steps: [openMenu(locked.title)],
  },
  {
    id: "dialog-handoff",
    group: GROUP,
    category: "normal",
    title: "Hand off a project session with everything that moves",
    description: "All three lines of Moves to the new session: two branches, three sessions (archived ones counted) and the place under Hub. The Hand off to field opens on Codex, the first other agent, and offers its three accounts in one picker beside the agent. Advanced is open, with Model and Reasoning effort on the agent's own setting and, under them, Claude compatibility, the switch Codex has, reading Same as project followed by a grey Off badge.",
    state,
    sessionBranches: coordinatorBranches,
    steps: [...openHandoff(coordinator.title), (ui) => ui.press(ui.t("dialog.agentSettings.advanced"))],
  },
  {
    id: "dialog-handoff-background-tasks",
    group: GROUP,
    category: "normal",
    title: "Hand off a session at its usage limit with background tasks running",
    description: "Under the opening sentence, a warning alert titled \"Background tasks may stop\" says the session has 3 background tasks running, which may end when it is handed off, and that the new session is told of them; the tasks themselves are not listed. The Moves to the new session lines follow. The same warning stands under the question of a handoff the owner requests, for a session with background tasks.",
    state: backgroundState,
    steps: openHandoff(limited.title),
  },
  {
    id: "dialog-handoff-hub-session",
    group: GROUP,
    category: "normal",
    title: "Hand off a hub session",
    description: "A hub session is responsible for no branches and reports to no one, so the only line is the three sessions it owns, an archived one included, and nothing says it is checking branches. A session that moves nothing has a single line too, starting with Nothing.",
    state,
    steps: openHandoff(hub.title),
  },
  {
    id: "dialog-handoff-checking",
    group: GROUP,
    category: "normal",
    title: "Hand off while the branches are being checked",
    description: "Checking which branches it is responsible for… stands among the lines already known, the sessions and the place under Hub. The branch line joins them once the inspection answers.",
    state,
    sessionBranches: "pending",
    steps: openHandoff(coordinator.title),
  },
  {
    id: "dialog-handoff-branches-failed",
    group: GROUP,
    category: "exceptional",
    title: "Hand off when the branches could not be checked",
    description: "A small danger mark sits right after the \"Moves to the new session\" heading; there is no Alert under the list. The sessions and the place under Hub are listed as usual, and the failure is not read as none, so there is no Nothing line.",
    state,
    sessionBranches: { code: "internal_error", params: { detail: "git could not be run" }, message: "git could not be run" },
    steps: openHandoff(coordinator.title),
  },
  {
    id: "dialog-handoff-branches-failed-details",
    group: GROUP,
    category: "exceptional",
    title: "Hand off when the branches could not be checked, mark opened",
    description: "The danger mark after the heading is hovered, and its popover says \"Could not check which branches it is responsible for.\", then the application's generic sentence about it, the daemon's raw message under that, and Try again.",
    state,
    sessionBranches: { code: "internal_error", params: { detail: "git could not be run" }, message: "git could not be run" },
    steps: [...openHandoff(coordinator.title), (ui) => ui.hoverStatusMark(ui.t("dialog.handoff.movesBranchesFailed.mark"))],
  },
  {
    id: "dialog-handoff-branches-no-git",
    group: GROUP,
    category: "exceptional",
    title: "Hand off when the branches could not be checked, Git missing, mark opened",
    description: "The danger mark after the heading is hovered, and its popover says \"Could not check which branches it is responsible for.\", then the sentence that Git is not installed or not on PATH and the remedy to install it where sessions run and try again, with no raw message, and Download Git (external-link icon) then Try again.",
    state,
    sessionBranches: { code: "binary_not_found", params: { binary: "git" }, message: "git was not found on the login shell's PATH" },
    steps: [...openHandoff(coordinator.title), (ui) => ui.hoverStatusMark(ui.t("dialog.handoff.movesBranchesFailed.mark"))],
  },
  {
    id: "dialog-handoff-no-agent",
    group: GROUP,
    category: "exceptional",
    title: "Hand off dialog open as the other agents go missing",
    description: "Reached only when the agents change under an open dialog (the menu's Hand off is disabled without another agent): Codex and Grok Build stop being installed meanwhile. The dialog itself turns into a failure modal: a danger icon in the header, the title Cannot hand off the session, a sentence saying no other agent can take the session over, and OK as its only footer button, with a close button in the header that does what OK does (Escape and a click outside do nothing). No second dialog opens over it.",
    state,
    steps: [...openHandoff(bare.title), (ui) => ui.setAgents({ installed: ["claude"] })],
  },
  {
    id: "dialog-unbind-session",
    group: GROUP,
    category: "normal",
    title: "Unbind a session from its live owner",
    description: "A warning confirmation titled Unbind session, with the warning icon leading its header, then Cancel and the primary Unbind. Both titles here are paragraph-long, and each appears once, as a chip that wraps inside the dialog: one paragraph that runs on from the first sentence into the next (the session will no longer report to the owner; it will answer only to you, until it binds itself to an owner or you bind it to one again), then a separate paragraph of consequences (the owner can no longer instruct it, archive it or give it to another owner, and archiving the owner will not archive it; the two can still send each other messages). All body text is in the foreground colour, none of it muted.",
    state: longTitleState,
    steps: openUnbind(longCoordinator.title),
  },
  {
    id: "dialog-unbind-session-changing",
    group: GROUP,
    category: "exceptional",
    title: "Unbind refused while the session is changing",
    description: "Unbind was confirmed and refused because the session is being started, handed off or otherwise changing. An error alert titled \"Could not unbind the session\", with OK alone, says the session is changing so its owner cannot change right now, then the line on waiting for its current turn or operation before retrying; it shows no session ID, raw daemon text, Report issue or Error details. The Unbind session confirmation lies fully hidden beneath it and shows again, still open, once OK is pressed. A refusal because the owner is changing, or because the session got another owner meanwhile, reads alike.",
    state,
    sessionReleaseError: {
      code: "session_changing",
      params: { session: coordinator.id },
      message: `\`${coordinator.id}\` is being started, resumed, handed off, switched to another account, having its branches transferred or having its owner changed, so its owner cannot change now: look again once that is done`,
    },
    steps: [...openUnbind(coordinator.title), (ui) => ui.confirm()],
  },
  {
    id: "sidebar-session-open-in-app-failed",
    group: GROUP,
    category: "exceptional",
    title: "Open in the agent's app refused",
    description: "Open in Claude app was chosen from the menu of a stopped session and confirmed (the daemon archives it and opens the agent's app), but the daemon could not open the app. An error alert titled \"Could not open the agent's app\", with OK alone, names the session and its project, says that the app may not be installed, may not have started, or has no conversation to open, then, on the line after it, to see the details for the cause and try again; the daemon's own reason (here that the application is not installed) is only under Error details, open here.",
    state: stoppedState,
    nativeApps: ["claude"],
    sessionAppOpenError: {
      code: "native_app_unavailable",
      params: { detail: "the Claude application is not installed" },
      message: "The application could not be opened: the Claude application is not installed",
    },
    steps: [openMenu(stopped.title), (ui) => ui.press(ui.t("provider.claude.openInApp")), (ui) => ui.confirm(), (ui) => ui.press(ui.t("error.diagnostics"))],
  },
  {
    id: "dialog-open-session-in-app",
    group: GROUP,
    category: "normal",
    title: "Open an idle session with a bound session and background processes in the agent's app",
    description: "Open in Claude app names the session and explains that archiving keeps its branches and worktrees. Archived with it (1) lists the bound worker. Between that list and Background processes, Queued messages warns that the worker's message will be discarded and shows its excerpt as a single bullet. Both processes are checked for stopping, with their commands as labels and the total below them. The confirmation button reads Open in Claude app.",
    state: restingState,
    nativeApps: ["claude", "codex"],
    processes: { trees: restingTrees },
    steps: [openMenu(resting.title), (ui) => ui.press(ui.t("provider.claude.openInApp"))],
  },
  {
    id: "dialog-handoff-pending",
    group: GROUP,
    category: "normal",
    title: "Hand off request running",
    description: "Hand off shows its pending spinner ahead of the label while the daemon works, and the dialog stays open: its Cancel and close button are disabled, and Escape and a click outside do nothing.",
    state,
    sessionHandoffs: { [hub.id]: "pending" },
    steps: confirmHandoff(hub.title),
  },
  {
    id: "dialog-handoff-session-working",
    group: GROUP,
    category: "exceptional",
    title: "Hand off refused, the session is mid-turn",
    description: "The daemon found the session in the middle of a turn after the window listed it as idle. The alert says the session is still working or waiting for the user and to try again once it is waiting for instructions, and the dialog stays behind it for another try. A session archived meanwhile is refused in the same alert.",
    state,
    sessionHandoffs: {
      [bare.id]: { code: "session_working", params: { session: bare.id }, message: "The session is in the middle of a turn" },
    },
    steps: confirmHandoff(bare.title),
  },
  {
    id: "dialog-handoff-archive-failed",
    group: GROUP,
    category: "exceptional",
    title: "Hand off done, archiving the original failed on the application's data",
    description: "The handoff counts as done: the dialog has closed and the new session (the receiving one) is selected in the sidebar and open in the main area, with the original still listed. Over it, an error alert titled \"Could not finish the handoff\": the work was handed off to the new session (a chip), but archiving the original failed, and the cause the sentence ends with is \"The app could not read or write its own data.\" Then the remedy for the application's data folder (writable, its disk available, access granted in system privacy settings) with no step to retry, and a line saying the original session is still open and is to be archived by the person once this is resolved. SQLite's text is only in the Error details disclosure, open here.",
    state: receivedState,
    sessionHandoffs: {
      [bare.id]: {
        code: "handoff_archive_failed",
        params: {
          receiving_session: received.id,
          reason: "The app could not read or write its own data: attempt to write a readonly database: Error code 1544: SQLITE_READONLY_DIRECTORY",
          reason_code: "store_write_failed",
          cause: "access",
          detail: "attempt to write a readonly database: Error code 1544: SQLITE_READONLY_DIRECTORY",
        },
        message: `the work was handed off to ${received.id}, but archiving the original session failed: The app could not read or write its own data: attempt to write a readonly database: Error code 1544: SQLITE_READONLY_DIRECTORY`,
      },
    },
    steps: [...confirmHandoff(bare.title), (ui) => ui.press(ui.t("error.diagnostics"))],
  },
];
