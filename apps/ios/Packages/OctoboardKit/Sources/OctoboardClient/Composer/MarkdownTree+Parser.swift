import Foundation

extension MarkdownTree {
  /// `@lezer/markdown`'s block parser (`BlockContext`), one line at a time: the composite blocks the line goes on in
  /// (`skipContextMarkup`), the leaf block it goes on, or the blocks it starts.
  final class Parser {
    struct Block {
      var kind: Kind
      /// A list's mark character; a list item's text column, from the column of the block around it.
      var value: Int
      var node: Int
      var end: Int
      /// Whether a list item has had nothing but its mark so far.
      var blank = false
    }

    /// Whether a paragraph is a table (GFM's `TableParser`): its first line has no pipe (`none`), or has one and the
    /// line after it is yet to come (`undecided`), or that line was a delimiter row with as many cells (`rows`) or not
    /// (`no`).
    enum Table: Equatable {
      case none, undecided, rows, no
    }

    enum Leaf {
      case none
      /// A paragraph, with its first line's cells as a table's row.
      case paragraph(node: Int, table: Table, cells: Int)
      case fenced(node: Int, character: UInt16, length: Int)
      /// An indented code block, with the quote marks of the blank lines since its last line, its only if a line of
      /// code follows.
      case indented(node: Int, base: Int, pending: [Int])
    }

    let string: NSString
    let rules: MarkdownInline.Rules
    let lines: [NSRange]
    var nodes: [Node]
    var stack: [Block]
    var leaf = Leaf.none

    // The line being read (`@lezer/markdown`'s `Line`).
    var text: [UInt16] = []
    var lineStart = 0
    var basePos = 0
    var baseIndent = 0
    var pos = 0
    var indent = 0
    var next = -1
    var depth = 1
    var markers: [Int] = []
    /// The last line of the text that is dollars alone, looked for when the first one is met.
    private var closingDollars: Int?

    init(_ string: NSString, rules: MarkdownInline.Rules) {
      self.string = string
      self.rules = rules
      lines = MarkdownTree.lineRanges(string)
      nodes = [Node(kind: .document, from: 0, to: string.length, parent: nil)]
      stack = [Block(kind: .document, value: 0, node: 0, end: string.length)]
    }

    func run() {
      for index in lines.indices { process(index) }
      switch leaf {
      case .paragraph(let node, let table, _):
        finishParagraph(node, table)
      case .indented(_, _, let pending):
        // The quote marks of the blank lines after an indented code block at the end go where a line's marks go as
        // every block ends (`advance`).
        markers = pending
        depth = 1
        closeContexts()
      default:
        break
      }
      while stack.count > 1 { finishContext() }
      let starts = nodes.map(\.from)
      for index in nodes.indices {
        nodes[index].children.sort { starts[$0] < starts[$1] }
        for (position, child) in nodes[index].children.enumerated() { nodes[child].index = position }
      }
    }

    // MARK: The line

    static func isSpace(_ character: UInt16) -> Bool {
      character == 32 || character == 9 || character == 10 || character == 13
    }

    func character(_ at: Int) -> Int { at >= 0 && at < text.count ? Int(text[at]) : -1 }

    func skipSpace(_ from: Int) -> Int {
      var at = from
      while at < text.count, Self.isSpace(text[at]) { at += 1 }
      return at
    }

    func countIndent(_ to: Int, from: Int = 0, indent: Int = 0) -> Int {
      var column = indent
      var at = from
      while at < to {
        column += text[at] == 9 ? 4 - column % 4 : 1
        at += 1
      }
      return column
    }

    func findColumn(_ goal: Int) -> Int {
      var at = 0
      var column = 0
      while at < text.count, column < goal {
        column += text[at] == 9 ? 4 - column % 4 : 1
        at += 1
      }
      return at
    }

    func forward() {
      if basePos > pos { forwardInner() }
    }

    func forwardInner() {
      let newPos = skipSpace(basePos)
      indent = countIndent(newPos, from: pos, indent: indent)
      pos = newPos
      next = character(newPos)
    }

    func moveBase(_ to: Int) {
      basePos = to
      baseIndent = countIndent(to, from: pos, indent: indent)
    }

    func moveBaseColumn(_ column: Int) {
      baseIndent = column
      basePos = findColumn(column)
    }

    func readLine(_ index: Int) {
      let range = lines[index]
      lineStart = range.location
      text = Array((string.substring(with: range) as String).utf16)
      basePos = 0
      baseIndent = 0
      pos = 0
      indent = 0
      forwardInner()
      depth = 1
      markers = []
      while depth < stack.count {
        if !skipMarkup(depth) {
          forward()
          break
        }
        forward()
        depth += 1
      }
    }

