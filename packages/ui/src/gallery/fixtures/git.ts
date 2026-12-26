import { type Ui } from "../../fixtures/interact";
import type { Scenario } from "../scenario";
import type { FixtureGit } from "../../fixtures/changeFixtures";
import { SAMPLE, workspaceOf, gitStatusOf, projectOf, sessionOf, snapshotState } from "../../fixtures/builders";
import { RESTORE_FILES, RESTORE_GIT, RESTORED_PROJECT } from "../../fixtures/restoreSample";

const GROUP = "Branch badges";

const workspace_ = workspaceOf("c-1", "Main");

const evenProject = projectOf("p-even", workspace_.id, "Even with upstream");
const aheadBehindProject = projectOf("p-ahead-behind", workspace_.id, "Ahead and behind");
const checkingProject = projectOf("p-checking", workspace_.id, "Checking now");
const pullingProject = projectOf("p-pulling", workspace_.id, "Pulling now");
const errorProject = projectOf("p-error", workspace_.id, "Fetch failed");
const detachedProject = projectOf("p-detached", workspace_.id, "Detached HEAD");
const noRepoProject = projectOf("p-no-repo", workspace_.id, "Not a git repository");
const noCommitsProject = projectOf("p-no-commits", workspace_.id, "Empty repository");
const unreadableProject = projectOf("p-unreadable", workspace_.id, "Branch unreadable");
const firstCheckProject = projectOf("p-first-check", workspace_.id, "First check");
const retryingProject = projectOf("p-retrying", workspace_.id, "Retrying after a failure");

const projects = [
  evenProject,
  aheadBehindProject,
  checkingProject,
  pullingProject,
  errorProject,
  detachedProject,
  noRepoProject,
  noCommitsProject,
  unreadableProject,
  firstCheckProject,
];

const sessions = projects.map((project, i) => sessionOf(`s-${i}`, workspace_.id, project.id, "Working on it", "idle"));

const errorStatus = gitStatusOf(errorProject.id, { ahead: 2, behind: 1, error: "fetch: Could not resolve host 'origin'" });
const unreadableStatus = gitStatusOf(unreadableProject.id, { branch: null, upstream: null, error: "HEAD: unreadable" });

const gitStatuses = [
  gitStatusOf(evenProject.id),
  gitStatusOf(aheadBehindProject.id, { ahead: 3, behind: 2 }),
  gitStatusOf(checkingProject.id, { activity: "checking" }),
  gitStatusOf(pullingProject.id, { activity: "pulling", behind: 2 }),
  errorStatus,
  gitStatusOf(detachedProject.id, { branch: "a1b2c3d", detached: true, upstream: null }),
  gitStatusOf(noRepoProject.id, { repository: false, branch: null, upstream: null }),
  gitStatusOf(noCommitsProject.id, { branch: null, upstream: null }),
  unreadableStatus,
  gitStatusOf(firstCheckProject.id, { branch: null, upstream: null, activity: "checking" }),
];

// A long project name beside a long branch name with both counts non-zero. The scenarios fix the
// sidebar at its minimum docked width (`layout/paneWidth.ts`'s `PANES.sidebar.min`), the worst case
// for the badge-versus-name squeeze, or at a width where title and branch each keep a visible share
// of the focus header for the branch-only fade and marquee. Branches stay left-to-right
// in an RTL interface; the short branch verifies that large counts remain visible when no branch
// text fits. Long branches are clipped at their start, so the end shows and only the marquee and
// the tooltip reach the beginning. The first long branch is pushing, keeping
// its upward activity spinner distinct from the scrolling ahead-count arrow in the row and focus header.
const squeezeProject = projectOf(
  "p-squeeze",
  workspace_.id,
  "A project with a genuinely long name that does not fit a narrow sidebar",
);
const squeezeSession = sessionOf("s-squeeze", workspace_.id, squeezeProject.id, "Working on it", "idle");
const squeezeStatus = gitStatusOf(squeezeProject.id, {
  branch: "feature/ABC-1234-a-genuinely-long-branch-name-a-branch-title-that-will-not-fit-in-a-narrow-sidebar",
  activity: "pushing",
  ahead: 12,
  behind: 345,
});
const regionalProject = projectOf("p-regional", workspace_.id, "Regional deployment coordination with a project name too long for the sidebar");
const regionalStatus = gitStatusOf(regionalProject.id, {
  branch: "feature/regional-deployment-status-and-tooltip-wrapping-verification",
  ahead: 12,
  behind: 345,
});
const countsProject = projectOf("p-counts", workspace_.id, "Counts beside a clipped branch");
const countsStatus = gitStatusOf(countsProject.id, { branch: "main", ahead: 12345, behind: 67890 });
const squeezeProjects = [squeezeProject, regionalProject, countsProject];
const squeezeSessions = [
  squeezeSession,
  sessionOf("s-regional", workspace_.id, regionalProject.id, "Working on it", "idle"),
  sessionOf("s-counts", workspace_.id, countsProject.id, "Working on it", "idle"),
];
const squeezeStatuses = [squeezeStatus, regionalStatus, countsStatus];

