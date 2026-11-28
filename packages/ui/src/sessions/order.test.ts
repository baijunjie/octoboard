import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import { consoleOf, projectOf, sessionOf } from "../fixtures/builders";
import type { Project, Received, Session, SessionStatus } from "../protocol";
import { DEFAULT_SESSION_ORDER, type SessionOrder, archiveNeedsConfirmation, archivedDeletionScope, isUnusedSession, topStatus, INACTIVE_PROJECT_RANK, STATUS_RANK, archivePreviewSessions, projectRank, liveConsoleSessions, bindableOwners, type BindOwners, transferTargets, transferableBetween, archivedSessionRows, boundArchivedSessions, boundElsewhere, boundSessionsArchivedWith, NO_RANK_ENTRIES, trackRankEntries, compareSessions, type SessionRanking, focusGroups, liveSessionRows, liveSessions, notUnderConsoleSession, sessionsInTreeOrder, sortProjects, switchStrip, compareProjectNames } from "./order";
import { FOLLOWING_GIT_WORKFLOW } from "../git/gitWorkflow";
import { delegatingSessionIds, type ShownStatusKind } from "./sessionStatus";

/** No session delegates: the sessions of a test that does not look at delegated work. */
const NONE: ReadonlySet<string> = new Set();
const NO_RANKING: SessionRanking = { delegating: NONE, queuedSwitches: NONE, entries: NO_RANK_ENTRIES };
const rankingWith = (parts: Partial<SessionRanking>): SessionRanking => ({ ...NO_RANKING, ...parts });

const session = (id: string, status: Received<SessionStatus>, started_at: number, pinned = false, bound_to: string | null = null): Session => ({ compatibility: {}, send_mode: "now",
  id,
  agent: "claude",
  console_id: "c",
  project_id: "p",
  host_id: "h",
  kind: "project",
  role: bound_to ? "worker" : "coordinator",
  origin: "user",
  title: id,
  status,
  has_conversation: false,
  bound_to,
  started_at,
  status_changed_at: 0,
  pinned,
  locked: false, agent_session_id: null, colour: null, ordinal: null, account_id: null, config_dir: null, ended_at: null,
});

const project = (id: string, name: string, pinned = false): Project => ({
  id,
  console_id: "c",
  host_id: "h",
  name,
  path: `/${name}`,
  default_agent: null,
  source: "local",
  remote_url: null,
  trust_consent: false,
  pinned,
  tags: [],
  description: null,
  accounts: { claude: { kind: "inherit" }, codex: { kind: "inherit" }, grok: { kind: "inherit" } },
  launch: { claude: { compatibility: {}, model: null, effort: null }, codex: { compatibility: {}, model: null, effort: null }, grok: { compatibility: {}, model: null, effort: null } },
  git_workflow: FOLLOWING_GIT_WORKFLOW,
  versions: {},
});

describe("liveSessions", () => {
  it("puts pinned first, then a raised hand, idle, work and interrupted, newest first within a status", () => {
    const ordered = liveSessions([
      session("old-idle", "idle", 1),
      session("interrupted", "interrupted", 9),
      session("new-idle", "idle", 5),
      session("working", "working", 2),
      session("archived", "archived", 10),
      session("waiting", "waiting_user", 3),
      session("pinned", "interrupted", 0, true),
    ], NO_RANKING);
    expect(ordered.map((s) => s.id)).toEqual(["pinned", "waiting", "new-idle", "old-idle", "working", "interrupted"]);
  });

  it("puts pinned first, then newest first, whatever the status, when the sessions are sorted by start", () => {
    const ordered = liveSessions([
      session("old-waiting", "waiting_user", 1),
      session("interrupted", "interrupted", 9),
      session("working", "working", 5),
      session("archived", "archived", 10),
      session("pinned-old", "working", 0, true),
      session("pinned-new", "interrupted", 2, true),
    ], NO_RANKING, "started");
    expect(ordered.map((s) => s.id)).toEqual(["pinned-new", "pinned-old", "interrupted", "working", "old-waiting"]);
  });

  it("counts a session that is still starting as a running one, not as no session at all", () => {
    const starting = [session("starting", "starting", 1)];
    expect(liveSessions(starting, NO_RANKING).map((s) => s.id)).toEqual(["starting"]);
    expect(projectRank(starting, NONE, NONE)).not.toBe(INACTIVE_PROJECT_RANK);
    expect(topStatus(starting, NO_RANKING)).toBe("starting");
  });

  it("does not offer a console session that is still starting as an owner", () => {
    const owners = ["starting", "idle", "archived"].map((status) => ({ ...session(status, status as SessionStatus, 1), kind: "console" as const }));
    expect(liveConsoleSessions(owners, "c").map((s) => s.id)).toEqual(["idle"]);
  });
});

describe("bindableOwners", () => {
  const free = sessionOf("free", "c", "p", "Free", "idle");
  const hub = (id: string, status: SessionStatus, startedAt: number, extra: Partial<Session> = {}) => sessionOf(id, "c", undefined, id, status, { started_at: startedAt, ...extra });
  const peer = (id: string, status: SessionStatus, startedAt: number, extra: Partial<Session> = {}) => sessionOf(id, "c", "p", id, status, { started_at: startedAt, ...extra });
  const ids = (owners: BindOwners | undefined) => owners && { console: owners.console.map((s) => s.id), project: owners.project.map((s) => s.id) };
  const NOTHING = { console: [], project: [] };

  it("offers the running console sessions of its console and the running coordinators of its project, newest first", () => {
    const owners = bindableOwners([hub("old-hub", "idle", 1), peer("old-peer", "working", 2), hub("new-hub", "waiting_user", 5), peer("new-peer", "dormant", 6), free], free);
    expect(ids(owners)).toEqual({ console: ["new-hub", "old-hub"], project: ["new-peer", "old-peer"] });
  });

  it("leaves out sessions that are still starting, interrupted or archived", () => {
    const sessions = ["starting", "interrupted", "archived"].flatMap((status) => [hub(`hub-${status}`, status as SessionStatus, 1), peer(`peer-${status}`, status as SessionStatus, 1)]);
    expect(ids(bindableOwners(sessions, free))).toEqual(NOTHING);
  });

  it("leaves out the session itself and a worker, who cannot own a session", () => {
    const owners = bindableOwners([free, peer("worker", "idle", 1, { bound_to: "hub" }), peer("coordinator", "idle", 2)], free);
    expect(ids(owners)?.project).toEqual(["coordinator"]);
  });

  it("leaves out a console session of another console and a project session of another project", () => {
    const sessions = [sessionOf("other-hub", "other", undefined, "Other hub", "idle"), sessionOf("other-project", "c", "q", "Other project", "idle")];
    expect(ids(bindableOwners(sessions, free))).toEqual(NOTHING);
  });

  it.each<SessionStatus>(["idle", "working", "interrupted", "archived"])("offers no project session to a session that has a session bound to it (%s), but still the console sessions", (status) => {
    const owners = bindableOwners([hub("hub", "idle", 1), peer("peer", "idle", 2), free, peer("child", status, 3, { bound_to: "free" })], free);
    expect(ids(owners)).toEqual({ console: ["hub"], project: [] });
  });

  it("is not kept from project sessions by a session bound to another one", () => {
    const owners = bindableOwners([hub("hub", "idle", 1), peer("peer", "idle", 2), free, peer("child", "idle", 3, { bound_to: "peer" })], free);
    expect(ids(owners)?.project).toEqual(["peer"]);
  });

  it.each<[string, Session]>([
    ["a console session", hub("self", "idle", 1)],
    ["a bound session", peer("bound", "idle", 1, { bound_to: "hub" })],
    ["an archived session", peer("gone", "archived", 1)],
  ])("offers nothing, not even an empty list, to %s", (_name, target) => {
    expect(bindableOwners([hub("hub", "idle", 1), peer("peer", "idle", 2), target], target)).toBeUndefined();
  });

  it("reads any iterable of sessions", () => {
    expect(ids(bindableOwners(new Map([["hub", hub("hub", "idle", 1)]]).values(), free))?.console).toEqual(["hub"]);
  });
});

