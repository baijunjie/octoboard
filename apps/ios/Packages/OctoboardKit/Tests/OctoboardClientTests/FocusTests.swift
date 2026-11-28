import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

@MainActor
private func makeStore(_ sessions: [F.Fields]) throws -> DeviceStore {
  let store = DeviceStore()
  let snapshot = F.snapshot(
    consoles: [F.console(id: "c1", name: "Work"), F.console(id: "c2", name: "Other")],
    projects: [
      F.project(id: "p1", console: "c1", name: "App"), F.project(id: "p2", console: "c1", name: "Lib"),
      F.project(id: "px", console: "c2", name: "Elsewhere"),
    ], sessions: sessions)
  store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
  return store
}

private func project(_ id: String, status: String = "idle", _ fields: F.Fields = [:]) -> F.Fields {
  F.session(id: id, console: "c1", project: "p1", title: id, status: status, startedAt: 1, fields)
}

private func consoleSession(_ id: String, status: String = "idle", _ fields: F.Fields = [:]) -> F.Fields {
  F.session(id: id, console: "c1", title: id, status: status, startedAt: 1, fields)
}

@MainActor
@Suite struct FocusTargetTests {
  @Test func aConsoleSessionEntersItsOwnFocusModeUnlessArchived() throws {
    let store = try makeStore([consoleSession("cs"), consoleSession("old", status: "archived")])
    let target = { (id: String) in
      NavigationState.focusTarget(for: store.sessions[id]!, projects: store.projects, sessions: store.sessions)
    }
    #expect(target("cs") == .consoleSession("cs"))
    #expect(target("old") == nil)
  }

  @Test func aProjectSessionEntersTheConsoleSessionAboveItThroughCoordinatorsElseItsProject() throws {
    let store = try makeStore([
      consoleSession("cs"), project("coordinator", ["bound_to": "cs"]), project("team", ["bound_to": "coordinator"]),
      project("free"), project("loop-a", ["bound_to": "loop-b"]), project("loop-b", ["bound_to": "loop-a"]),
    ])
    let target = { (id: String) in
      NavigationState.focusTarget(for: store.sessions[id]!, projects: store.projects, sessions: store.sessions)
    }
    #expect(target("coordinator") == .consoleSession("cs"))
    #expect(target("team") == .consoleSession("cs"))
    #expect(target("free") == .project("p1"))
    // A binding that leads back on itself reaches no console session, so the project is the context.
    #expect(target("loop-a") == .project("p1"))
  }

  @Test func anArchivedOwnerConsoleSessionLeavesNoContextToFallBackOn() throws {
    let store = try makeStore([consoleSession("cs", status: "archived"), project("child", ["bound_to": "cs"])])
    let target = NavigationState.focusTarget(
      for: store.sessions["child"]!, projects: store.projects, sessions: store.sessions)
    #expect(target == nil)
  }

  @Test func aFocusModeOnSomethingOfAnotherConsoleOrGoneIsIgnored() throws {
    let store = try makeStore([consoleSession("cs"), consoleSession("old", status: "archived")])
    var state = NavigationState()
    state.consoleID = "c1"
    for focus in [NavigationState.Focus.project("px"), .project("none"), .consoleSession("old")] {
      state.enterFocus(focus)
      #expect(state.shownFocus(projects: store.projects, sessions: store.sessions) == nil)
    }
    state.enterFocus(.project("p1"))
    #expect(state.shownFocus(projects: store.projects, sessions: store.sessions) == .project("p1"))
    state.leaveFocus()
    #expect(state.currentFocus == nil)
  }
}

@MainActor
@Suite struct FocusMembershipTests {
  @Test func everySessionOfAProjectBelongsToItsFocusModeWhateverItsBinding() throws {
    let store = try makeStore([consoleSession("cs"), project("bound", ["bound_to": "cs"]), project("free")])
    for id in ["bound", "free"] {
      #expect(NavigationState.belongs(store.sessions[id]!, to: .project("p1"), sessions: store.sessions))
    }
    #expect(!NavigationState.belongs(store.sessions["cs"]!, to: .project("p1"), sessions: store.sessions))
  }

  @Test func aConsoleSessionsFocusHoldsItselfItsLiveTeamAndTheArchiveItsArchiveReaches() throws {
    let store = try makeStore([
      consoleSession("cs"), project("coordinator", ["bound_to": "cs"]),
      project("team", ["bound_to": "coordinator"]), project("free"),
      project("a-direct", status: "archived", ["bound_to": "cs"]),
      project("a-under-archived", status: "archived", ["bound_to": "a-direct"]),
      project("a-of-live-coordinator", status: "archived", ["bound_to": "coordinator"]),
    ])
    let focus = NavigationState.Focus.consoleSession("cs")
    let belongs = { (id: String) in NavigationState.belongs(store.sessions[id]!, to: focus, sessions: store.sessions) }
    #expect(["cs", "coordinator", "team", "a-direct", "a-under-archived"].allSatisfy(belongs))
    #expect(!belongs("free"))
    // An archived session of a coordinator that is still live belongs to its project's focus mode only.
    #expect(!belongs("a-of-live-coordinator"))
  }

