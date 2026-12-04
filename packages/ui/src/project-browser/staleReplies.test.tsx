// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";

import { CodedError } from "../errors/codedError";
import { isolate } from "../i18n/isolate";
import type { BrowseEntry, ChangeGroup, Event, FileContent, ClientRequestBody } from "../protocol";
import { DaemonProvider, type Daemon } from "../store";
import { daemonError } from "../test/daemonError";
import { fileRangeReply, sampleBytes, type RangeRequest } from "../test/fileRange";
import { testDaemon } from "../test/testDaemon";
import { changeItem, type ChangeItem } from "./git/changes";
import type { DirListing } from "./tree";
import { useChangeList, type ChangeList } from "./git/useChangeList";
import { useBranchComparison } from "./git/useBranchComparison";
import { useCommitList } from "./git/useCommitList";
import { useBranchList } from "./git/useBranchList";
import { shortCommit } from "./git/shortCommit";
import { useChangeReader, type ChangeOrigin, type ChangeReader } from "./git/useChangeReader";
import { useDirectoryListings, type DirectoryListings } from "./files/useDirectoryListings";
import { useFileReader, type FileReader } from "./files/useFileReader";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A daemon whose replies the test hands out itself, in whatever order it likes. */
type Pending = { body: ClientRequestBody; resolve: (event: Event) => void; reject: (err: Error) => void };

/** Every request any test left unanswered and every root it mounted, settled and unmounted after
 * each test: the listings' window-wide limit is module state, and a listing still out would count
 * against the next test. */
const leftOver: Pending[] = [];
const roots: Root[] = [];

function controlledDaemon() {
  const pending: Pending[] = [];
  const daemon = testDaemon({
    state: { connectionState: "open", snapshotEpoch: 1 },
    request: (body) =>
      new Promise((resolve, reject) => {
        const request = { body, resolve, reject };
        pending.push(request);
        leftOver.push(request);
      }),
  });
  return { daemon, pending };
}

function mount<T>(daemon: Daemon, use: () => T): { current: () => T } {
  let latest: T;
  const Probe = () => {
    latest = use();
    return null;
  };
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  roots.push(root);
  act(() =>
    root.render(
      <DaemonProvider value={daemon}>
        <Probe />
      </DaemonProvider>,
    ),
  );
  return { current: () => latest };
}

afterEach(async () => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  await act(async () => leftOver.splice(0).forEach((request) => request.reject(new Error("test over"))));
  document.body.replaceChildren();
});

const listing = (path: string, rootId: string, names: string[]): Event => ({
  type: "project_dir",
  id: null,
  project: "p",
  worktree: null,
  path,
  root_id: rootId,
  entries: names.map((name): BrowseEntry => ({ name, kind: "file", size: 1, version: "v1", target: null })),
  complete: true,
});
const names = (held: DirListing | undefined) => (held?.state === "loaded" ? held.entries.map((e) => e.name) : held?.state);

it("takes a directory's latest listing only, and drops what was held when the project's directory is replaced", async () => {
  const { daemon, pending } = controlledDaemon();
  const hook = mount<DirectoryListings>(daemon, () => useDirectoryListings("p", false));
  act(() => hook.current().want(["", "src"]));
  const [rootFirst, src] = pending.splice(0);
  act(() => hook.current().refresh([""]));
  const [rootSecond] = pending.splice(0);
  await act(async () => rootSecond.resolve(listing("", "dir-1", ["new.ts"])));
  await act(async () => rootFirst.resolve(listing("", "dir-1", ["old.ts"])));
  expect(names(hook.current().listings.get(""))).toEqual(["new.ts"]);

  await act(async () => src.resolve(listing("src", "dir-1", ["a.ts"])));
  act(() => hook.current().refresh([""]));
  await act(async () => pending.splice(0)[0].resolve(listing("", "dir-2", ["other.ts"])));
  // The listing of `src` came from the directory that was replaced, so it is asked for again.
  expect(names(hook.current().listings.get("src"))).toBe("loading");
  expect(pending.map((p) => "path" in p.body && p.body.path)).toEqual(["src"]);
});