describe("topStatus", () => {
  it("uses the same priority as rows, regardless of pins, input order or recency", () => {
    const ordered = [
      session("waiting", "waiting_user", 1),
      session("idle", "idle", 2),
      { ...session("background", "idle", 3), background_tasks: [{ id: "watcher" }] },
      session("working", "working", 4, true),
    ];
    const kinds = ["waiting_user", "idle", "background", "working"];
    for (let index = 0; index < ordered.length; index++) {
      expect(topStatus(ordered.slice(index).reverse(), NO_RANKING)).toBe(kinds[index]);
    }
    expect(liveSessions(ordered.map((s) => ({ ...s, pinned: false })), NO_RANKING).map((s) => s.id))
      .toEqual(["waiting", "idle", "background", "working"]);
  });

  it("names every status there is but archived, each as the top one of a session in it", () => {
    const sessions: Record<Exclude<ShownStatusKind, "archived">, Session> = {
      waiting_user: session("waiting_user", "waiting_user", 1),
      dormant: session("dormant", "dormant", 1),
      paused: { ...session("paused", "idle", 1), paused: true },
      done: { ...session("done", "idle", 1), has_conversation: true },
      idle: session("idle", "idle", 1),
      delegated: session("delegated", "idle", 1),
      background: { ...session("background", "idle", 1), background_tasks: [{ id: "watcher" }] },
      working: session("working", "working", 1),
      starting: session("starting", "starting", 1),
      switching: { ...session("switching", "idle", 1), switching_account: true },
      reconnecting: { ...session("reconnecting", "idle", 1), holder_link: "pending" },
      unknown: session("unknown", "from_a_newer_daemon", 1),
      interrupted: session("interrupted", "interrupted", 1),
    };
    const delegating = delegatingSessionIds([...Object.values(sessions), session("child", "working", 2, false, "delegated")]);
    for (const [kind, one] of Object.entries(sessions)) expect(topStatus([one], rankingWith({ delegating }))).toBe(kind);
  });

  it("gives working priority over loading and loading priority over status unknown", () => {
    const starting = { ...session("starting", "starting", 3), prompt_on_launch: true };
    const unknown = session("unknown", "from_a_newer_daemon", 9);
    const working = session("working", "working", 1);
    expect(topStatus([unknown, starting, working], NO_RANKING)).toBe("working");
    expect(topStatus([unknown, starting], NO_RANKING)).toBe("starting");
  });

  it("puts interrupted last, and leaves out archived sessions", () => {
    expect(topStatus([], NO_RANKING)).toBeUndefined();
    expect(topStatus([session("interrupted", "interrupted", 1), session("archived", "archived", 2)], NO_RANKING)).toBe("interrupted");
    expect(topStatus([session("interrupted", "interrupted", 1), session("working", "working", 0)], NO_RANKING)).toBe("working");
    expect(topStatus([session("archived", "archived", 2)], NO_RANKING)).toBeUndefined();
    expect(topStatus([{ ...session("switching", "idle", 3), switching_account: true }], NO_RANKING)).toBe("switching");
  });

  it("lists a session in a status this client does not know after the working ones and before interrupted", () => {
    const sessions = [session("interrupted", "interrupted", 3), session("unknown", "from_a_newer_daemon", 2), session("working", "working", 1)];
    expect(liveSessions(sessions, NO_RANKING).map((s) => s.id)).toEqual(["working", "unknown", "interrupted"]);
  });

  it("shows the actual status of the newest loading session", () => {
    const starting = { ...session("starting", "starting", 2), prompt_on_launch: true };
    const switching = { ...session("switching", "interrupted", 1), switching_account: true, has_conversation: true };
    expect(topStatus([switching, starting], NO_RANKING)).toBe("starting");
    expect(topStatus([starting, { ...switching, started_at: 3 }], NO_RANKING)).toBe("switching");
  });
});

describe("a session whose process cannot be reached", () => {
  it("ranks by its stored status, so a project is not promoted for it, and is drawn as reconnecting where it is the top", () => {
    const working = { ...session("working", "working", 1), holder_link: "pending" as const };
    const idle = session("idle", "idle", 2);
    expect(topStatus([working, idle], NO_RANKING)).toBe("idle");
    expect(topStatus([working, session("w", "working", 0)], NO_RANKING)).toBe("reconnecting");
    expect(topStatus([working], NO_RANKING)).toBe("reconnecting");
    expect(projectRank([working], NONE, NONE)).toBe(STATUS_RANK.working);
  });

  it.each(["queued", "active"] as const)("keeps the stored rank while reconnecting with an account switch (%s)", (switchState) => {
    const reconnecting: Session = {
      ...session("reconnecting", "idle", 1),
      has_conversation: true,
      holder_link: "pending",
      switching_account: switchState === "active",
    };
    const queuedSwitches = switchState === "queued" ? new Set([reconnecting.id]) : NONE;
    const working = session("working", "working", 2);
    expect(projectRank([reconnecting], NONE, queuedSwitches)).toBe(STATUS_RANK.done);
    expect(topStatus([working, reconnecting], rankingWith({ queuedSwitches }))).toBe("reconnecting");
  });

  it("keeps the loading rank for a starting session while it reconnects", () => {
    const starting: Session = { ...session("starting", "starting", 1), holder_link: "pending" };
    expect(projectRank([starting], NONE, NONE)).toBe(STATUS_RANK.loading);
    expect(topStatus([starting], NO_RANKING)).toBe("reconnecting");
  });
});

describe("the order within one status", () => {
  const changedAt = (id: string, status: Received<SessionStatus>, started_at: number, status_changed_at: number): Session => ({ ...session(id, status, started_at), status_changed_at });

  it("orders sessions of one status by when they entered it, earliest first, so one that just arrived goes last", () => {
    const ordered = liveSessions([
      changedAt("new-start-old-entry", "idle", 9, 10),
      changedAt("just-arrived", "idle", 1, 30),
      changedAt("old-start-late-entry", "idle", 2, 20),
      changedAt("working", "working", 5, 1),
    ], NO_RANKING);
    expect(ordered.map((s) => s.id)).toEqual(["new-start-old-entry", "old-start-late-entry", "just-arrived", "working"]);
  });

  it("breaks a tie of entry times by the newest start, then by id", () => {
    const ordered = liveSessions([
      changedAt("b", "idle", 1, 7),
      changedAt("a", "idle", 1, 7),
      changedAt("newer", "idle", 3, 7),
    ], NO_RANKING);
    expect(ordered.map((s) => s.id)).toEqual(["newer", "a", "b"]);
  });

  it("leaves the entry time out when sorted by start", () => {
    const ordered = liveSessions([changedAt("old", "idle", 1, 1), changedAt("new", "working", 2, 99)], NO_RANKING, "started");
    expect(ordered.map((s) => s.id)).toEqual(["new", "old"]);
  });

  it("takes the later of the daemon's time and the rank change this window saw", () => {
    const a = changedAt("a", "idle", 1, 10);
    const b = changedAt("b", "idle", 2, 20);
    const entries = new Map([["a", { rank: STATUS_RANK.idle, since: 50 }]]);
    expect(compareSessions(a, b, NO_RANKING)).toBeLessThan(0);
    expect(compareSessions(a, b, rankingWith({ entries }))).toBeGreaterThan(0);
  });
});

