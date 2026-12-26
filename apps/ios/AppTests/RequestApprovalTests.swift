import Foundation
import OctoboardClient
import OctoboardProtocol
import Testing

@testable import OctoboardFeatures

/// Whether the sheet of a switch or a handoff request offers its approval, which it works out from the device's store
/// alone and again after each change there.
@MainActor
@Suite struct RequestApprovalTests {
  private typealias F = ProtocolFixtures

  @Test func aSwitchIsHeldOnceTheAccountAskedForIsGone() throws {
    let store = try store(accounts: ["a", "b"])
    let request = try request("switch", account: "b")
    let offered = try #require(switchReport(request, store))
    #expect(!offered.unavailable)
    #expect(offered.edits.account == .value("b"))

    store.apply(try event(["type": "settings_updated", "settings": F.settings(["accounts": [account("a")]])]))
    #expect(switchReport(request, store)?.unavailable == true)
  }

  @Test func aHandoffIsHeldOnceTheSessionIsAtWork() throws {
    let store = try store(accounts: ["a"])
    let request = try request("handoff", agent: "codex")
    let offered = try #require(handoffReport(request, store))
    #expect(!offered.unavailable)
    #expect(offered.edits.agent == "codex")

    store.apply(try event(["type": "session_upserted", "session": session(status: "working")]))
    #expect(handoffReport(request, store)?.unavailable == true)
  }

  /// There is nothing to change then: the approval carries the request's own values, and the daemon judges it.
  @Test func withoutTheSessionOrTheWorkspaceThereIsNoForm() throws {
    let store = try store(accounts: ["a", "b"])
    let (change, handoff) = (try request("switch", account: "b"), try request("handoff", agent: "codex"))
    store.apply(try event(["type": "session_deleted", "session": "s1"]))
    #expect(switchReport(change, store) == nil)
    #expect(handoffReport(handoff, store)?.unavailable == false)

    store.apply(try event(["type": "session_upserted", "session": session()]))
    #expect(switchReport(change, store) != nil)
    store.apply(try event(["type": "workspace_deleted", "workspace": "c1"]))
    #expect(switchReport(change, store) == nil)
    #expect(handoffReport(handoff, store) == nil)
  }

  // MARK: Support

  private func switchReport(_ request: ControlOutput.Event.SessionRequest, _ store: DeviceStore) -> RequestFormReport? {
    SwitchRequestSections.Resolved(
      request, draft: .init(account: request.account), store: store, now: 0, Localizer(language: "en"))?.report
  }

  private func handoffReport(_ request: ControlOutput.Event.SessionRequest, _ store: DeviceStore) -> RequestFormReport?
  {
    HandoffRequestSections.Resolved(
      request, draft: .init(request), store: store, now: 0, Localizer(language: "en"))?.report
  }

  /// A store holding a session on the account `a`, with two agents to choose from.
  private func store(accounts: [String]) throws -> DeviceStore {
    let store = DeviceStore()
    let snapshot = F.snapshot(
      workspaces: [F.workspace(id: "c1", name: "Work")], projects: [F.project(id: "p1", workspace: "c1", name: "api")],
      sessions: [session()], providers: ["claude", "codex"].map { F.provider(id: $0, label: $0) },
      settings: ["accounts": accounts.map(account)])
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
    return store
  }

  private func session(status: String = "idle") -> F.Fields {
    F.session(id: "s1", workspace: "c1", project: "p1", title: "Tidy", status: status, ["account_id": "a"])
  }

  private func account(_ id: String) -> F.Fields {
    [
      "id": id, "agent": "claude", "name": id, "config_dir": "/home/dev/.\(id)", "share_default_config": false,
      "share_default_config_incomplete": false, "disabled": false, "versions": F.Fields(),
    ]
  }

  private func request(
    _ action: String, agent: String = "claude", account: String? = nil
  ) throws -> ControlOutput.Event.SessionRequest {
    let event = try event([
      "type": "session_request", "request_id": "r1", "session": "s9", "action": action, "kind": "project",
      "workspace": "c1", "project": "p1", "agent": agent, "target": "s1", "owner": NSNull(),
      "reopened_owners": [String](), "account": account.map { $0 as any Sendable } ?? NSNull(),
      "conversation": NSNull(), "branches": [String](), "compatibility": F.Fields(), "requested_at": 0,
    ])
    guard case .sessionRequest(let request) = event else { throw RequestError.connectionLost }
    return request
  }

  private func event(_ fields: F.Fields) throws -> ControlOutput.Event {
    try JSONDecoder().decode(ControlOutput.Event.self, from: Data(F.frame(fields).utf8))
  }
}
