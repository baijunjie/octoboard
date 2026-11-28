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

  @Test func theTopStatusAndTheBadgeTakeTheMostUrgentSession() throws {
    let list = try sessions([
      F.session(id: "w", console: "c", title: "", status: "working"),
      F.session(id: "d", console: "c", title: "", status: "dormant"),
      F.session(id: "done", console: "c", title: "", status: "idle", ["has_conversation": true]),
      F.session(id: "a", console: "c", title: "", status: "archived"),
    ])
    let statuses = SessionStatuses(sessions: list)
    #expect(statuses.top(list) == .dormant)
    // Dormant cannot supply a badge, so the badge falls to the next summary status.
    #expect(statuses.badge(list) == .done)
    #expect(statuses.badge(list.filter { $0.id == "w" }) == nil)
    #expect(statuses.top(list.filter { $0.id == "a" }) == nil)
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
    #expect(store.badge(console: "c") == .waitingUser)
  }
}