describe("the order within one status, through every list that orders sessions", () => {
  const idleAt = (id: string, status_changed_at: number, extra: Partial<Session> = {}): Session => ({ ...session(id, "idle", 1), status_changed_at, ...extra });
  // "late" started first and entered idle last; the entry time, not the start, puts it at the end of its group.
  const entries = new Map([["late", { rank: STATUS_RANK.idle, since: 90 }]]);
  const ids = (list: readonly Session[]) => list.map((s) => s.id);

  it("puts pinned sessions first whatever time they entered their status", () => {
    const ordered = liveSessions([idleAt("early", 1), idleAt("pinned-late", 50, { pinned: true }), idleAt("late-unpinned", 40)], NO_RANKING);
    expect(ids(ordered)).toEqual(["pinned-late", "early", "late-unpinned"]);
  });

  it("gives the same order whatever order the sessions arrive in", () => {
    const all = [idleAt("a", 10), idleAt("b", 20), idleAt("c", 30), idleAt("w", 5, { status: "working" })];
    const permutations = [all, [...all].reverse(), [all[2], all[0], all[3], all[1]], [all[1], all[3], all[2], all[0]]];
    for (const input of permutations) expect(ids(liveSessions(input, NO_RANKING))).toEqual(["a", "b", "c", "w"]);
  });

  it("applies the entry time in the bound, nested, grouped and tree listings", () => {
    const owner: Session = { ...idleAt("hub", 0), kind: "console", project_id: null, started_at: 0 };
    const mine = (id: string, status_changed_at: number): Session => idleAt(id, status_changed_at, { bound_to: "hub" });
    const bound = [mine("late", 5), mine("early", 20)];
    // Without the observed change `late` entered idle first; with it, last.
    expect(ids(boundSessionsArchivedWith(bound, "hub", NO_RANKING))).toEqual(["late", "early"]);
    expect(ids(boundSessionsArchivedWith(bound, "hub", rankingWith({ entries })))).toEqual(["early", "late"]);
    expect(liveSessionRows(bound, rankingWith({ entries })).map((row) => row.session.id)).toEqual(["early", "late"]);
    const owners = new Map([["hub", { ...owner, id: "hub" }], ["hub2", { ...owner, id: "hub2" }]]);
    const twoOwners = [idleAt("x", 1, { bound_to: "hub" }), idleAt("y", 1, { bound_to: "hub2" })];
    expect(boundElsewhere(twoOwners, owners, rankingWith({ entries: new Map([["hub", { rank: STATUS_RANK.idle, since: 70 }]]) }))?.owners.map((o) => o.owner.id)).toEqual(["hub2", "hub"]);
    const inProject = (list: Session[]) => list.map((s) => ({ ...s, project_id: "a", console_id: "c" }));
    const groups = focusGroups([project("a", "alpha")], inProject(bound), "hub", rankingWith({ entries }));
    expect(groups[0].sessions.map((row) => row.session.id)).toEqual(["early", "late"]);
    const tree = sessionsInTreeOrder([consoleOf("c", "Main")], [project("a", "alpha")], inProject(bound), () => true, rankingWith({ entries }));
    expect(ids(tree)).toEqual(["early", "late"]);
  });

  // A rank the client alone derives, or one only a field other than `status` changes, gives the daemon's stamp no
  // news: the window's own observation puts the session at the end of the group it joined.
  it.each([
    { name: "an idle session that has a conversation (done)", from: { patch: { has_conversation: false } }, to: { patch: { has_conversation: true } } },
    { name: "a session that starts delegating", from: { patch: {} }, to: { patch: {}, delegating: true } },
    { name: "a session that gets paused", from: { patch: {} }, to: { patch: { paused: true } } },
    { name: "a session that starts running in the background", from: { patch: {} }, to: { patch: { background_tasks: [{ id: "b1" }] } } },
    { name: "a session an account switch queued in this window holds", from: { patch: {} }, to: { patch: {}, queued: true } },
  ] as { name: string; from: { patch: Partial<Session>; delegating?: boolean; queued?: boolean }; to: { patch: Partial<Session>; delegating?: boolean; queued?: boolean } }[])(
    "puts $name at the end of the group it joins",
    ({ from, to }) => {
      const world = (x: typeof from) => {
        const marked = (id: string, at: number, config: typeof from) => ({ ...idleAt(id, at), ...config.patch });
        const everyone = ["p1", "p2", "x"];
        const flagged = (key: "delegating" | "queued") => new Set(everyone.filter((id) => (id === "x" ? x[key] : to[key])));
        return { sessions: [marked("p1", 10, to), marked("p2", 20, to), marked("x", 5, x)], delegating: flagged("delegating"), queued: flagged("queued") };
      };
      const before = world(from);
      const after = world(to);
      const seen = trackRankEntries(NO_RANK_ENTRIES, before.sessions, before.delegating, before.queued, 100);
      const tracked = trackRankEntries(seen, after.sessions, after.delegating, after.queued, 200);
      expect(ids(liveSessions(after.sessions, rankingWith({ delegating: after.delegating, queuedSwitches: after.queued })))).toEqual(["x", "p1", "p2"]);
      expect(ids(liveSessions(after.sessions, rankingWith({ delegating: after.delegating, queuedSwitches: after.queued, entries: tracked })))).toEqual(["p1", "p2", "x"]);
    },
  );
});

