import Foundation

/// The composer's text read into the block structure of the desktop's Markdown syntax tree, for what its live
/// rendering (`LiveMarkdown`) and its list and quote editing (`MarkdownLists`) both need. It ports the block rules of
/// `@lezer/markdown`, which the desktop's editor parses with: quotes, bullet and ordered lists and their items, and the
/// leaf blocks (paragraphs, lazily continued too, indented and fenced code, ATX and setext headings, thematic breaks,
/// GFM task items), with their marks, each node at the offsets the desktop's tree gives it. Not ported: HTML blocks and
/// link reference definitions, read as paragraphs, and the inline elements, which `LiveMarkdown` reads itself. Offsets
/// count UTF-16 units, as the editor's text storage does; columns count a tab to the next multiple of four, as the
/// parser does.
enum MarkdownLines {
  /// What a node of the tree is (`@lezer/markdown`'s node names).
  enum Kind: Equatable, Sendable {
    case document, blockquote, bulletList, orderedList, listItem
    case paragraph, task, fencedCode, codeBlock, heading(Int), setextHeading(Int), rule
    case quoteMark, listMark, headerMark, codeMark, taskMarker

    var isList: Bool { self == .bulletList || self == .orderedList }
  }

  struct Node: Sendable {
    var kind: Kind
    var from: Int
    var to: Int
    var parent: Int?
    var children: [Int] = []
  }

  /// The text's syntax tree: its nodes, the document first, each child after its parent. A quote mark the desktop's
  /// parser leaves out of its tree (a blank line's after an indented code block at the end) is in no node's children and
  /// has no parent.
  struct Tree {
    let string: NSString
    var nodes: [Node]
    /// The text's lines, without their line breaks.
    let lines: [NSRange]

    static let root = 0

    subscript(_ node: Int) -> Node { nodes[node] }

    func kind(_ node: Int) -> Kind { nodes[node].kind }
    func parent(_ node: Int) -> Int? { nodes[node].parent }

    /// The line `offset` is on.
    func lineIndex(at offset: Int) -> Int {
      var low = 0
      var high = lines.count - 1
      while low < high {
        let middle = (low + high + 1) / 2
        if lines[middle].location <= offset { low = middle } else { high = middle - 1 }
      }
      return low
    }

    func line(at offset: Int) -> NSRange { lines[lineIndex(at: offset)] }

    /// The innermost node at `offset` (CodeMirror's `resolveInner`): one that ends there counts for `side` -1, one that
    /// starts there for `side` 1, neither for 0.
    func resolveInner(_ offset: Int, side: Int = 0) -> Int {
      var node = Tree.root
      descending: while true {
        let children = nodes[node].children
        for child in children {
          let item = nodes[child]
          let enters: Bool
          if side < 0 {
            enters = item.from < offset && item.to >= offset
          } else if side > 0 {
            enters = item.from <= offset && item.to > offset
          } else {
            enters = item.from < offset && item.to > offset
          }
          if enters {
            node = child
            continue descending
          }
        }
        return node
      }
    }

    /// `node` and its ancestors, innermost first.
    func path(from node: Int) -> [Int] {
      var result: [Int] = []
      var current: Int? = node
      while let at = current {
        result.append(at)
        current = nodes[at].parent
      }
      return result
    }

    /// The first child of `node` of `kind`, after `after` where given.
    func child(_ node: Int, _ kind: Kind, after: Int? = nil) -> Int? {
      var passed = after == nil
      for child in nodes[node].children {
        if !passed {
          passed = child == after
          continue
        }
        if nodes[child].kind == kind { return child }
      }
      return nil
    }

    /// The sibling after or before `node` among its parent's children.
    func nextSibling(_ node: Int) -> Int? {
      guard let parent = nodes[node].parent, let index = nodes[parent].children.firstIndex(of: node),
        index + 1 < nodes[parent].children.count
      else { return nil }
      return nodes[parent].children[index + 1]
    }