/** What the daemon client rejects a pending request with when its connection closes. */
const connectionClosed = () => new CodedError("The connection closed.", "connection_closed", {});

const file = (path: string, text: string, version = "1"): Event => {
  const content: FileContent = { size: text.length, kind: "text", media_type: null, text, data: null };
  return { type: "project_file", id: null, project: "p", worktree: null, path, source: { kind: "live", root_id: "r", version }, file: content };
};

it("shows the file moved to loading until its own reply, whatever the earlier reads answer", async () => {
  const { daemon, pending } = controlledDaemon();
  const hook = mount<FileReader>(daemon, () => useFileReader("p"));
  act(() => hook.current().open("a.ts"));
  act(() => hook.current().open("b.ts"));
  const [readA, readB] = pending.splice(0);
  await act(async () => readA.resolve(file("a.ts", "a")));
  expect(hook.current().subject).toMatchObject({ path: "b.ts", content: { state: "loading" } });
  await act(async () => readB.resolve(file("b.ts", "b")));
  expect(hook.current().subject).toMatchObject({ path: "b.ts", content: { state: "file", body: { text: "b" } } });
});

it("reads the file again after a reconnect, keeping what is shown through a lost read and an unchanged version", async () => {
  const { daemon, pending } = controlledDaemon();
  const hook = mount<FileReader>(daemon, () => useFileReader("p"));
  act(() => hook.current().open("a.ts"));
  await act(async () => pending.splice(0)[0].resolve(file("a.ts", "a")));
  const shown = hook.current().subject?.content;

  // The connection drops with a read out: the body stays.
  act(() => hook.current().reload());
  await act(async () => pending.splice(0)[0].reject(connectionClosed()));
  expect(hook.current().subject?.content).toBe(shown);

  // The reconnect's snapshot reads it again; the same version keeps the very same content.
  act(() => daemon.store.setState((state) => ({ snapshotEpoch: state.snapshotEpoch + 1 })));
  expect(pending.map((p) => p.body.type)).toEqual(["read_project_file"]);
  await act(async () => pending.splice(0)[0].resolve(file("a.ts", "a")));
  expect(hook.current().subject?.content).toBe(shown);
  expect(hook.current().shown).toEqual({ state: "read", version: "1" });
});

const TOO_LARGE = { limit: "file_bytes", max: "4194304", size: "9000000" };

it("reads an image past the read budget in parts and shows it as read at the version of the parts", async () => {
  const { daemon, pending } = controlledDaemon();
  const bytes = sampleBytes(40);
  const hook = mount<FileReader>(daemon, () => useFileReader("p"));
  act(() => hook.current().open("big.png"));
  await act(async () => pending.splice(0)[0].reject(daemonError("limit_exceeded", TOO_LARGE)));
  expect(hook.current().shown).toEqual({ state: "loading" });
  // The parts are asked one at a time, until the file is whole.
  for (let parts = 0; pending.length > 0; parts++) {
    expect(parts).toBeLessThan(10);
    const [part] = pending.splice(0);
    expect(part.body).toMatchObject({ type: "read_file_range", file: { kind: "project", project: "p", path: "big.png" }, slot: "viewer" });
    await act(async () => part.resolve(fileRangeReply(bytes, part.body as RangeRequest, { cap: 16, version: "v5" })));
  }
  expect(hook.current().subject?.content).toMatchObject({ state: "file", body: { kind: "image", mediaType: "image/png", size: 40 } });
  expect(hook.current().shown).toEqual({ state: "read", version: "v5" });
});

it("shows an image past the most as the stand-in, as an error for listings to read again, with no part asked", async () => {
  const { daemon, pending } = controlledDaemon();
  const hook = mount<FileReader>(daemon, () => useFileReader("p"));
  act(() => hook.current().open("huge.png"));
  await act(async () => pending.splice(0)[0].reject(daemonError("limit_exceeded", { limit: "file_bytes", max: "4194304", size: String(40 * 1024 * 1024) })));
  expect(pending).toEqual([]);
  expect(hook.current().subject?.content).toEqual({ state: "file", body: { kind: "tooLarge", size: 40 * 1024 * 1024 } });
  expect(hook.current().shown).toEqual({ state: "error", changing: undefined });
});

