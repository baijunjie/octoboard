import { DEFAULT_SETTINGS } from "../../store/defaultSettings";
import { type Account, type AccountQuota, type AccountSharing, type Settings } from "../../protocol";
import { DEFAULT_ACCOUNT_NAME } from "../../accounts/defaultAccount";
import { FIXTURE_AGENTS } from "../../fixtures/fixtureProviders";
import type { SessionRequest } from "../../store";
import type { Scenario } from "../scenario";
import { accountOf, SAMPLE, workspaceOf, failureTitle, projectOf, sessionOf, snapshotState, broadcastErrorNotification, sessionNoticeNotification, standingNoticeOf } from "../../fixtures/builders";
import { quotaOf, quotaWindow } from "../../fixtures/quotas";
import { scheduledTaskOf } from "../../fixtures/scheduledTaskBuilders";
import { SHELL_TIMEOUT } from "./shellTimeout";

const TRUST = "Trust prompts and toasts";

// Git's own multi-line refusal, as `failed` carries it.
const GIT_REFUSAL = [
  "error: cannot delete branch 'fix/rename-index' used by worktree at '/Users/dev/worktrees/search-api-rename-index'",
  "hint: to remove it, first remove the worktree with git worktree remove, then run git branch -D fix/rename-index again once nothing else holds the branch",
].join("\n");

// What the daemon says in English of a worktree it kept for want of knowing whether it is or holds another project's
// folder; the UI words that itself from `cause` and shows none of this.
const FOLDER_UNKNOWN_DETAIL = "whether it is or holds another project's folder could not be told";

// The same for a worktree kept because it is the home folder, the root of a disk or holds the app's own data; the UI
// words that from `cause` as well and shows none of this.
const PROTECTED_FOLDER_DETAIL = "it is the home folder, the root of a disk or a folder holding the app's data";

const { workspace: workspace_, web, api } = SAMPLE;
// A session of each of the other two agents, for the prompts and notices that name the agent.
const codexSession = sessionOf("s-api-codex", workspace_.id, api.id, "Review the retry logic", "working", {
  agent: "codex",
});
const grokProject = projectOf("p-grok-home", workspace_.id, "Home", { path: "/Users/dev" });
const grokSession = sessionOf("s-web-grok", workspace_.id, grokProject.id, "Tidy the stylesheet", "working", { agent: "grok" });
const sessions = [...SAMPLE.sessions, codexSession, grokSession];
// A draft a person was typing when the app cleared it: more lines than fit under the block's 40% height cap, a URL with
// no spaces that is wider than the dialog (its line must wrap anyway), a collapsed-paste placeholder as Claude Code
// shows one, and Chinese text.
const LONG_DRAFT = [
  "远程的菜单栏图标中",
  "还没有改完的那一行",
  "[Pasted text #1 +24 lines]",
  "Next steps once the export is merged:",
  ...Array.from({ length: 16 }, (_, index) => `${index + 1}. 检查第 ${index + 1} 项设置是否同步到所有已打开的会话`),
  "Reference: https://example.com/projects/octoboard/reviews/summary-layout/overflow-cases?tab=remaining&filter=unresolved&sort=updated-descending",
].join("\n");
const LONG_TITLE_WORD = "ProductionDeploymentCompatibilityRollbackReadinessChecklist";
// A project session whose title is far longer than the others', with a word that cannot break.
const longTitled = sessionOf("s-web-long", workspace_.id, web.id, `Reconcile the summary layout with the ${LONG_TITLE_WORD} export and review the remaining overflow cases`, "idle");
const trustSessions = sessions.filter((session) => session.id !== "s-api-1").map((session) =>
  ["s-web-1", codexSession.id, grokSession.id].includes(session.id)
    ? { ...session, status: "waiting_user" as const }
    : session,
);
const requestingWorkspace = workspaceOf("c-requester", "Release coordination");
// A linked worktree of the Search API repository, which Octoboard has as a project of its own.
const worktreeProject = projectOf("p-api-experiments", workspace_.id, "Search API experiments");

/** What `requestOf` takes of one kind of request: all of it but what the daemon always sends and the scenarios rarely
 * vary, with the branches optional. Distributed over the kinds, so each action asks for exactly its own fields. */
type RequestFields<Request> = Request extends unknown
  ? Omit<Request, "requestId" | "branches" | "requestedAt"> & { branches?: string[] }
  : never;

/** A session request as the store holds it for what the daemon sent: the fields every request carries are set, and
 * `fields` gives the rest, which the contract requires per action (a request that starts a session carries no target,
 * owner, conversation or account, and no archived owners). */
const requestOf = (fields: RequestFields<SessionRequest>): SessionRequest => ({
  requestId: "r-1",
  branches: [],
  requestedAt: 1,
  ...fields,
});

// The accounts the requests that resume a conversation name: Work, and Client, whose last sharing change did not finish.
const accounts: Account[] = [
  accountOf("a-work", "claude", "Work", "/Users/dev/.claude-work"),
  accountOf("a-client", "claude", "Client", "/Users/dev/.claude-client", { share_default_config_incomplete: true }),
];
const resumeSettings: Settings = {
  ...DEFAULT_SETTINGS,
  added_agents: [...FIXTURE_AGENTS],
  default_clone_dir: "/Users/dev/Projects",
  accounts,
};
const onAccount = (account: Account) => ({ account_id: account.id, config_dir: account.config_dir });

// Sessions a request to reopen or resume names: an archived one that reports to an archived hub session, an
// interrupted one on Work, an archived one on Client, and a chain whose names have no break opportunity: the target and
// its owner are project sessions of Search API, the owner a bound coordinator that reports to an archived hub
// session.
const archivedOwner = sessionOf("s-owner-archived", workspace_.id, undefined, "Release coordinator", "archived");
const reopenTarget = sessionOf("s-reopen-target", workspace_.id, api.id, "Add idempotency keys", "archived", { bound_to: archivedOwner.id });
const resumeTarget = sessionOf("s-resume-target", workspace_.id, web.id, "Port the importer to the new parser", "interrupted", onAccount(accounts[0]));
const incompleteTarget = sessionOf("s-reopen-client", workspace_.id, web.id, "Verify the migration", "archived", onAccount(accounts[1]));
const LONG_NAME = "Review-the-release-readiness-checklist-for-the-production-deployment-compatibility-and-rollback-plan";
const longTop = sessionOf("s-owner-top", workspace_.id, undefined, `${LONG_NAME}-coordinator`, "archived");
const longOwner = sessionOf("s-owner-long", workspace_.id, api.id, `${LONG_NAME}-owner`, "archived", { bound_to: longTop.id });
const longTarget = sessionOf("s-reopen-long", workspace_.id, api.id, `${LONG_NAME}-worker`, "archived", { bound_to: longOwner.id });
const resumeSessions = [...sessions, archivedOwner, reopenTarget, resumeTarget, incompleteTarget, longTop, longOwner, longTarget];
const waiting = (id: string) => (session: (typeof sessions)[number]) => session.id === id ? { ...session, status: "waiting_user" as const } : session;
const resumeState = (requesting: string, request: SessionRequest, settings?: Settings) => snapshotState({
  workspaces: [workspace_],
  projects: [web, api, grokProject],
  sessions: resumeSessions.map(waiting(requesting)),
  sessionRequests: [request],
  settings,
});

// Requests to switch or hand off a session the requester owns: the hub session asks about Verify the migration, a
// Claude Code session of Website bound to it and running on the default account, mid-turn for a switch and idle for a
// handoff, which the daemon refuses while the session works. Claude Code has Work (its session window used up),
// Personal (quota left) and Client (its sharing change is running in some scenarios, unfinished in another), Codex has
// Team.
const ownedSession = sessionOf("s-owned-session", workspace_.id, web.id, "Verify the migration", "working", { bound_to: SAMPLE.hubSession.id });
const idleOwnedSession = { ...ownedSession, status: "idle" as const };
// The same session idle with a dev server it left running, which a handoff warns may stop.
const watchingOwnedSession = { ...idleOwnedSession, background_tasks: [{ id: "task-preview", type: "shell", description: "pnpm dev --port 5173" }] };
const startingOwnedSession = { ...ownedSession, status: "starting" as const };
const archivedOwnedSession = { ...ownedSession, status: "archived" as const };
const moveAccounts: Account[] = [
  accountOf("a-work", "claude", "Work", "/Users/dev/.claude-work"),
  accountOf("a-personal", "claude", "Personal", "/Users/dev/.claude-personal"),
  accountOf("a-client", "claude", "Client", "/Users/dev/.claude-client"),
  accountOf("a-team", "codex", "Team", "/Users/dev/.codex-team"),
];
const moveQuotas: AccountQuota[] = [
  quotaOf("claude", null, "max", [quotaWindow("session", 22, 190), quotaWindow("weekly", 41, 3 * 24 * 60 + 4 * 60)]),
  quotaOf("claude", "a-work", "pro", [quotaWindow("session", 100, 125), quotaWindow("weekly", 63, 2 * 24 * 60 + 5 * 60)]),
  quotaOf("claude", "a-personal", "pro", [quotaWindow("session", 36, 40), quotaWindow("weekly", 48, 24 * 60 + 90)]),
  quotaOf("codex", null, "plus", [quotaWindow("session", 20, 95), quotaWindow("weekly", 52, 5 * 24 * 60)]),
  quotaOf("codex", "a-team", "pro", [quotaWindow("session", 30, 200), quotaWindow("weekly", 41, 3 * 24 * 60 + 60)]),
];
const moveState = (request: SessionRequest, options: { target?: typeof ownedSession; accountSharing?: AccountSharing[]; accounts?: Account[]; quotas?: AccountQuota[] } = {}) => snapshotState({
  workspaces: [workspace_],
  projects: [web, api, grokProject],
  sessions: [...sessions.map(waiting(SAMPLE.hubSession.id)), options.target ?? ownedSession],
  sessionRequests: [request],
  settings: { ...resumeSettings, accounts: options.accounts ?? moveAccounts },
  accountQuotas: options.quotas ?? moveQuotas,
  accountSharing: options.accountSharing,
});
// The daemon names the target's own project in a request, whichever session asks.
const switchRequestTo = (account: string | null) => requestOf({
  action: "switch",
  session: SAMPLE.hubSession.id,
  kind: "project",
  workspace: workspace_.id,
  project: web.id,
  agent: "claude",
  target: ownedSession.id,
  account,
});
const handoffRequestOn = (account: string) => requestOf({
  action: "handoff",
  session: SAMPLE.hubSession.id,
  kind: "project",
  workspace: workspace_.id,
  project: web.id,
  agent: "codex",
  target: ownedSession.id,
  account,
  model: "gpt-5.6-sol",
  effort: "high",
  compatibility: { claude_compatibility: true },
});
const handoffRequest = handoffRequestOn("a-team");
// The quotas with Team's session window used up.
const teamUsedUpQuotas = moveQuotas.map((quota) => quota.account === "a-team" ? quotaOf("codex", "a-team", "pro", [quotaWindow("session", 100, 125), quotaWindow("weekly", 41, 3 * 24 * 60 + 60)]) : quota);

