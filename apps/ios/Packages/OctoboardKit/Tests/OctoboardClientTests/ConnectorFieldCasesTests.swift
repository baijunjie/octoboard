import Foundation
import Testing

@testable import OctoboardClient

/// Runs `apps/daemon/testdata/connector_field_cases.json`, the daemon's table of which texts a connector's name, an
/// environment variable's name, a request header's name and a remote server's URL are accepted as, through the connector
/// editor's rules (`ConnectorDraft`). The daemon (`coordinator/extensions/connectors/tests.rs`) and the desktop window
/// (`packages/ui/src/settings/extensions/connectorFieldCases.test.ts`) run the same table.
struct ConnectorFieldCasesTests {
  private struct FieldCase: Decodable {
    var text: String
    var accepted: Bool
  }

  private struct Table: Decodable {
    var reserved: String
    var names: [FieldCase]
    var variableNames: [FieldCase]
    var headerNames: [FieldCase]
    var urls: [FieldCase]

    enum CodingKeys: String, CodingKey {
      case reserved, names, urls
      case variableNames = "variable_names"
      case headerNames = "header_names"
    }
  }

  private func table() throws -> Table {
    let file = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("daemon/testdata/connector_field_cases.json")
    return try JSONDecoder().decode(Table.self, from: Data(contentsOf: file))
  }

  /// Whether `name` is accepted as the only entry of its list.
  private func entryAccepted(_ name: String, header: Bool) -> Bool {
    var entry = ConnectorEntry()
    entry.name = name
    return ConnectorDraft.entryProblem([entry], at: 0, header: header) == nil
  }

  @Test func theReservedNameIsTheDaemonsAndRefusedWithoutRegardToCase() throws {
    let table = try table()
    #expect(ConnectorDraft.reservedName == table.reserved)
    #expect(ConnectorDraft.nameProblem(table.reserved) == .nameReserved)
    #expect(ConnectorDraft.nameProblem(table.reserved.uppercased()) == .nameReserved)
  }

  @Test func aConnectorsNameIsAcceptedAsTheDaemonAcceptsIt() throws {
    let table = try table()
    #expect(!table.names.isEmpty)
    for testCase in table.names {
      #expect((ConnectorDraft.nameProblem(testCase.text) == nil) == testCase.accepted, "\(testCase.text)")
    }
  }

  @Test func anEnvironmentVariablesNameIsAcceptedAsTheDaemonAcceptsIt() throws {
    let table = try table()
    #expect(!table.variableNames.isEmpty)
    for testCase in table.variableNames {
      #expect(entryAccepted(testCase.text, header: false) == testCase.accepted, "\(testCase.text)")
    }
  }

  @Test func aRequestHeadersNameIsAcceptedAsTheDaemonAcceptsIt() throws {
    let table = try table()
    #expect(!table.headerNames.isEmpty)
    for testCase in table.headerNames {
      #expect(entryAccepted(testCase.text, header: true) == testCase.accepted, "\(testCase.text)")
    }
  }

  @Test func aRemoteServersURLIsAcceptedAsTheDaemonAcceptsIt() throws {
    let table = try table()
    #expect(!table.urls.isEmpty)
    for testCase in table.urls {
      #expect(ConnectorDraft.isConnectorURL(testCase.text) == testCase.accepted, "\(testCase.text)")
    }
  }
}
