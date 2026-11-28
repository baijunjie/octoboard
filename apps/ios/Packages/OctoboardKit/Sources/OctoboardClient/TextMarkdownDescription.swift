import Foundation

// The description of a question or a field: whole Markdown, a port of what the desktop's
// `packages/ui/src/viewer/markdown/descriptionSyntax.ts` and `documentPlugins.ts` make of one, held to them by the same
// case table as `TextMarkdown`. The rules are in the "Descriptions" section of `docs/product/text-markdown.md`.

extension TextMarkdown {
  /// The Markdown of a question's or a field's description. Footnotes stay as written, as in the app's documents.
  public static func description(_ text: String) -> [Block] {
    if let kept = descriptions.object(forKey: text as NSString) { return kept.blocks }
    let blocks = readDescription(text)
    descriptions.setObject(ReadDescription(blocks), forKey: text as NSString, cost: text.utf16.count)
    return blocks
  }

  /// The descriptions read lately: a view asks for its own on every update, and one with an image in it is long.
  nonisolated(unsafe) private static let descriptions = {
    let cache = NSCache<NSString, ReadDescription>()
    cache.countLimit = 64
    cache.totalCostLimit = 8_000_000
    return cache
  }()

  private final class ReadDescription {
    let blocks: [Block]
    init(_ blocks: [Block]) { self.blocks = blocks }
  }

  private static func readDescription(_ text: String) -> [Block] {
    let units = trimmed(text)
    let tree = MarkdownTree(NSString(characters: units, length: units.count), rules: .description)
    let definitions = TextMarkdownDefinitions()
    let reader = DescriptionReader(
      units: units, tree: tree, base: TextMarkdownBlockReader(units: units, tree: tree), definitions: definitions)
    for index in tree.nodes.indices { reader.define(index) }
    let blocks = reader.blocks(tree[MarkdownTree.root].children)
    guard !definitions.isEmpty else { return blocks }
    // A definition is hidden only where something uses it, which may come after it.
    definitions.settled = true
    return reader.blocks(tree[MarkdownTree.root].children)
  }

  /// A description as it reads, without its Markdown marks: a table's cells are set apart by tabs.
  public static func descriptionWithoutMarks(_ text: String) -> String { lines(description(text)) }
}

/// The definitions of a description (`[a]: https://…`), and which of them its links and images use.
final class TextMarkdownDefinitions {
  private var addresses: [String: String] = [:]
  private var used: Set<String> = []
  /// Whether the whole text has been read, so that `used` holds every one that is.
  var settled = false

  var isEmpty: Bool { addresses.isEmpty }

  func define(_ name: String, as address: String) {
    let name = Self.key(name)
    if addresses[name] == nil { addresses[name] = address }
  }

  func use(_ name: String) -> String? {
    let name = Self.key(name)
    guard let address = addresses[name] else { return nil }
    used.insert(name)
    return address
  }

  /// Whether the definition is not shown: something uses it, and it leads somewhere.
  func isHidden(_ name: String, address: String) -> Bool {
    settled && used.contains(Self.key(name)) && DescriptionAddress.opens(address)
  }

  private static func key(_ name: String) -> String {
    name.split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased().uppercased()
  }
}

private struct DescriptionReader {
  let units: [UInt16]
  let tree: MarkdownTree
  let base: TextMarkdownBlockReader
  let definitions: TextMarkdownDefinitions

  // MARK: Blocks

  /// `before`: where the item before the one whose blocks these are ends.
  func blocks(_ nodes: [Int], before: Int? = nil) -> [TextMarkdown.Block] {
    var output = Blocks()
    output.end = before
    add(nodes, to: &output)
    return output.blocks
  }

  private struct Blocks {
    var blocks: [TextMarkdown.Block] = []
    /// Where the last block ends.
    var end: Int?
  }