// Requests to create, change or delete a scheduled task, asked by a session of Website (or Search API, for the delete)
// while it waits. The window knows the one task the update and the delete name, Weekly dependency review of Website,
// which the daemon lists once connected.
const taskState = (request: SessionRequest, requester = "s-web-1") => snapshotState({
  workspaces: [workspace_],
  projects: [web, api, grokProject],
  sessions: sessions.map(waiting(requester)),
  sessionRequests: [request],
  settings: { ...resumeSettings, accounts: moveAccounts },
});
const existingTask = scheduledTaskOf("t-deps", workspace_.id, {
  project_id: web.id,
  launch: { title: "Weekly dependency review", agent: "claude", compatibility: {}, bound_to: SAMPLE.hubSession.id },
  prompt: "Review the open dependency updates and open a pull request for the safe ones.",
  schedule: { kind: "weekly", time: { hour: 9, minute: 30 }, days: ["monday", "wednesday", "friday"] },
});
const TASK_PROMPT = [
  "Check every service in the monorepo for dependencies with a newer major version or an advisory against them.",
  "Open one pull request per team for the upgrades that need no code change.",
  "Comment on the audit issue for the ones that do, naming the breaking change and a suggested owner.",
].join("\n");
// A brief long enough to need scrolling in the block it is shown in: many short lines and one with no break opportunity.
const LONG_BRIEF = [
  "Context: the importer rewrite is merged, but the ranking fixtures still assume the old parser.",
  ...Array.from({ length: 24 }, (_, index) => `${index + 1}. Re-run the ranking fixture for the ${index % 2 === 0 ? "search" : "suggestion"} index shard ${index + 1} and compare it with the saved baseline.`),
  "Baseline: https://example.com/projects/octoboard/ranking/baselines/importer-rewrite/fixtures/search-and-suggestion-shards?compare=previous&sort=shard-ascending",
].join("\n");

// The states of the scenarios on an account whose last sharing change did not finish: Client, reopening Verify the
// migration on it, and a switch to it.
const reopenOnIncompleteAccount = resumeState("s-api-1", requestOf({
  session: "s-api-1",
  action: "reopen",
  kind: "project",
  workspace: workspace_.id,
  project: web.id,
  agent: "claude",
  target: incompleteTarget.id,
  reopenedOwners: [],
}), resumeSettings);
const switchToIncompleteAccount = moveState(switchRequestTo("a-client"), { accounts: moveAccounts.map((account) => account.id === "a-client" ? { ...account, share_default_config_incomplete: true } : account) });

const antigravitySession = sessionOf("s-web-antigravity", workspace_.id, web.id, "Review the build output", "idle", { agent: "antigravity" });
const antigravityNoticeState = snapshotState({ workspaces: [workspace_], projects: [web], sessions: [antigravitySession] });
const antigravityLeftovers = (left: "both" | "rules") => sessionNoticeNotification(
  antigravitySession.id,
  "provider.antigravity.earlier_layout_leftovers_not_read",
  { path: "/Users/dev/.gemini/antigravity-cli", current_path: "/Users/dev/.gemini/config", left },
);

