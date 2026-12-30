import Foundation
import OctoboardClient
import OctoboardProtocol
import Testing

@testable import OctoboardFeatures

@MainActor
@Suite struct SessionMarkDetailsTests {
  private struct Table: Decodable {
    struct Case: Decodable {
      struct Expected: Decodable {
        let model: String?
        let effort: String?
      }

      let name: String
      let session: [String: String?]
      let expected: Expected
    }

    let display: ControlOutput.ModelDisplay
    let inherited: ControlOutput.Launch
    let cases: [Case]
  }

  /// The desktop window's model and effort rules generate the table in apps/ios/scripts/session-mark-cases.json.
  @Test func sessionDetailsMatchTheDesktop() throws {
    let file = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("scripts/session-mark-cases.json")
    let decoder = JSONDecoder()
    let table = try decoder.decode(Table.self, from: Data(contentsOf: file))
    #expect(!table.cases.isEmpty)
    for entry in table.cases {
      let launch = entry.session.mapValues { value -> any Sendable in value.map { $0 as any Sendable } ?? NSNull() }
      let fields = ProtocolFixtures.session(id: "s", workspace: "w", title: "Session", launch)
      let session = try decoder.decode(ControlOutput.Session.self, from: Data(ProtocolFixtures.frame(fields).utf8))
      let details = SessionMarkDetails(session: session, inherited: table.inherited, display: table.display)
      #expect(details.model == entry.expected.model, "\(entry.name)")
      #expect(details.effort == entry.expected.effort, "\(entry.name)")
    }
  }
}