// Short branches and a wider sidebar keep both count arrows visible throughout a transfer.
const pushPreview = projectOf("p-transfer-push", workspace_.id, "Pushing");
const pullPreview = projectOf("p-transfer-pull", workspace_.id, "Pulling");
const noCountsPreview = projectOf("p-transfer-no-counts", workspace_.id, "Pushing with no counts");
const transferState = snapshotState({
  workspaces: [workspace_],
  projects: [pushPreview, pullPreview, noCountsPreview],
  gitStatuses: [
    gitStatusOf(pushPreview.id, { branch: "main", activity: "pushing", ahead: 3, behind: 2 }),
    gitStatusOf(pullPreview.id, { branch: "main", activity: "pulling", behind: 2 }),
    gitStatusOf(noCountsPreview.id, { branch: "main", activity: "pushing" }),
  ],
});

const openProjectMenu = (name: string) => (ui: Ui) => ui.press(ui.t("sidebar.project.actions", { name }));

const openGitSubmenu = (name: string) => [
  openProjectMenu(name),
  (ui: Ui) => ui.press(ui.t("sidebar.project.git")),
  (ui: Ui) => ui.wait(300),
];
// The failure mark gives way to the spinning glyph while the next check runs; the error stays in the status.
const retryingStatus = gitStatusOf(retryingProject.id, { activity: "checking", error: "fetch: Could not resolve host 'origin'" });
const failureProjects = [errorProject, unreadableProject, retryingProject];
const failureState = snapshotState({
  workspaces: [workspace_],
  projects: failureProjects,
  sessions: [
    ...sessions.filter(({ project_id }) => project_id === errorProject.id || project_id === unreadableProject.id),
    sessionOf("s-retrying", workspace_.id, retryingProject.id, "Working on it", "idle"),
  ],
  gitStatuses: [errorStatus, unreadableStatus, retryingStatus],
});

const normalProjects = [...projects, ...squeezeProjects].filter(({ id }) => id !== errorProject.id && id !== unreadableProject.id);
const badgesState = snapshotState({
  workspaces: [workspace_],
  projects: normalProjects,
  sessions: [...sessions, ...squeezeSessions].filter(({ project_id }) => normalProjects.some(({ id }) => id === project_id)),
  gitStatuses: [...gitStatuses, ...squeezeStatuses].filter(({ project }) => normalProjects.some(({ id }) => id === project)),
});
const longFailureState = snapshotState({
  workspaces: [workspace_], projects: [squeezeProject], sessions: [squeezeSession],
  gitStatuses: [{ ...squeezeStatus, activity: "idle", error: `fetch: Could not resolve host 'origin'; remote URL: ssh://git@ssh.github.com:443/octoboard/${"long-diagnostic-segment/".repeat(30)}repository.git; END-OF-DIAGNOSTIC` }],
});
const gitMissingProject = projectOf("p-git-missing", workspace_.id, "Without Git");
const gitMissingState = snapshotState({
  workspaces: [workspace_], projects: [gitMissingProject],
  sessions: [sessionOf("s-git-missing", workspace_.id, gitMissingProject.id, "Working on it", "idle")],
  gitStatuses: [gitStatusOf(gitMissingProject.id, { branch: null, upstream: null, error: "git was not found on the login shell's PATH", error_code: "binary_not_found" })],
});
const restoreProject = projectOf("p-restore", workspace_.id, "Search API مرحبا 東京 UnbrokenProjectNameForRestoreConfirmationWrapping");
const restoreState = snapshotState({ workspaces: [workspace_], projects: [restoreProject], gitStatuses: [gitStatusOf(restoreProject.id)] });
const restoreFixture = { state: restoreState, git: RESTORE_GIT, files: RESTORE_FILES };
const openRestore = [...openGitSubmenu(restoreProject.name), (ui: Ui) => ui.press(ui.t("sidebar.project.restoreChanges"))];

