import Foundation

// How the terminal's rows are read as lines of text for finding links in them, ported from the desktop window's
// `terminal/links/terminalLines.ts`: rows the terminal wrapped are one line, a row the program itself broke a line onto
// joins it where a `LineChain` says so, and a table drawn with box-drawing borders is read cell by cell.

/// One buffer row as the cells across it: a blank cell is `" "`, and the right half of a double-width character is
/// `""`, so a cell's index is its column whatever stands before it. `wrapped` is the terminal's own soft wrap: the row
/// continues the one above it. `padded` says the last cell is the empty one a double-width character left when it did
/// not fit there and moved to the next row.
public struct TerminalRow: Equatable, Sendable {
  public var cells: [String]
  public var wrapped: Bool
  public var padded: Bool
  /// For a row made of a table cell's share of a buffer line rather than a buffer row: the column its first cell
  /// stands at.
  var offset: Int?
  /// For a row made of a table cell's share of a table row the terminal soft-wrapped over several buffer lines: the
  /// buffer cell each of its cells stands on.
  var places: [BufferCell]?

  public init(cells: [String], wrapped: Bool = false, padded: Bool = false) {
    self.cells = cells
    self.wrapped = wrapped
    self.padded = padded
  }

  /// What a cell of the emulator's screen reads as: nothing for the second half of a wide character (`width` 0), a
  /// blank for a cell nothing was written to, which the emulator holds as empty or as NUL, else its text. A NUL read
  /// as text would join a path to the blanks after it.
  public static func cellText(_ text: String, width: Int) -> String {
    if width == 0 { return "" }
    return text.unicodeScalars.allSatisfy { $0.value == 0 } ? " " : text
  }

  /// A row of plain text, one cell per character (a wide one followed by its empty right half), padded with blanks to
  /// `cols` when given; for tests and the demo.
  public init(text: String, cols: Int? = nil, wrapped: Bool = false) {
    var cells: [String] = []
    for character in text {
      cells.append(String(character))
      if TerminalRow.isWide(character) { cells.append("") }
    }
    if let cols {
      if cells.count < cols { cells += Array(repeating: " ", count: cols - cells.count) }
      if cells.count > cols { cells = Array(cells.prefix(cols)) }
    }
    self.init(cells: cells, wrapped: wrapped)
  }

  static func isWide(_ character: Character) -> Bool {
    guard let scalar = character.unicodeScalars.first else { return false }
    switch scalar.value {
    case 0x1100...0x115F, 0x2E80...0x303E, 0x3041...0x33FF, 0x3400...0x4DBF, 0x4E00...0x9FFF, 0xA000...0xA4CF,
      0xAC00...0xD7A3, 0xF900...0xFAFF, 0xFE30...0xFE4F, 0xFF00...0xFF60, 0xFFE0...0xFFE6, 0x1F300...0x1F64F,
      0x1F900...0x1F9FF, 0x20000...0x3FFFD:
      return true
    default:
      return false
    }
  }

  var isCellRow: Bool { offset != nil || places != nil }
}

/// A cell of the buffer: `y` is the 1-based buffer line, `col` the 0-based column.
struct BufferCell: Equatable, Sendable {
  var y: Int
  var col: Int
}

/// One row's share of a logical line.
struct LineRow: Equatable, Sendable {
  /// The 1-based buffer line: for a table cell's row, the first one its table row is on.
  var y: Int
  var row: TerminalRow
  /// The first column that belongs to the line: a row the program carried the line onto does not take its own indent.
  var from: Int
  /// The column after the last one that belongs to it: the row a program break follows ends where its text does.
  var to: Int
  /// The row is where the program carried the line on, not one the terminal soft-wrapped.
  var broke = false
  /// For a table cell's row whose table row the terminal soft-wrapped: the last buffer line that is on.
  var bottom: Int?
}

/// What tells a line reached the width its program laid it out at: the terminal's width, and the longest line among
/// those around it. For a table cell's row, both are the width that reaching the cell's edge shows a break at, which is
/// `Int.max` where it shows none (see `tableCellLines`), and `cell` is set.
struct LineLayout: Equatable, Sendable {
  var cols: Int
  var longest: Int
  var cell = false
}

