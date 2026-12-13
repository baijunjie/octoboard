import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

/// The case table of the session status order (`apps/ios/scripts/session-order-cases.json`), which a test of the app's
/// scripts (`session-order.test.mjs`) runs through the desktop window's own functions: the app's port orders, shows and
/// tracks rank entries for every case as the desktop does.
@Suite struct SessionOrderCaseTests {
  private struct Table: Decodable {
    struct Case: Decodable {
      var name: String
      var queued: [String]
      /// When this client saw a session enter its rank, by id; none when the case leaves it out.
      var entries: [String: Int]?
      var sessions: [[String: JSONValue]]
      var order: [String]
      var shown: [String: String]
    }

    struct Tracking: Decodable {
      struct Entry: Decodable, Equatable {
        var rank: Int
        var since: Int
      }

      var name: String
      var queued: [String]
      var previous: [String: Entry]
      var sessions: [[String: JSONValue]]
      var now: Int
      var entries: [String: Entry]
    }

    var cases: [Case]
    var tracking: [Tracking]
  }

  /// A JSON value of a case's session fields, handed on to the protocol fixture as it was written.
  private enum JSONValue: Decodable {
    case value(any Sendable)

    init(from decoder: any Decoder) throws {
      let container = try decoder.singleValueContainer()
      if let bool = try? container.decode(Bool.self) {
        self = .value(bool)
      } else if let int = try? container.decode(Int.self) {
        self = .value(int)
      } else if let text = try? container.decode(String.self) {
        self = .value(text)
      } else if let list = try? container.decode([[String: JSONValue]].self) {
        self = .value(list.map { $0.mapValues(\.raw) as ProtocolFixtures.Fields })
      } else {
        self = .value(NSNull())
      }
    }

    var raw: any Sendable {
      switch self {
      case .value(let value): value
      }
    }
  }

  private func table() throws -> Table {
    let file = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("scripts/session-order-cases.json")
    return try JSONDecoder().decode(Table.self, from: Data(contentsOf: file))
  }

  /// The desktop's name of a shown status (`waiting_user`) as the app's case.
  private func shownStatus(_ name: String) -> ShownStatus? {
    let parts = name.split(separator: "_")
    let camel = parts.enumerated().map { $0.offset == 0 ? String($0.element) : $0.element.capitalized }.joined()
    return ShownStatus(rawValue: camel)
  }

  @Test func theAppOrdersAndShowsEveryCaseAsTheDesktopDoes() throws {
    let table = try table()
    #expect(!table.cases.isEmpty)
    for entry in table.cases {
      let sessions = try sessions(entry.sessions)
      // The order reads only when each session entered its rank, not the rank held with it.
      let entries = (entry.entries ?? [:]).mapValues { RankEntry(rank: 0, since: $0) }
      let statuses = SessionStatuses(sessions: sessions, queuedSwitches: Set(entry.queued), entries: entries)
      let order = sessions.sorted { statuses.precedes($0, $1, sort: .status) }.map(\.id)
      #expect(order == entry.order, "\(entry.name)")
      for session in sessions {
        #expect(statuses.shown(session) == entry.shown[session.id].flatMap(shownStatus), "\(entry.name): \(session.id)")
      }
    }
  }

  @Test func theAppTracksRankEntriesAsTheDesktopDoes() throws {
    let table = try table()
    #expect(!table.tracking.isEmpty)
    for entry in table.tracking {
      let sessions = try sessions(entry.sessions)
      let previous = entry.previous.mapValues { RankEntry(rank: $0.rank, since: $0.since) }
      let statuses = SessionStatuses(sessions: sessions, queuedSwitches: Set(entry.queued))
      let next = statuses.trackRankEntries(previous, sessions, now: entry.now)
      #expect(next == entry.entries.mapValues { RankEntry(rank: $0.rank, since: $0.since) }, "\(entry.name)")
    }
  }

  /// A case's sessions: its fields over the protocol fixture's session.
  private func sessions(_ fields: [[String: JSONValue]]) throws -> [ControlOutput.Session] {
    try fields.map { fields in
      var extra = fields.mapValues(\.raw) as ProtocolFixtures.Fields
      let id = extra.removeValue(forKey: "id") as? String ?? ""
      let status = extra.removeValue(forKey: "status") as? String ?? "idle"
      return try decoded(ProtocolFixtures.session(id: id, console: "c", title: id, status: status, extra))
    }
  }
}