    func previousSibling(_ node: Int) -> Int? {
      guard let parent = nodes[node].parent, let index = nodes[parent].children.firstIndex(of: node), index > 0 else {
        return nil
      }
      return nodes[parent].children[index - 1]
    }

    /// Every node of `kind`, in the text's order.
    func all(_ kind: Kind) -> [Int] {
      nodes.indices.filter { nodes[$0].kind == kind && ($0 == Tree.root || nodes[$0].parent != nil) }
        .sorted { nodes[$0].from < nodes[$1].from }
    }

    /// The quote and list item marks starting on the line `range`, in order (the desktop's `lineMarks`): none of the
    /// text of code that looks like them.
    func marks(on range: NSRange) -> [Int] {
      nodes.indices.filter { index in
        let node = nodes[index]
        return (node.kind == .quoteMark || node.kind == .listMark) && node.parent != nil
          && node.from >= range.location
          && node.from <= NSMaxRange(range)
      }.sorted { nodes[$0].from < nodes[$1].from }
    }

    /// The nearest ancestor of `node` (itself included) of `kind`.
    func ancestor(_ node: Int, _ kind: Kind) -> Int? { path(from: node).first { nodes[$0].kind == kind } }

    /// The text of `range`.
    func text(_ range: NSRange) -> String { string.substring(with: range) }

    /// Where a quote's mark stops showing (`leadingMarks.ts`'s `quoteMarkEnd`): after the space typed after it, at its
    /// end before the line's text or another mark with a space, else at its end only on a later line of its quote.
    /// Nil while it reads as typed: with nothing after it on its quote's first line, just typed.
    func quoteMarkEnd(_ mark: Int) -> Int? {
      let to = nodes[mark].to
      let line = self.line(at: to)
      let rest = string.substring(with: NSRange(location: to, length: NSMaxRange(line) - to))
      if rest.hasPrefix(" ") { return to + 1 }
      if rest.contains(where: { $0 != ">" && !$0.isWhitespace }) || rest.contains("> ") { return to }
      guard let parent = nodes[mark].parent, let quote = ancestor(parent, .blockquote) else { return nil }
      return lineIndex(at: nodes[quote].from) < lineIndex(at: nodes[mark].from) ? to : nil
    }

    /// A list item's mark as it is drawn (`leadingMarks.ts`'s `listMark`), once the space after it is typed: to the end
    /// of that space, a task's box with it once the space after the box is typed too, and whether that task is done.
    func listMarkEnd(_ mark: Int) -> (end: Int, done: Bool?)? {
      let to = nodes[mark].to
      guard spaced(to) else { return nil }
      if let item = nodes[mark].parent, let task = child(item, .task), let box = child(task, .taskMarker),
        spaced(nodes[box].to)
      {
        let text = string.substring(with: NSRange(location: nodes[box].from, length: 3))
        return (nodes[box].to + 1, text.lowercased().contains("x"))
      }
      return (to + 1, nil)
    }

    /// Where an ATX heading's opening `#`s stop showing (`openingHeaderMarkEnd`): after the space typed after them; nil
    /// for any other heading mark, or while no space follows.
    func openingHeaderMarkEnd(_ mark: Int) -> Int? {
      guard let heading = nodes[mark].parent, case .heading = nodes[heading].kind,
        child(heading, .headerMark) == mark, spaced(nodes[mark].to)
      else { return nil }
      return nodes[mark].to + 1
    }

    private func spaced(_ offset: Int) -> Bool {
      offset < string.length && string.character(at: offset) == 0x20
    }
  }

  /// The tree of `string`.
  static func parse(_ string: NSString) -> Tree {
    let parser = Parser(string)
    parser.run()
    return Tree(string: string, nodes: parser.nodes, lines: parser.lines)
  }

  /// `@lezer/markdown`'s block parser (`BlockContext`), one line at a time: the composite blocks the line goes on in
  /// (`skipContextMarkup`), the leaf block it goes on, or the blocks it starts.
  private final class Parser {
    struct Block {
      var kind: Kind
      /// A list's mark character; a list item's text column, from the column of the block around it.
      var value: Int
      var node: Int
      var end: Int
      /// Whether a list item has had nothing but its mark so far.
      var blank = false
    }