describe("trackRankEntries", () => {
  const idle = session("a", "idle", 1);

  it("holds a session first seen with no observed change", () => {
    expect(trackRankEntries(NO_RANK_ENTRIES, [idle], NONE, NONE, 100).get("a")).toEqual({ rank: STATUS_RANK.idle, since: 0 });
  });

  it("keeps the same map while no rank changes", () => {
    const first = trackRankEntries(NO_RANK_ENTRIES, [idle], NONE, NONE, 100);
    expect(trackRankEntries(first, [{ ...idle, title: "renamed" }], NONE, NONE, 200)).toBe(first);
  });

  it("records the time a session's rank changes, including one only the client derives", () => {
    const first = trackRankEntries(NO_RANK_ENTRIES, [idle], NONE, NONE, 100);
    const working = trackRankEntries(first, [{ ...idle, status: "working" }], NONE, NONE, 200);
    expect(working.get("a")).toEqual({ rank: STATUS_RANK.working, since: 200 });
    const delegated = trackRankEntries(working, [{ ...idle, status: "idle" }], new Set(["a"]), NONE, 300);
    expect(delegated.get("a")).toEqual({ rank: STATUS_RANK.delegated, since: 300 });
  });

  it("holds a session that comes back after it was gone as one first seen", () => {
    const seen = trackRankEntries(NO_RANK_ENTRIES, [idle], NONE, NONE, 100);
    const gone = trackRankEntries(seen, [], NONE, NONE, 150);
    expect(trackRankEntries(gone, [idle], NONE, NONE, 200).get("a")).toEqual({ rank: STATUS_RANK.idle, since: 0 });
  });

  it("returns a new map when a session joins or leaves, though no held rank changed", () => {
    const first = trackRankEntries(NO_RANK_ENTRIES, [idle], NONE, NONE, 100);
    const joined = trackRankEntries(first, [idle, session("b", "idle", 2)], NONE, NONE, 200);
    expect(joined).not.toBe(first);
    expect(trackRankEntries(joined, [idle], NONE, NONE, 300)).not.toBe(joined);
  });

  it("places an observed arrival after every known entry time, though the daemon's clock is ahead of this window's", () => {
    const ahead = { ...session("ahead", "idle", 1), status_changed_at: 1_000_000 };
    const mover = session("mover", "working", 2);
    const first = trackRankEntries(NO_RANK_ENTRIES, [ahead, mover], NONE, NONE, 100);
    const arrived = { ...mover, status: "idle" as const, status_changed_at: 0 };
    const entries = trackRankEntries(first, [ahead, arrived], NONE, NONE, 200);
    expect(entries.get("mover")!.since).toBeGreaterThan(1_000_000);
    expect(liveSessions([arrived, ahead], rankingWith({ entries })).map((s) => s.id)).toEqual(["ahead", "mover"]);
  });

  it("places sessions that change rank in one step in the order of the daemon's stamps, then by id", () => {
    const at = (id: string, status: Received<SessionStatus>, status_changed_at: number): Session => ({ ...session(id, status, 1), status_changed_at });
    const first = trackRankEntries(NO_RANK_ENTRIES, [at("a", "working", 1), at("b", "working", 1), at("c", "working", 1)], NONE, NONE, 100);
    const entries = trackRankEntries(first, [at("c", "idle", 30), at("b", "idle", 10), at("a", "idle", 10)], NONE, NONE, 200);
    const since = (id: string) => entries.get(id)!.since;
    expect(since("a")).toBeLessThan(since("b"));
    expect(since("b")).toBeLessThan(since("c"));
  });

  it("reads a session of a daemon that sends no status_changed_at as having none, without breaking the order", () => {
    const { status_changed_at: _omitted, ...bare } = session("old", "idle", 1);
    const old = bare as Session;
    const tracked = trackRankEntries(trackRankEntries(NO_RANK_ENTRIES, [{ ...old, status: "working" }, session("peer", "working", 2)], NONE, NONE, 100), [old, session("peer", "working", 2)], NONE, NONE, 200);
    expect(Number.isFinite(tracked.get("old")!.since)).toBe(true);
    expect(liveSessions([old, { ...session("new", "idle", 5), status_changed_at: 50 }], rankingWith({ entries: tracked })).map((s) => s.id)).toEqual(["new", "old"]);
  });

  it("marks a rank by the session that rows list first: the one that entered it earliest", () => {
    // Starting and switching account share the loading rank but show as different statuses.
    const starting = { ...session("starting", "starting", 1), status_changed_at: 10 };
    const switching = { ...session("switching", "idle", 9), status_changed_at: 20, switching_account: true as const };
    expect(topStatus([switching, starting], NO_RANKING)).toBe("starting");
    expect(liveSessions([switching, starting], NO_RANKING).map((s) => s.id)[0]).toBe("starting");
    expect(topStatus([starting, { ...switching, status_changed_at: 5 }], NO_RANKING)).toBe("switching");
  });

  it("drops a session that is gone", () => {
    const first = trackRankEntries(NO_RANK_ENTRIES, [idle, session("b", "idle", 2)], NONE, NONE, 100);
    expect([...trackRankEntries(first, [idle], NONE, NONE, 200).keys()]).toEqual(["a"]);
  });
});

describe("a session running in the background", () => {
  const background = { ...session("bg", "idle", 1), background_tasks: [{ id: "b1" }] };

  it("puts background before newer working sessions, keeping pins, prompts and newest-first ties", () => {
    const ordered = liveSessions([
      session("working", "working", 20),
      background,
      { ...background, id: "new-bg", started_at: 5 },
      session("idle", "idle", 3),
      session("interrupted", "interrupted", 40),
      session("waiting", "waiting_user", 4),
      session("pinned-work", "working", 0, true),
    ], NO_RANKING);
    expect(ordered.map((s) => s.id)).toEqual(["pinned-work", "waiting", "idle", "new-bg", "bg", "working", "interrupted"]);
  });

  it("ranks a project between idle and foreground work while its console still shows background work", () => {
    expect(projectRank([background], NONE, NONE)).toBeLessThan(projectRank([session("w", "working", 1)], NONE, NONE));
    expect(projectRank([background], NONE, NONE)).toBeGreaterThan(projectRank([session("i", "idle", 2)], NONE, NONE));
    expect(projectRank([background, session("i", "idle", 2)], NONE, NONE)).toBe(projectRank([session("i", "idle", 2)], NONE, NONE));
    expect(topStatus([background], NO_RANKING)).toBe("background");
    expect(topStatus([background, session("w", "working", 3)], NO_RANKING)).toBe("background");
    expect(topStatus([background, session("i", "idle", 2)], NO_RANKING)).toBe("idle");
  });
});

describe("a dormant or paused session", () => {
  const paused = { ...session("paused", "idle", 2), paused: true };
  const dormant = session("dormant", "dormant", 1);

  it("sorts after a raised hand and before done and idle, dormant ahead of paused", () => {
    const done = { ...session("done", "idle", 4), has_conversation: true };
    const ordered = liveSessions([session("idle", "idle", 5), done, paused, dormant, session("waiting", "waiting_user", 0)], NO_RANKING);
    expect(ordered.map((s) => s.id)).toEqual(["waiting", "dormant", "paused", "done", "idle"]);
    expect(topStatus([session("idle", "idle", 5), paused], NO_RANKING)).toBe("paused");
    expect(topStatus([paused, dormant], NO_RANKING)).toBe("dormant");
  });

  it("is the top status of a project over the work beneath it", () => {
    expect(topStatus([dormant, paused, session("w", "working", 3)], NO_RANKING)).toBe("dormant");
    expect(topStatus([paused, session("w", "working", 3)], NO_RANKING)).toBe("paused");
  });
});

describe("archivePreviewSessions", () => {
  it("keeps the ten newest rows by default", () => {
    const parents = Array.from({ length: 11 }, (_, index) => ({
      ...session(`parent-${index}`, "archived", index),
      ended_at: index,
    }));
    expect(archivePreviewSessions(parents).map((s) => s.id))
      .toEqual(Array.from({ length: 10 }, (_, index) => `parent-${10 - index}`));
  });

  it("lists the rows the archive lists on their own: a child whose owner is not archived, but not one under its archived owner", () => {
    const parents = Array.from({ length: 3 }, (_, index) => ({
      ...session(`parent-${index}`, "archived", 100 - index, index === 0, index === 1 ? "hub" : undefined),
      ended_at: index,
    }));
    const children = [
      { ...session("archived-owner-child", "archived", 200, false, "parent-2"), ended_at: 20 },
      { ...session("live-owner-child", "archived", 300, false, "live-owner"), ended_at: 10 },
    ];
    expect(archivePreviewSessions([...children, ...parents], 3).map((s) => s.id))
      .toEqual(["live-owner-child", "parent-2", "parent-1"]);
  });
});

describe("boundArchivedSessions", () => {
  it("keeps only the archived sessions bound to the given owner, or to an archived one bound to it", () => {
    const sessions = [
      session("bound-archived", "archived", 1, false, "s-console"),
      session("nested-archived", "archived", 5, false, "bound-archived"),
      session("nested-live-owner", "idle", 6, false, "s-console"),
      session("under-live-owner", "archived", 7, false, "nested-live-owner"),
      session("bound-live", "idle", 2, false, "s-console"),
      session("unbound-archived", "archived", 3),
      session("other-owner-archived", "archived", 4, false, "s-other"),
    ];
    expect(boundArchivedSessions(sessions, "s-console").map((s) => s.id)).toEqual(["nested-archived", "bound-archived"]);
  });
});

describe("boundSessionsArchivedWith", () => {
  it("includes running and interrupted descendants regardless of origin or an archived coordinator", () => {
    const sessions = [
      session("coordinator", "interrupted", 1, false, "s-console"),
      session("under-coordinator", "interrupted", 2, false, "coordinator"),
      session("under-coordinator-live", "idle", 3, false, "coordinator"),
      session("bound-live", "idle", 4, false, "s-console"),
      session("under-live", "interrupted", 5, false, "bound-live"),
      session("archived-coordinator", "archived", 6, false, "s-console"),
      { ...session("under-archived", "starting", 7, false, "archived-coordinator"), origin: "console" as const },
      session("unbound", "working", 8),
      session("other-owner", "working", 9, false, "elsewhere"),
      session("old-child", "archived", 10, false, "coordinator"),
    ];
    expect(boundSessionsArchivedWith(sessions, "s-console", NO_RANKING).map((s) => s.id)).toEqual(["bound-live", "coordinator", "under-coordinator-live", "under-archived", "under-live", "under-coordinator"]);
  });
});

