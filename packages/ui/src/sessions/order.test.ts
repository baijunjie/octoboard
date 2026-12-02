import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import { consoleOf, projectOf, sessionOf } from "../fixtures/builders";
import type { Project, Received, Session, SessionStatus } from "../protocol";
import { DEFAULT_SESSION_ORDER, type SessionOrder, archiveNeedsConfirmation, archivedDeletionScope, isUnusedSession, topStatus, INACTIVE_PROJECT_RANK, STATUS_RANK, archivePreviewSessions, projectRank, liveConsoleSessions, bindableOwners, type BindOwners, transferTargets, transferableBetween, archivedSessionRows, boundArchivedSessions, boundElsewhere, boundSessionsArchivedWith, focusGroups, liveSessionRows, liveSessions, notUnderConsoleSession, sessionsInTreeOrder, sortProjects, switchStrip, compareProjectNames } from "./order";
import { FOLLOWING_GIT_WORKFLOW } from "../git/gitWorkflow";
import { delegatingSessionIds, type ShownStatusKind } from "./sessionStatus";

/** No session delegates: the sessions of a test that does not look at delegated work. */
const NONE: ReadonlySet<string> = new Set();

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
    ], NONE, NONE);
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
    ], NONE, NONE, "started");
    expect(ordered.map((s) => s.id)).toEqual(["pinned-new", "pinned-old", "interrupted", "working", "old-waiting"]);
  });

  it("counts a session that is still starting as a running one, not as no session at all", () => {
    const starting = [session("starting", "starting", 1)];
    expect(liveSessions(starting, NONE, NONE).map((s) => s.id)).toEqual(["starting"]);
    expect(projectRank(starting, NONE, NONE)).not.toBe(INACTIVE_PROJECT_RANK);
    expect(topStatus(starting, NONE, NONE)).toBe("starting");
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
      expect(topStatus(ordered.slice(index).reverse(), NONE, NONE)).toBe(kinds[index]);
    }
    expect(liveSessions(ordered.map((s) => ({ ...s, pinned: false })), NONE, NONE).map((s) => s.id))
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
    for (const [kind, one] of Object.entries(sessions)) expect(topStatus([one], delegating, NONE)).toBe(kind);
  });

  it("gives working priority over loading and loading priority over status unknown", () => {
    const starting = { ...session("starting", "starting", 3), prompt_on_launch: true };
    const unknown = session("unknown", "from_a_newer_daemon", 9);
    const working = session("working", "working", 1);
    expect(topStatus([unknown, starting, working], NONE, NONE)).toBe("working");
    expect(topStatus([unknown, starting], NONE, NONE)).toBe("starting");
  });

  it("puts interrupted last, and leaves out archived sessions", () => {
    expect(topStatus([], NONE, NONE)).toBeUndefined();
    expect(topStatus([session("interrupted", "interrupted", 1), session("archived", "archived", 2)], NONE, NONE)).toBe("interrupted");
    expect(topStatus([session("interrupted", "interrupted", 1), session("working", "working", 0)], NONE, NONE)).toBe("working");
    expect(topStatus([session("archived", "archived", 2)], NONE, NONE)).toBeUndefined();
    expect(topStatus([{ ...session("switching", "idle", 3), switching_account: true }], NONE, NONE)).toBe("switching");
  });

  it("lists a session in a status this client does not know after the working ones and before interrupted", () => {
    const sessions = [session("interrupted", "interrupted", 3), session("unknown", "from_a_newer_daemon", 2), session("working", "working", 1)];
    expect(liveSessions(sessions, NONE, NONE).map((s) => s.id)).toEqual(["working", "unknown", "interrupted"]);
  });

  it("shows the actual status of the newest loading session", () => {
    const starting = { ...session("starting", "starting", 2), prompt_on_launch: true };
    const switching = { ...session("switching", "interrupted", 1), switching_account: true, has_conversation: true };
    expect(topStatus([switching, starting], NONE, NONE)).toBe("starting");
    expect(topStatus([starting, { ...switching, started_at: 3 }], NONE, NONE)).toBe("switching");
  });
});