const switchBranch = "feature/search-ranking";
const longBranch = "feature/a-long-local-branch-name-to-check-menu-width-and-overflow";
const switchGit: FixtureGit = {
  ...RESTORE_GIT,
  branches: [
    { name: longBranch, commit: "def123456789" },
    { name: switchBranch, commit: RESTORE_GIT.worktrees[0].head! },
    { name: "main", commit: RESTORE_GIT.worktrees[0].head! },
    { name: "feature/regional-deployment", commit: "fed123456789" },
  ],
};
const switchFixture = {
  ...restoreFixture,
  git: switchGit,
  projectBranchSwitches: { [restoreProject.id]: { [switchBranch]: {
    git: { ...switchGit, worktrees: switchGit.worktrees.map((worktree) => ({ ...worktree, branch: switchBranch })) },
    files: RESTORE_FILES,
    status: gitStatusOf(restoreProject.id, { branch: switchBranch, upstream: null }),
  } } },
};
const openSwitch = [...openGitSubmenu(restoreProject.name), (ui: Ui) => ui.press(ui.t("sidebar.project.switchBranch")), (ui: Ui) => ui.wait(300)];
const showSwitchStatus = [...openSwitch, (ui: Ui) => ui.hoverIndicator(ui.t("sidebar.project.switchBranch"))];

const hostState = snapshotState({ workspaces: [workspace_], projects: [restoreProject], gitStatuses: [gitStatusOf(restoreProject.id, { ahead: 2 })] });
const divergedState = snapshotState({ workspaces: [workspace_], projects: [restoreProject], gitStatuses: [gitStatusOf(restoreProject.id, { ahead: 2, behind: 3 })] });
const openPull = [...openGitSubmenu(restoreProject.name), (ui: Ui) => ui.press(ui.t("sidebar.project.pullBranch")), (ui: Ui) => ui.wait(300)];

/** What a merge that met conflicts lists: one conflicted path per line, one of them far longer than the alert is wide. */
const CONFLICTED_PATHS = [
  "packages/api/src/handlers/searchIndexRebuildScheduler/rebuildSchedulerWithBackoffAndJitterAndShardRebalancing/configuration.ts",
  "packages/api/src/routes.ts",
  "docs/architecture/search-index.md",
  "pnpm-lock.yaml",
].join("\n");

const openIn = (item: "sidebar.project.systemTerminal" | "common.fileManager") => [openProjectMenu(restoreProject.name), (ui: Ui) => ui.press(ui.t("common.openIn")), (ui: Ui) => ui.wait(300), (ui: Ui) => ui.press(ui.t(item)), (ui: Ui) => ui.wait(300)];

/** What a repository's `pre-push` hook (`pnpm verify`) prints before it refuses the push: a run of check lines with
 * a few failures whose file path and message are far longer than the dialog is wide, then Git's own closing line. */