it("sends no further part of an image read that a read again has replaced", async () => {
  const { daemon, pending } = controlledDaemon();
  const bytes = sampleBytes(40);
  const hook = mount<FileReader>(daemon, () => useFileReader("p"));
  act(() => hook.current().open("big.png"));
  await act(async () => pending.splice(0)[0].reject(daemonError("limit_exceeded", TOO_LARGE)));
  const [firstPart] = pending.splice(0);
  expect(firstPart.body.type).toBe("read_file_range");
  act(() => hook.current().reload());
  expect(pending.map((p) => p.body.type)).toEqual(["read_project_file"]);
  await act(async () => firstPart.resolve(fileRangeReply(bytes, firstPart.body as RangeRequest, { cap: 16 })));
  expect(pending.map((p) => p.body.type)).toEqual(["read_project_file"]);
});

it("sends no further part of an image read once another file is open", async () => {
  const { daemon, pending } = controlledDaemon();
  const bytes = sampleBytes(40);
  const hook = mount<FileReader>(daemon, () => useFileReader("p"));
  act(() => hook.current().open("big.png"));
  await act(async () => pending.splice(0)[0].reject(daemonError("limit_exceeded", TOO_LARGE)));
  const [firstPart] = pending.splice(0);
  act(() => hook.current().open("b.ts"));
  await act(async () => firstPart.resolve(fileRangeReply(bytes, firstPart.body as RangeRequest, { cap: 16 })));
  expect(pending.map((p) => p.body)).toMatchObject([{ type: "read_project_file", path: "b.ts" }]);
});

/** Mounts `use` over arguments the test changes later, as a parent re-rendering with new props does. */
function mountWith<A, T>(daemon: Daemon, initial: A, use: (args: A) => T): { current: () => T; set: (args: A) => void } {
  let latest: T;
  let args = initial;
  const Probe = () => {
    latest = use(args);
    return null;
  };
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  roots.push(root);
  const render = () =>
    act(() =>
      root.render(
        <DaemonProvider value={daemon}>
          <Probe />
        </DaemonProvider>,
      ),
    );
  render();
  return {
    current: () => latest,
    set: (next) => {
      args = next;
      render();
    },
  };
}

const changes = (worktree: string | null, path: string): Event => ({
  type: "project_changes",
  id: null,
  project: "p",
  worktree,
  head: "c1",
  changes: [{ group: "untracked", old: { state: "absent" }, new: { state: "present", path, kind: "file", source: { kind: "live", root_id: "r", version: "1" } } }],
  complete: true,
});
const listed = (list: ChangeList) => (list.state === "loaded" ? list.items.map((item) => item.path) : list.state);

it("shows the changes of the worktree chosen last, whichever worktree's list answers last", async () => {
  const { daemon, pending } = controlledDaemon();
  const hook = mountWith(daemon, undefined as string | undefined, (worktree) => useChangeList("p", worktree, true));
  hook.set("side");
  const [own, side] = pending.splice(0);
  expect(side.body).toMatchObject({ type: "list_project_changes", worktree: "side" });
  await act(async () => side.resolve(changes("side", "side.txt")));
  await act(async () => own.resolve(changes(null, "own.txt")));
  expect(listed(hook.current().list)).toEqual(["side.txt"]);
});

it("keeps at most two Git list requests out in the window, sending the next as one finishes", async () => {
  const { daemon, pending } = controlledDaemon();
  for (const project of ["a", "b", "c"]) mount(daemon, () => useChangeList(project, undefined, true));
  expect(pending.map((p) => "project" in p.body && p.body.project)).toEqual(["a", "b"]);
  await act(async () => pending.splice(0, 1)[0].resolve(changes(null, "a.txt")));
  expect(pending.map((p) => "project" in p.body && p.body.project)).toEqual(["b", "c"]);
});

