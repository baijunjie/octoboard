import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

struct SessionRowActionsTests {
  @Test func swipeOffersRemovalEvenWhenArchivingNeedsConfirmation() throws {
    let unused = try session()
    let used = try session(["has_conversation": true])
    let locked = try session(["locked": true])
    let dispatched = try session(["bound_to": "parent", "origin": "session"])
    let starting = try session(status: "starting")
    let working = try session(status: "working", ["has_conversation": true])
    let archived = try session(status: "archived")
    let child = try session(id: "child", ["bound_to": used.id])

    typealias Removal = SessionMenuModel.Removal
    #expect(Removal.shortcut(session: unused, sessions: [unused]) == .delete)
    #expect(Removal.shortcut(session: used, sessions: [used]) == .archive)
    #expect(Removal.shortcut(session: locked, sessions: [locked]) == nil)
    #expect(Removal.shortcut(session: dispatched, sessions: [dispatched]) == .archive)
    #expect(Removal.shortcut(session: starting, sessions: [starting]) == .archive)
    #expect(Removal.shortcut(session: working, sessions: [working]) == .archive)
    #expect(Removal.shortcut(session: archived, sessions: [archived]) == nil)
    #expect(Removal.shortcut(session: used, sessions: [used, child]) == .archive)
    #expect(Removal.shortcut(session: unused, sessions: [unused, child]) == .archive)
  }

  private func session(
    id: String = "test", status: String = "idle", _ fields: ProtocolFixtures.Fields = [:]
  ) throws -> ControlOutput.Session {
    let fixture = ProtocolFixtures.session(id: id, workspace: "c", project: "p", title: id, status: status, fields)
    return try JSONDecoder().decode(ControlOutput.Session.self, from: Data(ProtocolFixtures.frame(fixture).utf8))
  }
}