describe("a session whose process cannot be reached", () => {
  it("ranks by its stored status, so a project is not promoted for it, and is drawn as reconnecting where it is the top", () => {
    const working = { ...session("working", "working", 1), holder_link: "pending" as const };
    const idle = session("idle", "idle", 2);
    expect(topStatus([working, idle], NONE, NONE)).toBe("idle");
    expect(topStatus([working, session("w", "working", 0)], NONE, NONE)).toBe("reconnecting");
    expect(topStatus([working], NONE, NONE)).toBe("reconnecting");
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
    expect(topStatus([working, reconnecting], NONE, queuedSwitches)).toBe("reconnecting");
  });

  it("keeps the loading rank for a starting session while it reconnects", () => {
    const starting: Session = { ...session("starting", "starting", 1), holder_link: "pending" };
    expect(projectRank([starting], NONE, NONE)).toBe(STATUS_RANK.loading);
    expect(topStatus([starting], NONE, NONE)).toBe("reconnecting");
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
    ], NONE, NONE);
    expect(ordered.map((s) => s.id)).toEqual(["pinned-work", "waiting", "idle", "new-bg", "bg", "working", "interrupted"]);
  });

  it("ranks a project between idle and foreground work while its console still shows background work", () => {
    expect(projectRank([background], NONE, NONE)).toBeLessThan(projectRank([session("w", "working", 1)], NONE, NONE));
    expect(projectRank([background], NONE, NONE)).toBeGreaterThan(projectRank([session("i", "idle", 2)], NONE, NONE));
    expect(projectRank([background, session("i", "idle", 2)], NONE, NONE)).toBe(projectRank([session("i", "idle", 2)], NONE, NONE));
    expect(topStatus([background], NONE, NONE)).toBe("background");
    expect(topStatus([background, session("w", "working", 3)], NONE, NONE)).toBe("background");
    expect(topStatus([background, session("i", "idle", 2)], NONE, NONE)).toBe("idle");
  });
});

