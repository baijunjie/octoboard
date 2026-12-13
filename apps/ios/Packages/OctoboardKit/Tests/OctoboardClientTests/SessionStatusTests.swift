import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func sessions(_ fields: [ProtocolFixtures.Fields]) throws -> [ControlOutput.Session] {
  try fields.map {
    try JSONDecoder().decode(ControlOutput.Session.self, from: Data(F.frame($0).utf8))
  }
}

@Suite struct SessionStatusTests {
  @Test func anIdleSessionShowsTheKindItsFieldsGiveIt() throws {
    let list = try sessions([
      F.session(id: "paused", console: "c", title: "", status: "idle", ["paused": true, "has_conversation": true]),
      F.session(
        id: "background", console: "c", title: "", status: "idle",
        ["background_tasks": [["id": "b", "type": "shell", "description": "x"] as F.Fields]]),
      F.session(id: "owner", console: "c", title: "", status: "idle", ["has_conversation": true]),
      F.session(id: "child", console: "c", project: "p", title: "", status: "working", ["bound_to": "owner"]),
      F.session(id: "done", console: "c", title: "", status: "idle", ["has_conversation": true]),
      F.session(id: "fresh", console: "c", title: "", status: "idle"),
      F.session(id: "future", console: "c", title: "", status: "pondering"),
    ])
    let statuses = SessionStatuses(sessions: list)
    let shown = Dictionary(uniqueKeysWithValues: list.map { ($0.id, statuses.shown($0)) })
    #expect(shown["paused"] == .paused)
    #expect(shown["owner"] == .delegated)
    #expect(shown["child"] == .working)
    #expect(shown["done"] == .done)
    #expect(shown["fresh"] == .idle)
    #expect(shown["future"] == .unknown)
  }

  // What a standing task does to the status and the order is held by the table in `session-order-cases.json`; what
  // stays here is that it still counts where the agent's process ends.
  @Test func aStandingTaskIsNotBackgroundWorkButStillATaskTheProcessEndsWith() throws {
    let standing: F.Fields = ["id": "s", "type": "shell", "description": "x", "standing": true]
    let session = try sessions([
      F.session(id: "a", console: "c", title: "", status: "idle", ["background_tasks": [standing]])
    ])[0]
    #expect(!SessionStatuses.runsInBackground(session))
    #expect(SessionStatuses.hasBackgroundTasks(session))
  }

  @Test func reconnectingAndSwitchingShowOverTheStoredStatus() throws {
    let list = try sessions([
      F.session(id: "r", console: "c", title: "", status: "working", ["holder_link": "pending"]),
      F.session(id: "ri", console: "c", title: "", status: "interrupted", ["holder_link": "pending"]),
      F.session(id: "s", console: "c", title: "", status: "waiting_user", ["switching_account": true]),
      F.session(id: "sa", console: "c", title: "", status: "archived", ["switching_account": true]),
    ])
    let statuses = SessionStatuses(sessions: list)
    #expect(list.map(statuses.shown) == [.reconnecting, .interrupted, .switching, .archived])
    // Ranked by the stored status, and a switch at the loading rank, as the desktop's order does.
    #expect(statuses.rank(list[0]) == SessionStatuses.rank[.working])
    #expect(statuses.rank(list[2]) == SessionStatuses.loadingRank)
  }