describe("isUnusedSession", () => {
  const unused = (extra: Partial<Session>) => ({ ...session("s", "idle", 1), ...extra });

  it.each([
    ["an unbound session with no conversation", {}, false, true],
    ["a session that has had a turn", { compatibility: {}, has_conversation: true }, false, false],
    ["a session still starting", { status: "starting" }, false, false],
    ["an owner with a session bound to it", {}, true, false],
    ["a bound session the user opened", { bound_to: "h", origin: "user" }, false, true],
    ["a bound session an agent started", { bound_to: "h", origin: "console" }, false, false],
  ] as const)("%s: %s", (_, extra, hasBound, expected) => {
    expect(isUnusedSession(unused(extra), hasBound)).toBe(expected);
  });
});

describe("archiveNeedsConfirmation", () => {
  it("skips the confirmation only for a stopped session with no unarchived session under it", () => {
    const sessions = [
      session("idle", "idle", 1),
      session("interrupted", "interrupted", 2),
      session("waiting", "waiting_user", 3),
      session("working", "working", 4),
      session("owner", "idle", 5),
      session("child", "interrupted", 6, false, "owner"),
      session("owner-archived-child", "interrupted", 7),
      session("archived-child", "archived", 8, false, "owner-archived-child"),
      session("coordinator", "idle", 9),
      session("coordinator-archived-child", "archived", 10, false, "coordinator"),
      session("coordinator-grandchild", "interrupted", 11, false, "coordinator-archived-child"),
    ];
    const needs = (id: string) => archiveNeedsConfirmation(sessions.values(), sessions.find((s) => s.id === id)!);
    expect(["idle", "interrupted", "waiting", "working", "owner", "owner-archived-child", "coordinator"].map(needs)).toEqual([false, false, true, true, true, false, true]);
  });

  it("asks for an idle session with work left running in the background, which archiving ends", () => {
    const busy = { ...session("busy", "idle", 1), background_tasks: [{ id: "b1" }] };
    expect(archiveNeedsConfirmation([busy].values(), busy)).toBe(true);
  });

  it("asks for an idle session whose only task stands too, as archiving stops that server", () => {
    const serving = { ...session("serving", "idle", 1), background_tasks: [{ id: "srv", standing: true }] };
    expect(archiveNeedsConfirmation([serving].values(), serving)).toBe(true);
  });
});

describe("compareProjectNames", () => {
  it("orders numbers in a name by value and ignores case, as the project lists do", () => {
    const names = ["Project 10", "project 2", "Project 1", "Alpha"];
    expect([...names].sort((a, b) => compareProjectNames({ name: a }, { name: b }))).toEqual(["Alpha", "Project 1", "project 2", "Project 10"]);
  });

  it("treats names that differ only in case or accents as equal", () => {
    expect(compareProjectNames({ name: "Cafe" }, { name: "café" })).toBe(0);
    expect(compareProjectNames({ name: "ALPHA" }, { name: "alpha" })).toBe(0);
    expect(compareProjectNames({ name: "a" }, { name: "b" })).toBeLessThan(0);
    expect(compareProjectNames({ name: "b" }, { name: "a" })).toBeGreaterThan(0);
  });
});

describe("sortProjects", () => {
  it("puts unarchived projects first, then pinned, activity and name", () => {
    const sessions: Record<string, Session[]> = {
      b: [session("b1", "working", 1)],
      c: [session("c1", "waiting_user", 1)],
      d: [session("d1", "idle", 1)],
    };
    const ordered = sortProjects(
      [project("d", "delta"), project("a10", "item 10"), project("b", "beta"), project("a2", "item 2"), project("c", "charlie"), project("z", "zulu", true)],
      (p) => sessions[p.id] ?? [],
      NONE, NONE,
    );
    expect(ordered.map((p) => p.id)).toEqual(["c", "d", "b", "z", "a2", "a10"]);
  });

  it("keeps interrupted sessions ahead of empty and archived-only projects, without dimming", () => {
    const sessions: Record<string, Session[]> = {
      interrupted: [session("stopped", "interrupted", 1)],
      archived: [session("old", "archived", 2)],
      pinned: [session("pinned", "interrupted", 3)],
      working: [session("busy", "working", 4)],
    };
    const ordered = sortProjects([
      project("empty", "alpha", true), project("archived", "beta"),
      project("interrupted", "zulu"), project("pinned", "pinned", true), project("working", "working"),
    ], (p) => sessions[p.id] ?? [], NONE, NONE);
    expect(ordered.map((p) => p.id)).toEqual(["pinned", "working", "interrupted", "empty", "archived"]);
    expect(projectRank(sessions.interrupted, NONE, NONE)).toBeLessThan(INACTIVE_PROJECT_RANK);
    expect(projectRank(sessions.archived, NONE, NONE)).toBe(INACTIVE_PROJECT_RANK);
    expect(projectRank([], NONE, NONE)).toBe(INACTIVE_PROJECT_RANK);
  });

  it("keeps active projects first and pinned first within each group, but ranks none by status, when the projects are sorted by name", () => {
    const sessions: Record<string, Session[]> = {
      b: [session("b1", "working", 1)],
      c: [session("c1", "waiting_user", 1)],
      d: [session("d1", "interrupted", 1)],
      p: [session("p1", "interrupted", 1)],
      x: [session("x1", "archived", 1)],
    };
    const ordered = sortProjects(
      [project("d", "delta"), project("x", "xray"), project("b", "beta"), project("z", "zulu", true), project("c", "charlie"), project("p", "papa", true), project("a", "alpha")],
      (p) => sessions[p.id] ?? [],
      NONE, NONE,
      { ...DEFAULT_SESSION_ORDER, activeProjects: "name" },
    );
    expect(ordered.map((p) => p.id)).toEqual(["p", "b", "c", "d", "z", "a", "x"]);
  });

  describe("by recent use", () => {
    const sessions: Record<string, Session[]> = {
      old: [session("o1", "waiting_user", 1)],
      newest: [session("n1", "idle", 9), session("n0", "idle", 2)],
      mid: [session("m1", "working", 5), session("m-gone", "archived", 50)],
      tie: [session("t1", "idle", 5)],
      pinned: [session("p1", "idle", 0)],
      gone: [session("g1", "archived", 99)],
    };
    const order = (projects: Project[]) =>
      sortProjects(projects, (p) => sessions[p.id] ?? [], NONE, NONE, { ...DEFAULT_SESSION_ORDER, activeProjects: "used" }).map((p) => p.id);

    it("lists the project whose newest unarchived session started last first, ties by name", () => {
      expect(order([project("old", "old"), project("tie", "alpha"), project("newest", "newest"), project("mid", "mid")])).toEqual(["newest", "tie", "mid", "old"]);
    });

    it("keeps pinned projects first and projects with no unarchived session last", () => {
      expect(order([project("gone", "gone"), project("newest", "newest"), project("pinned", "pinned", true), project("old", "old")])).toEqual(["pinned", "newest", "old", "gone"]);
    });
  });

  describe("the projects with no unarchived session", () => {
    const sessions: Record<string, Session[]> = {
      ended: [{ ...session("e1", "archived", 1), ended_at: 90 }],
      started: [session("s1", "archived", 50)],
      both: [{ ...session("b1", "archived", 10), ended_at: 20 }, { ...session("b2", "archived", 30), ended_at: 40 }],
      live: [session("l1", "idle", 1)],
      liveOld: [session("l2", "idle", 1), { ...session("l3", "archived", 1), ended_at: 999 }],
    };
    const order = (projects: Project[], inactiveProjects: "name" | "used") =>
      sortProjects(projects, (p) => sessions[p.id] ?? [], NONE, NONE, { ...DEFAULT_SESSION_ORDER, inactiveProjects }).map((p) => p.id);
    const all = () => [project("none", "alpha"), project("ended", "echo"), project("started", "sierra"), project("both", "bravo"), project("live", "zulu")];

    it("follows name by default, after the projects with an unarchived session", () => {
      expect(order(all(), "name")).toEqual(["live", "none", "both", "ended", "started"]);
    });

    it("lists the newest archived session's end (its start when it never ended) first, a project with no session last by name, pinned first", () => {
      expect(order(all(), "used")).toEqual(["live", "ended", "started", "both", "none"]);
      expect(order([...all(), project("pinnedNone", "omega", true)], "used")).toEqual(["live", "pinnedNone", "ended", "started", "both", "none"]);
    });

    it("leaves the archived sessions of a project that has an unarchived one out of its place", () => {
      expect(order([project("none", "alpha"), project("liveOld", "beta"), project("live", "gamma")], "used")).toEqual(["liveOld", "live", "none"]);
    });

    it("does not let the segment choices affect each other", () => {
      const both = (activeProjects: "name" | "used", inactiveProjects: "name" | "used") =>
        sortProjects(all(), (p) => sessions[p.id] ?? [], NONE, NONE, { ...DEFAULT_SESSION_ORDER, activeProjects, inactiveProjects }).map((p) => p.id);
      expect(both("used", "name")).toEqual(["live", "none", "both", "ended", "started"]);
      expect(both("name", "used")).toEqual(["live", "ended", "started", "both", "none"]);
    });
  });

  it("ranks by status first, then by name, in the default mode", () => {
    const sessions: Record<string, Session[]> = { a: [session("a1", "working", 1)], b: [session("b1", "waiting_user", 1)], c: [session("c1", "working", 1)] };
    expect(sortProjects([project("a", "a"), project("c", "c"), project("b", "b")], (p) => sessions[p.id], NONE, NONE).map((p) => p.id)).toEqual(["b", "a", "c"]);
  });
});