    enum Leaf {
      case none
      case paragraph(Int)
      case fenced(node: Int, character: UInt16, length: Int)
      /// An indented code block, with the quote marks of the blank lines since its last line, its only if a line of
      /// code follows.
      case indented(node: Int, base: Int, pending: [Int])
    }

    let string: NSString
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

    init(_ string: NSString) {
      self.string = string
      lines = MarkdownLines.lineRanges(string)
      nodes = [Node(kind: .document, from: 0, to: string.length, parent: nil)]
      stack = [Block(kind: .document, value: 0, node: 0, end: string.length)]
    }

    func run() {
      for index in lines.indices { process(index) }
      while stack.count > 1 { finishContext() }
      let starts = nodes.map(\.from)
      for index in nodes.indices { nodes[index].children.sort { starts[$0] < starts[$1] } }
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

    func atxHeading() -> Int? {
      guard next == 35 else { return nil }
      var at = pos + 1
      while at < text.count, text[at] == 35 { at += 1 }
      if at < text.count, !Self.isSpace(text[at]) { return nil }
      let size = at - pos
      return size > 6 ? nil : size
    }

    /// Whether the line ends the paragraph before it (`DefaultEndLeaf`).
    func endsLeaf() -> Bool {
      atxHeading() != nil || fencedCode() != nil || next == 62 || bulletList(breaking: true) >= 0
        || orderedList(breaking: true) >= 0 || horizontalRule(breaking: true)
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
      case .paragraph(let node):
        if pos == text.count {
          leaf = .none
        } else if indent < baseIndent + 4 && endsLeaf() {
          leaf = .none
        } else if depth >= stack.count, let end = setextUnderline() {
          adopt(markers, into: node)
          nodes[node].kind = .setextHeading(next == 61 ? 1 : 2)
          // A heading is no task: its text keeps its box as typed.
          let kept = nodes[node].children.filter { nodes[$0].kind != .taskMarker }
          nodes[node].children = kept
          addNode(.headerMark, lineStart + pos, lineStart + end, parent: node)
          nodes[node].to = lineEnd
          leaf = .none
          return
        } else {
          adopt(markers, into: node)
          nodes[node].to = lineEnd
          return
        }
      case .none:
        break
      }
      advance(lineEnd)
    }

    /// A line no leaf block goes on in: the blocks it does not go on in end, and it starts blocks of its own.
    func advance(_ lineEnd: Int) {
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
        if next == 62 {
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
        if bullet > 0 || ordered > 0 {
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
      leaf = .paragraph(node)
    }
  }

  // MARK: Lines and patterns

  /// The ranges of `string`'s lines, without their line breaks; one empty line for empty text.
  static func lineRanges(_ string: NSString) -> [NSRange] {
    var ranges: [NSRange] = []
    var start = 0
    while start < string.length {
      var end = 0
      var contentsEnd = 0
      string.getLineStart(nil, end: &end, contentsEnd: &contentsEnd, for: NSRange(location: start, length: 0))
      ranges.append(NSRange(location: start, length: contentsEnd - start))
      start = end
    }
    if string.length == 0 || string.hasSuffix("\n") {
      ranges.append(NSRange(location: string.length, length: 0))
    }
    return ranges
  }

  /// The expressions lines are read with, compiled once.
  enum Patterns {
    /// A fixed pattern, which always compiles.
    static func expression(_ pattern: String) -> NSRegularExpression {
      // swift-format-ignore: NeverUseForceTry
      try! NSRegularExpression(pattern: pattern)
    }
  }

  static func match(_ expression: NSRegularExpression, _ text: String) -> NSTextCheckingResult? {
    expression.firstMatch(in: text, range: NSRange(location: 0, length: (text as NSString).length))
  }
}