  private func add(_ nodes: [Int], to output: inout Blocks) {
    for index in nodes {
      let node = tree[index]
      switch node.kind {
      case .quoteMark, .listMark: continue
      case .bulletList, .orderedList: addList(node, to: &output)
      case .paragraph: addParagraph(index, to: &output)
      case .task:
        let marker = tree.child(index, .taskMarker).map { tree[$0] }
        let start = marker?.to ?? node.from
        let checked = marker.map { units[$0.from + 1] != 32 } ?? false
        addText([.checked(checked)] + inline(content(index, from: start)), of: node, to: &output)
      case .heading(let level): append(node, .heading(level: level, inline(heading(index)), gap: false), to: &output)
      case .setextHeading(let level):
        // A line of one or two dashes under a text is a value left out, not a heading's rule.
        let mark = tree.child(index, .headerMark).map { tree[$0] }
        let (found, rest) = definitions(in: content(index, to: mark?.from))
        if let mark, !found.isEmpty, rest.isEmpty {
          // Without a text the line makes no heading.
          let isRule = units[mark.from] == 45 && mark.to - mark.from > 2
          var definitions = node
          definitions.to = mark.from
          addDefinitions(found, rest: isRule ? "" : slice(mark.from, mark.to), of: definitions, to: &output)
          if isRule {
            var rule = node
            rule.from = mark.from
            append(rule, .rule(gap: false), to: &output)
          }
        } else if let mark, mark.to - mark.from < 3 {
          if !found.isEmpty { addDefinitions(found, rest: "", of: node, to: &output) }
          var text = inline(rest)
          TextMarkdown.push(.text("\n" + slice(mark.from, mark.to)), to: &text)
          var after = node
          if !found.isEmpty { after.from = output.end ?? node.from }
          addText(text, of: after, to: &output)
        } else {
          if !found.isEmpty { addDefinitions(found, rest: "", of: node, to: &output) }
          append(node, .heading(level: level, inline(rest), gap: false), to: &output)
        }
      case .blockquote: append(node, .quote(blocks(node.children), gap: false), to: &output)
      case .rule: append(node, .rule(gap: false), to: &output)
      case .codeBlock: append(node, .code(code(index).joined(separator: "\n"), language: nil, gap: false), to: &output)
      case .fencedCode, .formula:
        var lines = code(index)
        let opening = lines.removeFirst()
        if node.children.filter({ tree[$0].kind == .codeMark }).count == (node.kind == .formula ? 1 : 2) {
          lines.removeLast()
        }
        let text = lines.joined(separator: "\n")
        if node.kind == .formula {
          append(node, .formula(text, gap: false), to: &output)
        } else {
          let info = opening.drop { $0 == opening.first }.split(whereSeparator: \.isWhitespace).first
          append(node, .code(text, language: info.map(String.init), gap: false), to: &output)
        }
      case .table: append(node, table(index), to: &output)
      case .document, .listItem, .headerMark, .codeMark, .taskMarker: break
      }
    }
  }

  private func isApart(_ node: MarkdownTree.Node, from end: Int?) -> Bool {
    end.map { base.hasBlankLine($0, node.from, inQuote: true) } ?? false
  }

  /// Adds `block`, which `node` is, with the gap it has where it stands.
  private func append(_ node: MarkdownTree.Node, _ block: TextMarkdown.Block, to output: inout Blocks) {
    var block = block
    block.gap =
      isApart(node, from: output.end) || output.blocks.last.map { $0.standsApart || block.standsApart } ?? false
    output.blocks.append(block)
    output.end = node.to
  }

  /// Adds the text of `node`, to the text before it where no blank line is between them.
  private func addText(_ text: [TextMarkdown.Inline], of node: MarkdownTree.Node, to output: inout Blocks) {
    if !isApart(node, from: output.end), case .text(var last, let gap)? = output.blocks.last {
      TextMarkdown.push(.text("\n"), to: &last)
      for node in text { TextMarkdown.push(node, to: &last) }
      output.blocks[output.blocks.count - 1] = .text(last, gap: gap)
      output.end = node.to
    } else {
      append(node, .text(text, gap: false), to: &output)
    }
  }

