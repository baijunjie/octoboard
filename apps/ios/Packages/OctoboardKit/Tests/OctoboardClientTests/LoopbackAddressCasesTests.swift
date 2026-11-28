import Foundation
import OctoboardTransport
import Testing

@testable import OctoboardClient

/// Runs `apps/desktop/src-tauri/testdata/loopback_address_cases.json`, the table of which addresses are a machine's own
/// loopback, where on it each leads and what each becomes on the computer that opens it, through `LoopbackAddress`. The
/// desktop application's remote window (`apps/desktop/src-tauri/src/remote/forward.rs`) runs the same table.
struct LoopbackAddressCasesTests {
  private struct Table: Decodable {
    struct Accepted: Decodable {
      var url: String
      var port: Int
      var hosts: [String]
    }
    struct Rewritten: Decodable {
      var url: String
      var local: Int
      var to: String
    }
    var accepted: [Accepted]
    var rejected: [String]
    var rewritten: [Rewritten]
  }

  private func table() throws -> Table {
    let file = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("desktop/src-tauri/testdata/loopback_address_cases.json")
    return try JSONDecoder().decode(Table.self, from: Data(contentsOf: file))
  }

  private func address(_ text: String) -> LoopbackAddress? {
    URL(string: text).flatMap(LoopbackAddress.init)
  }

  @Test func aLoopbackAddressLeadsToItsPortOfTheDevice() throws {
    for item in try table().accepted {
      let target = address(item.url)?.target
      #expect(target?.port == item.port, "\(item.url)")
      // In the order they are tried.
      #expect(target?.hosts.map(\.rawValue) == item.hosts, "\(item.url)")
    }
  }

  @Test func anyOtherAddressIsNotOne() throws {
    for text in try table().rejected {
      #expect(address(text) == nil, "\(text)")
    }
  }

  @Test func itIsOpenedAsWrittenButForThePort() throws {
    for item in try table().rewritten {
      #expect(address(item.url)?.through(port: item.local).absoluteString == item.to, "\(item.url)")
    }
  }
}
