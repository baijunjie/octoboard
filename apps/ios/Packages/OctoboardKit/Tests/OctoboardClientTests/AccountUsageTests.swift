import Foundation
import OctoboardClient
import OctoboardProtocol
import Testing

/// Which windows the usage bar before an account's name draws (the desktop's `usageBarLayers`).
struct AccountUsageTests {
  private struct Table: Decodable {
    struct Case: Decodable {
      /// The reading as the daemon sends it, less the agent, which every case shares.
      struct Reading: Decodable {
        var fetchedAt: Int
        var windows: [ControlOutput.QuotaWindow]
        var unavailable: ControlOutput.QuotaUnavailable?

        enum CodingKeys: String, CodingKey {
          case fetchedAt = "fetched_at"
          case windows, unavailable
        }
      }

      struct Bar: Decodable, Equatable {
        var kind: ControlOutput.QuotaWindowKind
        var remaining: Int

        init(_ layer: AccountUsage.Layer) {
          kind = layer.window.kind
          remaining = layer.remaining
        }
      }

      struct Drawn: Decodable {
        var main: Bar?
        var thin: Bar?
        var usedUp: Bool
      }

      var name: String
      var naming: ControlOutput.QuotaWindowNaming
      var quota: Reading?
      /// What the desktop draws, nil for an account with no bar at all.
      var expected: Drawn?
    }

    var now: Int
    var cases: [Case]
  }

  /// The case table (`apps/ios/scripts/account-usage-cases.json`) the desktop window's own rules generate.
  @Test func theAppDrawsEveryCaseAsTheDesktopDoes() throws {
    let file = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("scripts/account-usage-cases.json")
    let table = try JSONDecoder().decode(Table.self, from: Data(contentsOf: file))
    #expect(!table.cases.isEmpty)
    for entry in table.cases {
      var provider = try servedProvider("claude")
      provider.quotaWindows = entry.naming
      let quota = entry.quota.map {
        ControlOutput.AccountQuota(
          agent: "claude", fetchedAt: $0.fetchedAt, windows: $0.windows, unavailable: $0.unavailable)
      }
      let usage = AccountUsage(
        agent: "claude", quota: quota, exhaustedBy: QuotaRules.exhaustedWindow(quota, now: table.now),
        providers: [provider], now: table.now)
      guard let expected = entry.expected else {
        #expect(usage == nil, "\(entry.name)")
        continue
      }
      guard let usage else {
        Issue.record("\(entry.name): no bar")
        continue
      }
      #expect(usage.main.map(Table.Case.Bar.init) == expected.main, "\(entry.name)")
      #expect(usage.thin.map(Table.Case.Bar.init) == expected.thin, "\(entry.name)")
      #expect((usage.exhaustedBy != nil) == expected.usedUp, "\(entry.name)")
    }
  }
}
