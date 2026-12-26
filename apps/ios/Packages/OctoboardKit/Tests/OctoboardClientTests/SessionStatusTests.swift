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
      F.session(id: "paused", workspace: "c", title: "", status: "idle", ["paused": true, "has_conversation": true]),
      F.session(
        id: "background", workspace: "c", title: "", status: "idle",
        ["background_tasks": [["id": "b", "type": "shell", "description": "x"] as F.Fields]]),
      F.session(id: "owner", workspace: "c", title: "", status: "idle", ["has_conversation": true]),
      F.session(id: "child", workspace: "c", project: "p", title: "", status: "working", ["bound_to": "owner"]),
      F.session(id: "done", workspace: "c", title: "", status: "idle", ["has_conversation": true]),
      F.session(id: "fresh", workspace: "c", title: "", status: "idle"),
      F.session(id: "future", workspace: "c", title: "", status: "pondering"),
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
      F.session(id: "a", workspace: "c", title: "", status: "idle", ["background_tasks": [standing]])
    ])[0]
    #expect(!SessionStatuses.runsInBackground(session))
    #expect(SessionStatuses.hasBackgroundTasks(session))
  }

  @Test func reconnectingAndSwitchingShowOverTheStoredStatus() throws {
    let list = try sessions([
      F.session(id: "r", workspace: "c", title: "", status: "working", ["holder_link": "pending"]),
      F.session(id: "ri", workspace: "c", title: "", status: "interrupted", ["holder_link": "pending"]),
      F.session(id: "s", workspace: "c", title: "", status: "waiting_user", ["switching_account": true]),
      F.session(id: "sa", workspace: "c", title: "", status: "archived", ["switching_account": true]),
    ])
    let statuses = SessionStatuses(sessions: list)
    #expect(list.map(statuses.shown) == [.reconnecting, .interrupted, .switching, .archived])
    // Ranked by the stored status, and a switch at the loading rank, as the desktop's order does.
    #expect(statuses.rank(list[0]) == SessionStatuses.rank[.working])
    #expect(statuses.rank(list[2]) == SessionStatuses.loadingRank)
  }

  @Test func sessionsArePinnedFirstThenByStatusThenNewest() throws {
    let list = try sessions([
      F.session(id: "working", workspace: "c", title: "", status: "working", startedAt: 5),
      F.session(id: "waiting-old", workspace: "c", title: "", status: "waiting_user", startedAt: 1),
      F.session(id: "waiting-new", workspace: "c", title: "", status: "waiting_user", startedAt: 2),
      F.session(id: "pinned", workspace: "c", title: "", status: "interrupted", startedAt: 0, ["pinned": true]),
      F.session(id: "archived", workspace: "c", title: "", status: "archived"),
      F.session(id: "starting", workspace: "c", title: "", status: "starting", ["prompt_on_launch": true]),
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
      F.session(id: "owner", workspace: "c", project: "p", title: "", status: "working", startedAt: 1),
      F.session(id: "other", workspace: "c", project: "p", title: "", status: "waiting_user", startedAt: 2),
      F.session(
        id: "child", workspace: "c", project: "p", title: "", status: "waiting_user", startedAt: 3,
        ["bound_to": "owner"]),
      F.session(id: "orphan", workspace: "c", project: "p", title: "", status: "idle", ["bound_to": "gone"]),
    ])
    let rows = SessionStatuses(sessions: list).liveRows(list, sort: .status)
    #expect(rows.map(\.id) == ["other", "orphan", "owner", "child"])
    #expect(rows.last?.under == "owner")
  }

  @Test func theTopStatusTakesTheMostUrgentSessionAndOfOneRankTheEarliestEntered() throws {
    let list = try sessions([
      F.session(id: "w", workspace: "c", title: "", status: "working"),
      F.session(id: "d", workspace: "c", title: "", status: "dormant"),
      F.session(id: "a", workspace: "c", title: "", status: "archived"),
    ])
    let statuses = SessionStatuses(sessions: list)
    #expect(statuses.top(list) == .dormant)
    #expect(statuses.top(list.filter { $0.id == "a" }) == nil)

    // A reconnecting session ranks by its stored status, so it ties with a plain waiting one: the one that entered the
    // rank first gives the top status, whichever started later.
    func pair(reconnectingEntered: Int, waitingEntered: Int) throws -> [ControlOutput.Session] {
      try sessions([
        F.session(
          id: "reconnecting", workspace: "c", title: "", status: "waiting_user", startedAt: 1,
          ["holder_link": "pending", "status_changed_at": reconnectingEntered]),
        F.session(
          id: "waiting", workspace: "c", title: "", status: "waiting_user", startedAt: 2,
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

  @Test func aWorkspaceBadgeIsTheHandWhileASessionWaitsOtherwiseTheUnarchivedCount() throws {
    let list = try sessions([
      F.session(id: "w", workspace: "c", title: "", status: "working"),
      F.session(id: "d", workspace: "c", title: "", status: "dormant"),
      F.session(id: "r", workspace: "c", title: "", status: "waiting_user", ["holder_link": "pending"]),
      F.session(id: "a", workspace: "c", title: "", status: "archived"),
      F.session(id: "u", workspace: "c", title: "", status: "waiting_user"),
    ])
    let statuses = SessionStatuses(sessions: list)
    #expect(statuses.badge(list) == .waiting)
    // A waiting session the daemon cannot reach shows as reconnecting, so it raises no hand; every unarchived session
    // counts, whatever it shows.
    #expect(statuses.badge(list.filter { $0.id != "u" }) == .count(3))
    #expect(statuses.badge(list.filter { $0.id == "a" }) == nil)
    #expect(statuses.badge([]) == nil)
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
            workspaces: [F.workspace(id: "c", name: "C")],
            sessions: [
              F.session(id: "old", workspace: "c", title: "", status: "working", startedAt: 3),
              F.session(id: "new", workspace: "c", title: "", status: "waiting_user", startedAt: 2),
            ]
          ).utf8)))
    #expect(store.rankEntries["old"]?.since == 0)

    // A session starts waiting after another did: it goes to the end of the group, though it started later.
    clock = 200
    store.apply(
      try JSONDecoder().decode(
        ControlOutput.Event.self,
        from: Data(
          F.sessionUpserted(F.session(id: "old", workspace: "c", title: "", status: "waiting_user", startedAt: 3)).utf8)
      ))
    #expect(store.rankEntries["old"] == RankEntry(rank: 0, since: 200))
    #expect(store.content(workspace: "c").hubSessions.map(\.id) == ["new", "old"])

    // A switch queued in this app moves the session into the loading rank as well.
    clock = 300
    store.queuedAccountSwitches.insert("new")
    #expect(store.rankEntries["new"] == RankEntry(rank: SessionStatuses.loadingRank, since: 300))
    #expect(store.badge(workspace: "c") == .waiting)
  }

  @MainActor
  @Test func projectsWithUnarchivedSessionsComeFirstPinnedThenByStatusThenName() throws {
    let store = DeviceStore()
    store.apply(
      try JSONDecoder().decode(
        ControlOutput.Event.self,
        from: Data(
          F.snapshot(
            workspaces: [F.workspace(id: "c", name: "C")],
            projects: [
              F.project(id: "idle", workspace: "c", name: "beta"),
              F.project(id: "waiting", workspace: "c", name: "zeta"),
              F.project(id: "inactive", workspace: "c", name: "alpha"),
              F.project(id: "pinned", workspace: "c", name: "omega", ["pinned": true]),
              F.project(id: "item10", workspace: "c", name: "item10"),
              F.project(id: "item9", workspace: "c", name: "item9"),
              F.project(id: "other-workspace", workspace: "x", name: "aaa"),
            ],
            sessions: [
              F.session(id: "s1", workspace: "c", project: "idle", title: "", status: "idle"),
              F.session(id: "s2", workspace: "c", project: "waiting", title: "", status: "waiting_user"),
              F.session(id: "s3", workspace: "c", project: "inactive", title: "", status: "archived"),
              F.session(id: "s4", workspace: "c", project: "pinned", title: "", status: "working"),
              F.session(id: "cs", workspace: "c", title: "Workspace", status: "idle"),
            ]
          ).utf8)))
    let content = store.content(workspace: "c")
    #expect(content.projects.map(\.id) == ["pinned", "waiting", "idle", "inactive", "item9", "item10"])
    #expect(content.projects.first { $0.id == "inactive" }?.top == nil)
    #expect(content.projects.first { $0.id == "waiting" }?.top == .waitingUser)
    #expect(content.hubSessions.map(\.id) == ["cs"])
    #expect(store.badge(workspace: "c") == .waiting)
  }

  @MainActor
  @Test func projectActivityFollowsTheLastUnarchivedSessionThroughItsLifecycle() throws {
    let store = DeviceStore()
    let decoder = JSONDecoder()
    func apply(_ frame: String) throws {
      store.apply(try decoder.decode(ControlOutput.Event.self, from: Data(frame.utf8)))
    }
    func currentProject() throws -> ProjectEntry {
      try #require(store.content(workspace: "c").projects.first)
    }

    try apply(F.projectUpserted(F.project(id: "p", workspace: "c", name: "Project")))
    #expect(try !currentProject().isActive)

    let idle = F.session(id: "s", workspace: "c", project: "p", title: "", status: "idle")
    try apply(F.frame(["type": "session_opened", "id": "open", "session": idle]))
    let opened = try currentProject()
    #expect(opened.isActive)
    #expect(opened.top == .idle)

    var navigation = NavigationState()
    navigation.setCollapsed(true, opened)
    try apply(F.projectUpserted(F.project(id: "p", workspace: "c", name: "Project", ["pinned": true])))
    let pinned = try currentProject()
    #expect(pinned.project.pinned)
    #expect(navigation.isCollapsed(pinned))
    #expect(pinned.isActive)

    try apply(F.sessionUpserted(F.session(id: "s", workspace: "c", project: "p", title: "", status: "archived")))
    #expect(try !currentProject().isActive)

    try apply(F.sessionUpserted(idle))
    #expect(try currentProject().isActive)

    try apply(F.sessionDeleted("s"))
    #expect(try !currentProject().isActive)
  }
}