const OWN: ChangeOrigin = { kind: "worktree", worktree: undefined };
const item = (path: string, group: ChangeGroup = "unstaged"): ChangeItem =>
  changeItem({ group, old: { state: "present", path, kind: "file", source: { kind: "index", worktree: "w", blob: "b" } }, new: { state: "absent" } });
const change = (path: string, patch: string): Event => ({
  type: "project_change",
  id: null,
  project: "p",
  worktree: null,
  group: "unstaged",
  head: null,
  old: { state: "present", path, kind: "file", source: { kind: "index", worktree: "w", blob: "b" }, file: null, lines: null },
  new: { state: "absent" },
  patch: { size: patch.length, kind: "text", media_type: null, text: patch, data: null },
});

it("shows the change moved to loading until its own reply, and never a change of another group under its key", async () => {
  const { daemon, pending } = controlledDaemon();
  const hook = mount<ChangeReader>(daemon, () => useChangeReader("p"));
  act(() => hook.current().open(item("a.ts"), OWN));
  act(() => hook.current().open(item("b.ts"), OWN));
  const [readA, readB] = pending.splice(0);
  expect(readB.body).toMatchObject({ type: "read_project_change", slot: "viewer", change: { group: "unstaged", old: { path: "b.ts" } } });
  await act(async () => readA.resolve(change("a.ts", "-a\n")));
  expect(hook.current().subject).toMatchObject({ path: "b.ts", content: { state: "loading" } });
  await act(async () => readB.resolve(change("b.ts", "-b\n")));
  expect(hook.current().subject).toMatchObject({ path: "b.ts", content: { state: "change", change: { patch: "-b\n" } } });
  const unstagedKey = hook.current().subject?.key;
  act(() => hook.current().open(item("b.ts", "staged"), OWN));
  expect(hook.current().subject?.key).not.toBe(unstagedKey);
  expect(hook.current().subject?.content).toEqual({ state: "loading" });
});

it("words a comparison's source as plain text too, each branch and commit isolated, for a tooltip", () => {
  const { daemon } = controlledDaemon();
  const hook = mount<ChangeReader>(daemon, () => useChangeReader("p"));
  act(() =>
    hook.current().open(item("a.ts"), {
      kind: "comparison",
      left: { branch: "main", commit: "1234567890abcdef" },
      right: { branch: "feature", commit: "fedcba0987654321" },
      base: "0123456789abcdef",
    }),
  );
  expect(hook.current().subject?.sourceText).toBe(`${isolate("feature")} forked from ${isolate("main")} at ${isolate(shortCommit("0123456789abcdef"))}, now at ${isolate(shortCommit("fedcba0987654321"))}`);
});

it("tags a staged or unstaged change with its stage, and marks the rest by their status", () => {
  const { daemon } = controlledDaemon();
  const hook = mount<ChangeReader>(daemon, () => useChangeReader("p"));
  act(() => hook.current().open(item("a.ts", "staged"), OWN));
  expect(hook.current().subject).toMatchObject({ stage: "Staged", source: undefined, sourceText: undefined, status: "deleted" });
  act(() => hook.current().open(item("a.ts", "unstaged"), OWN));
  expect(hook.current().subject).toMatchObject({ stage: "Unstaged", status: "deleted" });
  act(() => hook.current().open(item("b.ts", "untracked"), OWN));
  expect(hook.current().subject).toMatchObject({ stage: undefined, source: undefined, sourceText: undefined, status: "untracked" });
});

it("gives a conflicted or compared change no stage tag, and its status as the list had it", () => {
  const { daemon } = controlledDaemon();
  const hook = mount<ChangeReader>(daemon, () => useChangeReader("p"));
  act(() => hook.current().open(changeItem({ group: "conflicted", path: "c.ts", conflict: "both_modified" }), OWN));
  expect(hook.current().subject).toMatchObject({ stage: undefined, status: "conflicted" });
  const compared = changeItem({ group: "committed", old: { state: "absent" }, new: { state: "present", path: "d.ts", kind: "file", source: { kind: "index", worktree: "w", blob: "b" } } });
  act(() =>
    hook.current().open(compared, {
      kind: "comparison",
      left: { branch: "main", commit: "1234567890abcdef" },
      right: { branch: "feature", commit: "fedcba0987654321" },
      base: "0123456789abcdef",
    }),
  );
  expect(hook.current().subject).toMatchObject({ stage: undefined, status: "added" });
});

