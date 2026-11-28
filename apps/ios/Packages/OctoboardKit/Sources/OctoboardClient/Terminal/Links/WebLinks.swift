import Foundation

// Which text of the terminal's output is a web address, ported from the desktop window's
// `terminal/links/terminalLinks.ts` ("Web addresses" in `docs/product/terminal-links.md`).

/// A web address in the terminal's rows: where it leads and the cells it fills, one segment per row. An OSC 8
/// hyperlink's cells show other text than its address.
public struct WebLink: Equatable, Sendable {
  public var url: URL
  public var segments: [LinkSegment]

  public init(url: URL, segments: [LinkSegment]) {
    self.url = url
    self.segments = segments
  }
}

public enum WebLinks {
  /// The address `text` spells, when it is one a tap may open: http or https, with a host and a port there can be.
  public static func url(_ text: String) -> URL? {
    guard let url = URL(string: escaped(text)), let scheme = url.scheme?.lowercased(),
      ["http", "https"].contains(scheme), url.host(percentEncoded: false)?.isEmpty == false,
      url.port.map({ (0...65535).contains($0) }) ?? true
    else { return nil }
    return url
  }

  /// `text` with the characters an address may not hold after its host escaped, and the escapes it has left alone:
  /// `URL`, given one such character (`[` in a query, which programs do write), escapes the existing escapes again.
  private static func escaped(_ text: String) -> String {
    guard let scheme = text.range(of: "://"),
      let rest = text[scheme.upperBound...].firstIndex(where: { "/?#".contains($0) })
    else { return text }
    let bytes = Array(text[rest...].utf8)
    var result = String(text[..<rest])
    var inFragment = false
    for (index, byte) in bytes.enumerated() {
      let scalar = Unicode.Scalar(byte)
      let isEscape = scalar == "%" && index + 2 < bytes.count && bytes[(index + 1)...(index + 2)].allSatisfy(isHexDigit)
      let opensFragment = scalar == "#" && !inFragment
      if opensFragment { inFragment = true }
      if isEscape || opensFragment || CharacterSet.urlQueryAllowed.contains(scalar) {
        result.unicodeScalars.append(scalar)
      } else {
        result += String(format: "%%%02X", byte)
      }
    }
    return result
  }

  private static func isHexDigit(_ byte: UInt8) -> Bool { Unicode.Scalar(byte).properties.isASCIIHexDigit }

  // MARK: Characters

  /// A character an address is made of: not a blank, a quote, a bracket other than `[` and `]`, or any non-ASCII one,
  /// so an address written straight into CJK prose ends before the words after it.
  static func isAddressScalar(_ scalar: Unicode.Scalar) -> Bool {
    guard scalar.value < 0x80, !JavaScriptSpace.contains(scalar) else { return false }
    return !"\"'!*(){}|\\^<>`".unicodeScalars.contains(scalar)
  }

  /// A character that may be an address's last one: punctuation that ends a sentence is left out.
  static func isAddressEnd(_ scalar: Unicode.Scalar) -> Bool {
    guard scalar.value < 0x80, !JavaScriptSpace.contains(scalar) else { return false }
    return !"\"':,.!?{}|\\^~[]`()<>".unicodeScalars.contains(scalar)
  }

  static func isAddressCell(_ cell: String) -> Bool {
    let scalars = cell.unicodeScalars
    guard scalars.count == 1, let scalar = scalars.first else { return false }
    return isAddressScalar(scalar)
  }

  private static let schemes = ["https://", "http://", "HTTPS://", "HTTP://"].map { Array($0.unicodeScalars) }

  /// The length of the scheme (`https://`) `text` has at `index`, or nil.
  static func schemeLength(_ text: [Unicode.Scalar], at index: Int) -> Int? {
    schemes.first { text[index...].starts(with: $0) }?.count
  }

  /// Whether the `]` at `index` closes an IPv6 host that began at `host`, and so may end the address
  /// (`http://[::1]`).
  private static func closesHost(_ text: [Unicode.Scalar], at index: Int, host: Int) -> Bool {
    guard text[index] == "]", text[host] == "[", index > host + 1 else { return false }
    return text[(host + 1)..<index].allSatisfy { scalar in
      scalar == ":" || scalar == "." || (scalar.value < 0x80 && scalar.properties.isASCIIHexDigit)
    }
  }

  // MARK: Addresses

  /// The addresses in a run of text, as the ranges they fill.
  static func addresses(_ text: [Unicode.Scalar]) -> [(range: Range<Int>, url: URL)] {
    var found: [(range: Range<Int>, url: URL)] = []
    var index = 0
    while index < text.count {
      guard let scheme = schemeLength(text, at: index) else {
        index += 1
        continue
      }
      let host = index + scheme
      var last = host
      while last < text.count, isAddressScalar(text[last]) { last += 1 }
      last = min(last, text.count - 1)
      while last >= host, !isAddressEnd(text[last]), !closesHost(text, at: last, host: host) { last -= 1 }
      guard last >= host else {
        index += 1
        continue
      }
      let range = index..<(last + 1)
      if let url = url(String(String.UnicodeScalarView(text[range]))) { found.append((range, url)) }
      index = range.upperBound
    }
    return found
  }

  // MARK: Rows

