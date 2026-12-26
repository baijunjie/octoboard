import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

@MainActor
private func store(_ sessions: [F.Fields]) throws -> DeviceStore {
  let store = DeviceStore()
  let snapshot = F.snapshot(
    workspaces: [F.workspace(id: "c1", name: "Work"), F.workspace(id: "c2", name: "Other")],
    projects: [F.project(id: "p1", workspace: "c1", name: "App"), F.project(id: "p2", workspace: "c1", name: "Lib")],
    sessions: sessions)
  store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
  return store
}

private func archived(
  _ id: String, project: String? = "p1", ended: Int, _ fields: F.Fields = [:]
) -> F.Fields {
  F.session(
    id: id, workspace: "c1", project: project, title: id, status: "archived", startedAt: 1,
    F.merged(["ended_at": ended], fields))
}

@MainActor
@Suite struct ArchiveScopeTests {
  @Test func eachTargetNamesItsScopeWhileItsSubjectExists() throws {
    let store = try store([])
    #expect(store.archiveScope(for: .project("p1")) == ArchiveScope(workspace: "c1", project: "p1"))
    #expect(store.archiveScope(for: .workspace("c2")) == ArchiveScope(workspace: "c2"))
    #expect(store.archiveScope(for: .project("gone")) == nil)
    #expect(store.archiveScope(for: .workspace("gone")) == nil)
  }

  @Test func aProjectsArchiveIsItsArchivedSessionsMostRecentFirst() throws {
    let store = try store([
      archived("old", ended: 10), archived("new", ended: 20), archived("other", project: "p2", ended: 30),
      F.session(id: "live", workspace: "c1", project: "p1", title: "live"),
    ])
    #expect(store.archivedSessions(in: ArchiveScope(workspace: "c1", project: "p1")).map(\.id) == ["new", "old"])
  }

  @Test func aWorkspacesArchiveIsItsArchivedHubSessionsAndDeletingItTakesTheOnesUnderThemToo() throws {
    let store = try store([
      archived("cs", project: nil, ended: 10), archived("project", ended: 20),
      archived("child", ended: 30, ["bound_to": "cs"]),
    ])
    let scope = ArchiveScope(workspace: "c1")
    #expect(store.archivedSessions(in: scope).map(\.id) == ["cs"])
    #expect(Set(store.deletedWithArchive(of: scope).map(\.id)) == ["cs", "child"])
  }
}

@MainActor
@Suite struct ArchiveRowsTests {
  @Test func aSessionUnderAnArchivedOwnerIsInset() throws {
    let store = try store([
      archived("owner", ended: 10), archived("child", ended: 50, ["bound_to": "owner"]),
      archived("loose", ended: 30, ["bound_to": "live-owner"]),
    ])
    let list = store.archivedSessions(in: ArchiveScope(workspace: "c1", project: "p1"))
    let rows = ArchiveRows.rows(list)
    #expect(rows.map(\.id) == ["loose", "owner", "child"])
    #expect(rows.map(\.under) == [nil, nil, "owner"])
  }

  @Test func theListIncludesSessionsBeyondTheFirstTen() throws {
    let store = try store((0..<14).map { archived("s\($0)", ended: $0) })
    let rows = ArchiveRows.rows(store.archivedSessions(in: ArchiveScope(workspace: "c1", project: "p1")))
    #expect(rows.count == 14)
    #expect(rows.first?.id == "s13")
    #expect(rows.last?.id == "s0")
  }

  @Test func theHeadingFollowsWhoseArchiveItIs() {
    #expect(ArchiveRows.headingKey(.project("p")) == "archive.heading.project")
    #expect(ArchiveRows.headingKey(.workspace("c")) == "archive.heading.hubSessions")
  }
}

@Suite struct ArchiveNavigationTests {
  private func session(_ id: String, workspace: String = "c1") throws -> ControlOutput.Session {
    try JSONDecoder().decode(
      ControlOutput.Session.self,
      from: Data(F.frame(F.session(id: id, workspace: workspace, project: "p1", title: id)).utf8))
  }

  @Test func openingTheArchiveClosesAPanelAndSelectingASessionClosesTheArchive() throws {
    var state = NavigationState()
    state.panel = .terminal
    state.openArchive(.project("p1"))
    #expect(state.archive == .project("p1"))
    #expect(state.panel == nil)
    state.selectSession(try session("s1"))
    #expect(state.archive == nil)
    #expect(state.selectedSession == "s1")
  }

  @Test func switchingWorkspaceClosesTheArchive() {
    var state = NavigationState()
    state.openArchive(.workspace("c1"))
    state.showWorkspace("c2", sessions: [:])
    #expect(state.archive == nil)
  }

  @Test func closingTheArchiveLeavesTheSelectionAlone() throws {
    var state = NavigationState()
    state.select(try session("s1"))
    state.openArchive(.project("p1"))
    state.closeArchive()
    #expect(state.archive == nil)
    #expect(state.selectedSession == "s1")
  }
}