describe("sessionsInTreeOrder", () => {
  it("walks the projects and sessions in the order the sidebar shows, with or without ranking by status", () => {
    const consoles = [consoleOf("c", "Main")];
    const projects = [project("a", "alpha"), project("b", "beta")];
    const sessions = [
      { ...session("a-old", "idle", 1), project_id: "a" },
      { ...session("a-new", "working", 2), project_id: "a" },
      { ...session("b-waiting", "waiting_user", 3), project_id: "b" },
    ];
    const ids = (order: SessionOrder) => sessionsInTreeOrder(consoles, projects, sessions, () => true, NO_RANKING, order).map((s) => s.id);
    expect(ids(DEFAULT_SESSION_ORDER)).toEqual(["b-waiting", "a-old", "a-new"]);
    expect(ids({ ...DEFAULT_SESSION_ORDER, sessions: "started", activeProjects: "name" })).toEqual(["a-new", "a-old", "b-waiting"]);
    // Recently used: the project whose newest session started last comes first.
    expect(ids({ ...DEFAULT_SESSION_ORDER, sessions: "started", activeProjects: "used" })).toEqual(["b-waiting", "a-new", "a-old"]);
  });

  it("lists a session of a kind it does not know with no project among the console's own sessions, before the projects", () => {
    const consoles = [consoleOf("c", "Main")];
    const projects = [project("a", "alpha")];
    const sessions = [
      { ...session("a-1", "idle", 1), project_id: "a" },
      { ...session("hub", "idle", 2), kind: "console" as const, project_id: null },
      { ...session("odd", "idle", 3), kind: "from_a_newer_daemon", project_id: null },
    ];
    const ids = sessionsInTreeOrder(consoles, projects, sessions, () => true, NO_RANKING, { ...DEFAULT_SESSION_ORDER, sessions: "started" }).map((s) => s.id);
    expect(ids).toEqual(["odd", "hub", "a-1"]);
  });

  it("leaves a session of a kind it does not know that belongs to a project under that project", () => {
    const consoles = [consoleOf("c", "Main")];
    const projects = [project("a", "alpha")];
    const sessions = [
      { ...session("a-1", "idle", 1), project_id: "a" },
      { ...session("odd", "idle", 3), kind: "from_a_newer_daemon", project_id: "a" },
    ];
    const ids = sessionsInTreeOrder(consoles, projects, sessions, () => true, NO_RANKING, { ...DEFAULT_SESSION_ORDER, sessions: "started" }).map((s) => s.id);
    expect(ids).toEqual(["odd", "a-1"]);
  });
});

describe("notUnderConsoleSession", () => {
  it("keeps the sessions no console session is above, whatever their status, and drops a bound coordinator with its team", () => {
    const owners = new Map([["s-console", { ...session("s-console", "idle", 0), kind: "console" as const }]]);
    const sessions = [
      session("unbound", "idle", 1),
      session("archived", "archived", 2),
      session("coordinator", "idle", 3, false, "s-console"),
      session("under-coordinator", "idle", 4, false, "coordinator"),
      session("bound-to-project", "idle", 5, false, "unbound"),
    ];
    expect(notUnderConsoleSession(sessions, owners).map((s) => s.id)).toEqual(["unbound", "archived", "bound-to-project"]);
  });
});

describe("liveSessionRows", () => {
  it("puts the sessions bound to a project session under it, each level in the sidebar's order", () => {
    const rows = liveSessionRows([
      session("unbound", "idle", 1),
      session("newer-unbound", "idle", 9),
      session("under-unbound", "idle", 2, false, "unbound"),
      session("pinned-under-unbound", "idle", 3, true, "unbound"),
      session("archived-under-unbound", "archived", 4, false, "unbound"),
      session("under-an-owner-elsewhere", "idle", 5, false, "s-console"),
    ], NO_RANKING);
    expect(rows.map((row) => [row.session.id, row.under?.id])).toEqual([
      ["newer-unbound", undefined],
      ["under-an-owner-elsewhere", undefined],
      ["unbound", undefined],
      ["pinned-under-unbound", "unbound"],
      ["under-unbound", "unbound"],
    ]);
  });

  it("ranks each level by pin and start alone when the sessions are sorted by start", () => {
    const rows = liveSessionRows([
      session("owner", "waiting_user", 1),
      session("newer", "interrupted", 9),
      session("under-old", "waiting_user", 2, false, "owner"),
      session("under-new", "interrupted", 3, false, "owner"),
    ], NO_RANKING, "started");
    expect(rows.map((row) => [row.session.id, row.under?.id])).toEqual([
      ["newer", undefined],
      ["owner", undefined],
      ["under-new", "owner"],
      ["under-old", "owner"],
    ]);
  });

  it("still lists a session it cannot place under its owner, rather than dropping it", () => {
    const rows = liveSessionRows([
      session("unbound", "idle", 1),
      session("under-unbound", "idle", 2, false, "unbound"),
      session("a-third-level", "idle", 3, false, "under-unbound"),
    ], NO_RANKING);
    expect(rows.map((row) => [row.session.id, row.under?.id])).toEqual([
      ["unbound", undefined],
      ["under-unbound", "unbound"],
      ["a-third-level", undefined],
    ]);
  });
});

