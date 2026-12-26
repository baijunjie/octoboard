import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

/// The context size a session row shows ("The context-size chip" in `docs/product/session-context.md`).
@Suite struct SessionContextUsageTests {
  private struct Table: Decodable {
    struct Case: Decodable {
      var name: String
      var context: ControlOutput.SessionContext?
      /// What the desktop makes of it, nil where nothing is shown.
      var expected: Usage?
      /// The app's own result, where `difference` says why it differs. Nil there too is a result that shows nothing.
      var ios: Usage?
      var difference: String?
    }

    struct Usage: Decodable, Equatable {
      struct Window: Decodable, Equatable {
        var size: Int
        var percent: Int
        var remaining: Int
        var level: String
      }

      var tokens: Int
      var window: Window?

      init(_ usage: SessionContextUsage) {
        tokens = usage.tokens
        window = usage.window.map {
          Window(size: $0.size, percent: $0.percent, remaining: $0.remaining, level: "\($0.level)")
        }
      }
    }

    var cases: [Case]
  }

  /// The case table (`apps/ios/scripts/context-usage-cases.json`) the desktop window's own calculation generates.
  @Test func theAppReadsEveryCaseAsTheDesktopDoesOrAsTheTableSays() throws {
    let file = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("scripts/context-usage-cases.json")
    let table = try JSONDecoder().decode(Table.self, from: Data(contentsOf: file))
    #expect(!table.cases.isEmpty)
    for entry in table.cases {
      let expected = entry.difference == nil ? entry.expected : entry.ios
      #expect(SessionContextUsage(entry.context).map(Table.Usage.init) == expected, "\(entry.name)")
    }
  }

  @MainActor
  @Test func theSizeArrivesWithTheSnapshotAndFollowsEachUpdate() throws {
    let store = DeviceStore()
    func session(_ context: F.Fields?) -> F.Fields {
      F.session(id: "s1", workspace: "c1", title: "Plan", context.map { ["context": $0] } ?? [:])
    }
    func shown() -> SessionContextUsage? { SessionContextUsage(store.sessions["s1"]?.context) }
    func apply(_ frame: String) throws {
      store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(frame.utf8)))
    }
    try apply(
      F.snapshot(
        workspaces: [F.workspace(id: "c1", name: "Work")], projects: [],
        sessions: [session(["tokens": 248_000, "window": 1_000_000, "used_percent": 25])]))
    #expect(shown()?.window?.percent == 25)
    try apply(F.sessionUpserted(session(["tokens": 900_000, "window": 1_000_000, "used_percent": 90])))
    #expect(shown()?.tokens == 900_000)
    #expect(shown()?.window?.level == .critical)
    try apply(F.sessionUpserted(session(nil)))
    #expect(shown() == nil)
  }
}
