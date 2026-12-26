import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

/// The cases of the account a new session opens on when none is named
/// (`apps/daemon/testdata/opening_account_cases.json`), which the daemon's own choice (`account_choice_tests.rs`) and
/// the desktop window's (`openingAccountCases.test.ts`) run too.
@Suite struct OpeningAccountCasesTests {
  private struct Table: Decodable {
    struct Case: Decodable {
      struct Held: Decodable {
        struct Window: Decodable {
          var kind: String
          var usedPercent: Double
          var resetsInMinutes: Int

          enum CodingKeys: String, CodingKey {
            case kind
            case usedPercent = "used_percent"
            case resetsInMinutes = "resets_in_minutes"
          }
        }

        var id: String?
        var windows: [Window]
        var disabled: Bool?
        var signedOut: Bool?
        var changingSharing: Bool?

        enum CodingKeys: String, CodingKey {
          case id, windows, disabled
          case signedOut = "signed_out"
          case changingSharing = "changing_sharing"
        }
      }

      var name: String
      var autoSelect: Bool
      var inherited: String?
      var accounts: [Held]
      var expected: String?

      enum CodingKeys: String, CodingKey {
        case name, inherited, accounts, expected
        case autoSelect = "auto_select"
      }
    }

    var cases: [Case]
  }

  private func table() throws -> Table {
    let file = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("daemon/testdata/opening_account_cases.json")
    return try JSONDecoder().decode(Table.self, from: Data(contentsOf: file))
  }

  @Test func theAppOpensOnTheAccountTheDaemonWould() throws {
    let table = try table()
    #expect(!table.cases.isEmpty)
    let now = 1_000
    for entry in table.cases {
      let stored = try entry.accounts.compactMap { held in
        try held.id.map { try account($0, disabled: held.disabled ?? false) }
      }
      let quotas = try entry.accounts.map { held in
        try quota(
          account: held.id,
          windows: held.windows.map {
            window($0.kind, used: $0.usedPercent, resetsAt: now + $0.resetsInMinutes * 60_000)
          },
          unavailableCode: held.signedOut == true ? "quota_not_signed_in" : nil)
      }
      let sharing = try entry.accounts.compactMap { held -> (String, ControlOutput.AccountSharing)? in
        guard let id = held.id, held.changingSharing == true else { return nil }
        let progress = ["share": true, "phase": "changing", "done": 0, "total": 1] as ProtocolFixtures.Fields
        return (id, try decoded(["account": id, "progress": progress]))
      }
      let context = LaunchContext(
        providers: [try provider("claude")], accounts: stored,
        accountOrder: ["claude": entry.accounts.map(\.id)], addedAgents: ["claude"], quotas: quotas,
        sharing: Dictionary(uniqueKeysWithValues: sharing),
        disabledDefaults: entry.accounts.contains { $0.id == nil && $0.disabled == true } ? ["claude"] : [],
        autoSelect: entry.autoSelect, now: now)
      let inherited = entry.inherited.map { $0 as any Sendable } ?? NSNull()
      let owner = try workspace(["accounts": ["claude": inherited] as ProtocolFixtures.Fields])
      let choice = AccountRules.agentOpening(
        workspace: owner, project: nil, agent: "claude", context: context,
        groups: context.groups(defaultName: "Default"))
      #expect(choice == AccountChoice(agent: "claude", account: entry.expected), "\(entry.name)")
    }
  }
}
