import Foundation

/// The small set of Markdown a short text of a question or a report may use (a label, an option's description, a table's
/// cell): bold, italic, strikethrough, inline code and links, and, in a text of several lines, line breaks and lists. A
/// port of the desktop's `packages/ui/src/format/textMarkdown.ts` over the composer's parsers (`MarkdownInline`,
/// `MarkdownTree`), held to it by a case table both run (`apps/ios/scripts/text-markdown-cases.json`). The rules are in
/// `docs/product/text-markdown.md`. The description of a question or a field takes more of it (`description(_:)`).
public enum TextMarkdown {
  public indirect enum Inline: Equatable, Sendable {
    case text(String)
    case code(String)
    case strong([Inline])
    case emphasis([Inline])
    case strike([Inline])
    /// `href` is the address as written, nil where it is none the system may open: the link is its text alone.
    case link(href: String?, [Inline])
    /// An image of a description: `source` is nil unless it is embedded in the text (`data:image/…`), the only one drawn.
    case image(description: String, source: String?)
    /// A formula of a description, without its dollars.
    case formula(String)
    /// The box of a description's task.
    case checked(Bool)
  }

  /// `gap`: one or more blank lines are written before this block; on the first block of a list's item, before the item.
  public enum Block: Equatable, Sendable {
    case text([Inline], gap: Bool)
    /// `start` is the first number of an ordered list, nil in a bulleted one.
    case list([[Block]], start: Int?, gap: Bool)
    // The rest are a description's alone.
    case heading(level: Int, [Inline], gap: Bool)
    case quote([Block], gap: Bool)
    case code(String, language: String?, gap: Bool)
    case formula(String, gap: Bool)
    /// `rows` starts with the header, and each has a cell for every column of `alignment`.
    case table(rows: [[[Inline]]], alignment: [ColumnAlignment?], gap: Bool)
    case rule(gap: Bool)

    public internal(set) var gap: Bool {
      get {
        switch self {
        case .text(_, let gap), .list(_, _, let gap), .heading(_, _, let gap), .quote(_, let gap), .code(_, _, let gap),
          .formula(_, let gap), .table(_, _, let gap), .rule(let gap):
          gap
        }
      }
      set {
        switch self {
        case .text(let nodes, _): self = .text(nodes, gap: newValue)
        case .list(let items, let start, _): self = .list(items, start: start, gap: newValue)
        case .heading(let level, let nodes, _): self = .heading(level: level, nodes, gap: newValue)
        case .quote(let blocks, _): self = .quote(blocks, gap: newValue)
        case .code(let text, let language, _): self = .code(text, language: language, gap: newValue)
        case .formula(let source, _): self = .formula(source, gap: newValue)
        case .table(let rows, let alignment, _): self = .table(rows: rows, alignment: alignment, gap: newValue)
        case .rule: self = .rule(gap: newValue)
        }
      }
    }

    /// Whether the block stands apart from its neighbours though no blank line is written.
    var standsApart: Bool {
      switch self {
      case .text, .list: false
      default: true
      }
    }
  }

  public enum ColumnAlignment: Sendable {
    case left, center, right
  }

  /// The inline Markdown of `text`, for a place of one line: no block is read, and a line break is a space.
  public static func inline(_ text: String) -> [Inline] {
    inlineKeepingBreaks(
      lineBreak.stringByReplacingMatches(
        in: text, range: NSRange(location: 0, length: text.utf16.count), withTemplate: " "))
  }