/// How a logical line goes on over a row the program broke it onto. `continues` answers the column `row`'s share of
/// the line starts at when it carries on `above`, or nil when it does not. A chain stops growing at `maxChars`. A chain
/// that sets `ignoresLayout` is not given the longest line around.
struct LineChain {
  var continues: ([LineRow], TerminalRow, LineLayout) -> Int?
  var maxChars: Int
  var ignoresLayout = false
}

/// Some of one row's cells that belong to a link: `y` is the 1-based buffer line, `col` the 0-based first column,
/// `width` the number of cells.
public struct LinkSegment: Equatable, Hashable, Sendable {
  public var y: Int
  public var col: Int
  public var width: Int

  public init(y: Int, col: Int, width: Int) {
    self.y = y
    self.col = col
    self.width = width
  }

  func contains(y: Int, col: Int) -> Bool { self.y == y && self.col <= col && col < self.col + width }

  /// Whether the two share a cell.
  func meets(_ other: LinkSegment) -> Bool { y == other.y && col < other.col + other.width && other.col < col + width }
}

/// Where one character of a line's text stands: its row, its first column and its width in cells.
struct TextCell: Equatable, Sendable {
  var y: Int
  var col: Int
  var width: Int
}

/// A line's text as Unicode scalars, where each of them stands, and the indexes in the text where a row the program
/// broke the line onto starts. `apart` says the line is made of table cells.
struct LineText: Equatable, Sendable {
  var text: [Unicode.Scalar]
  var at: [TextCell]
  var joins: [Int]
  var apart: Bool
}

enum TerminalLines {
  /// How many characters of a logical line are read beyond the rows being looked at.
  static let marginChars = 2048
  /// The fewest rows read on each side of a line to learn the width the program laid its lines out at.
  static let layoutEvidenceRows = 20
  /// The characters that draw a table's column borders, and a box's sides.
  static let tableBorders: Set<String> = ["│", "┃", "║"]

  /// The first column of a row's text, after its blank cells.
  static func indent(of cells: [String]) -> Int {
    var col = 0
    while col < cells.count, cells[col] == " " { col += 1 }
    return col
  }

  /// The first column after the last text in cells. A blank cell, and the empty half of a wide character, is not text.
  static func textEnd(_ cells: [String]) -> Int {
    var end = cells.count
    while end > 0, cells[end - 1] == " " || cells[end - 1] == "" { end -= 1 }
    return end
  }

  /// Whether a cell holds a block element (`█`, `▐`, `▕`, `▓`…), which a scrollbar's thumb is drawn with.
  static func isBlockElement(_ cell: String) -> Bool {
    let scalars = cell.unicodeScalars
    guard scalars.count == 1, let scalar = scalars.first else { return false }
    return (0x2580...0x259F).contains(scalar.value)
  }

  /// A row without the scrollbar a full-screen program draws down the terminal's last column: a block element alone
  /// there, after a blank, is read as a blank.
  static func withoutScrollbar(_ row: TerminalRow) -> TerminalRow {
    let last = row.cells.count - 1
    guard last >= 1, row.cells[last - 1] == " ", isBlockElement(row.cells[last]) else { return row }
    var copy = row
    copy.cells[last] = " "
    return copy
  }

  /// The cells of a line's rows that belong to it, one after the other.
  static func lineCells(_ line: [LineRow]) -> [String] {
    line.flatMap { Array($0.row.cells[min($0.from, $0.row.cells.count)..<min($0.to, $0.row.cells.count)]) }
  }

  /// How many cells the line fills up to its last text, its earlier rows in full.
  static func lineLength(_ line: [LineRow]) -> Int {
    var length = 0
    for (index, part) in line.enumerated() {
      length += index == line.count - 1 ? textEnd(part.row.cells) : part.row.cells.count
    }
    return length
  }