  @Test func selectingASessionOfAnotherContextLeavesTheFocusModeAndOneOfItsOwnKeepsIt() throws {
    let store = try makeStore([consoleSession("cs"), project("inside", ["bound_to": "cs"]), project("outside")])
    var state = NavigationState()
    state.select(store.sessions["cs"]!)
    state.enterFocus(.consoleSession("cs"))
    state.selectSession(store.sessions["inside"]!, sessions: store.sessions)
    #expect(state.currentFocus == .consoleSession("cs"))
    state.selectSession(store.sessions["outside"]!, sessions: store.sessions)
    #expect(state.currentFocus == nil)
  }

  @Test func pressingAChipEntersThatConsoleSessionsFocusMode() throws {
    let store = try makeStore([consoleSession("cs"), consoleSession("other")])
    var state = NavigationState()
    state.selectSession(store.sessions["other"]!, sessions: store.sessions, enterFocus: true)
    #expect(state.currentFocus == .consoleSession("other"))
    #expect(state.selectedSession == "other")
  }
}

@MainActor
@Suite struct FocusContentTests {
  @Test func aProjectsFocusModeLeavesOutTheTeamsUnderAConsoleSessionUnlessAskedToList() throws {
    let store = try makeStore([
      consoleSession("cs"), project("coordinator", ["bound_to": "cs"]), project("team", ["bound_to": "coordinator"]),
      project("free"), project("free-child", ["bound_to": "free"]), project("done", status: "archived"),
    ])
    let separate = FocusContent.projectSessions(in: store, project: "p1", includeUnderConsoleSessions: false)
    #expect(separate.map(\.id) == ["free", "free-child"])
    #expect(separate.map(\.under) == [nil, "free"])
    let all = FocusContent.projectSessions(in: store, project: "p1", includeUnderConsoleSessions: true)
    #expect(Set(all.map(\.id)) == ["coordinator", "team", "free", "free-child"])
  }

  @Test func theSessionsElsewhereAreCountedPerConsoleSessionWithTheTeamsOfItsCoordinators() throws {
    let store = try makeStore([
      consoleSession("cs"), consoleSession("cs2"), project("coordinator", ["bound_to": "cs"]),
      project("team", ["bound_to": "coordinator"]), project("other", ["bound_to": "cs2"]), project("free"),
      consoleSession("gone", status: "archived"), project("orphan", ["bound_to": "gone"]),
    ])
    let elsewhere = FocusContent.boundElsewhere(in: store, project: "p1")
    #expect(elsewhere?.count == 3)
    let counts = Dictionary(uniqueKeysWithValues: (elsewhere?.owners ?? []).map { ($0.owner.id, $0.count) })
    #expect(counts == ["cs": 2, "cs2": 1])
    let none = try makeStore([project("free")])
    #expect(FocusContent.boundElsewhere(in: none, project: "p1") == nil)
  }

  @Test func aConsoleSessionsGroupsAreTheProjectsHoldingSessionsBoundToItWithTheirTeams() throws {
    let store = try makeStore([
      consoleSession("cs"), project("coordinator", ["bound_to": "cs"]), project("team", ["bound_to": "coordinator"]),
      F.session(id: "lib", console: "c1", project: "p2", title: "lib", startedAt: 1, ["bound_to": "cs"]),
      project("free"), F.session(id: "unrelated", console: "c1", project: "p2", title: "u"),
      project("archived", status: "archived", ["bound_to": "cs"]),
    ])
    let groups = FocusContent.consoleSessionGroups(in: store, consoleSession: "cs")
    #expect(groups.map(\.project.id).sorted() == ["p1", "p2"])
    let app = groups.first { $0.project.id == "p1" }
    #expect(app?.rows.map(\.id) == ["coordinator", "team"])
    #expect(app?.rows.map(\.under) == [nil, "coordinator"])
  }

  @Test func theSwitchStripKeepsPinnedFirstThenOldestFirstWhateverTheStatuses() throws {
    let store = try makeStore([
      consoleSession("late", ["started_at": 30]), consoleSession("early", status: "working", ["started_at": 10]),
      consoleSession("pinned", ["started_at": 50, "pinned": true]),
      consoleSession("gone", status: "archived", ["started_at": 1]),
      project("child", status: "waiting_user", ["bound_to": "late"]),
    ])
    let strip = FocusContent.switchStrip(in: store, console: "c1")
    #expect(strip.map(\.session.id) == ["pinned", "early", "late"])
    // A chip's marker is the top status among the console session and what is bound to it.
    #expect(strip.last?.status == .waitingUser)
  }

  @Test func theArchivedListOfAFocusModeIsItsArchiveScope() throws {
    let store = try makeStore([
      consoleSession("cs"), project("a1", status: "archived", ["ended_at": 5, "bound_to": "cs"]),
      project("a2", status: "archived", ["ended_at": 9]),
    ])
    #expect(FocusContent.archived(in: store, focus: .project("p1")).map(\.id) == ["a2", "a1"])
    #expect(FocusContent.archived(in: store, focus: .consoleSession("cs")).map(\.id) == ["a1"])
  }
}