  @Test func sessionsArePinnedFirstThenByStatusThenNewest() throws {
    let list = try sessions([
      F.session(id: "working", console: "c", title: "", status: "working", startedAt: 5),
      F.session(id: "waiting-old", console: "c", title: "", status: "waiting_user", startedAt: 1),
      F.session(id: "waiting-new", console: "c", title: "", status: "waiting_user", startedAt: 2),
      F.session(id: "pinned", console: "c", title: "", status: "interrupted", startedAt: 0, ["pinned": true]),
      F.session(id: "archived", console: "c", title: "", status: "archived"),
      F.session(id: "starting", console: "c", title: "", status: "starting", ["prompt_on_launch": true]),
    ])
    let statuses = SessionStatuses(sessions: list)
    #expect(
      statuses.liveRows(list, sort: .status).map(\.id) == [
        "pinned", "waiting-new", "waiting-old", "working", "starting",
      ])
    #expect(
      statuses.liveRows(list, sort: .started).map(\.id) == [
        "pinned", "working", "waiting-new", "waiting-old", "starting",
      ])
  }

  @Test func boundSessionsAreNestedUnderTheirOwner() throws {
    let list = try sessions([
      F.session(id: "owner", console: "c", project: "p", title: "", status: "working", startedAt: 1),
      F.session(id: "other", console: "c", project: "p", title: "", status: "waiting_user", startedAt: 2),
      F.session(
        id: "child", console: "c", project: "p", title: "", status: "waiting_user", startedAt: 3, ["bound_to": "owner"]),
      F.session(id: "orphan", console: "c", project: "p", title: "", status: "idle", ["bound_to": "gone"]),
    ])
    let rows = SessionStatuses(sessions: list).liveRows(list, sort: .status)
    #expect(rows.map(\.id) == ["other", "orphan", "owner", "child"])
    #expect(rows.last?.under == "owner")
  }

  @Test func theTopStatusTakesTheMostUrgentSessionAndOfOneRankTheEarliestEntered() throws {
    let list = try sessions([
      F.session(id: "w", console: "c", title: "", status: "working"),
      F.session(id: "d", console: "c", title: "", status: "dormant"),
      F.session(id: "a", console: "c", title: "", status: "archived"),
    ])
    let statuses = SessionStatuses(sessions: list)
    #expect(statuses.top(list) == .dormant)
    #expect(statuses.top(list.filter { $0.id == "a" }) == nil)

    // A reconnecting session ranks by its stored status, so it ties with a plain waiting one: the one that entered the
    // rank first gives the top status, whichever started later.
    func pair(reconnectingEntered: Int, waitingEntered: Int) throws -> [ControlOutput.Session] {
      try sessions([
        F.session(
          id: "reconnecting", console: "c", title: "", status: "waiting_user", startedAt: 1,
          ["holder_link": "pending", "status_changed_at": reconnectingEntered]),
        F.session(
          id: "waiting", console: "c", title: "", status: "waiting_user", startedAt: 2,
          ["status_changed_at": waitingEntered]),
      ])
    }
    let earlyReconnecting = try pair(reconnectingEntered: 5, waitingEntered: 10)
    #expect(SessionStatuses(sessions: earlyReconnecting).top(earlyReconnecting) == .reconnecting)
    let earlyWaiting = try pair(reconnectingEntered: 10, waitingEntered: 5)
    #expect(SessionStatuses(sessions: earlyWaiting).top(earlyWaiting) == .waitingUser)
    // An entry this app observed counts over the daemon's earlier stamp.
    let observed = SessionStatuses(
      sessions: earlyReconnecting, entries: ["reconnecting": RankEntry(rank: 0, since: 20)])
    #expect(observed.top(earlyReconnecting) == .waitingUser)
  }

  @Test func aConsoleBadgeIsTheHandWhileASessionWaitsOtherwiseTheUnarchivedCount() throws {
    let list = try sessions([
      F.session(id: "w", console: "c", title: "", status: "working"),
      F.session(id: "d", console: "c", title: "", status: "dormant"),
      F.session(id: "r", console: "c", title: "", status: "waiting_user", ["holder_link": "pending"]),
      F.session(id: "a", console: "c", title: "", status: "archived"),
      F.session(id: "u", console: "c", title: "", status: "waiting_user"),
    ])
    let statuses = SessionStatuses(sessions: list)
    #expect(statuses.badge(list) == .waiting)
    // A waiting session the daemon cannot reach shows as reconnecting, so it raises no hand; every unarchived session
    // counts, whatever it shows.
    #expect(statuses.badge(list.filter { $0.id != "u" }) == .count(3))
    #expect(statuses.badge(list.filter { $0.id == "a" }) == nil)
    #expect(statuses.badge([]) == nil)
    #expect(ConsoleBadge.count(99).text(overflow: "99+") == "99")
    #expect(ConsoleBadge.count(100).text(overflow: "99+") == "99+")
    #expect(ConsoleBadge.waiting.text(overflow: "99+") == nil)
  }

  @Test func rankEntriesFollowTheChangesOfRank() throws {
    func list(_ statuses: [String: String], stamps: [String: Int] = [:]) throws -> [ControlOutput.Session] {
      try sessions(
        statuses.keys.sorted().map { id in
          F.session(
            id: id, console: "c", title: "", status: statuses[id]!,
            stamps[id].map { ["status_changed_at": $0] as F.Fields } ?? [:])
        })
    }
    let first = try list(["a": "working", "b": "working", "gone": "working"])
    let seen = SessionStatuses(sessions: first).trackRankEntries([:], first, now: 1000)
    // A session first seen holds its rank with no observed change.
    #expect(seen["a"] == RankEntry(rank: 7, since: 0))
    #expect(SessionStatuses(sessions: first).trackRankEntries(seen, first, now: 2000) == seen)

    // A change of rank is stamped now; a session gone is dropped.
    let second = try list(["a": "waiting_user", "b": "working"])
    let moved = SessionStatuses(sessions: second).trackRankEntries(seen, second, now: 2000)
    #expect(moved == ["a": RankEntry(rank: 0, since: 2000), "b": RankEntry(rank: 7, since: 0)])

    // A daemon whose clock is ahead: the observed entry still comes after every known entry. Sessions that change rank
    // together are placed by the daemon's stamps, then by id.
    let third = try list(
      ["a": "dormant", "b": "waiting_user", "c": "waiting_user"], stamps: ["a": 9000, "b": 50, "c": 40])
    let ahead = SessionStatuses(sessions: third).trackRankEntries(
      moved.merging(["c": RankEntry(rank: 7, since: 0)]) { old, _ in old }, third, now: 3000)
    #expect(ahead["c"] == RankEntry(rank: 0, since: 9001))
    #expect(ahead["b"] == RankEntry(rank: 0, since: 9002))
    #expect(ahead["a"] == RankEntry(rank: 1, since: 9003))
  }

  @MainActor
  @Test func theStoreStampsAChangeOfRankItSeesAndOrdersTheGroupByIt() throws {
    let store = DeviceStore()
    var clock = 100
    store.now = { clock }
    store.apply(
      try JSONDecoder().decode(
        ControlOutput.Event.self,
        from: Data(
          F.snapshot(
            consoles: [F.console(id: "c", name: "C")],
            sessions: [
              F.session(id: "old", console: "c", title: "", status: "working", startedAt: 3),
              F.session(id: "new", console: "c", title: "", status: "waiting_user", startedAt: 2),
            ]
          ).utf8)))
    #expect(store.rankEntries["old"]?.since == 0)

    // A session starts waiting after another did: it goes to the end of the group, though it started later.
    clock = 200
    store.apply(
      try JSONDecoder().decode(
        ControlOutput.Event.self,
        from: Data(
          F.sessionUpserted(F.session(id: "old", console: "c", title: "", status: "waiting_user", startedAt: 3)).utf8)))
    #expect(store.rankEntries["old"] == RankEntry(rank: 0, since: 200))
    #expect(store.content(console: "c").consoleSessions.map(\.id) == ["new", "old"])

    // A switch queued in this app moves the session into the loading rank as well.
    clock = 300
    store.queuedAccountSwitches.insert("new")
    #expect(store.rankEntries["new"] == RankEntry(rank: SessionStatuses.loadingRank, since: 300))
    #expect(store.badge(console: "c") == .waiting)
  }

  @MainActor
  @Test func projectsWithUnarchivedSessionsComeFirstPinnedThenByStatusThenName() throws {
    let store = DeviceStore()
    store.apply(
      try JSONDecoder().decode(
        ControlOutput.Event.self,
        from: Data(
          F.snapshot(
            consoles: [F.console(id: "c", name: "C")],
            projects: [
              F.project(id: "idle", console: "c", name: "beta"),
              F.project(id: "waiting", console: "c", name: "zeta"),
              F.project(id: "inactive", console: "c", name: "alpha"),
              F.project(id: "pinned", console: "c", name: "omega", ["pinned": true]),
              F.project(id: "item10", console: "c", name: "item10"),
              F.project(id: "item9", console: "c", name: "item9"),
              F.project(id: "other-console", console: "x", name: "aaa"),
            ],
            sessions: [
              F.session(id: "s1", console: "c", project: "idle", title: "", status: "idle"),
              F.session(id: "s2", console: "c", project: "waiting", title: "", status: "waiting_user"),
              F.session(id: "s3", console: "c", project: "inactive", title: "", status: "archived"),
              F.session(id: "s4", console: "c", project: "pinned", title: "", status: "working"),
              F.session(id: "cs", console: "c", title: "Console", status: "idle"),
            ]
          ).utf8)))
    let content = store.content(console: "c")
    #expect(content.projects.map(\.id) == ["pinned", "waiting", "idle", "inactive", "item9", "item10"])
    #expect(content.projects.first { $0.id == "inactive" }?.top == nil)
    #expect(content.projects.first { $0.id == "waiting" }?.top == .waitingUser)
    #expect(content.consoleSessions.map(\.id) == ["cs"])
    #expect(store.badge(console: "c") == .waiting)
  }
}