    /// Whether the line goes on in the block at `depth` (`DefaultSkipMarkup`), past its marks.
    func skipMarkup(_ depth: Int) -> Bool {
      let block = stack[depth]
      switch block.kind {
      case .blockquote:
        guard next == 62 else { return false }
        markers.append(addNode(.quoteMark, lineStart + pos, lineStart + pos + 1, parent: nil))
        moveBase(pos + (pos + 1 < text.count && Self.isSpace(text[pos + 1]) ? 2 : 1))
        stack[depth].end = lineStart + text.count
        return true
      case .listItem:
        if next < 0 {
          if block.blank { return false }
        } else {
          if indent < baseIndent + block.value { return false }
          stack[depth].blank = false
        }
        moveBaseColumn(baseIndent + block.value)
        return true
      case .bulletList, .orderedList:
        if pos == text.count || (depth != stack.count - 1 && indent >= stack[depth + 1].value + baseIndent) {
          return true
        }
        if indent >= baseIndent + 4 { return false }
        let size = block.kind == .orderedList ? orderedList(breaking: false) : bulletList(breaking: false)
        return size > 0 && (block.kind != .bulletList || !horizontalRule(breaking: false))
          && character(pos + size - 1) == block.value
      default:
        return true
      }
    }

    // MARK: Block starts

    func inList(_ kind: Kind) -> Bool { stack.contains { $0.kind == kind } }

    func bulletList(breaking: Bool) -> Int {
      guard next == 45 || next == 43 || next == 42 else { return -1 }
      guard pos == text.count - 1 || Self.isSpace(text[pos + 1]) else { return -1 }
      if breaking && !inList(.bulletList) && skipSpace(pos + 2) >= text.count { return -1 }
      return 1
    }

    func orderedList(breaking: Bool) -> Int {
      var at = pos
      var current = next
      while true {
        guard current >= 48 && current <= 57 else { break }
        at += 1
        if at == text.count { return -1 }
        current = Int(text[at])
      }
      if at == pos || at > pos + 9 || (current != 46 && current != 41)
        || (at < text.count - 1 && !Self.isSpace(text[at + 1]))
      {
        return -1
      }
      if breaking && !inList(.orderedList) && (skipSpace(at + 1) == text.count || at > pos + 1 || next != 49) {
        return -1
      }
      return at + 1 - pos
    }

    func horizontalRule(breaking: Bool) -> Bool {
      guard next == 42 || next == 45 || next == 95 else { return false }
      var count = 1
      for at in (pos + 1)..<max(pos + 1, text.count) {
        if Int(text[at]) == next {
          count += 1
        } else if !Self.isSpace(text[at]) {
          return false
        }
      }
      // A setext heading's underline wins.
      if breaking && next == 45 && setextUnderline() != nil && depth == stack.count { return false }
      return count >= 3
    }

    func setextUnderline() -> Int? {
      guard next == 45 || next == 61, indent < baseIndent + 4 else { return nil }
      var at = pos + 1
      while at < text.count, Int(text[at]) == next { at += 1 }
      let end = at
      while at < text.count, Self.isSpace(text[at]) { at += 1 }
      return at == text.count ? end : nil
    }

    func fencedCode() -> Int? {
      guard next == 96 || next == 126 else { return nil }
      var at = pos + 1
      while at < text.count, Int(text[at]) == next { at += 1 }
      if at < pos + 3 { return nil }
      if next == 96, text[at...].contains(96) { return nil }
      return at
    }

    /// How many quotes and lists' items a text drawn by nested views goes in: more would run out of stack. A deeper one
    /// is text.
    static let deepest = 16

    var mayNest: Bool {
      rules == .composer || stack.count { $0.kind == .blockquote || $0.kind == .listItem } < Self.deepest
    }

    /// Whether a quote starts here; a comparison in a description (`>5`, `>=3`) is none.
    func startsQuote() -> Bool {
      guard next == 62 else { return false }
      let after = character(pos + 1)
      return rules != .description || !(after == 61 || (48...57).contains(after))
    }

    /// Where the dollars end that open a description's formula of several lines, which stand alone on their line and are
    /// closed by a later one.
    func formula(_ index: Int) -> Int? {
      guard rules == .description, next == 36 else { return nil }
      var at = pos + 1
      while at < text.count, text[at] == 36 { at += 1 }
      guard at >= pos + 2, skipSpace(at) == text.count else { return nil }
      closingDollars = closingDollars ?? lines.lastIndex { Self.isDollars(string.substring(with: $0)) }
      return closingDollars.map { $0 > index } == true ? at : nil
    }

