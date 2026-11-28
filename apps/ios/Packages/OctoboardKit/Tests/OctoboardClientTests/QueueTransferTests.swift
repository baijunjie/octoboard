import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func event(_ frame: String) throws -> ControlOutput.Event {
  try JSONDecoder().decode(ControlOutput.Event.self, from: Data(frame.utf8))
}

private func session(_ fields: F.Fields) throws -> ControlOutput.Session {
  try JSONDecoder().decode(ControlOutput.Session.self, from: Data(F.frame(fields).utf8))
}

/// Words every message as its key and arguments, so the phrase's structure shows.
private let words = RequestSentence.Words(
  shared: { key, arguments in "\(key)[\(arguments.map { "\($0)" }.joined(separator: "|"))]" },
  app: { key, arguments in "app:\(key)[\(arguments.map { "\($0)" }.joined(separator: "|"))]" })

/// The transfer scope's case table (`apps/daemon/testdata/transfer_scope_cases.json`), which the daemon and the
/// desktop window run too.
private struct ScopeTable: Decodable {
  struct Side: Decodable {
    var kind: String
    var console_id: String
    var project_id: String?
  }

  struct Case: Decodable {
    var name: String
    var from: Side
    var to: Side
    var allowed: Bool
  }

  var cases: [Case]
}

@MainActor
@Suite struct QueueTransferTests {
  private func scopeTable() throws -> ScopeTable {
    let file = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("daemon/testdata/transfer_scope_cases.json")
    return try JSONDecoder().decode(ScopeTable.self, from: Data(contentsOf: file))
  }

  private func level(_ side: ScopeTable.Side) throws -> (ControlOutput.SessionKind, String, String?) {
    let kind: ControlOutput.SessionKind =
      switch side.kind {
      case "console": .console
      case "project": .project
      case "unknown": .unrecognized("unknown")
      default: throw DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: side.kind))
      }
    return (kind, side.console_id, side.project_id)
  }

  @Test func theAppAllowsEveryCaseOfTheScopeTableAsTheDaemonDoes() throws {
    let table = try scopeTable()
    #expect(!table.cases.isEmpty)
    for entry in table.cases {
      let from = try level(entry.from)
      let to = try level(entry.to)
      #expect(
        QueueTransfer.transferable(from: (from.0, from.1, from.2), to: (to.0, to.1, to.2)) == entry.allowed,
        "\(entry.name)")
    }
  }

  @Test func theTargetsAreTheUnarchivedSessionsOfTheSameProjectNewestFirst() throws {
    let source = try session(F.session(id: "s1", console: "c1", project: "p1", title: "Source", startedAt: 5))
    let sessions = [
      source,
      try session(F.session(id: "old", console: "c1", project: "p1", title: "Old", startedAt: 1)),
      try session(F.session(id: "new", console: "c1", project: "p1", title: "New", status: "starting", startedAt: 9)),
      try session(
        F.session(id: "stopped", console: "c1", project: "p1", title: "Stopped", status: "interrupted", startedAt: 3)),
      try session(F.session(id: "gone", console: "c1", project: "p1", title: "Gone", status: "archived", startedAt: 8)),
      try session(F.session(id: "odd", console: "c1", project: "p1", title: "Odd", status: "frozen", startedAt: 7)),
      try session(F.session(id: "other", console: "c1", project: "p2", title: "Other project", startedAt: 6)),
      try session(F.session(id: "console", console: "c1", title: "Console", startedAt: 4)),
    ]
    #expect(QueueTransfer.targets(sessions, from: source).map(\.id) == ["new", "stopped", "old"])
  }

  @Test func aConsoleSessionsTargetsAreTheConsoleSessionsOfItsConsole() throws {
    let source = try session(F.session(id: "s1", console: "c1", title: "Source", startedAt: 5))
    let sessions = [
      source,
      try session(F.session(id: "same", console: "c1", title: "Same", startedAt: 2)),
      try session(F.session(id: "elsewhere", console: "c2", title: "Elsewhere", startedAt: 3)),
      try session(F.session(id: "project", console: "c1", project: "p1", title: "Project", startedAt: 4)),
    ]
    #expect(QueueTransfer.targets(sessions, from: source).map(\.id) == ["same"])
  }

  @Test func aRefusalAboutTheTargetNamesTheTarget() {
    func named(_ code: String, _ params: [String: String] = [:]) -> String {
      QueueTransfer.alertSession(for: DaemonError(code: code, params: params, message: ""), from: "a", to: "b")
    }
    #expect(named("limit_exceeded", ["limit": "queued_messages", "session": "a"]) == "b")
    #expect(named("provider_unsupported") == "b")
    #expect(named("session_archived", ["session": "b"]) == "b")
    #expect(named("unknown_session", ["session": "b"]) == "b")
    #expect(named("session_archived", ["session": "a"]) == "a")
    #expect(named("queued_message_not_found") == "a")
    #expect(named("queued_message_sending") == "a")
    #expect(named("unreadable_request", ["field": "to"]) == "a")
    #expect(named("field_required", ["field": "segments"]) == "a")
  }

  @Test func theRequestCarriesTheSessionTheMessageAndTheTarget() async throws {
    var sent: [ControlInput.RequestBody] = []
    let composer = SessionComposer(session: "a")
    let refusal = await composer.transferQueued("q1", to: "b") { body throws(RequestError) in
      sent.append(body)
      return .queuedMessageCreated(.init(id: "r", message: "q2"))
    }
    #expect(refusal == nil)
    guard case .transferQueuedMessage(let transfer) = try #require(sent.first) else {
      Issue.record("not a transfer")
      return
    }
    #expect(transfer == .init(session: "a", message: "q1", to: "b"))
    let refused = await composer.transferQueued("q1", to: "b") { _ throws(RequestError) in
      throw .daemon(DaemonError(code: "queued_message_sending", message: ""))
    }
    #expect(refused?.code == "queued_message_sending")
    let dropped = await composer.transferQueued("q1", to: "b") { _ throws(RequestError) in throw .connectionLost }
    #expect(dropped == nil)
  }

  @Test func theAgentLabelNamesTheAccountTheSessionRunsUnder() throws {
    let store = DeviceStore()
    store.apply(
      try event(
        F.snapshot(
          consoles: [F.console(id: "c1", name: "Work")],
          sessions: [],
          providers: [F.provider(id: "claude", label: "Claude Code")],
          settings: [
            "accounts": [
              [
                "id": "acc1", "agent": "claude", "name": "Team", "config_dir": "/x", "share_default_config": false,
                "share_default_config_incomplete": false, "disabled": false, "versions": F.Fields(),
              ] as F.Fields
            ]
          ])))
    func label(_ fields: F.Fields) throws -> String {
      QueueTransfer.agentLabel(
        of: try session(F.session(id: "s", console: "c1", title: "S", fields)), store: store, words)
    }
    #expect(try label([:]) == "session.agentAccount[Claude Code|settings.accounts.defaultName[]]")
    #expect(try label(["account_id": "acc1"]) == "session.agentAccount[Claude Code|Team]")
    #expect(try label(["account_id": "gone", "config_dir": "/y"]) == "session.agentAccount[Claude Code|/y]")
    #expect(try label(["account_id": "gone"]) == "Claude Code")
  }
}