  /// Joins the segments that overlap on a row into one, and sorts them.
  static func mergeSegments(_ segments: [LinkSegment]) -> [LinkSegment] {
    var merged: [LinkSegment] = []
    for segment in segments.sorted(by: { $0.y != $1.y ? $0.y < $1.y : $0.col < $1.col }) {
      if var last = merged.last, last.y == segment.y, segment.col < last.col + last.width {
        last.width = max(last.width, segment.col + segment.width - last.col)
        merged[merged.count - 1] = last
      } else {
        merged.append(segment)
      }
    }
    return merged
  }

  /// The text of a line, where each of its scalars stands, and the indexes in the text where a row the program broke
  /// the line onto starts. A character of a wide one is on its first cell, whose `width` is two.
  static func lineText(_ line: [LineRow]) -> LineText {
    var text: [Unicode.Scalar] = []
    var at: [TextCell] = []
    var joins: [Int] = []
    for part in line {
      if part.broke { joins.append(text.count) }
      let row = part.row
      let offset = row.offset ?? 0
      var col = part.from
      while col < min(part.to, row.cells.count) {
        defer { col += 1 }
        let cell = row.cells[col]
        if cell.isEmpty { continue }
        let nextIsHalf = col + 1 < row.cells.count && row.cells[col + 1] == ""
        let wide = nextIsHalf && !(row.padded && col + 2 == row.cells.count)
        let width = wide ? 2 : 1
        let place = row.places?[col]
        let cellY = place?.y ?? part.y
        let cellCol = place?.col ?? col + offset
        for scalar in cell.unicodeScalars {
          at.append(TextCell(y: cellY, col: cellCol, width: width))
          text.append(scalar)
        }
      }
    }
    return LineText(text: text, at: at, joins: joins, apart: line.contains { $0.row.isCellRow })
  }

  /// Whether the text from `start` to `end` (exclusive) runs over a program break.
  static func crossesJoin(_ joins: [Int], _ start: Int, _ end: Int) -> Bool {
    joins.contains { start < $0 && $0 < end }
  }

  /// The cells the text from `start` to `end` (exclusive) fills, one segment per row.
  static func matchCells(_ at: [TextCell], _ start: Int, _ end: Int) -> [LinkSegment] {
    var segments: [LinkSegment] = []
    for index in start..<end {
      let cell = at[index]
      if var last = segments.last, last.y == cell.y {
        // Another scalar of a character stands on the cell its first did.
        if last.col + last.width > cell.col { continue }
        if last.col + last.width == cell.col {
          last.width += cell.width
          segments[segments.count - 1] = last
          continue
        }
      }
      segments.append(LinkSegment(y: cell.y, col: cell.col, width: cell.width))
    }
    return segments
  }

  /// The last buffer line a line's row is on.
  static func bottom(of row: LineRow) -> Int { row.bottom ?? row.y }

  static func span(_ group: [LineRow]) -> (top: Int, bottom: Int) {
    (group[0].y, bottom(of: group[group.count - 1]))
  }

  /// For each group, the length of the longest among those it shares a block of text with and that lie within `reach`
  /// rows of it: a blank line ends a block.
  static func layoutEvidence(_ groups: [[LineRow]], reach: Int) -> [Int] {
    let lengths = groups.map(lineLength)
    return groups.indices.map { index in
      if lengths[index] == 0 { return 0 }
      var longest = lengths[index]
      var other = index - 1
      while other >= 0, lengths[other] > 0, span(groups[index]).top - span(groups[other]).bottom <= reach {
        longest = max(longest, lengths[other])
        other -= 1
      }
      other = index + 1
      while other < groups.count, lengths[other] > 0, span(groups[other]).top - span(groups[index]).bottom <= reach {
        longest = max(longest, lengths[other])
        other += 1
      }
      return longest
    }
  }

  /// The rows from `start` to `last` as groups: a row that is not a continuation and the rows the terminal
  /// soft-wrapped after it, followed to `limit`.
  static func softWrappedGroups(_ read: (Int) -> TerminalRow?, start: Int, last: Int, limit: Int) -> [[LineRow]] {
    var groups: [[LineRow]] = []
    var y = start
    while y <= last {
      var group: [LineRow] = []
      while let row = read(y), group.isEmpty || (row.wrapped && y <= limit) {
        group.append(LineRow(y: y, row: row, from: 0, to: row.cells.count))
        y += 1
      }
      if group.isEmpty { break }
      if read(y)?.wrapped != true {
        group[group.count - 1].row = withoutScrollbar(group[group.count - 1].row)
      }
      groups.append(group)
    }
    return groups
  }

