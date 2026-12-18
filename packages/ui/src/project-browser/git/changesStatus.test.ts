import { expect, it } from "vitest";

import type { ErrorPresentation } from "../../errors/errorPresentation";
import type { WorktreeInfo } from "../../protocol";
import { branchGone, changesStatus, partsLoading } from "./changesStatus";
import type { Comparison } from "./useBranchComparison";
import type { BranchList } from "./useBranchList";
import type { CommitList } from "./useCommitList";
import type { CommittedState, UncommittedState } from "./gitReviewState";

const message = "boom" as unknown as ErrorPresentation;
const tree = (head: string | null, scopePresent = true): WorktreeInfo => ({ id: "w", root: "/home/me/code/repo", main: false, head, branch: "topic", scope_present: scopePresent });
const listed = (state: "loading" | "loaded" | "error" = "loaded", options: { worktree?: WorktreeInfo; own?: boolean; complete?: boolean } = {}): UncommittedState => ({
  state: "listed",
  worktree: options.worktree ?? tree("c1"),
  own: options.own ?? true,
  list:
    state === "loaded"
      ? { state, head: "c1", items: [], complete: options.complete ?? true, refreshing: false }
      : state === "error"
        ? { state, message, unavailable: false, refreshing: false }
        : { state },
});
const branchesOf = (names: string[], complete = true): BranchList => ({ state: "loaded", branches: names.map((name) => ({ name, commit: "c1" })), complete, sentAt: 20 });
const loadedComparison = (complete = true): Comparison => ({
  state: "loaded",
  left: { branch: "main", commit: "c1" },
  right: { branch: "topic", commit: "c2" },
  base: "c1000000000",
  items: [],
  complete,
  receivedAt: 10,
});
const compare = (comparison: Extract<CommittedState, { state: "compare" }>["comparison"], commits?: Extract<CommittedState, { state: "compare" }>["commits"], baseKind: "local" | "remote" | "empty" = "local"): CommittedState => ({
  state: "compare",
  branch: "topic",
  base: baseKind === "empty" ? "" : "main",
  baseKind,
  comparison,
  commits,
});
const status = (uncommitted: UncommittedState, committed: CommittedState, branches = branchesOf(["main", "topic"])) =>
  changesStatus({ branches, uncommitted, committed });

it("says nothing about a branch checked out nowhere or in the project's own worktree", () => {
  expect(status({ state: "notCheckedOut", branch: "topic" }, { state: "none" }).notices).toEqual([]);
  expect(status(listed(), { state: "none" }).notices).toEqual([]);
});

it("names the worktree another branch's changes are read from by its folder's name, and a scope it lacks", () => {
  expect(status(listed("loaded", { own: false, worktree: tree("c1", false) }), { state: "none" }).notices).toEqual([
    { id: "worktree", name: "repo", root: "/home/me/code/repo", scope: "missing" },
  ]);
});

it.each([
  ["missing", "missing"], ["link", "link"], ["not_a_directory", "not_a_directory"], ["other", "other"],
  ["permission_denied", "permission_denied"], ["a_future_cause", "other"],
] as const)("says why the worktree lacks the scope when its cause is %s", (scopeCause, cause) => {
  const worktree = { ...tree("c1", false), scope_cause: scopeCause };
  expect(status(listed("loaded", { own: false, worktree }), { state: "none" }).notices).toEqual([{ id: "worktree", name: "repo", root: "/home/me/code/repo", scope: cause }]);
});

it("says a worktree with no commit yet has none", () => {
  expect(status(listed("loaded", { worktree: tree(null) }), { state: "none" }).notices).toEqual([{ id: "unborn" }]);
});

it("says a branch with no remote branch lists all its commits, instead of naming a fork", () => {
  const empty = { ...loadedComparison(), left: { branch: "", commit: "t0", empty: true }, base: "t0" };
  expect(status(listed(), compare({ state: "loading" }, undefined, "empty")).notices).toEqual([{ id: "noRemote", branch: "topic" }]);
  expect(status(listed(), compare(empty, undefined, "empty")).notices).toEqual([{ id: "noRemote", branch: "topic" }]);
  expect(status(listed(), compare({ state: "loading" }, undefined, "remote")).notices).toEqual([{ id: "comparing", base: "main" }]);
});

it("says what the committed part is while it is read, and what it is made of once it is", () => {
  expect(status(listed(), { state: "noBase" }).notices).toEqual([{ id: "noBase" }]);
  expect(status(listed(), compare({ state: "loading" })).notices).toEqual([{ id: "comparing", base: "main" }]);
  expect(status(listed(), compare(loadedComparison(), { state: "loading" })).notices).toEqual([
    { id: "base", base: "main", baseCommit: "c100000", tip: "c2" },
    { id: "listingCommits" },
  ]);
});

it("keeps the tip when only its abbreviated commit matches the fork", () => {
  const comparison = { ...loadedComparison(), base: "a12a0940000", right: { branch: "topic", commit: "a12a0941111" } };
  expect(status(listed(), compare(comparison)).notices).toEqual([
    { id: "base", base: "main", baseCommit: "a12a094", tip: "a12a094" },
  ]);
});