  private func addList(_ node: MarkdownTree.Node, to output: inout Blocks) {
    if base.isList(node) {
      var before: Int?
      let items = node.children.filter { tree[$0].kind == .listItem }.map { item in
        defer { before = tree[item].to }
        let blocks = blocks(tree[item].children, before: before)
        return blocks.isEmpty ? [.text([], gap: isApart(tree[item], from: before))] : blocks
      }
      append(node, .list(items, start: base.number(tree[node.children[0]]), gap: false), to: &output)
      return
    }
    // What only looks like a list is the text it was written as, each item's blocks after its mark.
    for item in node.children where tree[item].kind == .listItem {
      let children = tree[item].children.filter { tree[$0].kind != .quoteMark }
      guard let mark = children.first.map({ tree[$0] }) else { continue }
      guard children.count > 1 else {
        addText([.text(slice(mark.from, mark.to))], of: mark, to: &output)
        continue
      }
      let first = tree[children[1]]
      switch first.kind {
      case .paragraph, .task:
        let start = first.kind == .task ? tree.child(children[1], .taskMarker).map { tree[$0].to } : nil
        addText(
          [.text(slice(mark.from, start ?? first.from))], inline(content(children[1], from: start)),
          of: first, from: mark.from, to: &output)
      case .bulletList, .orderedList:
        // Marks one after another (`* *`) are one text.
        let nested = blocks([children[1]])
        let isBeside = !base.isList(first) && tree.lineIndex(at: mark.from) == tree.lineIndex(at: first.from)
        if isBeside, case .text(let text, _)? = nested.first {
          addText([.text(slice(mark.from, first.from))], text, of: first, from: mark.from, to: &output)
          output.blocks += nested.dropFirst()
        } else {
          addText([.text(slice(mark.from, mark.to))], of: mark, to: &output)
          let end = output.end
          for (index, block) in nested.enumerated() {
            if index == 0, case .text(let text, _) = block {
              addText(text, of: first, to: &output)
            } else {
              var block = block
              if index == 0 { block.gap = isApart(first, from: end) || block.standsApart }
              output.blocks.append(block)
            }
          }
        }
        output.end = first.to
      default:
        addText([.text(slice(mark.from, mark.to))], of: mark, to: &output)
        add([children[1]], to: &output)
      }
      add(Array(children.dropFirst(2)), to: &output)
    }
  }

  /// Adds the text of `node` after its mark, which starts at `from`.
  private func addText(
    _ mark: [TextMarkdown.Inline], _ text: [TextMarkdown.Inline], of node: MarkdownTree.Node, from: Int,
    to output: inout Blocks
  ) {
    var whole = node
    whole.from = from
    addText(text.reduce(into: mark) { TextMarkdown.push($1, to: &$0) }, of: whole, to: &output)
  }

  // MARK: Definitions

  /// `[name]: address`, and a title that is not shown, on a line that starts a paragraph.
  private static let definition = NSRegularExpression.fixed(
    #"^\[((?!\^)(?:[^\[\]\\]|\\.)+)\]:[ \t]*\n?[ \t]*(<[^<>\n]*>|[^\s<]\S*)(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^()]*\)))?[ \t]*(?:\n|\z)"#
  )

  private struct Definition {
    var name: String
    var address: String
    var written: String
  }

  /// The definitions a paragraph starts with, and its text after them.
  private func definitions(in text: String) -> ([Definition], String) {
    guard text.hasPrefix("[") else { return ([], text) }
    var rest = text as NSString
    var found: [Definition] = []
    while let match = Self.definition.firstMatch(
      in: rest as String, range: NSRange(location: 0, length: rest.length)),
      !rest.substring(with: match.range(at: 1)).allSatisfy(\.isWhitespace)
    {
      let units = Array(rest.substring(with: match.range(at: 2)).utf16)
      found.append(
        Definition(
          name: rest.substring(with: match.range(at: 1)),
          address: TextMarkdownReader(units, definitions: definitions).address(from: 0, to: units.count),
          written: rest.substring(with: match.range).trimmingCharacters(in: .whitespacesAndNewlines)))
      rest = rest.substring(from: match.range.length) as NSString
    }
    return (found, rest as String)
  }

  /// Takes down the definitions the block `index` starts with.
  func define(_ index: Int) {
    let to: Int?
    switch tree[index].kind {
    case .paragraph: to = nil
    case .setextHeading: to = tree.child(index, .headerMark).map { tree[$0].from }
    default: return
    }
    for found in definitions(in: content(index, to: to)).0 { definitions.define(found.name, as: found.address) }
  }

  private func addParagraph(_ index: Int, to output: inout Blocks) {
    let (found, rest) = definitions(in: content(index))
    if found.isEmpty {
      addText(inline(rest), of: tree[index], to: &output)
    } else {
      addDefinitions(found, rest: rest, of: tree[index], to: &output)
    }
  }