  private static let lineBreak = NSRegularExpression.fixed(#"[ \t]*[\r\n][ \t\r\n]*"#)

  /// The inline Markdown of `text`, its line breaks kept.
  static func inlineKeepingBreaks(_ text: String) -> [Inline] {
    guard text.utf16.contains(where: isMark) else { return text.isEmpty ? [] : [.text(text)] }
    let units = Array(text.utf16)
    return TextMarkdownReader(units).nodes(
      MarkdownInline.parse(units, offset: 0, rules: .shortText), from: 0, to: units.count)
  }

  /// The Markdown of `text`, for a place that shows several lines: its line breaks are kept, and its lists read.
  public static func blocks(_ text: String) -> [Block] {
    let units = trimmed(text)
    let tree = MarkdownTree(NSString(characters: units, length: units.count), rules: .shortText)
    return TextMarkdownBlockReader(units: units, tree: tree).blocks(tree[MarkdownTree.root].children)
  }

  /// The text the block parser reads: its line breaks as `\n`, without the blank lines around it.
  static func trimmed(_ text: String) -> [UInt16] {
    var units = Array(
      text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n").utf16)
    var start = 0
    for (index, unit) in units.enumerated() {
      if unit == 10 { start = index + 1 } else if unit != 32 && unit != 9 { break }
    }
    units.removeFirst(start)
    while let last = units.last, JavaScriptSpace.contains(last) { units.removeLast() }
    return units
  }

  /// What `nodes` read as with no styles.
  public static func plain(_ nodes: [Inline]) -> String {
    nodes.map { node in
      switch node {
      case .text(let text), .code(let text): text
      case .strong(let children), .emphasis(let children), .strike(let children), .link(_, let children):
        plain(children)
      case .image(let description, _): description
      case .formula(let source): "$\(source)$"
      case .checked(let checked): box(checked)
      }
    }.joined()
  }

  /// `text` of one line without its Markdown marks, for a name or a string another view draws.
  public static func withoutMarks(_ text: String) -> String { plain(inline(text)) }

  /// `withoutMarks` for a string that may be drawn on several lines (a text area's prompt, a chart's label).
  public static func linesWithoutInlineMarks(_ text: String) -> String { plain(inlineKeepingBreaks(text)) }

  /// `text` of several lines without its Markdown marks, each list item on a line after its bullet or number.
  public static func linesWithoutMarks(_ text: String) -> String { lines(blocks(text)) }

  /// The address a link's `href` opens.
  public static func address(_ href: String) -> URL? { ViewerAddress.openable(href) }

  /// The marker of the item at `index` of a list.
  public static func marker(_ start: Int?, _ index: Int) -> String { start.map { "\($0 + index)." } ?? "•" }

  /// How a task's box is written.
  public static func box(_ checked: Bool) -> String { checked ? "\u{2611}" : "\u{2610}" }

  static func lines(_ blocks: [Block]) -> String {
    var result = ""
    for block in blocks {
      if case .rule = block { continue }
      if !result.isEmpty { result += block.gap ? "\n\n" : "\n" }
      switch block {
      case .text(let nodes, _), .heading(_, let nodes, _): result += plain(nodes)
      case .quote(let blocks, _): result += lines(blocks)
      case .code(let text, _, _): result += text
      case .formula(let source, _): result += "$$\n\(source)\n$$"
      // As a table copied from a page is pasted.
      case .table(let rows, _, _): result += rows.map { $0.map(plain).joined(separator: "\t") }.joined(separator: "\n")
      case .rule: break
      case .list(let items, let start, _):
        for (place, item) in items.enumerated() {
          if place > 0 { result += item.first?.gap == true ? "\n\n" : "\n" }
          // A task's box is its marker.
          result += isTask(item) ? lines(item) : "\(marker(start, place)) \(lines(item))"
        }
      }
    }
    return result
  }

  public static func isTask(_ item: [Block]) -> Bool {
    if case .text(let nodes, _)? = item.first, case .checked? = nodes.first { true } else { false }
  }

  private static func isMark(_ unit: UInt16) -> Bool {
    switch unit {
    case 42, 95, 126, 96, 91, 60: true  // * _ ~ ` [ <
    default: false
    }
  }

  /// Appends `node`, joining a text to the one before it.
  static func push(_ node: Inline, to nodes: inout [Inline]) {
    guard case .text(let text) = node else {
      nodes.append(node)
      return
    }
    if text.isEmpty { return }
    if case .text(let last)? = nodes.last {
      nodes[nodes.count - 1] = .text(last + text)
    } else {
      nodes.append(node)
    }
  }
}

/// Reads the inline elements of one text into its nodes; what is not drawn stays as written.
struct TextMarkdownReader {
  let units: [UInt16]
  /// What the links by reference of a description lead to; nil for a short text.
  let definitions: TextMarkdownDefinitions?
  /// How many elements this one is in. More than `deepest` would run out of stack: a deeper one stays as written.
  private var depth = 0
  private static let deepest = 32

  private var deeper: Self {
    var reader = self
    reader.depth += 1
    return reader
  }

  init(_ units: [UInt16], definitions: TextMarkdownDefinitions? = nil) {
    self.units = units
    self.definitions = definitions
  }

  /// Nodes read one after another. A description's text is held until it ends, since an address standing alone in it may
  /// take in characters written as an escape or an entity.
  private struct Output {
    let links: Bool
    var nodes: [TextMarkdown.Inline] = []
    private var text = ""

    init(links: Bool) { self.links = links }

    mutating func add(_ text: String) { self.text += text }
    /// Takes back `text`, the last added.
    mutating func takeBack(_ text: String) { self.text.unicodeScalars.removeLast(text.unicodeScalars.count) }
    /// Text that no address is looked for in.
    mutating func addWritten(_ text: String) { add(.text(text)) }

    mutating func add(_ node: TextMarkdown.Inline) {
      flush()
      TextMarkdown.push(node, to: &nodes)
    }

    mutating func flush() {
      for node in links ? DescriptionAddress.link(text) : [.text(text)] { TextMarkdown.push(node, to: &nodes) }
      text = ""
    }
  }

  private func slice(_ from: Int, _ to: Int) -> String { String(decoding: units[from..<max(from, to)], as: UTF16.self) }

  /// The code or formula from `from` to `to`, without the space or line break that keeps it off its marks on both sides.
  private func unpadded(_ from: Int, _ to: Int) -> String {
    let code = units[from..<max(from, to)]
    func isBlank(_ unit: UInt16?) -> Bool { unit == 32 || unit == 10 }
    let padded = code.count > 2 && isBlank(code.first) && isBlank(code.last) && !code.allSatisfy(isBlank)
    return String(decoding: padded ? code.dropFirst().dropLast() : code, as: UTF16.self)
  }

  /// `inLink`: the nodes are a link's, in which no other starts.
  func nodes(_ elements: [MarkdownInline.Element], from: Int, to: Int, inLink: Bool = false) -> [TextMarkdown.Inline] {
    var output = Output(links: definitions != nil && !inLink)
    read(elements, from: from, to: to, into: &output)
    output.flush()
    return output.nodes
  }

  private func read(_ elements: [MarkdownInline.Element], from: Int, to: Int, into output: inout Output) {
    var at = from
    for element in elements where element.from >= at && element.to <= to {
      let before = slice(at, element.from)
      output.add(before)
      if draw(element, into: &output) { at = element.to } else { output.takeBack(before) }
    }
    output.add(slice(at, to))
  }

  /// Adds what `element` is drawn as; false, with nothing added, where it is left as it was written.
  private func draw(_ element: MarkdownInline.Element, into output: inout Output) -> Bool {
    let children = element.children
    if depth >= Self.deepest, !children.isEmpty { return false }
    switch element.kind {
    case .emphasis, .strongEmphasis, .strikethrough:
      guard let start = children.first?.to, let end = children.last?.from else { return false }
      // `__init__` and `_private_` are names.
      if units[element.from] == 95, start < end, units[start..<end].allSatisfy(Self.isWord) { return false }
      let content = deeper.nodes(Array(children.dropFirst().dropLast()), from: start, to: end, inLink: !output.links)
      switch element.kind {
      case .emphasis: output.add(.emphasis(content))
      case .strongEmphasis: output.add(.strong(content))
      default: output.add(.strike(content))
      }
    case .inlineCode:
      // Three or more are a code block's fence, which a description reads as one where it is.
      guard children.count == 2, definitions != nil || children[0].to - element.from <= 2 else { return false }
      output.add(.code(unpadded(children[0].to, children[1].from).replacingOccurrences(of: "\n", with: " ")))
    case .autolink:
      let address = slice(element.from + 1, element.to - 1)
      let href = address.contains(":") ? address : "mailto:" + address
      if ViewerAddress.openable(href) != nil {
        output.add(.link(href: written(href), [.text(address)]))
      } else {
        guard definitions != nil else { return false }
        output.addWritten(slice(element.from, element.to))
      }
    case .link:
      return link(element, into: &output)
    default:
      return definitions != nil && drawInDescription(element, into: &output)
    }
    return true
  }

  /// What a description draws and a short text leaves as it was written.
  private func drawInDescription(_ element: MarkdownInline.Element, into output: inout Output) -> Bool {
    switch element.kind {
    case .escape: output.add(slice(element.from + 1, element.to))
    case .entity: output.add(MarkdownEntity.decoded(slice(element.from, element.to)))
    case .hardBreak: output.add("\n")
    case .htmlTag, .comment, .processingInstruction: output.addWritten(slice(element.from, element.to))
    case .formula:
      let marks = units[element.from + 1] == 36 ? 2 : 1
      output.add(.formula(unpadded(element.from + marks, element.to - marks)))
    case .image:
      guard let (start, end) = label(element) else { return false }
      let source: String
      if let url = url(element) {
        source = address(url)
      } else if let definition = definition(element) {
        source = definition
      } else {
        return false
      }
      let content = deeper.nodes(
        element.children.filter { $0.from >= start && $0.to <= end }, from: start, to: end, inLink: true)
      output.add(
        .image(description: TextMarkdown.plain(content), source: ReportImages.isEmbedded(source) ? source : nil))
    default: return false
    }
    return true
  }

  /// Where the text in a link's or an image's brackets starts and ends.
  private func label(_ element: MarkdownInline.Element) -> (Int, Int)? {
    let marks = element.children.filter { $0.kind == .linkMark }
    return marks.count >= 2 ? (marks[0].to, marks[1].from) : nil
  }

  /// The address in a link's or an image's round brackets.
  private func url(_ element: MarkdownInline.Element) -> MarkdownInline.Element? {
    guard let (_, end) = label(element) else { return nil }
    return element.children.first { $0.kind == .url && $0.from > end }
  }

  /// The address a description defines for the reference `element` is (`[a][b]`, `[b][]`, `[b]`), noting that it is used.
  private func definition(_ element: MarkdownInline.Element) -> String? {
    guard let definitions, let (start, end) = label(element) else { return nil }
    var name = slice(start, end)
    if let label = element.children.first(where: { $0.kind == .linkLabel }), label.to - label.from > 2 {
      name = slice(label.from + 1, label.to - 1)
    } else if element.to > end + 1, units[end + 1] != 91 {
      return nil
    }
    return definitions.use(name)
  }

  private func written(_ href: String) -> String { definitions == nil ? href : DescriptionAddress.encoded(href) }

  private func link(_ element: MarkdownInline.Element, into output: inout Output) -> Bool {
    guard let (start, end) = label(element) else { return false }
    let children = element.children.filter { $0.from >= start && $0.to <= end }
    let url = url(element)
    let empty = start == end
    if let url, !empty || definitions != nil {
      let content = deeper.nodes(children, from: start, to: end, inLink: true)
      let href = address(url)
      if ViewerAddress.openable(href) != nil {
        output.add(.link(href: written(href), content))
        return true
      }
      // `items[0](x)` is code, not a link.
      if element.from == 0 || !(Self.isWord(units[element.from - 1]) || [41, 93].contains(units[element.from - 1])) {
        output.add(.link(href: nil, content))
        return true
      }
    }
    if url != nil { return false }
    if let href = definition(element), DescriptionAddress.opens(href) {
      let content = deeper.nodes(children, from: start, to: end, inLink: true)
      output.add(.link(href: ViewerAddress.openable(href) == nil ? nil : written(href), content))
      return true
    }
    // Brackets alone: their content is still read.
    output.add(slice(element.from, start))
    deeper.read(children, from: start, to: end, into: &output)
    output.add(slice(end, element.to))
    return true
  }

  /// A link's address, out of its angle brackets and with its backslash escapes undone.
  private func address(_ url: MarkdownInline.Element) -> String { address(from: url.from, to: url.to) }

  func address(from: Int, to: Int) -> String {
    var written = units[from..<to]
    if written.count >= 2, written.first == 60, written.last == 62 { written = written.dropFirst().dropLast() }
    var result: [UInt16] = []
    var escaped = false
    for unit in written {
      if escaped {
        if !Self.isASCIIPunctuation(unit) { result.append(92) }
        result.append(unit)
        escaped = false
      } else if unit == 92 {
        escaped = true
      } else {
        result.append(unit)
      }
    }
    if escaped { result.append(92) }
    let address = String(decoding: result, as: UTF16.self)
    return definitions == nil ? address : MarkdownEntity.decodingAll(address)
  }

  private static func isWord(_ unit: UInt16) -> Bool {
    (48...57).contains(unit) || (65...90).contains(unit) || (97...122).contains(unit) || unit == 95
  }

  private static func isASCIIPunctuation(_ unit: UInt16) -> Bool {
    (33...47).contains(unit) || (58...64).contains(unit) || (91...96).contains(unit) || (123...126).contains(unit)
  }
}

/// Reads the blocks of a text: its lists, and everything else as text.
struct TextMarkdownBlockReader {
  let units: [UInt16]
  let tree: MarkdownTree

  /// `before`: where the item before the one whose blocks these are ends.
  func blocks(_ nodes: [Int], before: Int? = nil) -> [TextMarkdown.Block] {
    var blocks: [TextMarkdown.Block] = []
    var end = before
    for index in nodes {
      let node = tree[index]
      let gap = end.map { hasBlankLine($0, node.from) } ?? false
      end = node.to
      if node.kind.isList && isList(node) {
        let items = node.children.enumerated().map { place, item in
          self.blocks(
            Array(tree[item].children.dropFirst()), before: place == 0 ? nil : tree[node.children[place - 1]].to)
        }
        blocks.append(.list(items, start: number(tree[node.children[0]]), gap: gap))
        continue
      }
      let written = lines(node, all: !node.kind.isList && !isAsWritten(node.kind))
      let content: [TextMarkdown.Inline] =
        isAsWritten(node.kind) ? [.text(written)] : TextMarkdown.inlineKeepingBreaks(written)
      guard !gap, case .text(var text, let apart)? = blocks.last else {
        blocks.append(.text(content, gap: gap))
        continue
      }
      TextMarkdown.push(.text("\n"), to: &text)
      for node in content { TextMarkdown.push(node, to: &text) }
      blocks[blocks.count - 1] = .text(text, gap: apart)
    }
    return blocks
  }

  private func isAsWritten(_ kind: MarkdownTree.Kind) -> Bool {
    switch kind {
    case .heading, .setextHeading, .table, .fencedCode, .codeBlock, .blockquote, .rule: true
    default: false
    }
  }

  /// `inQuote`: a line with the mark of a quote alone is blank too.
  func hasBlankLine(_ from: Int, _ to: Int, inQuote: Bool = false) -> Bool {
    var broken = false
    for unit in units[from..<max(from, to)] {
      if unit == 10 {
        if broken { return true }
        broken = true
      } else if unit != 32 && unit != 9 && !(inQuote && unit == 62) {
        broken = false
      }
    }
    return false
  }

  /// The text of `node` with the indentation its later lines have for its place taken off: all of it in a paragraph,
  /// and in what stays as written only as much as its first line has.
  private func lines(_ node: MarkdownTree.Node, all: Bool) -> String {
    let indent = all ? Int.max : node.from - tree.line(at: node.from).location
    var result: [UInt16] = []
    var skipped = Int.max
    for unit in units[node.from..<node.to] {
      if (unit == 32 || unit == 9) && skipped < indent {
        skipped += 1
        continue
      }
      result.append(unit)
      skipped = unit == 10 ? 0 : Int.max
    }
    while let last = result.last, JavaScriptSpace.contains(last) { result.removeLast() }
    return String(decoding: result, as: UTF16.self)
  }

  /// What an item is written with, from its mark: its range may start with its indentation.
  private func marked(_ item: MarkdownTree.Node) -> ArraySlice<UInt16> {
    units[item.from..<item.to].drop(while: JavaScriptSpace.contains)
  }

  /// The number an ordered list's item is written with; nil for a bullet.
  func number(_ item: MarkdownTree.Node) -> Int? {
    Int(String(decoding: marked(item).prefix { (48...57).contains($0) }, as: UTF16.self))
  }

  /// Whether what the parser reads as a list was meant as one. A list of one item often is not: a year (`2026. `), a
  /// negative number (`- 5`), a footnote's asterisk. Nor are numbers that are not a sequence, such as dates
  /// (`24. Dezember`, `31. Dezember`), which drawn as a list would change. A list's text reads the same as it was
  /// written, so doubt leaves it so.
  func isList(_ list: MarkdownTree.Node) -> Bool {
    let items = list.children.map { tree[$0] }
    guard let first = items.first, items.contains(where: { $0.children.count > 1 }) else { return false }
    if let start = number(first) {
      let numbers = items.map(number)
      let counts = numbers.enumerated().allSatisfy { $1 == start + $0 } || numbers.allSatisfy { $0 == 1 }
      return start <= 999 && counts && (items.count > 1 || start == 1)
    }
    if items.count > 1 { return true }
    let item = marked(first)
    let content = item.dropFirst().first { !JavaScriptSpace.contains($0) }
    return item.first == 45 && content.map { !(48...57).contains($0) } ?? false
  }
}