const PUSH_HOOK_OUTPUT = [
  "> search-api@0.0.0 verify /Users/dev/code/search-api",
  "> node scripts/verify.mjs --base origin/main",
  "",
  "verify: baseline origin/main (3 packages affected)",
  ...Array.from({ length: 36 }, (_, i) => `  ok    lint        packages/api/src/handlers/route-${String(i + 1).padStart(2, "0")}.ts (${12 + ((i * 7) % 41)} ms)`),
  "  FAIL  typecheck   packages/api/src/handlers/searchIndexRebuildScheduler/rebuildSchedulerWithBackoffAndJitter.ts:214:31 - error TS2345: Argument of type '{ shardId: string; reason: \"scheduled\" | \"manual\" | \"retry\"; attempts: number; backoff: { initialMs: number; maxMs: number; jitter: number } }' is not assignable to parameter of type 'RebuildRequest'.",
  "          Object literal may only specify known properties, and 'attempts' does not exist in type 'RebuildRequest'.",
  ...Array.from({ length: 18 }, (_, i) => `  ok    typecheck   packages/api/src/indexing/segment-${String(i + 1).padStart(2, "0")}.ts`),
  "  FAIL  test        packages/api/src/handlers/__tests__/searchIndexRebuildScheduler.test.ts > rebuild scheduler > keeps the retry delay within the configured maximum when the previous attempt failed repeatedly",
  "          AssertionError: expected 61440 to be less than or equal to 30000",
  "            at /Users/dev/code/search-api/packages/api/src/handlers/__tests__/searchIndexRebuildScheduler.test.ts:88:41",
  "            at processTicksAndRejections (node:internal/process/task_queues:105:5)",
  ...Array.from({ length: 24 }, (_, i) => `  ok    test        packages/api/src/indexing/__tests__/segment-${String(i + 1).padStart(2, "0")}.test.ts (${3 + ((i * 5) % 19)} tests)`),
  "  FAIL  format      packages/api/src/handlers/searchIndexRebuildScheduler/rebuildSchedulerWithBackoffAndJitter.ts (not formatted; run `pnpm format` to rewrite it)",
  "",
  "verify: 3 of 78 checks failed (typecheck 1, test 1, format 1) in 4m 52s",
  "error: failed to push some refs to 'https://github.com/octoboard/search-api.git'",
].join("\n");