  /// Adds the definitions that are shown and the text after them, `rest`.
  private func addDefinitions(
    _ found: [Definition], rest: String, of node: MarkdownTree.Node, to output: inout Blocks
  ) {
    var nodes: [TextMarkdown.Inline] = []
    for text in found.filter({ !definitions.isHidden($0.name, address: $0.address) }).map({ [.text($0.written)] })
      + (rest.isEmpty ? [] : [inline(rest)])
    {
      if !nodes.isEmpty { TextMarkdown.push(.text("\n"), to: &nodes) }
      for node in text { TextMarkdown.push(node, to: &nodes) }
    }
    if !nodes.isEmpty { addText(nodes, of: node, to: &output) }
  }

  // MARK: Tables

  private func table(_ index: Int) -> TextMarkdown.Block {
    let lines = content(index).split(separator: "\n", omittingEmptySubsequences: false)
    let alignment = Self.cells(lines[1]).map { cell -> TextMarkdown.ColumnAlignment? in
      switch (cell.hasPrefix(":"), cell.hasSuffix(":")) {
      case (true, true): .center
      case (true, false): .left
      case (false, true): .right
      case (false, false): nil
      }
    }
    let rows = ([lines[0]] + lines.dropFirst(2)).map { line in
      let cells = Self.cells(line)
      return alignment.indices.map { $0 < cells.count ? inline(cells[$0]) : [] }
    }
    return .table(rows: rows, alignment: alignment, gap: false)
  }

  /// The cells of a table's row, a `\|` in one being its text.
  private static func cells(_ line: Substring) -> [String] {
    var cells = [""]
    var escaped = false
    for character in line {
      if character == "|", !escaped {
        cells.append("")
        continue
      }
      if character == "|" { cells[cells.count - 1].removeLast() }
      cells[cells.count - 1].append(character)
      escaped = character == "\\" && !escaped
    }
    cells = cells.map { $0.trimmingCharacters(in: .whitespaces) }
    if cells.count > 1, cells.first == "" { cells.removeFirst() }
    if cells.count > 1, cells.last == "" { cells.removeLast() }
    return cells
  }

  // MARK: Text

  private func slice(_ from: Int, _ to: Int) -> String { String(decoding: units[from..<max(from, to)], as: UTF16.self) }

  private func inline(_ text: String) -> [TextMarkdown.Inline] {
    let units = Array(text.utf16)
    return TextMarkdownReader(units, definitions: definitions).nodes(
      MarkdownInline.parse(units, offset: 0, rules: .description), from: 0, to: units.count)
  }

  private func heading(_ index: Int) -> String {
    let marks = tree[index].children.map { tree[$0] }.filter { $0.kind == .headerMark }
    return content(index, from: marks.first?.to, to: marks.count > 1 ? marks[1].from : nil)
  }

  /// The text of `node` without the marks of the quotes around it and the whitespace around its lines.
  private func content(_ index: Int, from: Int? = nil, to: Int? = nil) -> String {
    let node = tree[index]
    let quotes = node.children.map { tree[$0] }.filter { $0.kind == .quoteMark }
    let start = from ?? node.from
    let end = to ?? node.to
    var lines: [String] = []
    for line in tree.lineIndex(at: start)...tree.lineIndex(at: end) {
      let range = tree.lines[line]
      let quote = quotes.last { NSLocationInRange($0.from, range) }?.to
      let text = slice(max(range.location, start, quote ?? 0), min(NSMaxRange(range), end))
      let trimmed = text.trimmingCharacters(in: Self.blank)
      // A backslash before the space is no line break's.
      lines.append(trimmed.hasSuffix("\\") && Self.blank.contains(text.unicodeScalars.last!) ? trimmed + " " : trimmed)
    }
    if from != nil, node.kind == .task, let first = lines.first { lines[0] = " " + first }
    while to != nil, lines.last == "" { lines.removeLast() }
    return lines.joined(separator: "\n")
  }

  private static let blank = CharacterSet(charactersIn: " \t")