describe("a dormant or paused session", () => {
  const paused = { ...session("paused", "idle", 2), paused: true };
  const dormant = session("dormant", "dormant", 1);

  it("sorts after a raised hand and before done and idle, dormant ahead of paused", () => {
    const done = { ...session("done", "idle", 4), has_conversation: true };
    const ordered = liveSessions([session("idle", "idle", 5), done, paused, dormant, session("waiting", "waiting_user", 0)], NONE, NONE);
    expect(ordered.map((s) => s.id)).toEqual(["waiting", "dormant", "paused", "done", "idle"]);
    expect(topStatus([session("idle", "idle", 5), paused], NONE, NONE)).toBe("paused");
    expect(topStatus([paused, dormant], NONE, NONE)).toBe("dormant");
  });

  it("is the top status of a project over the work beneath it", () => {
    expect(topStatus([dormant, paused, session("w", "working", 3)], NONE, NONE)).toBe("dormant");
    expect(topStatus([paused, session("w", "working", 3)], NONE, NONE)).toBe("paused");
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
    expect(boundSessionsArchivedWith(sessions, "s-console", NONE, NONE).map((s) => s.id)).toEqual(["bound-live", "coordinator", "under-coordinator-live", "under-archived", "under-live", "under-coordinator"]);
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
    const ids = (order: SessionOrder) => sessionsInTreeOrder(consoles, projects, sessions, () => true, NONE, NONE, order).map((s) => s.id);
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
    const ids = sessionsInTreeOrder(consoles, projects, sessions, () => true, NONE, NONE, { ...DEFAULT_SESSION_ORDER, sessions: "started" }).map((s) => s.id);
    expect(ids).toEqual(["odd", "hub", "a-1"]);
  });

  it("leaves a session of a kind it does not know that belongs to a project under that project", () => {
    const consoles = [consoleOf("c", "Main")];
    const projects = [project("a", "alpha")];
    const sessions = [
      { ...session("a-1", "idle", 1), project_id: "a" },
      { ...session("odd", "idle", 3), kind: "from_a_newer_daemon", project_id: "a" },
    ];
    const ids = sessionsInTreeOrder(consoles, projects, sessions, () => true, NONE, NONE, { ...DEFAULT_SESSION_ORDER, sessions: "started" }).map((s) => s.id);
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
    ], NONE, NONE);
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
    ], NONE, NONE, "started");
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
    ], NONE, NONE);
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
    const summary = boundElsewhere(sessions, owners, NONE, NONE);
    expect(summary && { count: summary.count, owners: summary.owners.map((o) => [o.owner.id, o.count]) }).toEqual(expected);
  });

  it("names the owners newest first, whatever their status, when the sessions are sorted by start", () => {
    const busy = new Map([{ ...owner("hub-old", 1), status: "waiting_user" as const }, owner("hub-new", 2)].map((o) => [o.id, o]));
    const sessions = [session("a", "idle", 1, false, "hub-old"), session("b", "idle", 2, false, "hub-new")];
    expect(boundElsewhere(sessions, busy, NONE, NONE)?.owners.map((o) => o.owner.id)).toEqual(["hub-old", "hub-new"]);
    expect(boundElsewhere(sessions, busy, NONE, NONE, "started")?.owners.map((o) => o.owner.id)).toEqual(["hub-new", "hub-old"]);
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
      NONE, NONE,
    );
    expect(groups.map((g) => [g.project.id, g.sessions.map((row) => [row.session.id, row.under?.id])])).toEqual([
      ["a", [["a-mine", undefined], ["a-under-mine", "a-mine"]]],
      ["b", [["b-mine", undefined]]],
    ]);
    const byName = focusGroups(
      [project("a", "alpha"), project("b", "beta")],
      [in_("a-mine", "a", "idle", "hub"), in_("b-mine", "b", "working", "hub")],
      "hub",
      NONE, NONE,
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
      NONE, NONE,
    );
    expect(strip.map((e) => e.consoleSession.id)).toEqual(["pinned", "idle-old", "idle-new", "waiting", "tie-a", "tie-b"]);
  });

  it("keeps its order when statuses change", () => {
    const before = [hub("a", "idle", 1), hub("b", "idle", 2), hub("c", "idle", 3)];
    const after = [hub("a", "interrupted", 1), hub("b", "waiting_user", 2), hub("c", "working", 3)];
    const ids = (sessions: Session[]) => switchStrip(sessions, "c", NONE, NONE).map((e) => e.consoleSession.id);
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
    const strip = switchStrip(sessions, "c", delegatingSessionIds(sessions), NONE);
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
    const strip = switchStrip([hub("a", "idle", 1), session("a-1", "archived", 1, false, "a")], "c", NONE, NONE);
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
    expect(liveSessions(sessions, delegating, new Set([queued.id])).map((s) => s.id)).toEqual([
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
    expect(topStatus([queued], NONE, held)).toBe("switching");
    expect(projectRank([queued], NONE, NONE)).toBe(STATUS_RANK.interrupted);
    expect(topStatus([queued], NONE, NONE)).toBe("interrupted");
  });

  it("takes the most urgent kind for a project and for the console's avatar", () => {
    const sessions = [session("parent", "idle", 1), session("child", "working", 2, false, "parent")];
    const delegating = delegatingSessionIds(sessions);
    expect(projectRank([sessions[0]], delegating, NONE)).toBe(STATUS_RANK.delegated);
    expect(topStatus([sessions[0]], delegating, NONE)).toBe("delegated");
    expect(topStatus([{ ...sessions[0], has_conversation: true }], NONE, NONE)).toBe("done");
  });

  it("does not count delegated work, or a done session, as working", () => {
    const parent = session("parent", "idle", 1);
    expect(topStatus([parent], NONE, NONE)).toBe("idle");
    expect(topStatus([{ ...parent, has_conversation: true }], NONE, NONE)).toBe("done");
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

/** A case of `apps/daemon/testdata/transfer_scope_cases.json`, which the daemon's transfer scope check runs too. */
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