export const noticeScenarios: Scenario[] = [
  {
    id: "trust-prompt",
    group: TRUST,
    category: "normal",
    title: "Queued trust prompts for all agents",
    description: "Claude Code and Codex offer their projects' parent folders as an unchecked \"Trust every project under ~/code\" option, whose description reads \"Once checked, the folder is trusted instead of this project alone.\" and with no alert under it, while the Grok Build project is the home directory itself, whose parent is too broad to offer, so its dialog has no such option. The caution is plain body text, with no Alert and no \"Caution:\" prefix: a single sentence for that agent, whose configuration-file token and the project path are neutral chips. Each agent has its own caution, and Codex names its repository-root trust. All three asking sessions raise their hands. Not now advances through the queued prompts while the hands stay raised until trust is answered in the conversation view.",
    state: snapshotState({
      workspaces: [workspace_],
      projects: [web, api, grokProject],
      sessions: trustSessions,
      trustPrompts: [
        { session: "s-web-1", agent: "claude", project: web.id, path: web.path, trustDir: "/Users/dev/code" },
        { session: codexSession.id, agent: "codex", project: api.id, path: api.path, trustDir: "/Users/dev/code" },
        { session: grokSession.id, agent: "grok", project: grokProject.id, path: grokProject.path, trustDir: null },
      ],
    }),
  },
  {
    id: "trust-prompt-parent-checked",
    group: TRUST,
    category: "normal",
    title: "Trust prompt with the whole parent folder chosen",
    description: "\"Trust every project under ~/code\" is checked. Its description now reads \"The folder will be trusted instead of this project alone.\" and a warning alert stands directly under the option, titled \"Projects added there later will be trusted too.\": the description says trust covers projects at any depth under the folder, for every agent, and that their own permission rules, hooks and instructions take effect; a separate line beneath says \"Trust only a folder whose contents you control.\" The caution above the option is unchanged.",
    state: snapshotState({
      workspaces: [workspace_],
      projects: [web],
      sessions: trustSessions.filter((session) => session.project_id === web.id || session.kind === "hub"),
      trustPrompts: [{ session: "s-web-1", agent: "claude", project: web.id, path: web.path, trustDir: "/Users/dev/code" }],
    }),
    steps: [(ui) => ui.press(ui.t("dialog.trust.parent", { directory: "~/code" }))],
  },
  {
    id: "trust-prompt-dismissed",
    group: TRUST,
    category: "normal",
    title: "Trust still waiting after Not now",
    description:
      "The folder-trust dialog has been deferred. Fix the summary layout keeps its raised hand because the agent is still waiting for trust in the conversation view.",
    state: snapshotState({
      workspaces: [workspace_],
      projects: [web],
      sessions: SAMPLE.sessions
        .filter((session) => session.project_id === web.id || session.kind === "hub")
        .map((session) => session.id === "s-web-1" ? { ...session, status: "waiting_user" } : session),
    }),
  },
  {
    id: "session-request-project",
    group: TRUST,
    category: "normal",
    title: "Request to start a session in another project",
    description: "A session in Search API asks for a Grok Build session in Search API experiments, a linked worktree of the same repository. The requester, named by its terminal title beside its name, belongs to a different workspace and project, so all requester and destination names appear as chips. The question is followed by the branches that would be transferred, each a code chip joined as the language joins a list. A literal % is shown as written (fix/coverage-at-100%), and the long name wraps inside its chip. A request in the requester's own project, for a hub session, or to resume an interrupted session or a conversation only an account's record holds, asks the same question in its own words. Under the question, a text disclosure \"Brief written by the session\" (its label after a small triangle, closed to begin with, and not where the focus starts) was opened, the triangle turned down: the brief the session wrote, as plain text with its lines and spacing kept and the long link wrapped, in a block of bounded height that stands flush under the label. It is much longer than the block, so it scrolls inside itself (with a Copy button, which copies all of it) and the dialog does not grow to hold it: the question above and Refuse and Start session below stay in view.",
    state: snapshotState({
      workspaces: [workspace_, requestingWorkspace],
      projects: [web, { ...api, workspace_id: requestingWorkspace.id }, worktreeProject, grokProject],
      sessions: sessions.map((s) => ({
        ...s,
        ...(s.project_id === api.id ? { workspace_id: requestingWorkspace.id } : {}),
        ...(s.id === "s-api-1" ? { terminal_title: "Deduplicate retried writes" } : {}),
      })),
      sessionRequests: [
        requestOf({
          action: "start",
          session: "s-api-1",
          kind: "project",
          workspace: workspace_.id,
          project: worktreeProject.id,
          agent: "grok",
          branches: ["feature/saved-searches", "fix/coverage-at-100%25", "feature/rework-the-suggestion-index-so-that-prefixes-are-matched-before-fuzzy-candidates"],
          prompt: LONG_BRIEF,
        }),
      ],
    }),
    steps: [(ui) => ui.press(ui.t("dialog.sessionRequest.prompt.brief"))],
  },
  {
    id: "session-request-reopen",
    group: TRUST,
    category: "normal",
    title: "Request to reopen an archived session with its owner",
    description: "A session in Website asks to reopen Add idempotency keys, an archived Claude Code session of Search API on the default account. The question names the session, its account, project and workspace as chips, says it reports to its owner (named) and that the owner, archived too, would be reopened with it. The title and the confirm button say Reopen.",
    state: resumeState("s-web-1", requestOf({
      session: "s-web-1",
      action: "reopen",
      kind: "project",
      workspace: workspace_.id,
      project: api.id,
      agent: "claude",
      target: reopenTarget.id,
      owner: archivedOwner.id,
      reopenedOwners: [archivedOwner.id],
    })),
  },
  {
    id: "session-request-claim-branches",
    group: TRUST,
    category: "normal",
    title: "Request to claim branches no session is working on",
    description: "A session in Website asks to claim three branches that no session is working on, the last with a name long enough to wrap inside its chip. The title reads Claim branches?, the sentence names the requesting session and the project Website as chips and then lists the branches as code chips joined as the language joins a list, the branches sentence ends by saying archiving the session cleans them up like branches it created, and the confirm button reads Claim branches beside Refuse. Nothing is started, so there is no agent, place or report line.",
    state: resumeState("s-web-1", requestOf({
      session: "s-web-1",
      action: "claim_branches",
      kind: "project",
      workspace: workspace_.id,
      project: web.id,
      agent: "claude",
      branches: ["refactor/shared-data-table-layout", "fix/coverage-at-100%25", "feature/rework-the-suggestion-index-so-that-prefixes-are-matched-before-fuzzy-candidates"],
    })),
  },
  {
    id: "session-request-migrate-project",
    group: TRUST,
    category: "normal",
    title: "Request to migrate a project directory",
    description: "The hub session asks to move Website. Review the source and destination paths before approving the file move.",
    state: snapshotState({
      workspaces: [workspace_],
      projects: [web],
      sessions: [{ ...SAMPLE.hubSession, status: "waiting_user" }],
      sessionRequests: [requestOf({
        action: "migrate_project",
        session: SAMPLE.hubSession.id,
        kind: "project",
        workspace: workspace_.id,
        project: web.id,
        agent: SAMPLE.hubSession.agent,
        migration: { source: web.path, destination: "/Users/dev/Projects/website", check: "missing" },
      })],
    }),
  },
  {
    id: "session-request-switch",
    group: TRUST,
    category: "normal",
    title: "Request to switch a session's account",
    description: "The hub session asks to switch Verify the migration, its Claude Code session, to the account Personal. The form under the question has Personal chosen in the Switch to picker, with the Advanced section open below it on the session's Model and Reasoning effort and, under them, Codex compatibility following the project (Same as project with a grey Off badge); a note above them says that a change to them is kept for the session. Confirm reads Switch account and is enabled.",
    state: moveState(switchRequestTo("a-personal")),
    steps: [(ui) => ui.press(ui.t("dialog.agentSettings.advanced"))],
  },
  {
    id: "session-request-switch-used-up",
    group: TRUST,
    category: "normal",
    title: "Request to switch to an account whose usage limit is reached",
    description: "The Switch to picker is open on Work. Its bars and note show the reached session limit and reset time. Work stays selectable. The Switch account button can confirm the request with Work selected.",
    state: moveState(switchRequestTo("a-work")),
    steps: [(ui) => ui.press("Work")],
  },
  {
    id: "session-request-handoff",
    group: TRUST,
    category: "normal",
    title: "Request to hand off a session",
    description: "The hub session asks to hand off Verify the migration, which is idle with a dev server still running in the background, to a new Codex session on the account Team. Under the question, a warning alert titled \"Background tasks may stop\" says the session has 1 background task running, which may end when it is handed off, and that the new session is told of it, with no list of tasks; then the agent and account picker, which stands on Codex and Team, with the Advanced section open on the model GPT-5.6-Sol and the reasoning effort the call asked for, and under them Claude compatibility, the switch Codex has, reading On, the value the call asked for, with no badge. Below the form, a text disclosure \"Note written by the session\", opened here (its triangle turned down), shows the note the session passed with the call as plain text in a block of its own. Confirm reads Hand off session and is enabled.",
    state: moveState({ ...handoffRequest, prompt: "Pick this up on Codex: the migration is half done. Start with the failing importer test, then re-run the ranking fixtures and report back to me when they pass." }, { target: watchingOwnedSession }),
    steps: [(ui) => ui.press(ui.t("dialog.agentSettings.advanced")), (ui) => ui.press(ui.t("dialog.sessionRequest.prompt.note"))],
  },
  {
    id: "session-request-handoff-used-up",
    group: TRUST,
    category: "normal",
    title: "Request to hand off to an account whose usage limit is reached",
    description: "The account picker is open on Team. Its bars and note show the reached session limit and reset time. Team stays selectable. The Hand off session button can confirm the request with Team selected.",
    state: moveState(handoffRequestOn("a-team"), { target: idleOwnedSession, quotas: teamUsedUpQuotas }),
    steps: [(ui) => ui.press(ui.t("dialog.agentSettings.account", { agent: "Codex" }))],
  },
  {
    id: "session-request-create-task",
    group: TRUST,
    category: "normal",
    title: "Request to create a scheduled task",
    description: "A session of Website asks to create the scheduled task Dependency and license audit, which would start a session in the project Website of the workspace Main; the requester, the task, the project and the workspace are each a chip. Under the sentence a key and value list gives everything else the task sets, each as the scheduled tasks page and the session dialogs word it: Runs (the schedule in words, such as \"Monday and Thursday at 10:00 AM\"), Enabled On, Catch up missed runs (24 hours), Agent Codex, Account Automatic (the task names an agent and no account), Model gpt-5.6-sol (a Codex model is named by its id as written, as the session views name it), Reasoning effort, Report to (the hub session Hub) and the switch Claude compatibility for Codex, On. The keys are muted and share one column and the values wrap in the other; every value is plain text, with no chip, as chips stand only in the sentence. Below the list, a disclosure \"Prompt written by the session\" is closed (the focus is not on it). The buttons are Refuse and Create task, both enabled, and the dialog is not marked as destructive. The name is only in the sentence, not a row of the list.",
    state: taskState(requestOf({
      action: "create_scheduled_task",
      session: "s-web-1",
      kind: "project",
      workspace: workspace_.id,
      project: web.id,
      agent: "claude",
      launch: { title: "Dependency and license audit", agent: "codex", model: "gpt-5.6-sol", effort: "high", compatibility: { claude_compatibility: true }, bound_to: SAMPLE.hubSession.id },
      schedule: { kind: "weekly", time: { hour: 10, minute: 0 }, days: ["monday", "thursday"] },
      enabled: true,
      catchUpHours: 24,
      prompt: TASK_PROMPT,
    })),
  },
  {
    id: "session-request-update-task",
    group: TRUST,
    category: "normal",
    title: "Request to change a scheduled task",
    description: "A session of Website asks to change Weekly dependency review, a task the window knows, and move it to the project Search API: the sentence names the task by its name and where it would start sessions. A line under it says \"It would change the prompt, the schedule, the launch settings, the catch-up of missed runs and where it starts sessions.\" and then the list gives only the new values: Name, Runs (a yearly schedule, \"Every year on March 15 at 7:45 AM\"), Catch up missed runs (3 days), Agent Claude Code, Account Personal, Model, Reasoning effort, Report to and the switch Codex compatibility for Claude Code, Off; there is no Enabled row, as a change does not enable or disable the task. The values are plain text, with no chip. A closed disclosure \"Prompt written by the session\" holds the new prompt. The buttons are Refuse and Change task.",
    state: taskState(requestOf({
      action: "update_scheduled_task",
      session: "s-web-1",
      kind: "project",
      workspace: workspace_.id,
      project: api.id,
      agent: "claude",
      task: existingTask.id,
      launch: { title: "Dependency and license review", agent: "claude", account: "a-personal", model: "claude-sonnet-5-5", effort: "high", compatibility: { codex_compatibility: false }, bound_to: SAMPLE.hubSession.id },
      schedule: { kind: "yearly", month: 3, day: 15, time: { hour: 7, minute: 45 } },
      catchUpHours: 72,
      prompt: TASK_PROMPT,
    })),
    scheduledTasks: { tasks: [existingTask] },
  },
  {
    id: "session-request-create-task-script",
    group: TRUST,
    category: "normal",
    title: "Request to create a scheduled task with an inline script",
    description: "A session of Website asks to create the scheduled task Disk space check, whose runs execute a script first. The list gives Runs, Enabled, Archive sessions automatically (On), then Start a session (When standard output is not empty), Timeout (10 minutes), Agent, Automatic, as the task names neither an agent nor an account, then Model and Reasoning effort, all as plain text; an inline script's text is not in the list. A muted line under the list says that the model, reasoning effort and compatibility settings apply only to the default agent. Under it two disclosures, one under the other: Prompt written by the session, closed, and Script written by the session, opened here (its triangle turned down) to show the script in a bounded monospace block that wraps and always reads left to right, which the user can read in full before approving it. Create task is enabled.",
    state: taskState(requestOf({
      action: "create_scheduled_task",
      session: "s-web-1",
      kind: "project",
      workspace: workspace_.id,
      project: web.id,
      agent: "claude",
      launch: { title: "Disk space check", model: "claude-sonnet-5-5", effort: "high", compatibility: {} },
      schedule: { kind: "hourly", minute: 5 },
      enabled: true,
      autoArchive: true,
      prompt: "Find what filled the disk and list what is safe to delete.",
      script: { source: { kind: "inline", text: "df -h / | awk 'NR == 2 && $5+0 > 90 { print $5 \" used\" }'" }, condition: "stdout_not_empty", timeout_seconds: 600 },
    })),
    steps: [(ui) => ui.press(ui.t("dialog.sessionRequest.script.text"))],
  },
  {
    id: "session-request-update-task-script",
    group: TRUST,
    category: "normal",
    title: "Request to change a scheduled task to a script file and clear its prompt",
    description: "A session of Website asks to change Weekly dependency review so that it runs a script file and no longer has a prompt. A line under the sentence says \"It would change the prompt, the automatic archiving and the script.\" The list gives Archive sessions automatically (Off), Prompt (Removed), then the script as a file: File path in monospace, Arguments as one monospace line each (long ones wrap), Start a session (Never, only run the script) and Timeout (90 seconds). There is no disclosure, as there is no prompt text and the script is a file. A request that removes a script reads Script, Removed, in the same way.",
    state: taskState(requestOf({
      action: "update_scheduled_task",
      session: "s-web-1",
      kind: "project",
      workspace: workspace_.id,
      project: web.id,
      agent: "claude",
      task: existingTask.id,
      prompt: "",
      autoArchive: false,
      script: { source: { kind: "file", path: "/usr/local/bin/rotate-logs", args: ["--keep", "14", "--compress", "--destination=/Users/dev/backups/octoboard/logs/archive"] }, condition: "never", timeout_seconds: 90 },
    })),
    scheduledTasks: { tasks: [existingTask] },
  },
  {
    id: "session-request-delete-task",
    group: TRUST,
    category: "normal",
    title: "Request to delete a scheduled task",
    description: "A session of Search API asks to delete Weekly dependency review, which starts a session in the project Website. The sentence is followed by a line saying the task will not run again and that sessions it already started stay as they are, and nothing else: no list and no disclosure. The dialog has the destructive look, unlike the other requests: a warning icon in the header and Delete task as a red button. A request to enable or disable a task (titled \"Enable a scheduled task?\" or \"Disable a scheduled task?\", confirmed by Enable task or Disable task) or to run it now has this layout, with its own sentence and buttons and without the extra line.",
    state: taskState(requestOf({
      action: "delete_scheduled_task",
      session: "s-api-1",
      kind: "project",
      workspace: workspace_.id,
      project: web.id,
      agent: "claude",
      task: existingTask.id,
    }), "s-api-1"),
    scheduledTasks: { tasks: [existingTask] },
  },
  {
    id: "session-request-add-marketplace",
    group: TRUST,
    category: "normal",
    title: "Request to add a plugin marketplace",
    description: "A session of Website asks to add a plugin marketplace. The title reads Add a marketplace?, the sentence names the requesting session as a chip, and a key and value list under it gives Folder or repository (acme/agent-plugins, in monospace, reading left to right) and Format (Claude Code). There is no note on sessions, as adding a marketplace gives no session anything. The buttons are Refuse and Add marketplace, not destructive. A request to remove a marketplace has this layout, titled Remove a marketplace? with the marketplace's name as a chip in the sentence, a line saying the plugins installed from it stay but can no longer be updated, its source in the list, and Remove marketplace as a red, destructive button.",
    state: taskState(requestOf({
      action: "add_extension_marketplace",
      session: "s-web-1",
      kind: "project",
      workspace: workspace_.id,
      project: web.id,
      agent: "claude",
      source: "acme/agent-plugins",
      format: "claude_code",
    })),
  },
  {
    id: "session-request-install-plugin",
    group: TRUST,
    category: "normal",
    title: "Request to install a plugin from a marketplace",
    description: "A session of Website asks to install the plugin test-writer from the marketplace acme-plugins, both chips in the sentence, giving it rules in the same approval. The list's Rules row lists the two rules one a line, as the Skills and plugins section words them: \"Project sessions · Every workspace · Every agent\" and \"Hub sessions · Main · Claude Code, Codex\". A muted line under the list says changes reach new and restarted sessions and running ones keep what they were launched with. The buttons are Refuse and Install plugin. A request to import a skill or plugin has this layout, titled Import a skill or plugin?, its folder or zip archive in monospace in the list above the rules; an install or import that gives no rules shows the default rule in the Rules row, \"Hub and project sessions · Every workspace · Every agent\".",
    state: taskState(requestOf({
      action: "install_marketplace_plugin",
      session: "s-web-1",
      kind: "project",
      workspace: workspace_.id,
      project: web.id,
      agent: "claude",
      marketplace: "mkt-acme",
      marketplaceName: "acme-plugins",
      plugin: "test-writer",
      rules: [{ session_kinds: "project" }, { workspace_ids: [workspace_.id], session_kinds: "hub", agents: ["claude", "codex"] }],
    })),
  },
  {
    id: "session-request-delete-extension",
    group: TRUST,
    category: "normal",
    title: "Request to delete a skill or plugin",
    description: "A session of Website asks to delete the skill code-review with every version it holds; the name is a chip in the sentence. The list gives Kind (Skill), and the muted line under it says changes reach new and restarted sessions. The dialog has the destructive look: a warning icon in the header and Delete as a red button. A request to turn a skill or plugin on or off (titled Enable a skill or plugin? or Disable a skill or plugin?, confirmed by Enable or Disable; the sentence names it by its kind and says it is given to the sessions its rules match, or to no session with its rules kept; for one skill of a plugin it names the plugin too and says the plugin's rules decide) or to update a plugin (Update a plugin?, Update) or to turn its automatic updates on or off (Enable automatic updates?, Enable updates; Disable automatic updates?, Disable updates, each with a line on when new versions are installed) has this layout without the destructive look, with the plugin's marketplace in the list. The title of a deletion names what is deleted: Delete skill?, Delete plugin? or Delete connector?.",
    state: taskState(requestOf({
      action: "delete_extension",
      session: "s-web-1",
      kind: "project",
      workspace: workspace_.id,
      project: web.id,
      agent: "claude",
      extension: "ext-review",
      name: "code-review",
      packageKind: "skill",
    })),
  },
  {
    id: "session-request-extension-rules",
    group: TRUST,
    category: "normal",
    title: "Request to change the rules of a skill or plugin",
    description: "A session of Website asks to replace the rules of the plugin docs-writer, a chip in the sentence. The list gives Kind (Plugin) and Marketplace (acme-plugins), then Current rules, read from the library as they stand now, one a line (\"Project sessions · Every workspace · Every agent\" and \"Hub sessions · Main · Claude Code\"), then New rules, the one rule the call asks for (\"Hub and project sessions · Main · Claude Code, Codex\"). A muted line under the list says changes reach new and restarted sessions. The buttons are Refuse and Change rules, not destructive.",
    state: taskState(requestOf({
      action: "set_extension_rules",
      session: "s-web-1",
      kind: "project",
      workspace: workspace_.id,
      project: web.id,
      agent: "claude",
      extension: "ext-docs",
      name: "docs-writer",
      packageKind: "plugin",
      marketplaceName: "acme-plugins",
      rules: [{ workspace_ids: [workspace_.id], session_kinds: "both", agents: ["claude", "codex"] }],
    })),
    extensions: {
      packages: [{ id: "ext-docs", kind: "plugin", origin: "marketplace", name: "docs-writer", skills: [], version: "2.1.0", auto_update: true, enabled: true, marketplace: "mkt-acme", marketplace_name: "acme-plugins", created_at: 1, current_version: "ext-docs-v1", versions: [{ id: "ext-docs-v1", version: "2.1.0", path: "/Users/dev/.octoboard/extensions/ext-docs/ext-docs-v1", installed_at: 1 }] }],
      rules: { "ext-docs": [{ session_kinds: "project" }, { workspace_ids: [workspace_.id], session_kinds: "hub", agents: ["claude"] }] },
    },
  },
  {
    id: "session-request-create-connector",
    group: TRUST,
    category: "normal",
    title: "Request to create a connector with a local server",
    description: "A session of Website asks to create the connector filesystem, its name a chip in the sentence. The list gives Description, then the server as the call gives it: Command (the program with its arguments on one monospace line, an argument with a space quoted), Working directory and Environment variables, one a line as name and value: LOG_LEVEL as plain monospace text, ROOT_DIRECTORY with its ${VAR} reference followed by \"from the environment\" and API_TOKEN as \"Secret, set\", never the secret itself; then Rules, listing the one rule the call gave. A muted line under the list says changes reach new and restarted sessions. The buttons are Refuse and Create connector, and the title reads Create a connector?",
    state: taskState(requestOf({
      action: "create_connector",
      session: "s-web-1",
      kind: "project",
      workspace: workspace_.id,
      project: web.id,
      agent: "claude",
      name: "filesystem",
      description: "Reads and writes the files of the code folder.",
      server: {
        type: "local",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem", "/Users/dev/My Code"],
        env: { LOG_LEVEL: { kind: "plain", text: "info" }, ROOT_DIRECTORY: { kind: "env", text: "${HOME}/code" }, API_TOKEN: { kind: "secret", set: true } },
        cwd: "/Users/dev/code",
      },
      rules: [{ session_kinds: "project" }],
    })),
  },
  {
    id: "session-request-update-connector",
    group: TRUST,
    category: "normal",
    title: "Request to change a connector to a remote server",
    description: "A session of Website asks to change the connector linear, titled Change a connector?. The list gives New name, Description, then the server that would replace its own: URL, Transport (Streamable HTTP) and Headers, one a line as name and value, one a stored secret (\"Secret, set\") and one in plain text, then the OAuth rows: Sign in with OAuth (On), Client ID (the one given) and Client secret (\"Secret, set\"). A change replaces the whole server, so where the new server has no OAuth the list says Sign in with OAuth: Off. A request to create a remote connector has the same rows, but only a server that signs in has any. There is no Rules row, as a change leaves the rules alone, and the muted line says changes reach new and restarted sessions. The buttons are Refuse and Change connector.",
    state: taskState(requestOf({
      action: "update_connector",
      session: "s-web-1",
      kind: "project",
      workspace: workspace_.id,
      project: web.id,
      agent: "claude",
      extension: "con-linear",
      name: "linear",
      packageKind: "connector",
      newName: "linear-eu",
      description: "Issues and projects of the European team.",
      descriptionCleared: false,
      server: {
        type: "remote",
        url: "https://eu.mcp.linear.app/mcp",
        transport: "streamable_http",
        headers: { Authorization: { kind: "secret", set: true }, "X-Workspace": { kind: "plain", text: "eu-platform" } },
        oauth: { client_id: "linear-eu-client-71c9", client_secret: { kind: "secret", set: true } },
      },
    })),
  },
  {
    id: "session-request-update-plugin-server",
    group: TRUST,
    category: "normal",
    title: "Request to configure a plugin's MCP server",
    description: "A session of Website asks to change the settings of the MCP server docs-index of the plugin docs-writer, both names chips in the sentence; the title reads Change an MCP server's settings? The list gives only what the call sets: Variables, one a line as name and value (DOCS_ROOT as plain monospace text, INDEX_TOKEN as \"Secret, set\", never the secret itself), and Environment variables, INDEX_REGION as plain text and CACHE_DIR as its ${VAR} reference followed by \"from the environment\". A part the call leaves out has no row; a part it gives empty is a row saying the values are taken back, and a call that turns Octoboard's sign-in on or off has OAuth rows, as for a connector. A muted line says changes reach new and restarted sessions. The buttons are Refuse and Change settings.",
    state: taskState(requestOf({
      action: "update_plugin_server",
      session: "s-web-1",
      kind: "project",
      workspace: workspace_.id,
      project: web.id,
      agent: "claude",
      extension: "ext-docs",
      name: "docs-writer",
      packageKind: "plugin",
      server: "docs-index",
      asked: {
        variables: { DOCS_ROOT: { kind: "plain", text: "/Users/dev/docs" }, INDEX_TOKEN: { kind: "secret", set: true } },
        env: { INDEX_REGION: { kind: "plain", text: "us" }, CACHE_DIR: { kind: "env", text: "${DOCS_ROOT}/.cache" } },
      },
    })),
  },
  {
    id: "session-request-sign-in-connector",
    group: TRUST,
    category: "normal",
    title: "Request to authorize a plugin's MCP server",
    description: "A hub session asks you to sign in to the docs-index server. The Plugin row identifies docs-writer. The actions are Refuse and Sign in.",
    state: taskState(requestOf({
      action: "sign_in_connector",
      session: SAMPLE.hubSession.id,
      kind: "hub",
      workspace: workspace_.id,
      project: null,
      agent: SAMPLE.hubSession.agent,
      extension: "ext-docs",
      name: "docs-writer",
      packageKind: "plugin",
      server: "docs-index",
    }), SAMPLE.hubSession.id),
  },
  {
    id: "session-request-disable-plugin-server",
    group: TRUST,
    category: "normal",
    title: "Request to turn off one MCP server of a plugin",
    description: "A session of Website asks to disable the MCP server link-checker of the plugin docs-writer, both names chips in the sentence, which says the server is given to no session and that the plugin's rules are kept. Under the sentence the list gives only Kind (Plugin), then the muted line that changes reach new and restarted sessions. The title reads Disable plugin MCP server? and the buttons are Refuse and Disable. A request to enable the server has the same layout, titled Enable plugin MCP server? with Enable, and one to turn a connector on or off is the same again, titled Enable connector? or Disable connector?, its sentence naming the connector and saying it is given to the sessions its rules match or to no session with its rules kept, and the list giving only Kind (Connector).",
    state: taskState(requestOf({
      action: "set_extension_enabled",
      session: "s-web-1",
      kind: "project",
      workspace: workspace_.id,
      project: web.id,
      agent: "claude",
      extension: "ext-docs",
      name: "docs-writer",
      packageKind: "plugin",
      enabled: false,
      server: "link-checker",
    })),
  },
  {
    id: "session-request-reopen-long-names",
    group: TRUST,
    category: "normal",
    title: "Request to reopen a session whose owners have long names",
    description: "The reopened session and both archived owners it would bring back have names with no break opportunity, which wrap inside their chips and the sentence; the owners are listed in the plural form, topmost first, and the one it reports to is named after \"reports to\".",
    state: resumeState("s-web-1", requestOf({
      session: "s-web-1",
      action: "reopen",
      kind: "project",
      workspace: workspace_.id,
      project: api.id,
      agent: "claude",
      target: longTarget.id,
      owner: longOwner.id,
      reopenedOwners: [longTop.id, longOwner.id],
    })),
  },
  {
    id: "terminal-account-switched-automatically",
    group: "Terminal",
    category: "normal",
    title: "Session switched to another account automatically",
    description: "Work reached its usage limit and this session moved to the default account. The warning with the session title and both account names stays at the top of the conversation until you press ×. Choose Simplified Chinese to see the localized name for Default.",
    state: snapshotState({
      workspaces: [workspace_],
      projects: [web],
      sessions: sessions.filter((session) => session.project_id === web.id).map((session) => session.id === "s-web-1" ? {
        ...session,
        standing_notices: [
          standingNoticeOf("account_switched_automatically", {
            agent: "Claude Code", from: "Work", from_id: "a-work", account: DEFAULT_ACCOUNT_NAME, session: session.id,
          }, "Work (Claude Code) reached its usage limit, so Octoboard switched this session to Default."),
        ],
      } : session),
      settings: resumeSettings,
    }),
    preferences: { sessionComposer: true, panelStacks: { project: { open: [], shares: {} } } },
    steps: [async (ui) => {
      await ui.press(ui.session("Fix the summary layout"));
      await ui.closeDrawer();
    }],
  },
  {
    id: "trust-prompt-directory-unreachable",
    group: TRUST,
    category: "exceptional",
    title: "Trust prompt refused for a folder that could not be looked at",
    description: "The go-ahead with \"Trust every project under ~/code\" checked was refused. An error alert titled \"Could not answer the trust confirmation\" stands over the trust dialog, which is still open behind it with the option still checked and its buttons still there. Its body says the project's path, as a chip, or the folder above it did not respond in time, so that folder could not be checked; the remedy line says to uncheck the folder option to trust this project on its own, or to try again once the volume responds again.",
    state: snapshotState({
      workspaces: [workspace_],
      projects: [web],
      sessions: trustSessions.filter((session) => session.project_id === web.id || session.kind === "hub"),
      trustPrompts: [{ session: "s-web-1", agent: "claude", project: web.id, path: web.path, trustDir: "/Users/dev/code" }],
    }),
    trustParentDirError: { code: "trust_directory_unreachable", params: { path: web.path }, message: `\`${web.path}\` or the folder above it did not respond in time, so that folder could not be checked` },
    steps: [
      (ui) => ui.press(ui.t("dialog.trust.parent", { directory: "~/code" })),
      (ui) => ui.confirm(),
    ],
  },
  {
    id: "session-request-approve-failed",
    group: TRUST,
    category: "exceptional",
    title: "Approving a session request failed",
    description: "Start session was pressed and the daemon refused the approval because the asking session had stopped waiting. The error alert is titled \"Could not approve the request\", the dialog's own failure title, and not the refusal's own \"Request not carried out\". It names the session and its project as chips, says the session is no longer waiting for an answer, so its request was not carried out, and gives the remedy line.",
    state: snapshotState({
      workspaces: [workspace_],
      projects: [web, api, grokProject],
      sessions: sessions.map((s) => s.id === "s-web-1" ? { ...s, status: "waiting_user" as const } : s),
      sessionRequests: [
        requestOf({ action: "start", session: "s-web-1", kind: "project", workspace: workspace_.id, project: web.id, agent: "claude" }),
      ],
    }),
    sessionRequestAnswerError: { code: "session_request_not_waiting", params: { session: "s-web-1" }, message: "This session is no longer waiting for an answer, so its request was not carried out." },
    steps: [(ui) => ui.confirm()],
  },
  {
    id: "session-request-reopen-incomplete",
    group: TRUST,
    category: "exceptional",
    title: "Request to reopen a session on an account whose sharing change did not finish",
    description: "Reopening Verify the migration would launch it on Client, whose last sharing change did not finish. A small warning mark sits in the question right after the account's chip, Client; no alert stands between the question and the buttons, which stay Refuse and Reopen session: the dialog itself is the confirmation.",
    state: reopenOnIncompleteAccount,
  },
  {
    id: "session-request-reopen-incomplete-details",
    group: TRUST,
    category: "exceptional",
    title: "Request to reopen a session on an account whose sharing change did not finish, mark opened",
    description: "The warning mark after Client in the question is hovered, and its popover reads \"The last sharing change of Client did not finish.\" with \"Its configuration and conversations may be incomplete.\" under it. The dialog stays open behind it with its buttons unchanged.",
    state: reopenOnIncompleteAccount,
    steps: [(ui) => ui.hoverStatusMark(ui.t("dialog.sessionRequest.incomplete.mark"))],
  },
  {
    id: "session-request-reopen-unknown",
    group: TRUST,
    category: "exceptional",
    title: "Request to reopen a session the app does not know",
    description: "The session to reopen is not among the sessions this app has, so the question gives its id as a code chip where the name would be and a dash chip where its account would be. The owner it reports to is named as usual.",
    state: resumeState("s-web-1", requestOf({
      session: "s-web-1",
      action: "reopen",
      kind: "project",
      workspace: workspace_.id,
      project: api.id,
      agent: "claude",
      target: "s-reopen-unknown",
      owner: SAMPLE.hubSession.id,
      reopenedOwners: [],
    })),
  },
  {
    id: "session-request-update-task-unknown",
    group: TRUST,
    category: "exceptional",
    title: "Request to change a scheduled task the window does not know",
    description: "The task to change is not among the tasks this window has, so the sentence gives its id as a code chip where its name would be, and, with nothing to compare with, the line under it names only the launch settings as what would change, never where the task starts sessions. The list shows what the launch settings name that the window cannot look up: the account and the hub session to report to by their ids, each as plain monospace text with no chip (the account's after Account, the session's after Report to), and the compatibility switch by its id in plain monospace in place of a name, beside its On. Agent is named as usual and no disclosure is shown, as the call carried no prompt.",
    state: taskState(requestOf({
      action: "update_scheduled_task",
      session: "s-web-1",
      kind: "project",
      workspace: workspace_.id,
      project: web.id,
      agent: "claude",
      task: "t-removed",
      launch: { agent: "claude", account: "a-removed", compatibility: { future_switch: true }, bound_to: "s-removed" },
    })),
  },
  {
    id: "session-request-switch-incomplete",
    group: TRUST,
    category: "exceptional",
    title: "Request to switch to an account whose sharing change did not finish",
    description: "The account asked for, Client, had its last sharing change left unfinished. A small warning mark sits inside the Switch to picker at the end of the field, beside the chevron; no warning line stands between the form and the buttons. Confirm stays Switch account and is enabled: the dialog itself is the confirmation.",
    state: switchToIncompleteAccount,
  },
  {
    id: "session-request-handoff-incomplete",
    group: TRUST,
    category: "exceptional",
    title: "Request to hand off to an account whose sharing change did not finish",
    description: "The account asked for, Team, had its last sharing change left unfinished. A small warning mark sits inside the account part of the joined Hand off to picker, at its end; no warning line stands above the buttons. Confirm stays Hand off session and is enabled: the dialog itself is the confirmation.",
    state: moveState(handoffRequestOn("a-team"), { target: idleOwnedSession, accounts: moveAccounts.map((account) => account.id === "a-team" ? { ...account, share_default_config_incomplete: true } : account) }),
  },
  {
    id: "session-request-switch-starting",
    group: TRUST,
    category: "exceptional",
    title: "Request to switch a session that is still starting",
    description: "The session to switch has not finished starting. An error above the picker says it cannot be switched yet, and Confirm is disabled, though Personal is chosen and available.",
    state: moveState(switchRequestTo("a-personal"), { target: startingOwnedSession }),
  },
  {
    id: "session-request-switch-archived",
    group: TRUST,
    category: "exceptional",
    title: "Request to switch a session that was archived",
    description: "The session to switch was archived while the request waited. The dialog itself turns into a failure modal: a danger icon in the header, the title Cannot switch the account, a sentence saying an archived session cannot be switched, and OK as its only footer button, which refuses the request; the close button in the header does the same, and Escape and a click outside do nothing. Like any question the user did not ask for, it opens with focus on the dialog itself, not on OK or the close button.",
    state: moveState(switchRequestTo("a-personal"), { target: archivedOwnedSession }),
  },
  {
    id: "session-request-handoff-working",
    group: TRUST,
    category: "exceptional",
    title: "Request to hand off a session that has started working",
    description: "The session to hand off started a turn while the request waited. An error above the picker says the session is in the middle of a turn and cannot be handed off yet. Confirm is disabled, and Refuse is the way out. A session that is still starting, is waiting for the user, or has a session under it at work is refused in the same place.",
    state: moveState(handoffRequest),
  },
  {
    id: "toast-error",
    group: TRUST,
    category: "exceptional",
    title: "Queued error alerts",
    description:
      "Errors require explicit acknowledgement, by OK or the close button, with no automatic dismissal, and every sentence is the application's own, under a title naming what failed (the first three \"Could not open in the file manager\", \"Could not save the setting\" and \"Could not open a session\", the two refused reopens \"Could not reopen the session\"): raw text from the daemon or the system appears only in the Error details disclosure (closed here) of the alerts that carry it. OK advances through: a file that is gone, named as code, with the advice to find it in the project's files if it was moved or renamed; the closed connection, whose remedy names Try again as a chip; an unknown account, whose Manage accounts button sits in the footer, before OK; two refused reopens (the agent no longer has the session's conversation, and Codex could not restore its archived one, whose system text is under Error details), each an expected refusal with its own advice rather than the unexpected-failure alert; a failed trust confirmation, titled \"Could not answer the trust confirmation\", with a Session line above the message naming the session and where it is, the session and its project each a chip; and, last, an unknown code from a newer daemon: the generic sentence \"Something unexpected went wrong.\", with the daemon's English text under Error details and the Report issue guidance.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [
      { kind: "raised", code: "file_not_found", params: { path: "src/main.ts" }, message: "", title: failureTitle("common.revealFailedTitle"), recovery: "hostPathGone" },
      { kind: "raised", code: "connection_closed", params: {}, message: (t) => t("connection.error.connectionClosed"), title: failureTitle("settings.saveFailedTitle") },
      { kind: "raised", code: "unknown_account", params: { account: "removed-account" }, message: "The configured account no longer exists", title: failureTitle("dialog.session.failedTitle") },
      {
        kind: "raised",
        title: failureTitle("sidebar.session.reopenFailedTitle"),
        code: "conversation_unresumable",
        params: { agent: "Claude Code", session: "s-web-1" },
        message: "Claude Code no longer has the conversation of this session, so it cannot be resumed",
      },
      {
        kind: "raised",
        title: failureTitle("sidebar.session.reopenFailedTitle"),
        code: "provider.codex.unarchive_failed",
        params: { detail: "no rollout found for thread id 0199c3a2-7e41-7b52-9d0e-4f6a1c85b2d7" },
        message: "`codex unarchive` failed: no rollout found for thread id 0199c3a2-7e41-7b52-9d0e-4f6a1c85b2d7",
      },
      sessionNoticeNotification(codexSession.id, "trust_answer_failed", { agent: "Codex", reason_code: "cursor_moved_away" }),
      broadcastErrorNotification("a_code_from_a_newer_daemon", {}, "The daemon's own English text for a code this build does not know."),
    ],
  },
  {
    id: "toast-quick-create-owner-gone",
    group: TRUST,
    category: "exceptional",
    title: "Quick create refused, the named owner is no longer available",
    description: "The quick-create race has no durable form. Its acknowledgement, titled \"Cannot open a session\", keeps the former owner's full mixed-script task and session title as a wrapping name chip; a known refusal, it gives the advice for a session that is gone and offers no report guidance or Report issue button. The plain error sentence remains available to system surfaces.",
    state: snapshotState({ workspaces: [workspace_], projects: [web], sessions: [] }),
    notifications: [{
      kind: "raised",
      title: failureTitle("dialog.session.blockedTitle"),
      code: "quick_create_owner_gone",
      params: { name: "Review release readiness مرحبا 東京 (UnbrokenOwnerNameForProductionDeploymentCompatibilityReview)" },
      message: "The owner is no longer available",
    }],
  },
  {
    id: "toast-message-not-sent",
    group: TRUST,
    category: "exceptional",
    title: "Message written but not sent by the agent",
    description: "An alert in the warning tone (the warning icon, the acknowledgement in the accent colour), since the message may yet be sent, tied to a hub session, Hub. It is titled \"Message not yet confirmed as sent\", and the body starts with separate Session and Workspace lines, with Hub and Main each a name chip. Then the body names the agent and explains the single retry of the current input without pasting the message again. Pending dialogs must be answered first. The recovery asks the person to check the automatic retry before pressing Enter if the message still waits in the input box, and not to paste it again. Queued messages dropped, and messages dropped in a handoff or a sharing change, use the same alert with their own wording.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [sessionNoticeNotification(SAMPLE.hubSession.id, "message_not_sent", { agent: "Claude Code", submit_retry: "once" })],
  },
  {
    id: "toast-message-not-sent-long-title",
    group: TRUST,
    category: "exceptional",
    title: "Message not sent, session with a long title",
    description: "The session line of the alert, when the session's title is long and holds a word with no break opportunity: look that the session's chip wraps inside the dialog, keeps the project chip (Website) readable after it, and leaves the dialog's width, the title above it and the message below it undisturbed.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions: [...sessions, longTitled] }),
    notifications: [sessionNoticeNotification(longTitled.id, "message_not_sent", { agent: "Claude Code", submit_retry: "once" })],
  },
  {
    id: "toast-message-refused",
    group: TRUST,
    category: "exceptional",
    title: "Message refused by the agent's own queue",
    description: "An error alert titled \"Message refused\", with the session line above the message (the session and its project each a chip) and no Report issue button: a notice about this session, not an unexpected error. The summary says the agent (Codex) refused a message the app wrote for the session, so it was not sent, with the agent and app names as chips, and a line under it in the app's own words that later messages are still sent; there is no recovery line. Codex's own reason (\"input exceeds the maximum length\") is the only raw text, in the Error details disclosure, open here, on a surface of its own.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [sessionNoticeNotification(codexSession.id, "message_refused", { agent: "Codex", detail: "input exceeds the maximum length" })],
    steps: [(ui) => ui.press(ui.t("error.diagnostics"))],
  },
  {
    id: "toast-submit-retry-failed",
    group: TRUST,
    category: "exceptional",
    title: "Submit not confirmed, the retry of Enter failed",
    description: "An alert in the warning tone (the warning icon, the acknowledgement in the accent colour), titled \"Submit not confirmed\", with the session line above the message (the session and its project each a chip) and no Report issue button: a notice about this session, not an unexpected error. The summary says the agent (Codex) did not confirm sending a message the app wrote into the session and that the app could not press Enter again; the recovery line below it asks the person to check the input box and press Enter themselves, with Enter as a key chip; and the Error details disclosure (closed here) holds the system's own text for the failed retry, which is the only place raw text appears.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [sessionNoticeNotification(codexSession.id, "submit_retry_failed", { agent: "Codex", detail: "Broken pipe (os error 32) (0 bytes written)" })],
  },
  {
    id: "toast-typing-blocked",
    group: TRUST,
    category: "exceptional",
    title: "Message partly written, the longest input recovery notice",
    description: "An error alert titled \"Message partly written\", with the session line above the message (the session and its project each a chip) and no Report issue button: a notice about this session, not an unexpected error. It shares its three-part layout with “Message not confirmed” and shows the longest wording, laid out as in the other input recovery alerts (the one titled \"Message not sent, only part went in\" has no details block): look that the summary, the recovery line (check the input box and remove what is left of the message) and the details below it each wrap inside the dialog, with the agent and app names as chips. Choose zh-CN and a narrow width with the page's controls to see the longest copy.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [sessionNoticeNotification("s-web-1", "typing_blocked", { agent: "Claude Code" })],
  },
  {
    id: "toast-typing-lost",
    group: TRUST,
    category: "exceptional",
    title: "Typing lost, an input recovery notice without a recovery line",
    description: "An error alert titled \"Typing lost\", with the session line above the message and no Report issue button. The body is a single sentence, that the session ended before the agent (Codex, a chip) confirmed putting its draft back and what was typed into it meanwhile is lost and not typed in when the session is resumed: look that it is laid out without a details block or a recovery line, and that nothing is left as a gap where they would be.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [sessionNoticeNotification(codexSession.id, "typing_lost", { agent: "Codex", bytes: "37" })],
  },
  {
    id: "toast-draft-discarded",
    group: TRUST,
    category: "exceptional",
    title: "Draft cleared, with a long draft to copy back",
    description: "An alert in the warning tone (the warning icon, the acknowledgement in the accent colour), since the draft is handed back, titled \"Draft cleared\", with the session line above the message (the session and its project each a chip) and no Report issue button: a notice about this session, not an unexpected error. The summary says the app cleared the draft in the session's input box so that a message would not be sent together with it; the recovery line says to copy the draft below and paste it back to keep it. Below it, in the body and not behind an Error details disclosure (there is none), the label \"Draft content\" names a block holding the draft as the input box showed it, line breaks kept, on a surface of its own with a copy button that copies the whole draft. The draft is long, with a URL without spaces much wider than the dialog and a collapsed-paste placeholder among its lines: look that every line wraps inside the block, the URL included, with no sideways scroll, that the block stops growing at 40% of the window height and scrolls vertically only, that the copy button stays in view while it scrolls, that the block takes its direction from the draft's first strong character as a whole, not line by line (a draft starting in Arabic or Hebrew has the whole block start at the right), and that the label, block and copy button sit as in the other detail blocks.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [sessionNoticeNotification("s-web-1", "draft_discarded", { agent: "Claude Code", detail: LONG_DRAFT })],
  },
  {
    id: "toast-message-sent-with-draft",
    group: TRUST,
    category: "exceptional",
    title: "Message may have been sent with the draft",
    description: "An alert in the warning tone (the warning icon, the acknowledgement in the accent colour), since what the input box held is only read off the screen, titled \"Message may have been sent with the draft\", with the session line above the message (the session and its project each a chip) and no Report issue button. The summary says the app could not clear the draft, so its message may have been sent together with it; the recovery line asks the person to check the session and to copy the draft to keep it, and the label \"Draft content\" names the block that holds it, with its copy button.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [sessionNoticeNotification("s-web-1", "message_sent_with_draft", { agent: "Claude Code", detail: "Before the release, also check that the changelog\nnames the migration" })],
  },
  {
    id: "toast-message-sent-with-previous",
    group: TRUST,
    category: "exceptional",
    title: "Message may have been sent with the previous one, nothing to copy back",
    description: "The same warning where the input box still held the app's own previous message: titled \"Message may have been sent with the previous one\", a sentence and the request to check the session, with no block to copy from. Look that nothing is left as a gap where the block would be.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [sessionNoticeNotification("s-web-1", "message_sent_with_draft", { agent: "Claude Code", held: "message" })],
  },
  {
    id: "toast-message-notices",
    group: TRUST,
    category: "exceptional",
    title: "Message discarded by a dialog or diverted by a view",
    description: "Two notice toasts, not alerts, stacked (hover the stack to spread it) and tied to the Claude Code session; each names the agent. One says a dialog came up while the message was written and discarded it, and that the message is written again once the dialog has been answered. The other says the message went into a view of its background agents rather than the conversation, and asks the person to check the session; it does not say the message will be written again.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [
      sessionNoticeNotification("s-web-1", "message_discarded_by_dialog", { agent: "Claude Code" }),
      sessionNoticeNotification("s-web-1", "message_diverted_by_view", { agent: "Claude Code" }),
    ],
  },
  {
    id: "error-unexpected",
    group: TRUST,
    category: "exceptional",
    title: "Unexpected failure and issue reporting",
    description: "The danger alert says only \"Something unexpected went wrong.\", then that this may be a bug that cannot be resolved here, and to use Report issue (named in a noninteractive hint chip) to file an Issue with the steps that led to it; it never asks for a screenshot. Its secondary footer button, with an external-link icon, sits before OK and opens the configured issue form with the sanitized error details already filled in (a new browser tab here). The daemon's own text for the failure is in the Error details disclosure below the guidance, closed here; it is the daemon's text, not a JavaScript stack.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api], sessions }),
    notifications: [broadcastErrorNotification("internal_error", { detail: "Unexpected session state while applying an update" }, "Unexpected session state while applying an update")],
  },
  {
    id: "error-issue-link-failed",
    group: TRUST,
    category: "exceptional",
    title: "Issue form could not be opened",
    description: "The opener failure takes precedence over the original unexpected error. Its actionable recovery asks to copy the issue address shown above and open it in the browser by hand, and to describe the steps that led to the error when reporting; the address is the plain issue URL, not the prefilled one, alone on its line as plain monospace text without a chip, and there is no recursive Report issue link. Error details is open and holds only the system's reason (\"The operating system could not open the default browser\") on a surface of its own as one line that scrolls sideways, never the application's own sentence or a stack. OK returns to the original failure.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api], sessions }),
    externalLinkError: "The operating system could not open the default browser",
    notifications: [broadcastErrorNotification("internal_error", { detail: "Unexpected session state while applying an update" }, "Unexpected session state while applying an update")],
    steps: [(ui) => ui.press(ui.t("error.issue.report")), (ui) => ui.press(ui.t("error.diagnostics"))],
  },
  {
    id: "toast-session-branches-not-removed",
    group: TRUST,
    category: "exceptional",
    title: "Branches and worktrees left after an archive",
    description: "Under the header saying these were to be removed and are still there, the danger alert groups the leftovers by reason under short lead lines: under \"Removing this failed:\" a branch git failed to delete, shown as its name alone; under the lead for a locked worktree, that worktree, its folder icon before the path shortened with ~ and its branch icon on the next line aligned with the folder icon, its row ending with a soft warning \"uncommitted changes\" badge; then, under the singular lead saying the worktree is your home folder, the root of a disk or holds the app's own data so it was kept, the ~ worktree on branch scratch-home with no raw text of its own; and, last, under the plural lead \"Whether these worktrees are or hold another project's folder could not be checked:\", two worktrees with no raw text of their own, followed by the plural note that they may hold another project's files and to check what is in them before removing them by hand. Recovery guidance follows, then the Error details disclosure, open here: below a heading naming the branch, git's multi-line message sits in a block of its own, so no git text is in the list above and none for the three worktrees. The archive itself stands.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [broadcastErrorNotification("session_branches_not_removed", {
      count: "5",
      items: JSON.stringify([
        { kind: "worktree", name: "/Users/dev/worktrees/website-changelog-tidy", branch: "changelog-tidy", state: "locked", uncommitted: true, detail: null },
        { kind: "branch", name: "fix/rename-index", branch: "fix/rename-index", state: "failed", uncommitted: false, detail: GIT_REFUSAL },
        { kind: "worktree", name: "/Users/dev/worktrees/website-mounted-share", branch: "mounted-share", state: "failed", uncommitted: false, detail: FOLDER_UNKNOWN_DETAIL, cause: "project_folder_unknown" },
        { kind: "worktree", name: "/Users/dev/worktrees/website-mounted-assets", branch: null, state: "failed", uncommitted: false, detail: FOLDER_UNKNOWN_DETAIL, cause: "project_folder_unknown" },
        { kind: "worktree", name: "/Users/dev", branch: "scratch-home", state: "failed", uncommitted: false, detail: PROTECTED_FOLDER_DETAIL, cause: "protected_folder" },
      ]),
    }, "The worktree is locked; the branch could not be deleted")],
    steps: [(ui) => ui.press(ui.t("error.diagnostics"))],
  },
  {
    id: "toast-session-branches-not-removed-folder-unknown",
    group: TRUST,
    category: "exceptional",
    title: "Worktree kept, whether it holds another project's folder unknown",
    description: "With a single worktree left, the alert has no header: the singular lead \"Whether this worktree is or holds another project's folder could not be checked:\" is its summary, over the worktree (folder icon, path shortened with ~, branch on the next line) with no raw text under it, then the singular note that it may hold another project's files and to check what is in it before removing it by hand. There is no recovery guidance and no Error details disclosure, as there is no raw text to show. Worktrees kept as the home folder or the app's data put their own lead in the same alert, without the note.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [broadcastErrorNotification("session_branches_not_removed", {
      count: "1",
      items: JSON.stringify([
        { kind: "worktree", name: "/Users/dev/worktrees/website-mounted-share", branch: "mounted-share", state: "failed", uncommitted: false, detail: FOLDER_UNKNOWN_DETAIL, cause: "project_folder_unknown" },
      ]),
    }, "The worktree could not be removed")],
  },
  {
    id: "toast-session-branches-not-removed-locked",
    group: TRUST,
    category: "exceptional",
    title: "Only locked worktrees left after an archive",
    description: "With a single group of leftovers the alert has no header over it: only the lead line of its group (the worktrees are locked), over two worktrees. Each path has a folder icon; the first has its branch icon on a separate line aligned with the folder icon, while the second has a detached HEAD note indented to the path text. Recovery guidance follows.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [broadcastErrorNotification("session_branches_not_removed", {
      count: "2",
      items: JSON.stringify([
        { kind: "worktree", name: "/Users/dev/worktrees/search-api-ranking", branch: "feat/ranking", state: "locked", uncommitted: false, detail: null },
        { kind: "worktree", name: "/Users/dev/worktrees/search-api-spike", branch: null, state: "locked", uncommitted: false, detail: null },
      ]),
    }, "The worktrees are locked")],
  },
  {
    id: "toast-project-branches-not-determined",
    group: TRUST,
    category: "exceptional",
    title: "Project removed, what went with its folder not found out",
    description: "The danger alert names the removed project as a chip and says the worktrees outside its folder, and its branches if the repository stays, were left, then its own recovery guidance. Git's reason is not in the sentence: it is in the Error details disclosure, open here, in a block of its own. The project itself is gone.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [broadcastErrorNotification("project_branches_not_determined", { name: "Docs Site", detail: "fatal: not a git repository: '/Users/dev/code/docs-site/.git'" })],
    steps: [(ui) => ui.press(ui.t("error.diagnostics"))],
  },
  {
    id: "toast-project-branches-not-determined-git-missing",
    group: TRUST,
    category: "exceptional",
    title: "Project removed, Git missing so what went with its folder not found out",
    description: "The danger alert says Git is not installed or not on PATH, so the worktrees and branches could not be determined, then the remedy to install Git with no \"try again\" (nothing is left to retry) and the line on what the removal left to look at. Its footer holds a Download Git link button before OK; Git's reason is in the Error details disclosure, open here.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [broadcastErrorNotification("project_branches_not_determined", {
      name: "Docs Site",
      detail: "git was not found on the login shell's PATH",
      reason: "git was not found on the login shell's PATH",
      reason_code: "binary_not_found",
      binary: "git",
    })],
    steps: [(ui) => ui.press(ui.t("error.diagnostics"))],
  },
  {
    id: "toast-running-session-titles",
    group: TRUST,
    category: "exceptional",
    title: "Archiving refused, running session names",
    description: "Each running session is a separate chip, including names containing commas and quotation marks.",
    state: snapshotState({
      workspaces: [workspace_],
      projects: [web, api],
      sessions: sessions.map((session) => session.id === "s-web-1"
        ? { ...session, title: 'Review "draft", then release' }
        : session),
    }),
    notifications: [{
      kind: "raised",
      title: failureTitle("dialog.archiveSession.failedTitle"),
      code: "session_has_running_sessions",
      params: {
        count: "2",
        sessions: '"Review "draft", then release", "Update the dependencies"',
        session_ids: JSON.stringify(["s-web-1", "s-web-2"]),
      },
      message: "",
    }],
  },
  {
    id: "toast-launch-failed-session",
    group: TRUST,
    category: "exceptional",
    title: "Launch failed for a session the app still has",
    description: "An error alert titled \"Could not start the session\", without the session's name. The first line of the body is the session line, \"Session: Review the retry logic — Search API\", with the session and its project each a chip, then the failure itself: the missing path is a chip in the sentence saying it does not exist. A session the app no longer has is named by a chip alone on that line.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [sessionNoticeNotification(codexSession.id, "launch_failed", { title: codexSession.title, reason_code: "path_not_found", path: "/Users/dev/code/search-api" })],
  },
  {
    id: "error-account-switch-automatically-failed",
    group: TRUST,
    category: "exceptional",
    title: "Automatic account switch failed, session left interrupted",
    description: "An error alert titled \"Could not switch account\", with the session line above the message. The sentence says the session on Work reached its usage limit, and the app could neither switch it to Personal nor bring it back up on the account it had, so it is interrupted. Beneath it, on a line of its own, comes why it could not be brought back up, in the application's own words: sharing for Work being changed, with Work a chip, and nothing after it. No advice to resume it, none to wait and try again, no Error details disclosure and no Report issue: only the acknowledgement button. Reasons that carry a remedy of their own are in the scenarios below.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [sessionNoticeNotification("s-web-1", "account_switch_automatically_failed", {
      agent: "Claude Code",
      from: "Work",
      from_id: "a-work",
      account: "Personal",
      account_id: "a-personal",
      name: "Work",
      reason: "Sharing for account Work is being changed.",
      reason_code: "account_sharing_in_progress",
    })],
  },
  {
    id: "error-account-switch-automatically-failed-kept-aside",
    group: TRUST,
    category: "exceptional",
    title: "Automatic account switch failed, an older item kept aside on a full disk",
    description: "The same error alert, \"Could not switch account\", for a session on Work that could not be switched to Personal nor brought back up on Work, because the conversation could not be copied into Work's folder and an older item there could not be put back. After the sentence and the reason line, which says where the older item is kept and until when (the folders are chips), comes the short advice to copy that item out of the folder before then, with the timing not repeated, then, as a paragraph of its own, the remedy for a full disk, which does not say to retry. Each appears once. No Report issue.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [sessionNoticeNotification("s-web-1", "account_switch_automatically_failed", {
      agent: "Claude Code",
      from: "Work",
      from_id: "a-work",
      account: "Personal",
      account_id: "a-personal",
      reason: "The conversation could not be copied into /Users/dev/.claude-work: No space left on device (os error 28)",
      reason_code: "relocation_failed",
      path: "/Users/dev/.claude-work",
      stage: "kept_staging",
      cause: "not_restored",
      kept_in: "/Users/dev/.claude-work/.octoboard-switch/9b1d4e7a-5c3f-4a28-b6d0-1e8f2a7c3d59",
      detail: "No space left on device (os error 28)",
    })],
  },
  {
    id: "error-account-switch-automatically-failed-disk-full",
    group: TRUST,
    category: "exceptional",
    title: "Automatic account switch failed on a full disk reported as an internal error",
    description: "The same error alert, \"Could not switch account\", for a session that could not be brought back up, by a failure the daemon classed as internal but whose text says the disk is full: the line beneath the sentence is \"The disk is full.\", followed by the remedy for a full disk, which does not say to retry. There is no Report issue guidance or button, and the daemon's raw text is only in the Error details disclosure, open here. A text that says access to a folder was denied reads alike, with \"Access was denied.\" and the remedy for denied access in their place, and so does a failure to read or write the application's own data, with \"The app could not read or write its own data.\" and the remedy for its data folder, which does not say to retry.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [sessionNoticeNotification("s-web-1", "account_switch_automatically_failed", {
      agent: "Claude Code",
      from: DEFAULT_ACCOUNT_NAME,
      account: "Work",
      account_id: "a-work",
      reason: "No space left on device (os error 28)",
      reason_code: "internal_error",
    })],
    steps: [(ui) => ui.press(ui.t("error.diagnostics"))],
  },
  {
    id: "error-account-switch-automatically-failed-uncatalogued",
    group: TRUST,
    category: "exceptional",
    title: "Automatic account switch failed for a reason the app has no words for",
    description: "The same error alert, \"Could not switch account\", for a session on Work that could not be brought back up, but the failure carries a reason code this build has no wording for: the line beneath the sentence is the generic \"Something unexpected went wrong.\" with the Report issue guidance and button, and the daemon's English text (also in Simplified Chinese) is only in the Error details disclosure, open here.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [sessionNoticeNotification("s-web-1", "account_switch_automatically_failed", {
      agent: "Claude Code",
      from: "Work",
      from_id: "a-work",
      account: "Personal",
      account_id: "a-personal",
      reason: "The configuration directory could not be prepared.",
      reason_code: "a_code_from_a_newer_daemon",
    })],
    steps: [(ui) => ui.press(ui.t("error.diagnostics"))],
  },
  {
    id: "toast-shell-timeout",
    group: TRUST,
    category: "exceptional",
    title: "Shell environment timeout alert",
    description: "The error alert presents the shell command as selectable code, then the cause, launch consequence and recovery as separate readable parts.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [{ kind: "raised", title: failureTitle("dialog.session.failedTitle"), ...SHELL_TIMEOUT }],
  },
  {
    id: "toast-notice",
    group: TRUST,
    category: "exceptional",
    title: "Warning notices and recovery",
    description: "Deliberate warning notices, not alerts: an untrusted workspace workaround naming its allow and deny settings as code, a trust entry blocked by a locked store, and a request that was not carried out because the session was no longer waiting for an answer. Session links identify where recovery is needed. The trust file's path is set as code.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [
      sessionNoticeNotification("s-web-1", "provider.claude.workspace_untrusted"),
      sessionNoticeNotification("s-web-1", "session_request_not_waiting", { session: "s-web-1" }),
      sessionNoticeNotification(grokSession.id, "trust_not_carried_over", {
        agent: "Grok Build",
        path: "/Users/dev/.grok/trusted_folders.toml",
        reason: "the file stayed locked by another program",
        reason_code: "store_locked",
      }),
    ],
  },
  {
    id: "antigravity-launch-notices",
    group: TRUST,
    category: "exceptional",
    title: "Antigravity CLI launch with two notices",
    description: "The settings file alert comes first. Acknowledge it to see the alert for both folders left by the previous version, with the earlier and current paths.",
    state: antigravityNoticeState,
    notifications: [
      sessionNoticeNotification(antigravitySession.id, "provider.antigravity.settings_not_read", { path: "/Users/dev/.gemini/config/settings.json" }),
      antigravityLeftovers("both"),
    ],
  },
  {
    id: "antigravity-launch-notice-one-leftover",
    group: TRUST,
    category: "exceptional",
    title: "Antigravity CLI launch with one folder left",
    description: "The alert names the single rules folder and shows the earlier and current paths.",
    state: antigravityNoticeState,
    notifications: [antigravityLeftovers("rules")],
  },
  {
    id: "error-sharing-resume-failed",
    group: TRUST,
    category: "exceptional",
    title: "Session not resumed after a sharing change",
    description: "A session notice that is a failure is an error alert, not a toast, and has no Report issue. Titled \"Could not resume the session\", with the session line above the message, it says only that a session of account Work could not be resumed after its sharing changed, so it is left interrupted, and to resume it yourself. The system's own text (No such file or directory, os error 2) is not in the sentence but in the Error details disclosure, open here. A trust entry that could not be carried over, with the system's text, reads alike.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [sessionNoticeNotification("s-web-1", "sharing_resume_failed", { account: "a-work", name: "Work", detail: "No such file or directory (os error 2)" })],
    steps: [(ui) => ui.press(ui.t("error.diagnostics"))],
  },
  {
    id: "error-sharing-repair-failed",
    group: TRUST,
    category: "exceptional",
    title: "Session started before its sharing links were repaired",
    description: "An error alert titled \"Could not repair sharing links\", with the session line above the message, says only that the session started with account Work's directory as it stands, because its links to the default configuration could not be brought up to date. Under it come the advice for each cause (permission denied, in use). The entries that could not be repaired are in the Error details disclosure, open here, each with what it was left as and the system's own text in a block of its own under it.",
    state: snapshotState({ workspaces: [workspace_], projects: [web, api, grokProject], sessions }),
    notifications: [sessionNoticeNotification("s-web-1", "account_sharing_repair_failed", {
      account: "a-work",
      name: "Work",
      items: JSON.stringify([
        { item: "skills/", left: "unchanged", cause: "permission_denied", detail: "permission denied", sessions: [] },
        { item: "plugins/", left: "unchanged", cause: "busy", detail: "resource busy", sessions: [] },
      ]),
    })],
    steps: [(ui) => ui.press(ui.t("error.diagnostics"))],
  },
];