it("keeps a failed change list on screen through a background refresh, and shows loading when asked again", async () => {
  const { daemon, pending } = controlledDaemon();
  const hook = mount(daemon, () => useChangeList("p", undefined, true));
  const failed = { code: "git_failed", params: { detail: "boom" }, message: "boom" };
  await act(async () => pending.splice(0)[0].reject(new CodedError(failed.message, failed.code, failed.params)));
  expect(hook.current().list).toMatchObject({ state: "error", refreshing: false });
  // A reconnect asks again in the background: the failure, and its Try again, stay.
  act(() => daemon.store.setState((state) => ({ snapshotEpoch: state.snapshotEpoch + 1 })));
  expect(hook.current().list).toMatchObject({ state: "error", refreshing: true });
  await act(async () => pending.splice(0)[0].reject(new CodedError(failed.message, failed.code, failed.params)));
  act(() => void hook.current().refresh());
  expect(hook.current().list).toEqual({ state: "loading" });
});

it("sends a request replacing one in its own slot at once, past the window's bound", async () => {
  const { daemon, pending } = controlledDaemon();
  const a = mount(daemon, () => useChangeList("a", undefined, true));
  mount(daemon, () => useChangeList("b", undefined, true));
  mount(daemon, () => useChangeList("c", undefined, true));
  expect(pending.map((p) => "project" in p.body && p.body.project)).toEqual(["a", "b"]);
  act(() => void a.current().refresh());
  expect(pending.map((p) => "project" in p.body && p.body.project)).toEqual(["a", "b", "a"]);
});

const endpoint = (branch: string, commit: string) => ({ branch, commit });
const comparison = (left: string, right: string, rightCommit: string, path: string): Event => ({
  type: "project_comparison",
  id: null,
  project: "p",
  left: endpoint(left, "c-left"),
  right: endpoint(right, rightCommit),
  base: "c-base",
  changes: [{ group: "committed", old: { state: "absent" }, new: { state: "present", path, kind: "file", source: { kind: "commit", commit: rightCommit, branch: null, blob: "b" } } }],
  complete: true,
});
const compared = (state: ReturnType<typeof useBranchComparison>["comparison"]) =>
  state.state === "loaded" ? [state.right.commit, ...state.items.map((i) => i.path)] : state.state;

it("shows the comparison of the branches chosen last, whichever comparison answers last", async () => {
  const { daemon, pending } = controlledDaemon();
  const hook = mountWith(daemon, "a" as string, (right) => useBranchComparison("p", "main", "local", right, true));
  hook.set("b");
  const [a, b] = pending.splice(0);
  expect(b.body).toMatchObject({ type: "compare_project_branches", left: "main", right: "b", slot: "comparison:p" });
  await act(async () => b.resolve(comparison("main", "b", "c-b", "b.txt")));
  await act(async () => a.resolve(comparison("main", "a", "c-a", "a.txt")));
  expect(compared(hook.current().comparison)).toEqual(["c-b", "b.txt"]);
});

it("keeps a comparison's commits through a reconnect, and asks again only for one lost with the connection", async () => {
  const { daemon, pending } = controlledDaemon();
  const hook = mountWith(daemon, "a" as string, (right) => useBranchComparison("p", "main", "local", right, true));
  await act(async () => pending.splice(0)[0].resolve(comparison("main", "a", "c-a", "a.txt")));
  act(() => daemon.store.setState((state) => ({ snapshotEpoch: state.snapshotEpoch + 1 })));
  expect(pending).toEqual([]);
  expect(compared(hook.current().comparison)).toEqual(["c-a", "a.txt"]);

  hook.set("b");
  await act(async () => pending.splice(0)[0].reject(connectionClosed()));
  expect(hook.current().comparison).toEqual({ state: "loading" });
  act(() => daemon.store.setState((state) => ({ snapshotEpoch: state.snapshotEpoch + 1 })));
  expect(pending.map((p) => p.body)).toMatchObject([{ type: "compare_project_branches", right: "b" }]);
});

