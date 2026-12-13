import Foundation

/// The composer's text read into the block structure of the desktop's Markdown syntax tree, for what its live
/// rendering (`LiveMarkdown`) and its list and quote editing (`MarkdownLists`) both need. The parser
/// (`MarkdownTree+Parser.swift`) ports the block rules of `@lezer/markdown` as the desktop's editor configures it
/// (CommonMark with GFM's tables and task items): quotes, bullet and ordered lists and their items, and the leaf blocks
/// (paragraphs, lazily continued too, indented and fenced code, ATX and setext headings, thematic breaks, tables, task
/// items), with their marks, each node at the offsets the desktop's tree gives it. Not ported: HTML blocks and link
/// reference definitions, read as paragraphs, a table's rows and cells, and the inline elements, which `MarkdownInline`
/// reads within each leaf. Offsets count UTF-16 units, as the editor's text storage does; columns count a tab to the next multiple
/// of four, as the parser does.
struct MarkdownTree {
  /// What a node is (`@lezer/markdown`'s node names).
  enum Kind: Equatable, Sendable {
    case document, blockquote, bulletList, orderedList, listItem
    case paragraph, task, table, fencedCode, codeBlock, heading(Int), setextHeading(Int), rule
    case quoteMark, listMark, headerMark, codeMark, taskMarker

    var isList: Bool { self == .bulletList || self == .orderedList }
  }

  struct Node: Sendable {
    var kind: Kind
    var from: Int
    var to: Int
    var parent: Int?
    /// Its children, in the text's order: they do not overlap.
    var children: [Int] = []
    /// Where it is among its parent's children.
    var index = 0
  }

  static let root = 0

  let string: NSString
  /// The nodes, the document first, each child after its parent.
  let nodes: [Node]
  /// The text's lines, without their line breaks.
  let lines: [NSRange]

  /// The tree of `string`.
  init(_ string: NSString) {
    let parser = Parser(string)
    parser.run()
    self.string = string
    nodes = parser.nodes
    lines = parser.lines
  }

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

  /// The position among `node`'s children of the last one starting before `offset`, or at it where `inclusive`; nil
  /// where none does.
  func lastChild(of node: Int, startingBefore offset: Int, inclusive: Bool = false) -> Int? {
    let children = nodes[node].children
    var low = 0
    var high = children.count
    while low < high {
      let middle = (low + high) / 2
      let from = nodes[children[middle]].from
      if from < offset || (inclusive && from == offset) { low = middle + 1 } else { high = middle }
    }
    return low > 0 ? low - 1 : nil
  }

  /// The innermost node at `offset` (CodeMirror's `resolveInner`): one that ends there counts for `side` -1, one that
  /// starts there for `side` 1, neither for 0.
  func resolveInner(_ offset: Int, side: Int = 0) -> Int {
    var node = MarkdownTree.root
    while let index = lastChild(of: node, startingBefore: offset, inclusive: side > 0) {
      let child = nodes[node].children[index]
      let to = nodes[child].to
      guard side < 0 ? to >= offset : to > offset else { break }
      node = child
    }
    return node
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
    let children = nodes[node].children
    let start = after.map { nodes[$0].index + 1 } ?? 0
    return children[min(start, children.count)...].first { nodes[$0].kind == kind }
  }

  /// The sibling after or before `node` among its parent's children.
  func nextSibling(_ node: Int) -> Int? {
    guard let parent = nodes[node].parent else { return nil }
    let children = nodes[parent].children
    let index = nodes[node].index + 1
    return index < children.count ? children[index] : nil
  }

  func previousSibling(_ node: Int) -> Int? {
    guard let parent = nodes[node].parent, nodes[node].index > 0 else { return nil }
    return nodes[parent].children[nodes[node].index - 1]
  }

  /// Every node of `kind`, in the text's order.
  func all(_ kind: Kind) -> [Int] {
    nodes.indices.filter { nodes[$0].kind == kind }.sorted { nodes[$0].from < nodes[$1].from }
  }