export const gitScenarios: Scenario[] = [
  ...[
    { id: "github", host: "GitHub", remote: "https://github.com/octoboard/search-api" },
    { id: "custom-host", host: "code.example.org", remote: "https://code.example.org/octoboard/search-api" },
  ].map(({ id, host, remote }): Scenario => ({
    id: `project-open-in-${id}`,
    hostActions: true,
    group: "Projects",
    category: "normal",
    title: `Open a project in ${host}`,
    description: `Open in groups File manager, System terminal and ${host}, the system terminal with the plain terminal icon. The repository destination uses ${id === "custom-host" ? "the hostname and a globe icon" : `the ${host} brand icon, and a GitLab or Bitbucket remote shows its own in the same place`}.`,
    state: snapshotState({
      workspaces: [workspace_], projects: [{ ...restoreProject, remote_url: remote }],
      gitStatuses: [gitStatusOf(restoreProject.id)],
    }),
    steps: [openProjectMenu(restoreProject.name), (ui) => ui.press(ui.t("common.openIn"))],
  })),
  {
    id: "project-push-disabled-while-pushing",
    group: "Projects",
    category: "normal",
    title: "Push unavailable while a push is running",
    description: "The project's push is still running (its badge shows a spinner), and the Git submenu of its actions menu is open: Push current branch is dimmed and cannot be chosen, with no reason beside it, while the other Git items stay available.",
    state: snapshotState({ workspaces: [workspace_], projects: [restoreProject], gitStatuses: [gitStatusOf(restoreProject.id, { activity: "pushing", ahead: 2 })] }),
    steps: openGitSubmenu(restoreProject.name),
  },
  {
    id: "project-pull-disabled-no-upstream",
    group: "Projects",
    category: "normal",
    title: "Pull unavailable without an upstream",
    description: "The project's branch has no upstream, and the Git submenu of its actions menu is open: Pull current branch is dimmed and cannot be chosen, with its reason, No upstream, in muted text under its label and the longer explanation as the item's description for assistive technology (not shown on screen), while the other Git items stay available. A project that is not on a branch (detached HEAD) disables the same item with Not on a branch.",
    state: snapshotState({ workspaces: [workspace_], projects: [restoreProject], gitStatuses: [gitStatusOf(restoreProject.id, { upstream: null })] }),
    steps: openGitSubmenu(restoreProject.name),
  },
  {
    id: "git-transfer-badges", group: GROUP, category: "normal",
    title: "Push and pull count indicators",
    description: "Each transfer keeps a spinner at the start. Pushing scrolls only ↑ beside 3 upward, with the opposite ↓ arrow and both numbers still; pulling shows only ↓2, because it has no commits ahead of upstream, and scrolls that arrow downward. The zero-count push shows only the spinner and branch.",
    state: transferState,
    preferences: { sidebarWidth: 480 },
  },
  {
    id: "git-pull-focus", group: GROUP, category: "normal",
    title: "Pulling in project focus",
    description: "The focus header shows the spinner while only the ↓ count arrow scrolls downward; the zero ahead count is omitted.",
    state: transferState,
    preferences: { sidebarWidth: 480, sidebarWorkspace: workspace_.id, sidebarFocus: `project:${pullPreview.id}` },
  },
  {
    id: "git-badges-errors", group: GROUP, category: "exceptional",
    title: "Fetch and branch-read failures",
    description: "A deliberate fetch error and a HEAD read error each put a danger-coloured circled \"!\" named Git check failed at the start of the badge, in place of the branch glyph. It is a button of its own: pressing it opens a popover with the reason, the remedy and then Git's own text in a block of its own, held open here for the unreadable branch (the top row). Its short diagnostic takes only the height it needs, with no unnecessary scroll region; the floating Copy button copies the complete original text. The badge's tooltip (hover the branch or counts) covers only the branch and counts and never mentions the failure; the unreadable-branch row has no branch or counts, so only the mark stands there with no tooltip. The third row's next check is already running after a failure: the spinning glyph takes the mark's place, with no mark and no failure in the row's name, and the mark returns only if that run fails again.",
    state: failureState, preferences: { sidebarWidth: 260 },
    steps: [(ui) => ui.openGitFailure((name) => name.startsWith(unreadableProject.name))],
  },
  {
    id: "git-badge-git-missing", group: GROUP, category: "exceptional",
    title: "Branch badge when Git is missing",
    description: "The status check found no Git on the machine: the badge is the failure mark alone, with no branch or counts, and its popover is held open. It words the failure as an error alert does: the sentence that Git is not installed or not on PATH, the remedy to install it where sessions run and try again, and last two buttons at the trailing edge: Download Git (external-link icon), then Try again. Git's own error text is not shown, so there is no diagnostic block or Copy button.",
    state: gitMissingState, preferences: { sidebarWidth: 260 },
    steps: [(ui) => ui.openGitFailure()],
  },
  {
    id: "git-badge-focus-long-error", group: GROUP, category: "exceptional",
    title: "Fetch failure at the narrowest project focus header",
    description: "The failure is deliberate: fetch cannot resolve origin. The failure mark's popover is open with the reason, remedy and a single long diagnostic line. Scroll all the way to the right: END-OF-DIAGNOSTIC must be fully readable clear of the floating Copy button, which stays at the top right and copies the entire line. At the narrowest sidebar the mark and the two counts take more than half of the header's free width, so the branch has no room and the badge shows only them, while the title (workspace over project name) keeps the rest and fades at its end. Hovering the counts shows the badge's tooltip, which does not mention the failure.",
    state: longFailureState,
    preferences: { sidebarWidth: 260, sidebarWorkspace: workspace_.id, sidebarFocus: `project:${squeezeProject.id}` },
    steps: [(ui) => ui.openGitFailure()],
  },
  {
    id: "git-project-menu",
    group: "Projects",
    category: "normal",
    title: "Project Git actions",
    description: "Restore file changes is separated from Pull and Push and marked as destructive. Selecting it opens a confirmation before changing files.",
    ...restoreFixture,
    projectRestores: { [restoreProject.id]: RESTORED_PROJECT },
    steps: openGitSubmenu(restoreProject.name),
  },
  {
    id: "git-switch-branch", group: "Projects", category: "normal",
    title: "Local branch menu",
    description: "The third menu lists local branches and checks the current one. A long branch name is clipped at the menu's edge and, with the pointer resting on it, a tooltip carries the full name, long enough to wrap onto a second line. Under a right-to-left language the menu reads right to left but the branch name stays left to right: both lines of the tooltip start at its left edge, reading as one left-to-right block, not the second line sitting at the right. Selecting feature/search-ranking switches immediately.",
    ...switchFixture,
    steps: [...openSwitch, (ui) => ui.hoverMenuLabel(longBranch, longBranch)],
  },
  {
    id: "git-switch-branch-empty", group: "Projects", category: "normal",
    title: "No local branches",
    description: "The project's Switch branch submenu holds one greyed-out item, No local branches, with the empty-data (inbox) icon.",
    ...restoreFixture, git: { ...RESTORE_GIT, branches: [], worktrees: RESTORE_GIT.worktrees.map((worktree) => ({ ...worktree, head: null, branch: null })) },
    state: snapshotState({ workspaces: [workspace_], projects: [restoreProject], gitStatuses: [gitStatusOf(restoreProject.id, { branch: null, upstream: null })] }),
    steps: openSwitch,
  },
  {
    id: "git-switch-branch-loading", group: "Projects", category: "normal",
    title: "Loading local branches",
    description: "The Switch branch submenu is open on one dimmed Loading… entry with a grey spinner in the icon's place, until the list arrives.",
    ...switchFixture,
    projectBranches: { [restoreProject.id]: "pending" },
    steps: openSwitch,
  },
  {
    id: "git-switch-branch-list-error", group: "Projects", category: "exceptional",
    title: "Local branches could not be read",
    description: "The branch submenu closes when the list fails to load. The error icon beside the Switch branch chevron shows Git's diagnostic in a tooltip. Opening Switch branch again reads the list again.",
    ...switchFixture,
    projectBranches: { [restoreProject.id]: { code: "git_failed", params: { detail: "fatal: unable to read refs/heads" }, message: "Unable to list local branches" } },
    steps: showSwitchStatus,
  },
  {
    id: "git-switch-branch-no-git", group: "Projects", category: "exceptional",
    title: "Local branches could not be read, Git missing",
    description: "The branch submenu closes when Git is unavailable. The error icon beside the Switch branch chevron opens a tooltip explaining how to make Git available where sessions run.",
    ...switchFixture,
    projectBranches: { [restoreProject.id]: { code: "binary_not_found", params: { binary: "git" }, message: "git was not found on the login shell's PATH" } },
    steps: showSwitchStatus,
  },
  {
    id: "git-switch-branch-cut-short", group: "Projects", category: "exceptional",
    title: "Local branches, the list cut off",
    description: "A warning icon sits beside the Switch branch chevron. Its tooltip explains why some branches are missing. The submenu still offers the available branches.",
    ...switchFixture,
    git: { ...switchGit, branchesCut: true },
    steps: showSwitchStatus,
  },
  {
    id: "git-restore-confirm",
    group: "Projects",
    category: "normal",
    title: "Restore file changes confirmation",
    description: "The title is the plain Restore file changes and the first sentence names the project as a chip; the message distinguishes tracked edits and staged new files from untracked and ignored files. Cancel leaves the project intact; confirming restores the fixture's tracked file and retains its notes and ignored cache.",
    ...restoreFixture,
    projectRestores: { [restoreProject.id]: RESTORED_PROJECT },
    steps: openRestore,
  },
  {
    id: "git-pull-merge-confirm",
    group: "Projects",
    category: "normal",
    title: "Pull and merge confirmation",
    description: "Pull current branch on a branch that has diverged from its upstream opens a confirmation, titled Pull and merge, instead of pulling: its first sentence names the project as a chip, which wraps where the name is long, and gives the commits ahead and behind, and the message says a merge commit will be created. The buttons are Cancel and Pull and merge, which is not marked as destructive, and neither is focused when it opens: focus starts on the dialog itself. Confirming pulls, merges and shows a notice.",
    state: divergedState,
    projectPullOutcome: { kind: "needs_merge", ahead: 2, behind: 3 },
    steps: openPull,
  },
  {
    id: "git-push-error",
    group: "Projects",
    category: "exceptional",
    title: "Push failed",
    description: "A refused push is reported in the error alert dialog, which requires OK: its title says the branch could not be pushed and its body goes straight to what to do, with Git's own message only in the Error details disclosure, closed here. A refused pull (Git's message again behind Error details), a refused branch switch and a failed restore use the same alert, each with its own title and wording.",
    state: hostState,
    projectPushError: { code: "git_push_failed", params: { detail: "To https://github.com/octoboard/search-api.git\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs to 'https://github.com/octoboard/search-api.git'" }, message: "Git push failed" },
    steps: [...openGitSubmenu(restoreProject.name), (ui) => ui.press(ui.t("sidebar.project.pushBranch")), (ui) => ui.wait(300)],
  },
  {
    id: "git-push-hook-output-error",
    group: "Projects",
    category: "exceptional",
    title: "Push failed with long hook output",
    description: "The push was stopped by a pre-push hook that printed about ninety lines, with Error details open. The raw text sits in a block that preserves original line breaks without automatic wrapping, scrolls its long lines (the file paths and type error) horizontally, is capped at 40% of the window's height and, when the output exceeds that cap, scrolls inside itself with a fade at the edge. It opens scrolled to its end, where the failed checks' summary and Git's own failed to push some refs stand; scroll up for the rest. The floating Copy button stays at the top right and copies the entire original output. Resize the window's height with the controls to see the cap follow it.",
    state: hostState,
    projectPushError: { code: "git_push_failed", params: { detail: PUSH_HOOK_OUTPUT }, message: "Git push failed" },
    steps: [...openGitSubmenu(restoreProject.name), (ui) => ui.press(ui.t("sidebar.project.pushBranch")), (ui) => ui.wait(300), (ui) => ui.press(ui.t("error.diagnostics"))],
  },
  {
    id: "git-push-in-progress-error",
    group: "Projects",
    category: "exceptional",
    title: "Push refused while another is running",
    description: "A push refused because the project's previous push is still running (from a second window, or one that has not yet seen the pushing status) is reported in the error alert dialog, which requires OK: its title says the branch could not be pushed and its body is two plain sentences, saying that the project's push is still running and to wait for it to finish, with no remedy line after them and no Error details disclosure. A restore refused during an unfinished merge or rebase reads alike.",
    state: hostState,
    projectPushError: { code: "push_in_progress", params: {}, message: "A push of this project is still running." },
    steps: [...openGitSubmenu(restoreProject.name), (ui) => ui.press(ui.t("sidebar.project.pushBranch")), (ui) => ui.wait(300)],
  },
  {
    id: "git-pull-merge-conflict-error",
    group: "Projects",
    category: "exceptional",
    title: "Pull and merge met conflicts",
    description: "Pull and merge, confirmed, meets conflicts and the daemon cancels the merge: the confirmation itself turns into its failure form, titled \"Could not pull the branch\", with a single OK in place of Cancel and Pull and merge. It says the merge was cancelled and nothing changed and what to do next in the terminal, Terminal shown as a chip; the conflicted paths are in the Error details disclosure, open here, one per line, with the long one scrolling horizontally and the floating Copy button copying the whole list. A pull refused for any other reason raises the error alert over the open confirmation instead.",
    state: divergedState,
    projectPullOutcome: { kind: "needs_merge", ahead: 2, behind: 3 },
    projectPullMergeError: { code: "pull_merge_conflict", params: { detail: CONFLICTED_PATHS }, message: `Merging the upstream into this branch causes conflicts, so the merge was cancelled and nothing changed: ${CONFLICTED_PATHS}` },
    steps: [...openPull, (ui) => ui.press(ui.t("dialog.pullMerge.confirm")), (ui) => ui.wait(300), (ui) => ui.press(ui.t("error.diagnostics"))],
  },
  {
    id: "project-open-panel-menu",
    hostActions: true,
    group: "Projects",
    category: "normal",
    title: "A project's Open panel menu",
    description: "Website's menu with no project panel on screen: below the separator, Open panel sits directly above Open in, and its submenu is open with Files, Processes and Terminal, each beside its own icon (Processes' is the SquareActivity glyph of its toggle, the Terminal's the framed one the Terminal toggle uses). There is no Report item and no Browse files.",
    state: snapshotState({ workspaces: [SAMPLE.workspace], projects: [SAMPLE.web, SAMPLE.api], sessions: SAMPLE.sessions }),
    steps: [openProjectMenu(SAMPLE.web.name), (ui) => ui.press(ui.t("sidebar.project.openPanel"))],
  },
  {
    id: "project-open-panel-terminal",
    group: "Projects",
    category: "normal",
    title: "A project's Terminal panel opened from its menu",
    description: "Open panel, then Terminal, chosen from Website's menu with no session open and no shell running: the project's Files and Terminal panels fill the right pane, and the Terminal has started one shell, at a prompt in the project's folder, ~/code/website. A project that already has shells only gets its panel opened, with no new tab.",
    state: snapshotState({ workspaces: [SAMPLE.workspace], projects: [SAMPLE.web, SAMPLE.api], sessions: SAMPLE.sessions }),
    steps: [openProjectMenu(SAMPLE.web.name), (ui) => ui.press(ui.t("sidebar.project.openPanel")), (ui) => ui.wait(300), (ui) => ui.press(ui.t("panel.terminal.name")), (ui) => ui.wait(600)],
  },
  {
    id: "project-open-file-manager-error",
    hostActions: true,
    group: "Projects",
    category: "exceptional",
    title: "Open in file manager failed",
    description: "A refused launch of the system file manager is reported in the error alert dialog, titled \"Could not open in the file manager\"; its body goes straight to what to do, with the system's reason only in the Error details disclosure, closed here. The system terminal refusing to open reads alike.",
    state: hostState,
    projectDirectoryOpenError: { code: "directory_unavailable", params: { detail: "open exited with status 1: The file /Users/dev/code/search-api does not exist." }, message: "The system file manager could not be opened" },
    steps: openIn("common.fileManager"),
  },
  {
    id: "git-badges",
    group: GROUP,
    category: "normal",
    title: "Branch badges",
    state: badgesState,
    preferences: { sidebarWidth: 260 },
    description: "Remote counts, turning double arrows for checks and spinners for transfers, detached and missing branches, and long labels. A clipped branch loses its beginning and keeps its end. Hover a clipped project name or branch to scroll only that text, while state glyphs, arrows and counts stay visible; hovering row controls leaves both labels still. Hover badges for their full details, and drag the sidebar wider to inspect clipping.",
  },
  {
    id: "git-badge-focus",
    group: GROUP,
    category: "exceptional",
    title: "Unreadable branch in project focus",
    state: failureState,
    preferences: { sidebarWorkspace: workspace_.id, sidebarFocus: `project:${unreadableProject.id}` },
    description: "The focus header has only the danger-coloured failure mark named Git check failed, with no branch, counts or tooltip; press it for the reason, the remedy and then Git's own text about the unreadable branch.",
  },
  {
    id: "git-badge-focus-long",
    group: GROUP,
    category: "normal",
    title: "Long title and branch sharing the project focus header",
    state: badgesState,
    preferences: { sidebarWidth: 400, sidebarWorkspace: workspace_.id, sidebarFocus: `project:${squeezeProject.id}` },
    description: "The title (workspace over project name) and the branch each take half of the header's free width. The branch fades at its start and shows its end, and the title fades at its end; hover either for its own marquee, while the glyph and both counts stay visible. The leading spinner turns during pushing, and the always-visible ahead-count arrow scrolls upward; hover the glyph for the pushing status. Hovering the workspace subtitle or header controls leaves both still.",
  },
  {
    id: "git-push-accepted",
    group: GROUP,
    category: "normal",
    title: "Push accepted",
    state: badgesState,
    description: "The acceptance notice appears after pushing the current branch.",
    steps: [
      ...openGitSubmenu(evenProject.name),
      (ui) => ui.press(ui.t("sidebar.project.pushBranch")),
      (ui) => ui.wait(300),
    ],
  },
];
