import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

/// The case table of the messages that wait to be written into a session (`apps/ios/scripts/queue-cases.json`), which the
/// app's scripts generate from the desktop's `writeOrder.ts` and `boxWaits.ts` and a test of them
/// (`queue-cases.test.mjs`) holds to a fresh run: the app gives every case the desktop's order, moves and times.
@MainActor
@Suite struct QueueCaseTests {
  private typealias F = ProtocolFixtures

  struct Wait: Decodable {
    var reason: String
    var place: Int
  }

  struct Message: Decodable {
    var id: String
    var state: String?
    var wait: Wait?
  }

  struct Move: Decodable {
    var moved: String
    var onto: String
    var place: Int?
  }

  struct Queue: Decodable {
    var name: String
    var queue: [Message]
    var held: [Message]
    var waiting: [String]
    var sendsOthers: [Bool]
    var rows: [String]
    var moves: [Move]
  }

  struct Told: Decodable {
    var now: Int
    var withinMs: Int?
    var sendsBy: Int?

    enum CodingKeys: String, CodingKey {
      case now
      case withinMs = "within_ms"
      case sendsBy = "sends_by"
    }
  }

  struct Times: Decodable {
    var name: String
    var told: [Told]
  }

  private struct Table: Decodable {
    var queues: [Queue]
    var times: [Times]
  }

  private func table() throws -> Table {
    let file = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("scripts/queue-cases.json")
    return try JSONDecoder().decode(Table.self, from: Data(contentsOf: file))
  }

  @Test func theOrderAndTheMovesAreTheDesktops() throws {
    let cases = try table().queues
    #expect(!cases.isEmpty)
    let record = try session("s", status: "working")
    for entry in cases {
      let queue: [ControlOutput.QueuedMessage] = try entry.queue.map { message in
        var fields: F.Fields = ["state": try #require(message.state)]
        if let wait = message.wait { fields["wait"] = F.boxWait(wait.reason, place: wait.place) }
        return try decoded(F.queuedMessage(id: message.id, text: message.id, fields))
      }
      let held: [ControlOutput.HeldMessage] = try entry.held.map { message in
        let wait = try #require(message.wait)
        return try decoded(
          F.heldMessage(id: message.id, text: message.id, wait: F.boxWait(wait.reason, place: wait.place)))
      }
      let waiting = WaitingMessage.list(queue: queue, held: held)
      #expect(waiting.map(\.id) == entry.waiting, "\(entry.name): waiting")
      let sendsOthers = StandingNotices().shown(record, waiting: waiting, waitsTold: true).map { item in
        if case .wait(_, let others) = item { others } else { false }
      }
      #expect(sendsOthers == entry.sendsOthers, "\(entry.name): sends others")
      let rows = QueueRows.inWriteOrder(queue)
      #expect(rows.map(\.id) == entry.rows, "\(entry.name): rows")
      for move in entry.moves {
        let from = try #require(rows.firstIndex { $0.id == move.moved })
        let to = try #require(rows.firstIndex { $0.id == move.onto })
        #expect(
          QueueRows.place(movingRow: from, to: to, of: rows, in: queue) == move.place,
          "\(entry.name): \(move.moved) onto \(move.onto)")
      }
    }
  }

  @Test func theTimesAreTheDesktops() throws {
    let cases = try table().times
    #expect(!cases.isEmpty)
    for entry in cases {
      var times = BoxWaitTimes()
      for (index, told) in entry.told.enumerated() {
        let wait: ControlOutput.BoxWait = try decoded(F.boxWait("text", withinMs: told.withinMs))
        times.take([(id: "a", wait: wait)], of: "s", now: told.now)
        #expect(times.time(of: "a", in: "s") == told.sendsBy, "\(entry.name): \(index)")
      }
    }
  }
}