  /// The quote and list item marks starting on the line `range`, in order (the desktop's `lineMarks`): none of the
  /// text of code that looks like them.
  func marks(on range: NSRange) -> [Int] {
    var marks: [Int] = []
    func collect(_ node: Int) {
      let children = nodes[node].children
      var index = lastChild(of: node, startingBefore: range.location, inclusive: false) ?? 0
      while index < children.count, nodes[children[index]].from <= NSMaxRange(range) {
        let child = children[index]
        let item = nodes[child]
        if (item.kind == .quoteMark || item.kind == .listMark) && item.from >= range.location {
          marks.append(child)
        } else if item.to >= range.location {
          collect(child)
        }
        index += 1
      }
    }
    collect(MarkdownTree.root)
    return marks.sorted { nodes[$0].from < nodes[$1].from }
  }

  /// The nearest ancestor of `node` (itself included) of `kind`.
  func ancestor(_ node: Int, _ kind: Kind) -> Int? { path(from: node).first { nodes[$0].kind == kind } }

  /// Where a quote's mark stops showing (`leadingMarks.ts`'s `quoteMarkEnd`): after the space typed after it, at its
  /// end before the line's text or another mark with a space, else at its end only on a later line of its quote.
  /// Nil while it reads as typed: with nothing after it on its quote's first line, just typed.
  func quoteMarkEnd(_ mark: Int) -> Int? {
    let to = nodes[mark].to
    let line = self.line(at: to)
    let rest = string.substring(with: NSRange(location: to, length: NSMaxRange(line) - to))
    if rest.hasPrefix(" ") { return to + 1 }
    if rest.contains(where: { $0 != ">" && !$0.isJavaScriptSpace }) || rest.contains("> ") { return to }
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

  /// The ranges of `string`'s lines, without their line breaks; one empty line for empty text. A line ends at a line
  /// feed, a carriage return or the two together, as the desktop's editor splits lines: U+0085, U+2028 and U+2029,
  /// which Foundation's lines end at too, are text there.
  static func lineRanges(_ string: NSString) -> [NSRange] {
    var ranges: [NSRange] = []
    let units = [UInt16](unsafeUninitializedCapacity: string.length) { buffer, count in
      if let base = buffer.baseAddress {
        string.getCharacters(base, range: NSRange(location: 0, length: string.length))
      }
      count = string.length
    }
    var start = 0
    var at = 0
    while at < units.count {
      let character = units[at]
      guard character == 0x0A || character == 0x0D else {
        at += 1
        continue
      }
      ranges.append(NSRange(location: start, length: at - start))
      at += character == 0x0D && at + 1 < units.count && units[at + 1] == 0x0A ? 2 : 1
      start = at
    }
    if start < string.length { ranges.append(NSRange(location: start, length: string.length - start)) }
    if string.length == 0 || string.hasSuffix("\n") || string.hasSuffix("\r") {
      ranges.append(NSRange(location: string.length, length: 0))
    }
    return ranges
  }
}

/// JavaScript's whitespace (`\s`, `trim`), which the desktop's patterns read. ICU's `\s` and Swift's `isWhitespace`
/// take in U+0085 and leave out U+FEFF, the other way round, so the ports spell it out; they spell out `[0-9]` for `\d`
/// (ICU's takes in every script's digits) and `\z` for `$` (ICU's also matches before a last line break) too.
enum JavaScriptSpace {
  /// The members, for a bracket expression.
  static let members = #"\t\n\u000B\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF"#

  static func contains(_ unit: UInt16) -> Bool {
    switch unit {
    case 0x09...0x0D, 0x20, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF: true
    default: false
    }
  }
}

extension Character {
  /// Whether this is one of JavaScript's whitespace characters (`JavaScriptSpace`).
  var isJavaScriptSpace: Bool { utf16.count == 1 && JavaScriptSpace.contains(utf16.first!) }
}

extension NSRegularExpression {
  /// A fixed pattern of the composer's Markdown, which always compiles.
  static func fixed(_ pattern: String) -> NSRegularExpression {
    // swift-format-ignore: NeverUseForceTry
    try! NSRegularExpression(pattern: pattern)
  }

  /// The first match in the whole of `text`.
  func firstMatch(in text: String) -> NSTextCheckingResult? {
    firstMatch(in: text, range: NSRange(location: 0, length: (text as NSString).length))
  }
}