describe("archivedSessionRows", () => {
  it("puts an archived session under its archived owner, and lists one whose owner is not archived on its own", () => {
    const rows = archivedSessionRows([
      { ...session("owner", "archived", 1, false), ended_at: 10 },
      { ...session("under-owner", "archived", 2, false, "owner"), ended_at: 20 },
      session("live-owner", "idle", 3),
      { ...session("under-live-owner", "archived", 4, false, "live-owner"), ended_at: 30 },
    ]);
    expect(rows.map((row) => [row.session.id, row.under?.id])).toEqual([
      ["under-live-owner", undefined],
      ["owner", undefined],
      ["under-owner", "owner"],
    ]);
  });
});

describe("boundElsewhere", () => {
  const owner = (id: string, started_at: number): Session => ({ ...session(id, "idle", started_at), kind: "console", project_id: null });
  const owners = new Map([owner("hub-1", 1), owner("hub-2", 2), { ...owner("hub-old", 3), status: "archived" as const }].map((o) => [o.id, o]));

  it.each([
    { name: "counts the live bound sessions, in total and per owner, naming each owner once in the sidebar's order", sessions: [session("a", "idle", 1, false, "hub-1"), session("b", "working", 2, false, "hub-2"), session("c", "idle", 3, false, "hub-1")], expected: { count: 3, owners: [["hub-2", 1], ["hub-1", 2]] } },
    { name: "leaves out unbound, archived, unknown-owner and archived-owner sessions", sessions: [session("a", "idle", 1), session("b", "archived", 2, false, "hub-1"), session("c", "idle", 3, false, "gone"), session("d", "idle", 4, false, "hub-old")], expected: undefined },
    { name: "counts a bound coordinator's own sessions with the console session above them", sessions: [session("coordinator", "idle", 1, false, "hub-1"), session("under-coordinator", "idle", 2, false, "coordinator"), session("under-unbound", "idle", 3, false, "unbound"), session("unbound", "idle", 4)], expected: { count: 2, owners: [["hub-1", 2]] } },
  ])("$name", ({ sessions, expected }) => {
    const summary = boundElsewhere(sessions, owners, NO_RANKING);
    expect(summary && { count: summary.count, owners: summary.owners.map((o) => [o.owner.id, o.count]) }).toEqual(expected);
  });

  it("names the owners newest first, whatever their status, when the sessions are sorted by start", () => {
    const busy = new Map([{ ...owner("hub-old", 1), status: "waiting_user" as const }, owner("hub-new", 2)].map((o) => [o.id, o]));
    const sessions = [session("a", "idle", 1, false, "hub-old"), session("b", "idle", 2, false, "hub-new")];
    expect(boundElsewhere(sessions, busy, NO_RANKING)?.owners.map((o) => o.owner.id)).toEqual(["hub-old", "hub-new"]);
    expect(boundElsewhere(sessions, busy, NO_RANKING, "started")?.owners.map((o) => o.owner.id)).toEqual(["hub-new", "hub-old"]);
  });
});

describe("focusGroups", () => {
  it("lists the projects with a live session bound to the console session, each with only those and a bound coordinator's own sessions under it, in project order", () => {
    const in_ = (id: string, project: string, status: SessionStatus, bound_to?: string): Session => ({ ...session(id, status, 1, false, bound_to), project_id: project });
    const groups = focusGroups(
      [project("a", "alpha"), project("b", "beta"), project("c", "charlie"), project("d", "delta")],
      [
        in_("a-mine", "a", "idle", "hub"),
        in_("a-other", "a", "idle", "other"),
        in_("b-mine", "b", "working", "hub"),
        in_("b-unbound", "b", "working"),
        in_("c-archived", "c", "archived", "hub"),
        in_("a-under-mine", "a", "idle", "a-mine"),
        in_("a-archived-under-mine", "a", "archived", "a-mine"),
      ],
      "hub",
      NO_RANKING,
    );
    expect(groups.map((g) => [g.project.id, g.sessions.map((row) => [row.session.id, row.under?.id])])).toEqual([
      ["a", [["a-mine", undefined], ["a-under-mine", "a-mine"]]],
      ["b", [["b-mine", undefined]]],
    ]);
    const byName = focusGroups(
      [project("a", "alpha"), project("b", "beta")],
      [in_("a-mine", "a", "idle", "hub"), in_("b-mine", "b", "working", "hub")],
      "hub",
      NO_RANKING,
      { ...DEFAULT_SESSION_ORDER, sessions: "started", activeProjects: "name" },
    );
    expect(byName.map((g) => g.project.id)).toEqual(["a", "b"]);
  });
});

describe("switchStrip", () => {
  const hub = (id: string, status: SessionStatus, started_at: number, extra: Partial<Session> = {}): Session => ({
    ...session(id, status, started_at),
    project_id: null,
    kind: "console",
    origin: "console",
    ...extra,
  });

  it("lists the console's console sessions that are not archived: pinned first, then by start, ties by id", () => {
    const strip = switchStrip(
      [
        hub("idle-old", "idle", 1),
        hub("idle-new", "idle", 2),
        hub("waiting", "waiting_user", 3),
        hub("tie-b", "idle", 4),
        hub("tie-a", "working", 4),
        hub("pinned", "interrupted", 9, { pinned: true }),
        hub("archived", "archived", 5),
        hub("elsewhere", "idle", 9, { console_id: "other" }),
        session("project-session", "working", 3),
      ],
      "c",
      NO_RANKING,
    );
    expect(strip.map((e) => e.consoleSession.id)).toEqual(["pinned", "idle-old", "idle-new", "waiting", "tie-a", "tie-b"]);
  });

  it("keeps its order when statuses change", () => {
    const before = [hub("a", "idle", 1), hub("b", "idle", 2), hub("c", "idle", 3)];
    const after = [hub("a", "interrupted", 1), hub("b", "waiting_user", 2), hub("c", "working", 3)];
    const ids = (sessions: Session[]) => switchStrip(sessions, "c", NO_RANKING).map((e) => e.consoleSession.id);
    expect(ids(after)).toEqual(ids(before));
  });

  it("shows each console session the top status among itself and the sessions bound to it, every status included", () => {
    const sessions = [
      hub("a", "idle", 4),
      hub("b", "idle", 3),
      hub("c", "waiting_user", 2),
      hub("d", "interrupted", 1),
      hub("e", "idle", 0),
      hub("f", "idle", 5),
      hub("g", "starting", 6),
      session("a-1", "working", 1, false, "a"),
      session("a-2", "dormant", 1, false, "a"),
      session("b-1", "working", 1, false, "b"),
      session("b-2", "archived", 1, false, "b"),
      session("d-1", "interrupted", 1, false, "d"),
      session("unbound", "waiting_user", 1),
      { ...session("e-1", "idle", 1, false, "e"), background_tasks: [{ id: "bg" }] },
      { ...session("f-1", "idle", 1, false, "f"), paused: true },
    ];
    const strip = switchStrip(sessions, "c", rankingWith({ delegating: delegatingSessionIds(sessions) }));
    expect(Object.fromEntries(strip.map((e) => [e.consoleSession.id, e.status]))).toEqual({
      a: "dormant",
      b: "delegated",
      c: "waiting_user",
      d: "interrupted",
      // Its session's background work is work it delegated.
      e: "delegated",
      f: "paused",
      g: "starting",
    });
  });

  it("shows the chip of a console session whose sessions are all archived as its own status alone", () => {
    const strip = switchStrip([hub("a", "idle", 1), session("a-1", "archived", 1, false, "a")], "c", NO_RANKING);
    expect(strip.map((e) => e.status)).toEqual(["idle"]);
  });
});