it("names another branch's worktree before the comparison notices", () => {
  const other = listed("loaded", { own: false });
  expect(status(other, compare(loadedComparison(), { state: "loading" })).notices).toEqual([
    { id: "worktree", name: "repo", root: "/home/me/code/repo" },
    { id: "base", base: "main", baseCommit: "c100000", tip: "c2" },
    { id: "listingCommits" },
  ]);
  expect(status(other, { state: "noBase" }).notices).toEqual([{ id: "worktree", name: "repo", root: "/home/me/code/repo" }, { id: "noBase" }]);
});

it("collects the parts that failed, in the order of the list", () => {
  const failures = status(listed("error"), compare(loadedComparison(), { state: "error", message })).failures;
  expect(failures.map(({ key, title }) => [key, title])).toEqual([
    ["uncommitted", "git.error.list"],
    ["commits", "git.changes.commitsFailed"],
  ]);
  expect(status(listed(), compare({ state: "error", message })).failures.map(({ key }) => key)).toEqual(["committed"]);
});

it("is partial when the uncommitted list, the comparison or the commits were cut, and says how many commits are listed when only the newest were", () => {
  expect(status(listed("loaded", { complete: false }), { state: "none" }).partial).toBe(true);
  // Which part was cut is told apart: the uncommitted one by the worktree line's `cut` notice, the committed one by its own flag.
  expect(status(listed("loaded", { complete: false }), { state: "none" })).toMatchObject({ committedPartial: false });
  // The project's own working copy is named only for the mark of its changes cut short.
  expect(status(listed("loaded", { complete: false }), { state: "none" }).notices[0]).toMatchObject({ id: "worktree", cut: true });
  expect(status(listed(), { state: "none" }).notices.some((notice) => notice.id === "worktree")).toBe(false);
  expect(status(listed(), compare(loadedComparison(false)))).toMatchObject({ committedPartial: true });
  expect(status(listed(), compare(loadedComparison(false))).notices.some((notice) => notice.id === "worktree" && notice.cut)).toBe(false);
  expect(status(listed(), compare(loadedComparison(false))).partial).toBe(true);
  expect(status(listed(), compare(loadedComparison())).partial).toBe(false);
  const commits = (complete: boolean, commitsComplete: boolean): CommitList => ({ state: "loaded", base: "c1", tip: "c2", items: [], count: 100, complete, commitsComplete });
  // Grouped by commit, the commits' own completeness stands for the comparison's.
  expect(status(listed(), compare(loadedComparison(false), commits(true, true))).partial).toBe(false);
  expect(status(listed(), compare(loadedComparison(), commits(false, true))).partial).toBe(true);
  expect(status(listed(), compare(loadedComparison(), commits(true, false))).commitsCut).toBe(100);
  expect(status(listed(), compare(loadedComparison(), commits(true, true))).commitsCut).toBeUndefined();
  // Only the daemon's say that there were more commits than listed counts: a cut change budget has its own note.
  expect(status(listed("loaded", { complete: false }), compare(loadedComparison(false), commits(false, true))).commitsCut).toBeUndefined();
});

it("names the compared branches a complete list no longer has", () => {
  expect(status(listed(), compare(loadedComparison()), branchesOf(["main"])).goneBranches).toEqual(["topic"]);
  expect(status(listed(), compare(loadedComparison()), branchesOf(["main"], false)).goneBranches).toEqual([]);
});

it("tells which parts are still being read", () => {
  expect(partsLoading({ uncommitted: listed("loading"), committed: compare(loadedComparison(), { state: "loading" }) })).toEqual({ uncommitted: true, committed: true });
  expect(partsLoading({ uncommitted: listed(), committed: { state: "noBase" } })).toEqual({ uncommitted: false, committed: false });
});

it("takes a branch for gone only when a complete list lacks it and no worktree has it checked out with no commit yet", () => {
  expect(branchGone("topic", branchesOf(["main"]), tree("c1"))).toBe(true);
  expect(branchGone("topic", branchesOf(["main"]), undefined)).toBe(true);
  expect(branchGone("topic", branchesOf(["main", "topic"]), tree("c1"))).toBe(false);
  expect(branchGone("topic", branchesOf(["main"], false), tree("c1"))).toBe(false);
  expect(branchGone("topic", { state: "loading" }, tree("c1"))).toBe(false);
  expect(branchGone(undefined, branchesOf([]), undefined)).toBe(false);
  // The repository's first branch is in no list until it has a commit.
  expect(branchGone("topic", branchesOf([]), tree(null))).toBe(false);
});

it("names the project's own worktree too when its copy of the project's folder cannot be read, the line carrying the mark", () => {
  const worktree = { ...tree("c1", false), scope_cause: "link" };
  expect(status(listed("loaded", { own: true, worktree }), { state: "none" }).notices).toEqual([{ id: "worktree", name: "repo", root: "/home/me/code/repo", scope: "link" }]);
});