it("sends a commit list lost with the connection again once the connection is back, and keeps one it was answered", async () => {
  const { daemon, pending } = controlledDaemon();
  const range = { branch: "topic", baseBranch: "main", base: "c0", tip: "c1" };
  const hook = mount(daemon, () => useCommitList("p", range, true));
  const reply = (): Event => ({ type: "project_commits", id: null, project: "p", base: "c0", tip: "c1", commits: [], complete: true, commits_complete: true });
  await act(async () => pending.splice(0)[0].reject(connectionClosed()));
  expect(hook.current().commits).toEqual({ state: "loading" });
  act(() => daemon.store.setState((state) => ({ snapshotEpoch: state.snapshotEpoch + 1 })));
  expect(pending.map((p) => p.body)).toMatchObject([{ type: "list_project_commits", base: "c0", tip: "c1" }]);
  await act(async () => pending.splice(0)[0].resolve(reply()));
  expect(hook.current().commits).toMatchObject({ state: "loaded", base: "c0", tip: "c1" });
  act(() => daemon.store.setState((state) => ({ snapshotEpoch: state.snapshotEpoch + 1 })));
  expect(pending).toEqual([]);
});

it("reads a compared change from the comparison's two commits, and never takes another pair's reply", async () => {
  const { daemon, pending } = controlledDaemon();
  const hook = mount<ChangeReader>(daemon, () => useChangeReader("p"));
  const entry = changeItem({ group: "committed", old: { state: "present", path: "a.ts", kind: "file", source: { kind: "commit", commit: "c1", branch: null, blob: "o" } }, new: { state: "absent" } });
  const origin = (rightCommit: string): ChangeOrigin => ({ kind: "comparison", left: endpoint("main", "c1"), right: endpoint("topic", rightCommit), base: "c0" });
  act(() => hook.current().open(entry, origin("c2")));
  act(() => hook.current().open(entry, origin("c3")));
  const [first, second] = pending.splice(0);
  expect(second.body).toMatchObject({ type: "read_project_comparison_change", slot: "viewer", left: { commit: "c1" }, right: { commit: "c3" }, base: "c0" });
  const reply = (rightCommit: string, patch: string): Event => ({
    type: "project_comparison_change",
    id: null,
    project: "p",
    left: endpoint("main", "c1"),
    right: endpoint("topic", rightCommit),
    base: "c0",
    old: { state: "present", path: "a.ts", kind: "file", source: { kind: "commit", commit: "c1", branch: null, blob: "o" }, file: null, lines: null },
    new: { state: "absent" },
    patch: { size: patch.length, kind: "text", media_type: null, text: patch, data: null },
  });
  // The first read finished before the second superseded it: its reply is of the other pair.
  await act(async () => first.resolve(reply("c2", "-from c2\n")));
  expect(hook.current().subject?.content).toEqual({ state: "loading" });
  await act(async () => second.resolve(reply("c3", "-from c3\n")));
  expect(hook.current().subject).toMatchObject({ content: { state: "change", change: { patch: "-from c3\n" } } });
  expect(hook.current().subject?.key).toContain("c3");
});

