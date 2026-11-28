#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol

  /// The demo device's Activity data: what it sends after its snapshot, and its replies to requests.
  enum DemoActivity {
    private typealias F = ProtocolFixtures

    private static let minute = 60_000

    private static func window(_ kind: String, used: Double, resetsIn: Int?, minutes: Int?, label: String? = nil)
      -> F.Fields
    {
      [
        "kind": kind, "label": label.map { $0 as any Sendable } ?? NSNull(), "used_percent": used,
        "resets_at": resetsIn.map { (nowMilliseconds() + $0 * minute) as any Sendable } ?? NSNull(),
        "window_minutes": minutes.map { $0 as any Sendable } ?? NSNull(),
      ]
    }

    /// The default accounts' quotas: Claude's with room left, Codex's used up and holding two usage limit resets.
    /// `redeemed` is the state after a reset was used.
    private static func quotas(redeemed: Bool) -> String {
      let day = 24 * 60
      let claude: F.Fields = [
        "agent": "claude", "account": NSNull(), "fetched_at": nowMilliseconds() - 3 * minute, "plan": "max",
        "email": "dev@example.com", "unavailable": NSNull(), "reset_credits": NSNull(),
        "windows": [
          window("session", used: 18, resetsIn: 3 * 60 + 12, minutes: 5 * 60),
          window("weekly", used: 61, resetsIn: 3 * day + 5 * 60, minutes: 7 * day),
          window("weekly_model", used: 34, resetsIn: 3 * day + 5 * 60, minutes: 7 * day, label: "Sonnet"),
        ],
      ]
      let credits: any Sendable =
        redeemed
        ? (NSNull() as any Sendable)
        : ([
          "available_count": 2,
          "credits": [
            [
              "id": "c1", "title": "Full reset (Weekly + 5 hr)", "description": "Resets every usage window now.",
              "granted_at": nowMilliseconds() - 2 * day * minute,
              "expires_at": nowMilliseconds() + (6 * day + 3 * 60) * minute,
            ] as F.Fields,
            ["id": "c2", "title": NSNull(), "description": NSNull(), "granted_at": NSNull(), "expires_at": NSNull()]
              as F.Fields,
          ],
        ] as F.Fields)
      let codex: F.Fields = [
        "agent": "codex", "account": NSNull(), "fetched_at": nowMilliseconds() - 20 * minute, "plan": "plus",
        "email": NSNull(),
        "unavailable": NSNull(), "reset_credits": credits,
        "windows": redeemed
          ? [
            window("session", used: 0, resetsIn: 5 * 60, minutes: 5 * 60),
            window("weekly", used: 12, resetsIn: 6 * day, minutes: 7 * day),
          ]
          : [
            window("session", used: 100, resetsIn: 117, minutes: 5 * 60),
            window("weekly", used: 74, resetsIn: 2 * day + 60, minutes: 7 * day),
          ],
      ]
      // The named accounts' quotas are the accounts demo's; the default accounts' are this one's.
      let named = DemoAccounts.quotas.filter { !($0["account"] is NSNull) }
      return F.frame(["type": "account_quotas_updated", "account_quotas": [claude, codex] + named])
    }

    static func deliver(on connection: ScriptedConnection) {
      connection.deliver(quotas(redeemed: false))
    }

    /// Answers `request` when it is one of this area's; false leaves it to the others.
    static func reply(_ request: ControlInput.Request, on connection: ScriptedConnection) -> Bool {
      switch request.body {
      case .listAllProcesses:
        connection.deliver(
          F.frame([
            "type": "all_processes_listed", "id": request.id.map { $0 as any Sendable } ?? NSNull(),
            // `s-coord`'s and `p-octoboard`'s are the trees their Processes panels list.
            "counts": DemoProcesses.counts() + [
              ["project_id": "p-website", "trees": 1, "memory_bytes": 96_000_000] as F.Fields,
              ["project_id": "p-notes", "trees": 2, "memory_bytes": 318_000_000] as F.Fields,
            ],
          ]))
        return true
      case .useResetCredit:
        connection.deliver(
          F.frame([
            "type": "reset_credit_used", "id": request.id.map { $0 as any Sendable } ?? NSNull(), "outcome": "reset",
          ]))
        connection.deliver(quotas(redeemed: true))
        return true
      default:
        return false
      }
    }
  }
#endif
