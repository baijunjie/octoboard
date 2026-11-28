import Foundation
import Testing

@testable import OctoboardClient

/// The case table of the web addresses in a terminal's plain text (`apps/ios/scripts/terminal-link-cases.json`), which the
/// app's scripts generate from the desktop's `terminalLinks.ts` and a test of them (`terminal-link-cases.test.mjs`)
/// holds to a fresh run: `WebLinks.matches` finds in every case's rows the desktop's addresses in their cells, or what
/// the case says the app gives instead.
@Suite struct WebLinksCaseTests {
  struct Row: Decodable {
    var text: String
    var wrapped: Bool?
    var padded: Bool?
  }

  /// An address and the cells it fills, each as `[row, column, width]`.
  struct Address: Decodable, Equatable {
    var url: String
    var cells: [[Int]]

    func isOn(_ y: Int) -> Bool { cells.contains { $0[0] == y } }
  }

  struct Case: Decodable {
    var rule: String
    var cols: Int
    var rows: [Row]
    var addresses: [Address]
    var ios: [Address]?
  }

  private struct Table: Decodable {
    var cases: [Case]
  }

  private func cases() throws -> [Case] {
    let file = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("scripts/terminal-link-cases.json")
    return try JSONDecoder().decode(Table.self, from: Data(contentsOf: file)).cases
  }

  private func screen(_ entry: Case) -> [TerminalRow] {
    entry.rows.map { source in
      var row = TerminalRow(text: source.text, cols: entry.cols, wrapped: source.wrapped ?? false)
      if source.padded == true {
        row.cells[row.cells.count - 1] = ""
        row.padded = true
      }
      return row
    }
  }

  private func found(_ rows: [TerminalRow], from: Int, to: Int) -> [Address] {
    let links = WebLinks.matches({ y in y >= 1 && y <= rows.count ? rows[y - 1] : nil }, from: from, to: to)
    return links.map { link in
      Address(url: link.url.absoluteString, cells: link.segments.map { [$0.y, $0.col, $0.width] })
    }
    .sorted { ($0.cells[0][0], $0.cells[0][1]) < ($1.cells[0][0], $1.cells[0][1]) }
  }

  @Test func theAddressesAndTheirCellsAreTheDesktopsReadWholeOrRowByRow() throws {
    let cases = try cases()
    #expect(!cases.isEmpty)
    for entry in cases {
      let rows = screen(entry)
      let expected = entry.ios ?? entry.addresses
      #expect(found(rows, from: 1, to: rows.count) == expected, "\(entry.rule)")
      for y in 1...rows.count {
        #expect(
          found(rows, from: y, to: y).filter { $0.isOn(y) } == expected.filter { $0.isOn(y) },
          "\(entry.rule), row \(y) alone")
      }
    }
  }
}

// What has no desktop counterpart: which addresses a tap may open, and the OSC 8 hyperlinks read from the emulator's
// cells.
@Suite struct WebLinksTests {
  @Test(arguments: [
    "https://example.com", "HTTPS://example.com", "http://localhost:3000/a?b=1#c", "http://[::1]:3000/",
  ])
  func aTapMayOpenAWebAddressWithAHost(_ address: String) {
    #expect(WebLinks.url(address)?.absoluteString == address)
  }

  /// "It opens as written": an escape the address spells is not escaped again because brackets, which `URL` rejects
  /// after a host, stand beside it, and an IPv6 host keeps its own.
  @Test(arguments: [("http://a.dev/x?a[0]=%20", "a.dev"), ("http://[::1]:3000/?a[0]=%20", "::1")])
  func anEscapeInAnAddressWithBracketsIsNotEscapedAgain(_ address: String, _ host: String) {
    let url = WebLinks.url(address)
    #expect(url?.host(percentEncoded: false) == host)
    #expect(url?.query(percentEncoded: false) == "a[0]= ")
  }

  @Test(arguments: [
    "file:///tmp/x", "ftp://a.dev/x", "mailto:a@b.dev", "javascript:alert(1)", "http://", "http:///path",
    "https:example.com", "example.com", "http://a.dev:65536/", "",
  ])
  func aTapOpensNothingElse(_ address: String) {
    #expect(WebLinks.url(address) == nil)
  }

  private static let addresses: [Character: String] = [
    "a": "https://a.dev", "b": "http://b.dev/x", "f": "file:///tmp/x", "m": "mailto:a@b.dev", "x": "bad",
  ]

  /// The hyperlinks of rows whose characters name each cell's address, `.` for none.
  private func hyperlinks(_ screen: [String], from: Int = 1) -> [WebLink] {
    let cells = screen.map(Array.init)
    return WebLinks.hyperlinks(from: from, to: from + cells.count - 1, cols: cells[0].count) { y, col in
      Self.addresses[cells[y - from][col]]
    }
  }

  private func link(_ name: Character, _ cells: [(Int, Int, Int)]) -> WebLink {
    WebLink(
      url: URL(string: Self.addresses[name]!)!,
      segments: cells.map { LinkSegment(y: $0.0, col: $0.1, width: $0.2) })
  }

  static let screens: [(String, [String], [(String, [(Int, Int, Int)])])] = [
    ("neighbouring cells with one address", [".aaa."], [("a", [(1, 1, 3)])]),
    ("over the end of a row onto the next", ["...aa", "aaaaa", "a...."], [("a", [(1, 3, 2), (2, 0, 5), (3, 0, 1)])]),
    // A wide character that did not fit leaves the last cell empty.
    ("a row one cell short of the end", ["..aa.", "aa..."], [("a", [(1, 2, 2), (2, 0, 2)])]),
    ("a row that stops further short of the end", [".aa..", "aa..."], [("a", [(1, 1, 2)]), ("a", [(2, 0, 2)])]),
    ("a next row that starts indented", ["...aa", ".aa.."], [("a", [(1, 3, 2)]), ("a", [(2, 1, 2)])]),
    ("different addresses side by side", ["aabb."], [("a", [(1, 0, 2)]), ("b", [(1, 2, 2)])]),
    ("one address either side of a gap", ["aa.aa"], [("a", [(1, 0, 2)]), ("a", [(1, 3, 2)])]),
    ("other schemes", ["ffmmxx"], []),
  ]

  @Test(arguments: screens)
  func neighbouringCellsOfOneAddressAreOneHyperlink(
    _ rule: String, _ screen: [String], _ expected: [(String, [(Int, Int, Int)])]
  ) {
    let links = expected.map { name, cells in link(Character(name), cells) }
    #expect(hyperlinks(screen) == links, "\(rule)")
  }

  @Test func hyperlinksAreNumberedByTheRowsAskedFor() {
    #expect(hyperlinks(["aa"], from: 41) == [link("a", [(41, 0, 2)])])
  }
}