it("reads a commit's change between it and its parent, never takes another commit's reply, and asks its bodies the same way", async () => {
  const { daemon, pending } = controlledDaemon();
  const hook = mount<ChangeReader>(daemon, () => useChangeReader("p"));
  const commitSide = (commit: string, blob: string) => ({ state: "present", path: "a.ts", kind: "file", source: { kind: "commit", commit, branch: null, blob } }) as const;
  const entry = changeItem({ group: "committed", old: commitSide("c1", "o"), new: commitSide("c2", "n") });
  const origin = (commit: string, parent: string | null): ChangeOrigin => ({ kind: "commit", commit, parent, subject: "s" });
  act(() => hook.current().open(entry, origin("c2", "c1")));
  act(() => hook.current().open(entry, origin("c3", "c2")));
  const [first, second] = pending.splice(0);
  expect(second.body).toMatchObject({ type: "read_project_commit_change", slot: "viewer", commit: "c3", parent: "c2", change: { old: { path: "a.ts" } } });
  const reply = (commit: string, parent: string, patch: string): Event => ({
    type: "project_commit_change",
    id: null,
    project: "p",
    commit,
    parent,
    old: { ...commitSide(parent, "o"), file: null, lines: 1 },
    new: { ...commitSide(commit, "n"), file: null, lines: 1 },
    patch: { size: patch.length, kind: "text", media_type: null, text: patch, data: null },
  });
  await act(async () => first.resolve(reply("c2", "c1", "-from c2\n")));
  expect(hook.current().subject?.content).toEqual({ state: "loading" });
  await act(async () => second.resolve(reply("c3", "c2", "-from c3\n")));
  expect(hook.current().subject).toMatchObject({ content: { state: "change", change: { patch: "-from c3\n" } } });
  expect(hook.current().subject?.sourceText).toBe(`Commit ${isolate("c3")}, compared with its parent ${isolate("c2")}`);

  const content = hook.current().subject?.content;
  if (content?.state !== "change" || !content.change.loadBodies) throw new Error("no bodies to load");
  const bodies = content.change.loadBodies();
  expect(pending[0].body).toMatchObject({ type: "read_project_commit_change_bodies", slot: "viewer-bodies", commit: "c3", parent: "c2" });
  await act(async () => pending.splice(0)[0].resolve({ type: "project_commit_change_bodies", id: null, project: "p", commit: "c3", parent: "c2", old: { ...commitSide("c2", "o"), file: { size: 1, kind: "text", media_type: null, text: "o", data: null }, lines: 1 }, new: { ...commitSide("c3", "n"), file: { size: 1, kind: "text", media_type: null, text: "n", data: null }, lines: 1 } }));
  await expect(bodies).resolves.toMatchObject({ old: "o", new: "n" });
});

const indexSide = (blob: string) => ({ state: "present", path: "a.ts", kind: "file", source: { kind: "index", worktree: "w", blob }, lines: null }) as const;
const bodiesOf = (text: (side: "old" | "new") => string): Event => ({
  type: "project_change_bodies",
  id: null,
  project: "p",
  worktree: null,
  group: "staged",
  old: { ...indexSide("o"), file: { size: 1, kind: "text", media_type: null, text: text("old"), data: null } },
  new: { ...indexSide("n"), file: { size: 1, kind: "text", media_type: null, text: text("new"), data: null } },
});

/** Opens a staged change of a file on both sides and answers its patch, returning what the viewer holds. */
async function openedChange(onWorktreeGone?: () => void) {
  const { daemon, pending } = controlledDaemon();
  const hook = mount<ChangeReader>(daemon, () => useChangeReader("p", onWorktreeGone));
  const item = changeItem({ group: "staged", old: indexSide("o"), new: indexSide("n") });
  act(() => hook.current().open(item, { kind: "worktree", worktree: undefined }));
  await act(async () =>
    pending.splice(0)[0].resolve({
      type: "project_change",
      id: null,
      project: "p",
      worktree: null,
      group: "staged",
      head: null,
      old: { ...indexSide("o"), file: null },
      new: { ...indexSide("n"), file: null },
      patch: { size: 1, kind: "text", media_type: null, text: "@@ -1 +1 @@\n-a\n+b\n", data: null },
    }),
  );
  const content = hook.current().subject?.content;
  if (content?.state !== "change" || !content.change.loadBodies) throw new Error("the change offers no bodies");
  return { hook, pending, loadBodies: content.change.loadBodies };
}