  /// The lines of the code block `index`, its fences included, without the marks and the indentation of what it is in.
  private func code(_ index: Int) -> [String] {
    let node = tree[index]
    let first = tree.lineIndex(at: node.from)
    var indent = 0
    return (first...tree.lineIndex(at: node.to)).map { line in
      let range = tree.lines[line]
      let quote = tree.marks(on: range).map { tree[$0] }.last { $0.kind == .quoteMark }
      var at = quote?.to ?? range.location
      if quote != nil, at < NSMaxRange(range), units[at] == 32 { at += 1 }
      if line == first {
        indent = node.from - at
        return slice(node.from, NSMaxRange(range))
      }
      var column = 0
      while at < NSMaxRange(range), column < indent, units[at] == 32 || units[at] == 9 {
        column += units[at] == 9 ? 4 - column % 4 : 1
        at += 1
      }
      return slice(at, NSMaxRange(range))
    }
  }
}

/// The addresses of a description.
enum DescriptionAddress {
  /// Whether a definition's address leads to something the app opens or draws.
  static func opens(_ address: String) -> Bool {
    ReportImages.isEmbedded(address) || ViewerAddress.openable(address) != nil
  }

  private static let url = NSRegularExpression.fixed(
    #"((?i:https?://|www(?=\.)))([-.A-Za-z0-9_]+)([^ \t\r\n]*)"#)
  /// A mail address from its `@`.
  private static let mailDomain = NSRegularExpression.fixed(#"@[-A-Za-z0-9_]+(?:\.[-A-Za-z0-9_]+)+"#)
  /// What ends an address standing alone: a letter of a script written right after it with no space, or punctuation that is
  /// not ASCII's.
  private static let end = NSRegularExpression.fixed(
    #"[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Bopomofo}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Hangul}\u00bb\u060c\u061b\u061f\u2014\u2018-\u201f\u2026\u3000-\u303f\u30fb\u30fc\uff01-\uff65]"#
  )

  /// `text` with the addresses standing alone in it as links.
  static func link(_ text: String) -> [TextMarkdown.Inline] {
    guard text.contains("@") || text.contains(".") || text.contains("://") else { return [.text(text)] }
    return linkingURLs(text).flatMap { node in
      if case .text(let text) = node { linkingMail(text) } else { [node] }
    }
  }

  private static func linkingURLs(_ text: String) -> [TextMarkdown.Inline] {
    let source = text as NSString
    let matches = url.matches(in: text, range: NSRange(location: 0, length: source.length))
    return linking(
      source,
      matches.compactMap { match in
        guard isApart(source, match.range.location) else { return nil }
        return linkedURL(source, match).map { ($0.href, NSRange(location: match.range.location, length: $0.length)) }
      })
  }

  /// Read from each `@`, back to where the name before it starts: an expression would try the name from every one of its
  /// characters, which takes too long in a long text without spaces.
  private static func linkingMail(_ text: String) -> [TextMarkdown.Inline] {
    guard text.contains("@") else { return [.text(text)] }
    let source = text as NSString
    var links: [(href: String, range: NSRange)] = []
    for match in mailDomain.matches(in: text, range: NSRange(location: 0, length: source.length)) {
      let least = links.last.map { NSMaxRange($0.range) } ?? 0
      var start = match.range.location
      var apart: Int?
      while start > least, isNameCharacter(source.character(at: start - 1)) {
        start -= 1
        if isApart(source, start) { apart = start }
      }
      guard let apart, apart < match.range.location else { continue }
      let range = NSRange(location: apart, length: NSMaxRange(match.range) - apart)
      if let href = mailHref(source, range) { links.append((href, range)) }
    }
    return linking(source, links)
  }

  private static func isNameCharacter(_ unit: UInt16) -> Bool {
    switch unit {
    case 48...57, 65...90, 97...122, 43, 45, 46, 95: true
    default: false
    }
  }

  /// `text` with each of `links`, in order, in place of its range.
  private static func linking(_ text: NSString, _ links: [(href: String, range: NSRange)]) -> [TextMarkdown.Inline] {
    var nodes: [TextMarkdown.Inline] = []
    var at = 0
    for (href, range) in links {
      if range.location > at {
        nodes.append(.text(text.substring(with: NSRange(location: at, length: range.location - at))))
      }
      nodes.append(.link(href: href, [.text(text.substring(with: range))]))
      at = NSMaxRange(range)
    }
    if at < text.length { nodes.append(.text(text.substring(from: at))) }
    return nodes
  }

  /// Whether an address may start at `at`: at the start of the text, or after whitespace or punctuation.
  private static func isApart(_ text: NSString, _ at: Int) -> Bool {
    guard at > 0 else { return true }
    let before = text.character(at: at - 1)
    return JavaScriptSpace.contains(before) || MarkdownInline.isPunctuation(before)
  }

  private static func linkedURL(_ text: NSString, _ match: NSTextCheckingResult) -> (href: String, length: Int)? {
    let isWeb = match.range(at: 1).length == 3
    let domain = (isWeb ? "www" : "") + text.substring(with: match.range(at: 2))
    guard isDomain(domain) else { return nil }
    let address = text.substring(with: match.range)
    var length = trimmedLength(address, to: (address as NSString).length)
    if let cut = end.firstMatch(in: address, range: NSRange(location: 0, length: length)) {
      length = trimmedLength(address, to: cut.range.location)
    }
    guard length > match.range(at: 1).length else { return nil }
    let shown = (address as NSString).substring(to: length)
    return (encoded((isWeb ? "http://" : "") + shown), length)
  }

  private static func mailHref(_ text: NSString, _ range: NSRange) -> String? {
    if range.location > 0, text.character(at: range.location - 1) == 47 { return nil }
    let address = text.substring(with: range)
    if let last = address.utf8.last, last == 45 || last == 95 || (48...57).contains(last) { return nil }
    return "mailto:" + address
  }

  private static func isDomain(_ domain: String) -> Bool {
    let parts = domain.split(separator: ".", omittingEmptySubsequences: false)
    return parts.count >= 2
      && parts.suffix(2).allSatisfy { part in
        part.isEmpty || (!part.contains("_") && part.contains { $0.isASCII && ($0.isLetter || $0.isNumber) })
      }
  }

  /// How much of the first `length` units of `address` is left without the punctuation at their end and the closing
  /// brackets that were not opened.
  private static func trimmedLength(_ address: String, to length: Int) -> Int {
    let units = Array(address.utf16.prefix(length))
    let trailing = Set("!\"&'),.:;<>?]}".utf16)
    var end = units.count
    var unopened = units.count { $0 == 41 } - units.count { $0 == 40 }
    while end > 0, trailing.contains(units[end - 1]) {
      if units[end - 1] == 41 {
        if unopened <= 0 { break }
        unopened -= 1
      }
      end -= 1
    }
    return end
  }

  /// `address` as the desktop writes it: what an address may not hold percent-encoded, and an encoding of its own kept.
  static func encoded(_ address: String) -> String {
    let scalars = Array(address.unicodeScalars)
    var result = ""
    for (index, scalar) in scalars.enumerated() {
      let isEscape =
        scalar == "%" && index + 2 < scalars.count
        && scalars[(index + 1)...(index + 2)].allSatisfy { $0.isASCII && CharacterSet.alphanumerics.contains($0) }
      if isEscape || allowed.contains(scalar) {
        result.unicodeScalars.append(scalar)
      } else {
        for byte in String(scalar).utf8 { result += String(format: "%%%02X", byte) }
      }
    }
    return result
  }

  private static let allowed = CharacterSet(
    charactersIn: "!#$&'()*+,-./0123456789:;=?@ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz~")
}

/// The characters HTML names (`&amp;`), by the table of the system's own Markdown parser.
enum MarkdownEntity {
  static func decoded(_ entity: String) -> String {
    let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
    guard let parsed = try? AttributedString(markdown: entity, options: options) else { return entity }
    return String(parsed.characters)
  }

  private static let entity = NSRegularExpression.fixed(#"&(?:#[0-9]{1,7}|#[xX][0-9A-Fa-f]{1,6}|[A-Za-z0-9]{1,31});"#)

  static func decodingAll(_ text: String) -> String {
    guard text.contains("&") else { return text }
    var result = text as NSString
    for match in entity.matches(in: text, range: NSRange(location: 0, length: result.length)).reversed() {
      result =
        result.replacingCharacters(in: match.range, with: decoded(result.substring(with: match.range))) as NSString
    }
    return result as String
  }
}