describe("STATUS_RANK", () => {
  it("lists loading between working and status unknown in the status order", () => {
    const byRank = (Object.keys(STATUS_RANK) as (keyof typeof STATUS_RANK)[]).sort((a, b) => STATUS_RANK[a] - STATUS_RANK[b]);
    expect(byRank).toEqual(["waiting_user", "dormant", "paused", "done", "idle", "delegated", "background", "working", "loading", "unknown", "interrupted", "archived"]);
    expect(INACTIVE_PROJECT_RANK).toBe(STATUS_RANK.archived);
  });

  it("orders starting and switching sessions together by recency after working and before status unknown", () => {
    const queued = { ...session("queued", "interrupted", 11), has_conversation: true };
    const sessions = [
      session("working", "working", 1),
      { ...session("background", "idle", 2), background_tasks: [{ id: "b" }] },
      session("delegating", "idle", 3),
      session("child", "working", 4, false, "delegating"),
      { ...session("switching", "idle", 5), switching_account: true },
      { ...session("switching-done", "interrupted", 8), switching_account: true, has_conversation: true },
      { ...session("starting", "starting", 6), prompt_on_launch: true },
      session("interrupted", "interrupted", 7),
      session("fresh", "idle", 8),
      { ...session("done", "idle", 9), has_conversation: true },
      session("waiting", "waiting_user", 10),
      session("unknown", "from_a_newer_daemon", 12),
      queued,
    ];
    const delegating = delegatingSessionIds(sessions);
    expect(liveSessions(sessions, rankingWith({ delegating, queuedSwitches: new Set([queued.id]) })).map((s) => s.id)).toEqual([
      "waiting", "done", "fresh", "delegating", "background", "child", "working",
      "queued", "switching-done", "starting", "switching", "unknown", "interrupted",
    ]);
  });

  it.each(["starting", "switching"] as const)("ranks a %s session as loading regardless of its prompt or conversation", (kind) => {
    const of = (extra: Partial<Session>): Session =>
      kind === "starting" ? { ...session("s", "starting", 1), ...extra } : { ...session("s", "interrupted", 1), switching_account: true, ...extra };
    const rankIn = (extra: Partial<Session>) => projectRank([of(extra)], NONE, NONE);
    expect(rankIn({ prompt_on_launch: true, has_conversation: true })).toBe(STATUS_RANK.loading);
    expect(rankIn({ has_conversation: true })).toBe(STATUS_RANK.loading);
    expect(rankIn({ has_conversation: false })).toBe(STATUS_RANK.loading);
  });

  it("ranks and shows a session this window has queued for an account switch as switching, from the queue alone", () => {
    const queued = { ...session("queued", "interrupted", 1), has_conversation: true };
    const held = new Set([queued.id]);
    expect(projectRank([queued], NONE, held)).toBe(STATUS_RANK.loading);
    expect(topStatus([queued], rankingWith({ queuedSwitches: held }))).toBe("switching");
    expect(projectRank([queued], NONE, NONE)).toBe(STATUS_RANK.interrupted);
    expect(topStatus([queued], NO_RANKING)).toBe("interrupted");
  });

  it("takes the most urgent kind for a project and for the console's avatar", () => {
    const sessions = [session("parent", "idle", 1), session("child", "working", 2, false, "parent")];
    const delegating = delegatingSessionIds(sessions);
    expect(projectRank([sessions[0]], delegating, NONE)).toBe(STATUS_RANK.delegated);
    expect(topStatus([sessions[0]], rankingWith({ delegating }))).toBe("delegated");
    expect(topStatus([{ ...sessions[0], has_conversation: true }], NO_RANKING)).toBe("done");
  });

  it("does not count delegated work, or a done session, as working", () => {
    const parent = session("parent", "idle", 1);
    expect(topStatus([parent], NO_RANKING)).toBe("idle");
    expect(topStatus([{ ...parent, has_conversation: true }], NO_RANKING)).toBe("done");
  });
});

describe("archivedDeletionScope", () => {
  const console_ = consoleOf("c-1", "Main");
  const project = projectOf("p-1", console_.id, "Search API");
  const hub = sessionOf("s-hub", console_.id, undefined, "Hub", "archived", { kind: "console" });
  const coordinator = sessionOf("s-coordinator", console_.id, project.id, "Coordinator", "archived", { bound_to: hub.id });
  const worker = sessionOf("s-worker", console_.id, project.id, "Worker", "archived", { bound_to: coordinator.id });
  const live = sessionOf("s-live", console_.id, project.id, "Live", "idle", { bound_to: hub.id });
  const all = [hub, coordinator, worker, live];

  it("takes a console's archived console sessions with the archived sessions bound under them", () => {
    const scope = archivedDeletionScope(all, { console: console_ });
    expect(scope.count).toBe(1);
    expect(scope.withThem).toBe(2);
    expect(scope.targetIds.sort()).toEqual(["s-coordinator", "s-hub", "s-worker"]);
  });

  it("takes a project's archived sessions, each with those bound under it, once", () => {
    const scope = archivedDeletionScope(all, { console: console_, project });
    expect(scope.count).toBe(2);
    expect(scope.withThem).toBe(0);
    expect(scope.targetIds.sort()).toEqual(["s-coordinator", "s-worker"]);
  });

  it("takes the archived sessions bound to a console session, and those bound to them", () => {
    const scope = archivedDeletionScope(all, { console: console_, consoleSession: hub });
    expect(scope.count).toBe(2);
    expect(scope.targetIds.sort()).toEqual(["s-coordinator", "s-worker"]);
  });
});

describe("transferTargets", () => {
  const source = sessionOf("source", "c", "p", "Source", "idle");
  const hub = (id: string, status: Received<SessionStatus>, startedAt: number, extra: Partial<Session> = {}) => sessionOf(id, "c", undefined, id, status, { started_at: startedAt, ...extra });
  const peer = (id: string, status: Received<SessionStatus>, startedAt: number, extra: Partial<Session> = {}) => sessionOf(id, "c", "p", id, status, { started_at: startedAt, ...extra });
  const ids = (targets: Session[]) => targets.map((s) => s.id);

  it("lists the sessions the scope allows, newest first, without the session itself and without those it does not", () => {
    expect(ids(transferTargets([peer("old", "working", 2), source, hub("hub", "idle", 9), peer("new", "dormant", 6)], source))).toEqual(["new", "old"]);
  });

  it("keeps a session still starting or interrupted, and leaves out an archived one and one with a status it does not know", () => {
    const sessions = ["starting", "interrupted", "archived", "at_noon"].map((status, i) => peer(status, status as SessionStatus, i));
    expect(ids(transferTargets(sessions, source))).toEqual(["interrupted", "starting"]);
  });
});

/** A case of `apps/daemon/testdata/transfer_scope_cases.json`, which the daemon's transfer scope check and the iOS app's `QueueTransferTests` run too. */
interface ScopeSession {
  kind: string;
  console_id: string;
  project_id: string | null;
}

describe("the transfer scope shared with the daemon's", () => {
  const { cases } = JSON.parse(
    readFileSync(new URL("../../../../apps/daemon/testdata/transfer_scope_cases.json", pathToFileURL(`${import.meta.dirname}/`)), "utf8"),
  ) as { cases: { name: string; from: ScopeSession; to: ScopeSession; allowed: boolean }[] };
  // The table names the levels it knows, and "unknown" for one this reader does not: that is passed on as a kind it does not recognise.
  const sessionOfCase = ({ kind, ...rest }: ScopeSession) => {
    if (kind !== "console" && kind !== "project" && kind !== "unknown") throw new Error(`the table has a kind this test does not read: ${kind}`);
    return { ...rest, kind: (kind === "unknown" ? "from_a_newer_daemon" : kind) as Session["kind"] };
  };

  it.each(cases.map((testCase) => [testCase.name, testCase] as const))("%s", (_, { from, to, allowed }) => {
    expect(transferableBetween(sessionOfCase(from), sessionOfCase(to))).toBe(allowed);
  });
});