  /// A run that opens a list item rather than carrying on an address: marks alone (`-`), or a number, a single letter
  /// or a roman numeral written with i, v and x alone, in either case, before a period (`1.`, `a.`, `iv.`). Other words
  /// before a period (`Hans.`) still continue an address that ends a sentence.
  static func isListMarker(_ run: [String]) -> Bool {
    if !run.contains(where: isWordCell) { return true }
    guard run.last == "." else { return false }
    let label = run.dropLast()
    return label.allSatisfy { "0"..."9" ~= $0 } || (label.count == 1 && label.allSatisfy(isWordCell))
      || label.allSatisfy { ["i", "v", "x"].contains($0) } || label.allSatisfy { ["I", "V", "X"].contains($0) }
  }

  private static func isWordCell(_ cell: String) -> Bool {
    guard cell.unicodeScalars.count == 1, let scalar = cell.unicodeScalars.first else { return false }
    return scalar.value < 0x80 && scalar.properties.isAlphabetic || PathLinks.isDigit(scalar)
  }

  /// Whether `row` carries on an address that ends on the line `above`, and the column it does from.
  ///
  /// A line whose last row reaches the terminal's last column always does: a break at the width cannot be told from a
  /// word that merely follows. In a table cell the cell's edge counts as that column only where the layout says so, and
  /// a row there that starts an address of its own does not carry on the one above. A line that stops short does only
  /// when the address is its last text and the next row is indented and neither a separate word nor a list marker: a
  /// program often breaks at its own text width, where a mark such as `-` or `&` shows the rows are one address, while
  /// a finished address and a word of letters or digits stay apart.
  static func continuesAddress(above: [LineRow], row: TerminalRow, layout: LineLayout) -> Int? {
    let from = TerminalLines.indent(of: row.cells)
    let run = Array(row.cells[from...].prefix(while: isAddressCell))
    guard !run.isEmpty, let lastRow = above.last else { return nil }
    let cells = TerminalLines.lineCells(above)
    let limit = TerminalLines.textEnd(cells)
    var start = limit
    while start > 0, isAddressCell(cells[start - 1]) { start -= 1 }
    guard start < limit else { return nil }
    // The address is the line's last text: it holds a scheme, or is a piece an earlier row began.
    let piece = cells[start..<limit].joined()
    if start != TerminalLines.indent(of: cells), !hasScheme(piece) { return nil }
    let opensAddress = schemeLength(Array(run.joined().unicodeScalars), at: 0) != nil
    if TerminalLines.textEnd(lastRow.row.cells) >= layout.cols { return opensAddress && layout.cell ? nil : from }
    if from == 0 || opensAddress || isListMarker(run) { return nil }
    return isWordCell(cells[limit - 1]) && run.allSatisfy(isWordCell) ? nil : from
  }

  private static func hasScheme(_ text: String) -> Bool {
    let scalars = Array(text.unicodeScalars)
    return scalars.indices.contains { schemeLength(scalars, at: $0) != nil }
  }

  private static var chain: LineChain {
    LineChain(continues: continuesAddress, maxChars: TerminalLines.marginChars, ignoresLayout: true)
  }

  /// The plain-text addresses in the logical lines touching rows `from` to `to` (1-based buffer lines, both
  /// inclusive), those the terminal wrapped and those the program itself broke across rows included, each with all of
  /// its cells.
  public static func matches(_ rowAt: @escaping (Int) -> TerminalRow?, from: Int, to: Int) -> [WebLink] {
    let read = TerminalLines.cached(rowAt)
    return TerminalLines.logicalLines(read, from: from, to: to, chain: chain).flatMap { line in
      let content = TerminalLines.lineText(line)
      return addresses(content.text).map { address in
        WebLink(
          url: address.url,
          segments: TerminalLines.matchCells(content.at, address.range.lowerBound, address.range.upperBound))
      }
    }
  }

  // MARK: Hyperlinks

  /// The OSC 8 hyperlinks on rows `from` to `to` of `cols` columns, from the address the emulator holds for each cell.
  /// Cells side by side that lead to one address are one link, over the end of a row onto the next one too.
  public static func hyperlinks(from: Int, to: Int, cols: Int, _ addressAt: (_ y: Int, _ col: Int) -> String?)
    -> [WebLink]
  {
    var links: [WebLink] = []
    guard from <= to else { return links }
    // Every cell of a link holds its address, which is read once.
    var urls: [String: URL?] = [:]
    func read(_ address: String) -> URL? {
      if let known = urls[address] { return known }
      let url = url(address)
      urls[address] = .some(url)
      return url
    }
    for y in from...to {
      for col in 0..<cols {
        guard let address = addressAt(y, col), let url = read(address) else { continue }
        if let link = links.last, link.url == url, var last = link.segments.last {
          if last.y == y, last.col + last.width == col {
            last.width += 1
            links[links.count - 1].segments[link.segments.count - 1] = last
            continue
          }
          // A wide character that did not fit leaves the last cell of the row above empty.
          if last.y == y - 1, last.col + last.width >= cols - 1, col == 0 {
            links[links.count - 1].segments.append(LinkSegment(y: y, col: col, width: 1))
            continue
          }
        }
        links.append(WebLink(url: url, segments: [LinkSegment(y: y, col: col, width: 1)]))
      }
    }
    return links
  }
}