  /// The groups as lines, where a group the program broke onto goes on the line above.
  static func chainedLines(
    _ groups: [[LineRow]], layoutOf: (Int) -> LineLayout, chain: LineChain, rowChars: Int
  ) -> [[LineRow]] {
    var lines: [[LineRow]] = []
    var placed: [LineRow] = []
    var chars = 0
    for (index, group) in groups.enumerated() {
      let column = index > 0 ? chain.continues(placed, group[0].row, layoutOf(index - 1)) : nil
      if column == nil { chars = 0 }
      let (top, bottom) = span(group)
      chars += (bottom - top + 1) * rowChars
      if let column, chars <= chain.maxChars, !lines.isEmpty {
        var line = lines[lines.count - 1]
        line[line.count - 1].to = textEnd(line[line.count - 1].row.cells)
        var first = group[0]
        first.from = column
        first.broke = true
        placed = [first] + group.dropFirst()
        line += placed
        lines[lines.count - 1] = line
      } else {
        placed = group
        lines.append(placed)
      }
    }
    return lines
  }

  /// Whether a cell holds a box-drawing character.
  static func isBoxDrawing(_ cell: String?) -> Bool {
    guard let cell, let scalar = cell.unicodeScalars.first, cell.unicodeScalars.count == 1 else { return false }
    return (0x2500...0x257F).contains(scalar.value)
  }

  /// A group's cells laid end to end as the program laid them out.
  struct LaidCells {
    var cells: [String]
    var places: [BufferCell]?
  }

  static func laidCells(_ group: [LineRow]) -> LaidCells {
    if group.count == 1 { return LaidCells(cells: group[0].row.cells) }
    var cells: [String] = []
    var places: [BufferCell] = []
    for part in group {
      for col in part.row.cells.indices {
        if part.row.padded && col == part.row.cells.count - 1 { continue }
        cells.append(part.row.cells[col])
        places.append(BufferCell(y: part.y, col: col))
      }
    }
    return LaidCells(cells: cells, places: places)
  }

  struct TableRow {
    var group: [LineRow]
    var laid: LaidCells
    var borders: [Int]
  }

  enum TablePart {
    case row(TableRow)
    case rule(first: Int, last: Int)

    var tableRow: TableRow? {
      if case .row(let row) = self { row } else { nil }
    }
  }

  static func tablePart(of group: [LineRow]) -> TablePart? {
    let head = group[0].row.cells
    let headIndent = indent(of: head)
    guard isBoxDrawing(headIndent < head.count ? head[headIndent] : nil) else { return nil }
    let laid = laidCells(group)
    let cells = laid.cells
    let first = indent(of: cells)
    let end = textEnd(cells)
    if end - first >= 2, tableBorders.contains(cells[first]), tableBorders.contains(cells[end - 1]) {
      let borders = (first..<end).filter { tableBorders.contains(cells[$0]) }
      return .row(TableRow(group: group, laid: laid, borders: borders))
    }
    for col in first..<max(first, end) where !isBoxDrawing(cells[col]) { return nil }
    return .rule(first: first, last: end - 1)
  }

  static func isRuledRecord(_ run: [TableRow], above: TablePart?, below: TablePart?, reach: Int) -> Bool {
    let borders = run[0].borders
    func closes(_ part: TablePart?) -> Bool {
      guard case .rule(let first, let last)? = part else { return false }
      return first == borders[0] && last == borders[borders.count - 1]
    }
    let lines = span(run[run.count - 1].group).bottom - run[0].group[0].y + 1
    return borders.count > 2 && lines <= reach && closes(above) && closes(below)
  }