it("reads a change's whole bodies only when asked, from the versions its patch reported", async () => {
  const { pending, loadBodies } = await openedChange();
  expect(pending).toEqual([]);
  const loaded = loadBodies();
  expect(pending[0].body).toMatchObject({
    type: "read_project_change_bodies",
    slot: "viewer-bodies",
    change: { group: "staged" },
    old: { state: "present", source: { blob: "o" } },
    new: { state: "present", source: { blob: "n" } },
  });
  await act(async () => pending[0].resolve(bodiesOf((side) => `${side}\n`)));
  expect(await loaded).toMatchObject({ old: "old\n", new: "new\n" });
});

it.each([
  ["the current path", "a.ts", "This file does not exist any more."],
  ["a different path", "previous-name.ts", expect.stringContaining("previous-name.ts")],
])("words a failed body read by the daemon's path only when it is not the current one: %s", async (_name, path, message) => {
  const { pending, loadBodies } = await openedChange();
  const outcome = expect(loadBodies()).rejects.toMatchObject({ reason: "failed", message });
  await act(async () => pending[0].reject(new CodedError("gone", "file_not_found", { path })));
  await outcome;
});

it.each([
  [{ code: "limit_exceeded", params: { limit: "file_bytes", size: "5242880", max: "4194304" } }, "unavailable"],
  [{ code: "unsupported_file_type", params: { file_type: "symlink" } }, "unavailable"],
  [{ code: "clean_filtered", params: { path: "asset.bin", filter: "lfs" } }, "unavailable"],
  [{ code: "source_changed", params: {} }, "changed"],
  [{ code: "request_superseded", params: {} }, "superseded"],
  [{ code: "git_failed", params: { detail: "no object" } }, "failed"],
])("tells why a change's bodies were not delivered: %j is %s", async ({ code, params }, reason) => {
  const { pending, loadBodies } = await openedChange();
  const outcome = expect(loadBodies()).rejects.toMatchObject({ reason });
  await act(async () => pending[0].reject(new CodedError("daemon said so", code, params)));
  await outcome;
});

it("closes on a change whose worktree a read finds gone, saying nothing, and tells whoever opened it", async () => {
  const { daemon, pending } = controlledDaemon();
  let gone = 0;
  const hook = mount<ChangeReader>(daemon, () => useChangeReader("p", () => gone++));
  const side: ChangeOrigin = { kind: "worktree", worktree: "w" };
  act(() => hook.current().open(item("a.ts"), side));
  await act(async () => pending.splice(0)[0].reject(new CodedError("gone", "worktree_unavailable", { worktree: "w" })));
  expect(hook.current().subject).toBeUndefined();
  expect(gone).toBe(1);

  // Any other failure is shown in the viewer.
  act(() => hook.current().open(item("a.ts"), side));
  await act(async () => pending.splice(0)[0].reject(new CodedError("broken", "git_failed", { detail: "no object" })));
  expect(hook.current().subject?.content).toMatchObject({ state: "change", change: { unavailable: expect.anything() } });
  expect(gone).toBe(1);
});

it("closes, saying nothing, when a change's bodies are asked of a worktree that is gone", async () => {
  let gone = 0;
  const { hook, pending, loadBodies } = await openedChange(() => gone++);
  const outcome = expect(loadBodies()).rejects.toMatchObject({ reason: "superseded" });
  await act(async () => pending[0].reject(new CodedError("gone", "worktree_unavailable", { worktree: "w" })));
  await outcome;
  expect(hook.current().subject).toBeUndefined();
  expect(gone).toBe(1);
});

it("counts branch lists and comparisons in the window's bound of two Git list requests", async () => {
  const { daemon, pending } = controlledDaemon();
  mount(daemon, () => useBranchList("a", true));
  mount(daemon, () => useBranchComparison("b", "main", "local", "topic", true));
  mount(daemon, () => useChangeList("c", undefined, true));
  expect(pending.map((p) => p.body.type)).toEqual(["list_project_branches", "compare_project_branches"]);
  await act(async () => pending.splice(0, 1)[0].resolve({ type: "project_branches", id: null, project: "a", branches: [], complete: true }));
  expect(pending.map((p) => p.body.type)).toEqual(["compare_project_branches", "list_project_changes"]);
});