    private static func isDollars(_ line: String) -> Bool {
      let dollars = line.drop { $0 == " " || $0 == "\t" || $0 == ">" }.prefix { $0 == "$" }
      return dollars.count >= 2 && line[dollars.endIndex...].allSatisfy { $0 == " " || $0 == "\t" }
    }

    func atxHeading() -> Int? {
      guard next == 35 else { return nil }
      var at = pos + 1
      while at < text.count, text[at] == 35 { at += 1 }
      if at < text.count, !Self.isSpace(text[at]) { return nil }
      let size = at - pos
      return size > 6 ? nil : size
    }

    /// The starts of the HTML blocks that end a paragraph (`HTMLBlockStyle` without its last).
    private static let htmlBlockStart = NSRegularExpression.fixed(
      #"^(?:<!--|<\?|<![A-Z]|<!\[CDATA\[|(?i:<(?:script|pre|style|textarea)(?:[\#(spaces)]|>|\z)|"#
        + #"</?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|"#
        + #"div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h1|h2|h3|h4|h5|h6|head|header|hr|html|iframe|"#
        + #"legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|section|source|summary|table|tbody|"#
        + #"td|tfoot|th|thead|title|tr|track|ul)(?:[\#(spaces)]|/?>|\z)))"#)

    func htmlBlock() -> Bool {
      next == 60 && Self.htmlBlockStart.firstMatch(in: String(decoding: text[pos...], as: UTF16.self)) != nil
    }

    /// Whether line `index` ends the paragraph before it (`DefaultEndLeaf`, and GFM's table's `endLeaf`: the first
    /// row of a table, a line with a pipe over a delimiter row with as many cells, ends a paragraph with no pipe in
    /// its first line).
    func endsLeaf(_ index: Int, table: Table) -> Bool {
      // In a description any list, whatever its first number, starts right under a table, or outside the item or the
      // quote whose paragraph the line would go on.
      let breaking = rules != .description || (depth >= stack.count && table != .rows)
      if atxHeading() != nil || fencedCode() != nil || formula(index) != nil || startsQuote()
        || bulletList(breaking: breaking) >= 0
        || orderedList(breaking: breaking) >= 0 || horizontalRule(breaking: true)
        || (rules == .shortText && htmlBlock())
      {
        return true
      }
      // Nor does a description's table start on a line that only goes on the paragraph of a list's item or a quote.
      guard table == .none, rules != .description || depth >= stack.count, Self.hasPipe(text[basePos...]),
        index + 1 < lines.count
      else { return false }
      let following = Array((string.substring(with: lines[index + 1]) as String).utf16)
      return Self.isDelimiterRow(following)
        && Self.row(text[basePos...]).count == Self.row(following[min(basePos, following.count)...]).count
    }

    // MARK: Tables

    /// Whether `text` has a pipe that is not escaped (`hasPipe`).
    static func hasPipe(_ text: ArraySlice<UInt16>) -> Bool {
      var at = text.startIndex
      while at < text.endIndex {
        if text[at] == 124 { return true }
        if text[at] == 92 { at += 1 }
        at += 1
      }
      return false
    }

    /// A table row's cells, as the desktop's parser splits them (`parseRow`): at the pipes not escaped. `count` is how
    /// many the row has, empty ones included, which a table's rows match on; `cells` the range of each one that is not
    /// empty, without the whitespace around it, which the editor styles on its own.
    static func row<Row: Collection<UInt16>>(_ text: Row) -> (count: Int, cells: [Range<Row.Index>]) {
      var count = 0
      var first = true
      var escaped = false
      var cells: [Range<Row.Index>] = []
      var cell: Range<Row.Index>?
      var at = text.startIndex
      while at != text.endIndex {
        let character = text[at]
        let next = text.index(after: at)
        if character == 124 && !escaped {
          if !first || cell != nil { count += 1 }
          first = false
          if let cell { cells.append(cell) }
          cell = nil
        } else if escaped || (character != 32 && character != 9) {
          cell = (cell?.lowerBound ?? at)..<next
        }
        escaped = !escaped && character == 92
        at = next
      }
      if let cell {
        count += 1
        cells.append(cell)
      }
      return (count, cells)
    }

    static let delimiterRow = NSRegularExpression.fixed(
      #"^(?:[\#(spaces)]*>)*(?:[\#(spaces)]*\|)?(\#(cell)\|)+(\#(cell))?\z"#)
    private static let cell = #"[\#(spaces)]*:?-+:?[\#(spaces)]*"#
    private static let spaces = JavaScriptSpace.members

    /// Whether `text` is a table's delimiter row (`delimiterLine`).
    static func isDelimiterRow(_ text: some Collection<UInt16>) -> Bool {
      delimiterRow.firstMatch(in: String(decoding: Array(text), as: UTF16.self)) != nil
    }

    func listIndent(_ at: Int) -> Int {
      let after = countIndent(at, from: pos, indent: indent)
      let skipped = skipSpace(at)
      let indented = countIndent(skipped, from: at, indent: after)
      return indented >= after + 5 || skipped == text.count ? after + 1 : indented
    }

    // MARK: The tree

    @discardableResult
    func addNode(_ kind: Kind, _ from: Int, _ to: Int, parent: Int?) -> Int {
      nodes.append(Node(kind: kind, from: from, to: to, parent: parent))
      let index = nodes.count - 1
      if let parent { nodes[parent].children.append(index) }
      return index
    }

    /// Puts the line's quote marks, read before their block was known, into `node`.
    func adopt(_ marks: some Sequence<Int>, into node: Int) {
      for mark in marks {
        nodes[mark].parent = node
        nodes[node].children.append(mark)
      }
    }

    func startContext(_ kind: Kind, _ start: Int, value: Int = 0) {
      let node = addNode(kind, lineStart + start, lineStart + text.count, parent: stack.last!.node)
      stack.append(Block(kind: kind, value: value, node: node, end: lineStart + text.count))
    }

    func finishContext() {
      let block = stack.removeLast()
      let last = nodes[block.node].children.map { nodes[$0].to }.max() ?? block.end
      nodes[block.node].to = max(block.end, last)
    }

    // MARK: Reading a line

    func process(_ index: Int) {
      readLine(index)
      let lineEnd = lineStart + text.count
      switch leaf {
      case .fenced(let node, let fence, let length):
        if depth >= stack.count {
          adopt(markers, into: node)
          var at = pos
          if indent - baseIndent < 4 { while at < text.count, text[at] == fence { at += 1 } }
          nodes[node].to = lineEnd
          if at - pos >= length && skipSpace(at) == text.count {
            addNode(.codeMark, lineStart + pos, lineStart + at, parent: node)
            leaf = .none
          }
          return
        }
        leaf = .none
      case .indented(let node, let base, let pending):
        if depth >= stack.count {
          if pos == text.count {
            leaf = .indented(node: node, base: base, pending: pending + markers)
            return
          }
          if indent >= base {
            adopt(pending + markers, into: node)
            nodes[node].to = lineEnd
            leaf = .indented(node: node, base: base, pending: [])
            return
          }
        }
        markers = pending + markers
        leaf = .none
      case .paragraph(let node, var table, let cells):
        // A description's table ends before a line of dashes, an indented one and one outside the item or the quote it
        // is in, which would go on in a paragraph.
        let isTable = rules == .description && table == .rows
        if pos == text.count || (indent < baseIndent + 4 && endsLeaf(index, table: table))
          || (isTable && (depth < stack.count || indent >= baseIndent + 4 || horizontalRule(breaking: false)))
        {
          finishParagraph(node, table)
          leaf = .none
          break
        }
        // The line after a first line with a pipe makes the paragraph a table where it is a delimiter row with as many
        // cells; a setext underline still makes it a heading.
        if table == .undecided {
          table =
            (next == 45 || next == 58 || next == 124) && Self.isDelimiterRow(text[pos...])
              && Self.row(text[pos...]).count == cells ? .rows : .no
        }
        if depth >= stack.count, !isTable, let end = setextUnderline() {
          adopt(markers, into: node)
          nodes[node].kind = .setextHeading(next == 61 ? 1 : 2)
          // A heading is no task: its text keeps its box as typed.
          let kept = nodes[node].children.filter { nodes[$0].kind != .taskMarker }
          nodes[node].children = kept
          addNode(.headerMark, lineStart + pos, lineStart + end, parent: node)
          nodes[node].to = lineEnd
          leaf = .none
          return
        }
        adopt(markers, into: node)
        nodes[node].to = lineEnd
        leaf = .paragraph(node: node, table: table, cells: cells)
        return
      case .none:
        break
      }
      advance(index, lineEnd)
    }

    /// A paragraph ended: a table where its second line made it one, no longer a task then.
    func finishParagraph(_ node: Int, _ table: Table) {
      guard table == .rows else { return }
      nodes[node].kind = .table
      let kept = nodes[node].children.filter { nodes[$0].kind != .taskMarker }
      nodes[node].children = kept
    }

    /// Ends the blocks the line does not go on in, each with the line's marks before its end, the rest going to the
    /// block the line is in.
    func closeContexts() {
      var remaining = markers[...]
      while stack.count > depth {
        let top = stack.last!
        while let mark = remaining.first, nodes[mark].from < top.end {
          adopt([mark], into: top.node)
          remaining = remaining.dropFirst()
        }
        finishContext()
      }
      adopt(remaining, into: stack.last!.node)
    }

    /// A line no leaf block goes on in: the blocks it does not go on in end, and it starts blocks of its own.
    func advance(_ index: Int, _ lineEnd: Int) {
      closeContexts()
      if pos == text.count { return }
      while true {
        if indent >= baseIndent + 4 {
          let base = baseIndent + 4
          let node = addNode(.codeBlock, lineStart + findColumn(base), lineEnd, parent: stack.last!.node)
          leaf = .indented(node: node, base: base, pending: [])
          return
        }
        if let end = fencedCode() {
          let node = addNode(.fencedCode, lineStart + pos, lineEnd, parent: stack.last!.node)
          addNode(.codeMark, lineStart + pos, lineStart + end, parent: node)
          leaf = .fenced(node: node, character: UInt16(next), length: end - pos)
          return
        }
        if let end = formula(index) {
          let node = addNode(.formula, lineStart + pos, lineEnd, parent: stack.last!.node)
          leaf = .fenced(node: node, character: UInt16(next), length: end - pos)
          return
        }
        if startsQuote(), mayNest {
          startContext(.blockquote, pos)
          addNode(.quoteMark, lineStart + pos, lineStart + pos + 1, parent: stack.last!.node)
          // A quote starts past one space after its mark, where a line going on in it skips any whitespace.
          moveBase(pos + (character(pos + 1) == 32 ? 2 : 1))
          forward()
          continue
        }
        if horizontalRule(breaking: false) {
          addNode(.rule, lineStart + pos, lineEnd, parent: stack.last!.node)
          return
        }
        let bullet = bulletList(breaking: false)
        let ordered = bullet < 0 ? orderedList(breaking: false) : -1
        if bullet > 0 || ordered > 0, mayNest {
          let kind: Kind = bullet > 0 ? .bulletList : .orderedList
          let size = bullet > 0 ? bullet : ordered
          if stack.last!.kind != kind { startContext(kind, basePos, value: Int(text[pos + size - 1])) }
          let newBase = listIndent(pos + size)
          startContext(.listItem, basePos, value: newBase - baseIndent)
          addNode(.listMark, lineStart + pos, lineStart + pos + size, parent: stack.last!.node)
          moveBaseColumn(newBase)
          stack[stack.count - 1].blank = basePos == text.count
          forward()
          continue
        }
        if let size = atxHeading() {
          let node = addNode(.heading(size), lineStart + pos, lineEnd, parent: stack.last!.node)
          addNode(.headerMark, lineStart + pos, lineStart + pos + size, parent: node)
          // Its closing `#`s, after a space, and the spaces after them.
          var endOfSpace = text.count
          while endOfSpace > pos, Self.isSpace(text[endOfSpace - 1]) { endOfSpace -= 1 }
          var after = endOfSpace
          while after > pos, Int(text[after - 1]) == next { after -= 1 }
          if after != endOfSpace && after != pos && Self.isSpace(text[after - 1]) {
            addNode(.headerMark, lineStart + after, lineStart + endOfSpace, parent: node)
          }
          return
        }
        break
      }
      if pos == text.count { return }
      let isTask =
        stack.last!.kind == .listItem && text.count >= pos + 4 && text[pos] == 91 && text[pos + 2] == 93
        && (text[pos + 1] == 32 || text[pos + 1] == 120 || text[pos + 1] == 88)
        && (text[pos + 3] == 32 || text[pos + 3] == 9)
      let node = addNode(isTask ? .task : .paragraph, lineStart + pos, lineEnd, parent: stack.last!.node)
      if isTask { addNode(.taskMarker, lineStart + pos, lineStart + pos + 3, parent: node) }
      let content = text[pos...]
      leaf = .paragraph(node: node, table: Self.hasPipe(content) ? .undecided : .none, cells: Self.row(content).count)
    }
  }
}