  /// The lines of a run of table rows whose borders stand at the same columns, a line per cell rather than per row.
  static func tableCellLines(_ run: [TableRow], ruled: Bool, cols: Int, chain: LineChain) -> [[LineRow]] {
    let borders = run[0].borders
    var lines: [[LineRow]] = []
    for index in 0..<(borders.count - 1) {
      let left = borders[index] + 1
      var right = borders[index + 1]
      if right - left > 1, run.allSatisfy({ $0.laid.cells[right - 1] == " " }) { right -= 1 }
      if right <= left { continue }
      let edge = ruled ? right - left : Int.max
      let layout = LineLayout(cols: edge, longest: edge, cell: true)
      let groups = run.map { [cellRow($0.group, $0.laid, left: left, right: right)] }
      lines += chainedLines(groups, layoutOf: { _ in layout }, chain: chain, rowChars: cols)
    }
    return lines
  }

  static func cellRow(_ group: [LineRow], _ laid: LaidCells, left: Int, right: Int) -> LineRow {
    var row = TerminalRow(cells: Array(laid.cells[left..<right]))
    if let places = laid.places {
      row.places = Array(places[left..<right])
    } else {
      row.offset = left
    }
    let top = group[0].y
    let bottom = group[group.count - 1].y
    return LineRow(y: top, row: row, from: 0, to: right - left, bottom: bottom != top ? bottom : nil)
  }

  static func sameBorders(_ a: TableRow, _ b: TableRow) -> Bool { a.borders == b.borders }

  static func chainedWithTables(
    _ groups: [[LineRow]], cols: Int, evidence: Int, reach: Int, chain: LineChain
  ) -> [[LineRow]] {
    let longest = chain.ignoresLayout ? nil : layoutEvidence(groups, reach: evidence)
    let parts = groups.map(tablePart(of:))
    var lines: [[LineRow]] = []
    var index = 0
    while index < groups.count {
      var next = index + 1
      if let row = parts[index]?.tableRow {
        var run = [row]
        while next < groups.count, let other = parts[next]?.tableRow, sameBorders(row, other) {
          run.append(other)
          next += 1
        }
        let above = index > 0 ? parts[index - 1] : nil
        let below = next < groups.count ? parts[next] : nil
        lines += tableCellLines(
          run, ruled: isRuledRecord(run, above: above, below: below, reach: reach), cols: cols, chain: chain)
      } else {
        while next < groups.count, parts[next]?.tableRow == nil { next += 1 }
        let start = index
        lines += chainedLines(
          Array(groups[start..<next]),
          layoutOf: { LineLayout(cols: cols, longest: longest?[start + $0] ?? 0) }, chain: chain, rowChars: cols)
      }
      index = next
    }
    return lines
  }

  /// The logical lines touching rows `from` to `to` (1-based buffer lines, both inclusive), each as the rows it fills.
  /// With a `chain`, a row the program itself broke a line onto joins the line above it as well, and a table's rows are
  /// taken apart into their cells. The rows around those asked for are read too, so that a line comes out the same
  /// from any rows that include it.
  static func logicalLines(_ read: (Int) -> TerminalRow?, from: Int, to: Int, chain: LineChain? = nil) -> [[LineRow]] {
    let cols = max(1, read(from)?.cells.count ?? 1)
    let margin = (marginChars + cols - 1) / cols
    let evidence = max(layoutEvidenceRows, margin)
    let around = chain.map { ($0.ignoresLayout ? 0 : evidence) + ($0.maxChars + cols - 1) / cols } ?? 0
    let last = to + around
    var start = max(1, from - around)
    while start > 1, from - start < around + margin, read(start)?.wrapped == true { start -= 1 }
    let groups = softWrappedGroups(read, start: start, last: last, limit: last + margin)
    let lines =
      chain.map { chainedWithTables(groups, cols: cols, evidence: evidence, reach: around, chain: $0) } ?? groups
    return lines.filter { line in line.contains { $0.y <= to && bottom(of: $0) >= from } }
  }

  /// `read` remembering each row it has read, for the several passes over the same rows that finding links takes.
  static func cached(_ read: @escaping (Int) -> TerminalRow?) -> (Int) -> TerminalRow? {
    var cache: [Int: TerminalRow?] = [:]
    return { y in
      if let held = cache[y] { return held }
      let row = read(y)
      cache[y] = row
      return row
    }
  }
}
