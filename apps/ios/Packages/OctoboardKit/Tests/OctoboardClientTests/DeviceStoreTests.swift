import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

/// `frame` decoded as the daemon's event.
private func event(_ frame: String) throws -> ControlOutput.Event {
  try JSONDecoder().decode(ControlOutput.Event.self, from: Data(frame.utf8))
}

@MainActor
@Suite struct DeviceStoreTests {
  private func filledStore() throws -> DeviceStore {
    let store = DeviceStore()
    store.apply(
      try event(
        F.snapshot(
          workspaces: [
            F.workspace(id: "c1", name: "Work", createdAt: 2), F.workspace(id: "c0", name: "Home", createdAt: 1),
          ],
          projects: [F.project(id: "p1", workspace: "c1", name: "api")],
          sessions: [
            F.session(id: "s1", workspace: "c1", project: "p1", title: "Fix login", status: "working"),
            F.session(id: "s2", workspace: "c1", title: "Plan", status: "idle"),
          ],
          shellTerminals: [F.shellTerminal(id: "t1", project: "p1")],
          providers: [F.provider(id: "claude", label: "Claude Code")])))
    return store
  }

  @Test func aSnapshotFillsTheStore() throws {
    let store = try filledStore()
    #expect(store.hasSnapshot)
    #expect(store.orderedWorkspaces.map(\.id) == ["c0", "c1"])
    #expect(store.projects["p1"]?.name == "api")
    #expect(store.sessions.count == 2)
    #expect(store.hasShellTerminal(project: "p1"))
    #expect(store.provider("claude")?.label == "Claude Code")
  }

  @Test func anUpsertReplacesTheWholeRecordAndADeleteRemovesIt() throws {
    let store = try filledStore()
    store.apply(
      try event(
        F.sessionUpserted(F.session(id: "s1", workspace: "c1", project: "p1", title: "Renamed", status: "idle"))))
    #expect(store.sessions["s1"]?.title == "Renamed")
    #expect(store.sessions["s1"]?.status == .idle)

    store.apply(try event(F.sessionUpserted(F.session(id: "s3", workspace: "c1", title: "New"))))
    #expect(store.sessions["s3"] != nil)

    store.apply(try event(F.sessionDeleted("s2")))
    #expect(store.sessions["s2"] == nil)

    store.apply(try event(F.projectUpserted(F.project(id: "p2", workspace: "c0", name: "web"))))
    store.apply(try event(F.projectDeleted("p1")))
    #expect(store.projects.keys.sorted() == ["p2"])
    // The project's sessions and shell terminals go with it.
    #expect(store.sessions.keys.sorted() == ["s3"])
    #expect(!store.hasShellTerminal(project: "p1"))

    store.apply(try event(F.workspaceUpserted(F.workspace(id: "c2", name: "Side", createdAt: 3))))
    store.apply(try event(F.workspaceDeleted("c0")))
    #expect(store.orderedWorkspaces.map(\.id) == ["c1", "c2"])
  }

  @Test func aDeletedWorkspaceTakesItsProjectsSessionsAndTheirRecordsWithIt() throws {
    let store = try filledStore()
    store.apply(try event(F.sessionUpserted(F.session(id: "s0", workspace: "c0", title: "Elsewhere"))))
    store.apply(try event(F.sessionMessageQueue(session: "s2", messages: [F.queuedMessage(id: "m1", text: "hi")])))
    #expect(store.badge(workspace: "c1") == .count(2))
    #expect(store.queue("s2").count == 1)
    store.apply(
      .projectGitStatus(
        .init(status: .init(project: "p1", repository: true, detached: false, ahead: 0, behind: 0, activity: .idle))))
    #expect(store.gitStatuses["p1"] != nil)

    store.apply(try event(F.workspaceDeleted("c1")))
    #expect(store.projects.isEmpty)
    #expect(store.gitStatuses.isEmpty)
    #expect(store.sessions.keys.sorted() == ["s0"])
    #expect(store.queue("s2").isEmpty)
    #expect(!store.hasShellTerminal(project: "p1"))
    #expect(store.rankEntries.keys.sorted() == ["s0"])
    #expect(store.badge(workspace: "c1") == nil)
  }

  @Test func aLaterSnapshotReplacesEverything() throws {
    let store = try filledStore()
    store.apply(
      try event(
        F.snapshot(
          workspaces: [F.workspace(id: "c9", name: "Other")],
          sessions: [F.session(id: "s9", workspace: "c9", title: "Only")])))
    #expect(store.workspaces.keys.sorted() == ["c9"])
    #expect(store.projects.isEmpty)
    #expect(store.sessions.keys.sorted() == ["s9"])
    #expect(store.shellTerminals.isEmpty)
    #expect(store.providers.isEmpty)
  }

  @Test func anEventOfAnotherKindLeavesTheStoreAlone() throws {
    let store = try filledStore()
    #expect(store.apply(try event(F.ack(id: "r1"))) == false)
    #expect(store.apply(try event(#"{"type":"something_new","x":1}"#)) == false)
    #expect(store.sessions.count == 2)
  }
}
