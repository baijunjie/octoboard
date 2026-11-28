import Foundation

/// The inline elements of a leaf block's text, as the desktop's editor reads them: a port of the inline parser of
/// `@lezer/markdown` (1.8.3) with the extensions the desktop's `markdownLanguage` adds (GFM's strikethrough and bare
/// links, subscript, superscript and emoji). Its parsers are tried at each position in the desktop's order (escape,
/// entity, inline code, HTML, emphasis, strikethrough, hard break, link, image, bare link, subscript, superscript,
/// emoji, link end), and emphasis and strikethrough delimiters are matched as `resolveMarkers` matches them, so nesting,
/// runs of different lengths and the flanking rules come out as on the desktop. Offsets count the document's UTF-16
/// units, as the editor's do. `Rules.shortText` reads a short text of a question or a report instead, as the desktop's
/// `format/textMarkdown.ts` configures the same parser.
final class MarkdownInline {
  enum Rules {
    case composer, shortText
    /// A question's or a field's description: a short text's marks, with the backslashes of a Windows path kept.
    case description
  }

  enum Kind: Equatable {
    case escape, entity, inlineCode, codeMark, autolink, url, linkMark, comment, processingInstruction, htmlTag
    case emphasis, strongEmphasis, emphasisMark, hardBreak, link, image, linkLabel, linkTitle
    case strikethrough, strikethroughMark, subscripted, subscriptMark, superscripted, superscriptMark, emoji
    /// A formula of a short text, whose marks are its own.
    case formula
  }

  struct Element: Equatable {
    var kind: Kind
    var from: Int
    var to: Int
    var children: [Element] = []
  }

  /// Reads the inline elements of `text`, a leaf's text from document offset `offset`, the marks of the blocks it is in
  /// on its later lines blanked as spaces (as the desktop's parser scrubs them).
  static func parse(_ text: [UInt16], offset: Int, rules: Rules = .composer) -> [Element] {
    let context = MarkdownInline(text, offset: offset, rules: rules)
    context.run()
    return context.resolveMarkers(0)
  }

  private enum DelimiterType: Equatable {
    case emphasisUnderscore, emphasisAsterisk, linkStart, imageStart, strikethrough

    var resolve: Kind? {
      switch self {
      case .emphasisUnderscore, .emphasisAsterisk: .emphasis
      case .strikethrough: .strikethrough
      case .linkStart, .imageStart: nil
      }
    }

    var mark: Kind? {
      switch self {
      case .emphasisUnderscore, .emphasisAsterisk: .emphasisMark
      case .strikethrough: .strikethroughMark
      case .linkStart, .imageStart: nil
      }
    }
  }

  private static let open = 1
  private static let close = 2

  private struct Delimiter {
    var type: DelimiterType
    var from: Int
    var to: Int
    var side: Int
    var size: Int
  }

  private enum Part {
    case element(Element)
    case delimiter(Delimiter)
  }

  private let text: [UInt16]
  private let offset: Int
  private let rules: Rules
  private var parts: [Part?] = []
  /// The text as a string, for the patterns read with expressions, made once when one is first needed.
  private lazy var source = NSString(characters: text, length: text.count)
  private var string: String { source as String }

  private init(_ text: [UInt16], offset: Int, rules: Rules) {
    self.text = text
    self.offset = offset
    self.rules = rules
  }

  private var end: Int { offset + text.count }

  private func char(_ position: Int) -> Int {
    position >= end || position < offset ? -1 : Int(text[position - offset])
  }

  /// The unit at `position`, nil outside the text, where the desktop's parser reads `""` (its `slice`).
  private func unit(_ position: Int) -> UInt16? {
    position < offset || position >= end ? nil : text[position - offset]
  }

  private func append(_ part: Part, to: Int) -> Int {
    parts.append(part)
    return to
  }

  private func append(_ element: Element) -> Int { append(.element(element), to: element.to) }

  private func run() {
    var position = offset
    while position < end {
      let next = char(position)
      if let result = parsers(next, position) {
        position = result
      } else {
        position += 1
      }
    }
  }

  private func parsers(_ next: Int, _ start: Int) -> Int? {
    if rules != .composer, let end = formula(next, start) { return end }
    if let end = escape(next, start) { return end }
    if let end = entity(next, start) { return end }
    if let end = inlineCode(next, start) { return end }
    if let end = htmlTag(next, start) { return end }
    if let end = rules != .composer ? shortTextEmphasis(next, start) : emphasis(next, start) { return end }
    if let end = rules != .composer ? shortTextStrikethrough(next, start) : strikethrough(next, start) { return end }
    if let end = hardBreak(next, start) { return end }
    if next == 91 {
      return append(
        .delimiter(Delimiter(type: .linkStart, from: start, to: start + 1, side: Self.open, size: 1)), to: start + 1)
    }
    if next == 33 && char(start + 1) == 91 {
      return append(
        .delimiter(Delimiter(type: .imageStart, from: start, to: start + 2, side: Self.open, size: 2)), to: start + 2)
    }
    if rules != .composer { return linkEnd(next, start) }
    if let end = bareLink(start) { return end }
    if let end = subOrSuperscript(126, .subscripted, .subscriptMark, next, start) { return end }
    if let end = subOrSuperscript(94, .superscripted, .superscriptMark, next, start) { return end }
    if let end = emoji(next, start) { return end }
    if let end = linkEnd(next, start) { return end }
    return nil
  }

  // MARK: The parsers

  private static let escapable = Set("!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~".utf16)

  private func escape(_ next: Int, _ start: Int) -> Int? {
    guard next == 92, start != end - 1, Self.escapable.contains(UInt16(char(start + 1))) else { return nil }
    if isInWindowsPath(start) { return nil }
    return append(Element(kind: .escape, from: start, to: start + 2))
  }

  /// Whether the backslash at `start` is a path's own in a description.
  private func isInWindowsPath(_ start: Int) -> Bool {
    rules == .description && windowsPaths.contains { NSLocationInRange(start - offset, $0) }
  }

  /// The Windows paths of the text (`C:\_work`), each from its drive to the next space.
  private lazy var windowsPaths: [NSRange] = Self.windowsPath.matches(
    in: string, range: NSRange(location: 0, length: text.count)
  ).map(\.range)
  private static let windowsPath = NSRegularExpression.fixed(#"(?<![A-Za-z0-9])[A-Za-z]:\\[^\#(space)]*"#)

  private func entity(_ next: Int, _ start: Int) -> Int? {
    guard next == 38 else { return nil }
    // `/^(?:#\d+|#x[a-f\d]+|\w+);/i` within the 30 units after `&`.
    let limit = min(end, start + 31)
    var at = start + 1
    func run(_ accepts: (Int) -> Bool) -> Bool {
      let from = at
      while at < limit, accepts(char(at)) { at += 1 }
      return at > from
    }
    if char(at) == 35 {
      at += 1
      let digits = at
      if run(Self.isDigit), char(at) == 59, at < limit {
        return append(Element(kind: .entity, from: start, to: at + 1))
      }
      at = digits
      guard char(at) == 120 || char(at) == 88 else { return nil }
      at += 1
      guard run({ Self.isDigit($0) || (97...102).contains($0 | 0x20) }), char(at) == 59, at < limit else { return nil }
      return append(Element(kind: .entity, from: start, to: at + 1))
    }
    guard run(Self.isWord), char(at) == 59, at < limit else { return nil }
    return append(Element(kind: .entity, from: start, to: at + 1))
  }

  private func inlineCode(_ next: Int, _ start: Int) -> Int? {
    guard next == 96, !(start != 0 && char(start - 1) == 96) else { return nil }
    var position = start + 1
    while position < end && char(position) == 96 { position += 1 }
    let size = position - start
    var current = 0
    while position < end {
      if char(position) == 96 {
        current += 1
        if current == size && char(position + 1) != 96 {
          return append(
            Element(
              kind: .inlineCode, from: start, to: position + 1,
              children: [
                Element(kind: .codeMark, from: start, to: start + size),
                Element(kind: .codeMark, from: position + 1 - size, to: position + 1),
              ]))
        }
      } else {
        current = 0
      }
      position += 1
    }
    return nil
  }

  /// JavaScript's `\s` (`JavaScriptSpace`), which the expressions below spell out where the desktop's use `\s`. Its `\w`
  /// and `/i` are spelled out too, as ASCII: ICU's would take letters such as `ſ` and the Kelvin sign. (`[\s\S]`, any
  /// character, is the same in both.)
  private static let space = JavaScriptSpace.members
  private static let autolinkInBrackets = NSRegularExpression.fixed(
    #"(?:[a-zA-Z][-A-Za-z0-9_+.]+:[^\#(space)>]+|[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*)>"#
  )
  private static let htmlComment = NSRegularExpression.fixed(#"!--(?:-?>|[\s\S]*?-->)"#)
  private static let processing = NSRegularExpression.fixed(#"\?[\s\S]*?\?>"#)
  private static let tag = NSRegularExpression.fixed(
    #"(?:![A-Z][\s\S]*?>|!\[CDATA\[[\s\S]*?\]\]>|/[a-zA-Z][A-Za-z0-9_-]*[\#(space)]*>|[a-zA-Z][A-Za-z0-9_-]*([\#(space)]+[a-zA-Z:_][A-Za-z0-9_\-.:]*(?:[\#(space)]*=[\#(space)]*(?:[^\#(space)"'=<>`]+|'[^']*'|"[^"]*"))?)*[\#(space)]*/?>)"#
  )

  /// `expression`'s match starting right at `position` and running at most to the text's end, its range counted from
  /// the text's start.
  private func match(_ expression: NSRegularExpression, at position: Int) -> NSTextCheckingResult? {
    let from = position - offset
    guard from <= text.count else { return nil }
    return expression.firstMatch(
      in: string, options: [.anchored, .withoutAnchoringBounds],
      range: NSRange(location: from, length: text.count - from))
  }

  private func htmlTag(_ next: Int, _ start: Int) -> Int? {
    guard next == 60, start != end - 1 else { return nil }
    if let url = match(Self.autolinkInBrackets, at: start + 1) {
      let length = url.range.length
      return append(
        Element(
          kind: .autolink, from: start, to: start + 1 + length,
          children: [
            Element(kind: .linkMark, from: start, to: start + 1),
            Element(kind: .url, from: start + 1, to: start + length),
            Element(kind: .linkMark, from: start + length, to: start + 1 + length),
          ]))
    }
    // Each of the rest ends with a closer: an expression is run only where its closer comes later in the text, so an
    // unclosed `<!--`, `<?` or `<![CDATA[` does not read on to the text's end each time it is met.
    guard closers.greater > start else { return nil }
    if char(start + 1) == 33 && char(start + 2) == 45 && char(start + 3) == 45 {
      let shortClose = char(start + 4) == 62 || (char(start + 4) == 45 && char(start + 5) == 62)
      if shortClose || closers.comment > start + 3, let comment = match(Self.htmlComment, at: start + 1) {
        return append(Element(kind: .comment, from: start, to: start + 1 + comment.range.length))
      }
    }
    if char(start + 1) == 63, closers.instruction > start + 1, let instruction = match(Self.processing, at: start + 1) {
      return append(Element(kind: .processingInstruction, from: start, to: start + 1 + instruction.range.length))
    }
    if char(start + 1) == 33 && char(start + 2) == 91 && closers.cdata < start { return nil }
    guard let tag = match(Self.tag, at: start + 1) else { return nil }
    return append(Element(kind: .htmlTag, from: start, to: start + 1 + tag.range.length))
  }

  /// Where the last `>`, `-->`, `?>` and `]]>` of the text start, -1 where there is none: read once, when an HTML
  /// element is first looked for.
  private lazy var closers: (greater: Int, comment: Int, instruction: Int, cdata: Int) = {
    func last(_ sequence: [UInt16]) -> Int {
      guard text.count >= sequence.count else { return -1 }
      for index in stride(from: text.count - sequence.count, through: 0, by: -1)
      where text[index] == sequence[0] && text[index..<index + sequence.count].elementsEqual(sequence) {
        return index + offset
      }
      return -1
    }
    return (last([62]), last([45, 45, 62]), last([63, 62]), last([93, 93, 62]))
  }()

  private func emphasis(_ next: Int, _ start: Int) -> Int? {
    guard next == 95 || next == 42 else { return nil }
    var position = start + 1
    while char(position) == next { position += 1 }
    let (canOpen, canClose) = flanking(before: unit(start - 1), after: unit(position), underscore: next == 95)
    let side = (canOpen ? Self.open : 0) | (canClose ? Self.close : 0)
    let type: DelimiterType = next == 95 ? .emphasisUnderscore : .emphasisAsterisk
    return append(
      .delimiter(Delimiter(type: type, from: start, to: position, side: side, size: position - start)), to: position)
  }

  /// Whether a delimiter run between `before` and `after` can open and close: left- and right-flanking, as the
  /// desktop's parser tests them on one UTF-16 unit each side; `_` also not inside a word.
  private func flanking(before: UInt16?, after: UInt16?, underscore: Bool) -> (Bool, Bool) {
    let pBefore = before.map(Self.isPunctuation) ?? false
    let pAfter = after.map(Self.isPunctuation) ?? false
    let sBefore = before.map(JavaScriptSpace.contains) ?? true
    let sAfter = after.map(JavaScriptSpace.contains) ?? true
    let left = !sAfter && (!pAfter || sBefore || pBefore)
    let right = !sBefore && (!pBefore || sAfter || pAfter)
    if !underscore { return (left, right) }
    return (left && (!right || pBefore), right && (!left || pAfter))
  }

  private func strikethrough(_ next: Int, _ start: Int) -> Int? {
    guard next == 126, char(start + 1) == 126, char(start + 2) != 126 else { return nil }
    let before = unit(start - 1)
    let after = unit(start + 2)
    let sBefore = before.map(JavaScriptSpace.contains) ?? true
    let sAfter = after.map(JavaScriptSpace.contains) ?? true
    let pBefore = before.map(Self.isPunctuation) ?? false
    let pAfter = after.map(Self.isPunctuation) ?? false
    let canOpen = !sAfter && (!pAfter || sBefore || pBefore)
    let canClose = !sBefore && (!pBefore || sAfter || pAfter)
    let side = (canOpen ? Self.open : 0) | (canClose ? Self.close : 0)
    return append(
      .delimiter(Delimiter(type: .strikethrough, from: start, to: start + 2, side: side, size: 2)), to: start + 2)
  }

  // MARK: The parsers of a short text

  /// The desktop's `flanking` of short texts: CommonMark's rules, loosened beside text written without spaces
  /// where `loose`, and tightened where punctuation closes before what would open or opens before what would close.
  private func shortTextFlanking(before: UInt16?, after: UInt16?, loose: Bool) -> (left: Bool, right: Bool) {
    func space(_ unit: UInt16?) -> Bool { unit.map(JavaScriptSpace.contains) ?? true }
    func punctuation(_ unit: UInt16?) -> Bool { unit.map(Self.isPunctuation) ?? false }
    func wide(_ unit: UInt16?) -> Bool { unit.map { $0 > 0x7F && !JavaScriptSpace.contains($0) } ?? false }
    let wide = loose && (wide(before) || wide(after))
    let left = !punctuation(after) || space(before) || punctuation(before) || wide
    let right = !punctuation(before) || space(after) || punctuation(after) || wide
    return (
      left && !space(after) && !(after.map(Self.closes) ?? false),
      right && !space(before) && !(before.map(Self.opens) ?? false)
    )
  }

  /// The pairs of quotation marks of the languages the app is in; what stands alone between two is what is meant.
  private static let quotes = Set(
    ["“”", "‘’", "„“", "‚‘", "«»", "»«", "‹›", "›‹", "\"\"", "''"].map { Array($0.utf16) })

  /// Whether a run of asterisks is an operator, a quoted asterisk, a glob, a parameter's mark or a note's rather than
  /// emphasis.
  private func isPlainAsterisk(from: Int, to: Int) -> Bool {
    let before = char(from - 1)
    let after = char(to)
    if let before = unit(from - 1), let after = unit(to), Self.quotes.contains([before, after]) { return true }
    if to - from == 1 {
      if before == 47 || after == 47 { return true }
      let next = char(to + 1)
      if after == 46 && (Self.isLetterOrDigit(next) || next == 123 || (next == 42 && char(to + 2) != 42)) {
        return true
      }
      let isNumber = Self.isDigit(after) || (0xFF10...0xFF19).contains(after)
      if isNumber, let before = unit(from - 1), before > 0x7F, !JavaScriptSpace.contains(before) { return true }
    }
    return (Self.isLetterOrDigit(before) && Self.isLetterOrDigit(after))
      || ((before == 41 || before == 93) && (after == 40 || after == 91))
  }

  /// Whether the two asterisks that end at `end`, before a slash, start a bold path or command (`/clear`) rather than a
  /// glob that starts with them: the asterisks next after them are two that may close, and not a glob's own (a slash on neither side).
  private func opensPath(_ end: Int) -> Bool {
    var from = end
    while from < self.end, char(from) != 42 { from += 1 }
    var to = from
    while char(to) == 42 { to += 1 }
    return to - from == 2 && char(from - 1) != 47 && char(to) != 47
      && shortTextFlanking(before: unit(from - 1), after: unit(to), loose: true).right
  }

  private func shortTextEmphasis(_ next: Int, _ start: Int) -> Int? {
    guard next == 95 || next == 42 else { return nil }
    var position = start + 1
    while char(position) == next { position += 1 }
    let before = unit(start - 1)
    let after = unit(position)
    let size = position - start
    // One asterisk beside Chinese is as often a note's mark (`姓名*（必填）`) as emphasis, and keeps CommonMark's rules.
    var (left, right) = shortTextFlanking(before: before, after: after, loose: next == 42 && size > 1)
    if next == 95 {
      (left, right) = (
        left && (!right || before.map(Self.isPunctuation) ?? false),
        right && (!left || after.map(Self.isPunctuation) ?? false)
      )
    } else {
      let plain = isPlainAsterisk(from: start, to: position)
      // A path's slash on either side makes it a glob (`src/**`), and so does a dot after one asterisk (`*.ts`): it opens
      // nothing. One before a dot may still close (`*a*.`).
      let glob = before == 47 || (after == 47 && !(size == 2 && opensPath(position))) || (size == 1 && after == 46)
      left = left && !plain && !glob
      right = right && !plain
    }
    let side = (left ? Self.open : 0) | (right ? Self.close : 0)
    let type: DelimiterType = next == 95 ? .emphasisUnderscore : .emphasisAsterisk
    return append(
      .delimiter(Delimiter(type: type, from: start, to: position, side: side, size: size)), to: position)
  }

  private func shortTextStrikethrough(_ next: Int, _ start: Int) -> Int? {
    guard next == 126, char(start + 1) == 126, char(start + 2) != 126, char(start - 1) != 126 else { return nil }
    let (left, right) = shortTextFlanking(before: unit(start - 1), after: unit(start + 2), loose: true)
    let side = (left ? Self.open : 0) | (right ? Self.close : 0)
    return append(
      .delimiter(Delimiter(type: .strikethrough, from: start, to: start + 2, side: side, size: 2)), to: start + 2)
  }

  /// A formula: `$$…$$`, or `$…$` hugging its content on one line and not followed by a word, which prices are not.
  private func formula(_ next: Int, _ start: Int) -> Int? {
    guard next == 36, rules != .description || char(start - 1) != 36 else { return nil }
    if char(start + 1) == 36 {
      var at = start + 2
      while at < end - 1 {
        if char(at) == 36 && char(at + 1) == 36 { return append(Element(kind: .formula, from: start, to: at + 2)) }
        at += 1
      }
      return nil
    }
    guard let first = unit(start + 1), !JavaScriptSpace.contains(first) else { return nil }
    var at = start + 1
    while at < end, char(at) != 10 {
      if char(at) == 36 {
        if unit(at - 1).map(JavaScriptSpace.contains) ?? true || Self.isLetterOrDigit(char(at + 1)) { return nil }
        if rules == .description, char(at + 1) == 36 { return nil }
        return append(Element(kind: .formula, from: start, to: at + 1))
      }
      at += 1
    }
    return nil
  }

  private func hardBreak(_ next: Int, _ start: Int) -> Int? {
    if next == 92 && char(start + 1) == 10 && !isInWindowsPath(start) {
      return append(Element(kind: .hardBreak, from: start, to: start + 2))
    }
    guard next == 32 else { return nil }
    var position = start + 1
    while char(position) == 32 { position += 1 }
    guard char(position) == 10 && position >= start + 2 else { return nil }
    return append(Element(kind: .hardBreak, from: start, to: position + 1))
  }

  private func subOrSuperscript(_ mark: Int, _ kind: Kind, _ markKind: Kind, _ next: Int, _ start: Int) -> Int? {
    guard next == mark, char(start + 1) != mark else { return nil }
    var children = [Element(kind: markKind, from: start, to: start + 1)]
    var index = start + 1
    while index < end {
      let next = char(index)
      if next == mark {
        children.append(Element(kind: markKind, from: index, to: index + 1))
        return append(Element(kind: kind, from: start, to: index + 1, children: children))
      }
      if next == 92 {
        children.append(Element(kind: .escape, from: index, to: index + 2))
        index += 1
      }
      if Self.isLineSpace(next) { break }
      index += 1
    }
    return nil
  }

  private func emoji(_ next: Int, _ start: Int) -> Int? {
    guard next == 58 else { return nil }
    var at = start + 1
    while at < end, Self.isWord(char(at)) { at += 1 }
    guard at > start + 1, char(at) == 58 else { return nil }
    return append(Element(kind: .emoji, from: start, to: at + 1))
  }

  private func linkEnd(_ next: Int, _ start: Int) -> Int? {
    guard next == 93 else { return nil }
    for index in parts.indices.reversed() {
      guard case .delimiter(let part)? = parts[index], part.type == .linkStart || part.type == .imageStart else {
        continue
      }
      let following = char(start + 1)
      if part.side == 0 || (skipSpace(part.to) == start && following != 40 && following != 91) {
        parts[index] = nil
        return nil
      }
      let content = takeContent(index)
      let link = finishLink(content, part.type == .linkStart ? .link : .image, part.from, start + 1)
      parts.append(.element(link))
      if part.type == .linkStart {
        for earlier in 0..<index {
          if case .delimiter(var other)? = parts[earlier], other.type == .linkStart {
            other.side = 0
            parts[earlier] = .delimiter(other)
          }
        }
      }
      return link.to
    }
    return nil
  }

  private func finishLink(_ content: [Element], _ kind: Kind, _ start: Int, _ startPosition: Int) -> Element {
    var content = content
    let next = char(startPosition)
    var endPosition = startPosition
    content.insert(Element(kind: .linkMark, from: start, to: start + (kind == .image ? 2 : 1)), at: 0)
    content.append(Element(kind: .linkMark, from: startPosition - 1, to: startPosition))
    if next == 40 {
      var position = skipSpace(startPosition + 1)
      let destination = parseURL(position)
      var title: Element?
      if let destination {
        position = skipSpace(destination.to)
        if position != destination.to {
          title = parseLinkTitle(position)
          if let title { position = skipSpace(title.to) }
        }
      }
      if char(position) == 41 {
        content.append(Element(kind: .linkMark, from: startPosition, to: startPosition + 1))
        endPosition = position + 1
        if let destination { content.append(destination) }
        if let title { content.append(title) }
        content.append(Element(kind: .linkMark, from: position, to: endPosition))
      }
    } else if next == 91, let label = parseLinkLabel(startPosition) {
      content.append(label)
      endPosition = label.to
    }
    return Element(kind: kind, from: start, to: endPosition, children: content)
  }

  private func parseURL(_ start: Int) -> Element? {
    let next = char(start)
    if next == 60 {
      var escaped = false
      var position = start + 1
      while position < end {
        let character = char(position)
        if character == 62 && !escaped { return Element(kind: .url, from: start, to: position + 1) }
        if (character == 60 && !escaped) || character == 10 { return nil }
        escaped = !escaped && character == 92
        position += 1
      }
      return nil
    }
    var depth = 0
    var position = start
    var escaped = false
    while position < end {
      let character = char(position)
      if Self.isLineSpace(character) {
        break
      } else if escaped {
        escaped = false
      } else if character == 40 {
        depth += 1
      } else if character == 41 {
        if depth == 0 { break }
        depth -= 1
      } else if character == 92 {
        escaped = true
      }
      position += 1
    }
    return position > start ? Element(kind: .url, from: start, to: position) : nil
  }

  private func parseLinkTitle(_ start: Int) -> Element? {
    let next = char(start)
    guard next == 39 || next == 34 || next == 40 else { return nil }
    let close = next == 40 ? 41 : next
    var escaped = false
    var position = start + 1
    while position < end {
      let character = char(position)
      if escaped {
        escaped = false
      } else if character == close {
        return Element(kind: .linkTitle, from: start, to: position + 1)
      } else if character == 92 {
        escaped = true
      }
      position += 1
    }
    return nil
  }

  private func parseLinkLabel(_ start: Int) -> Element? {
    var escaped = false
    var position = start + 1
    let limit = min(end, position + 1000)
    while position < limit {
      let character = char(position)
      if escaped {
        escaped = false
      } else if character == 93 {
        return Element(kind: .linkLabel, from: start, to: position + 1)
      } else if character == 91 {
        return nil
      } else if character == 92 {
        escaped = true
      }
      position += 1
    }
    return nil
  }

  // MARK: Bare links (GFM)

  private static let bareLinkStart = NSRegularExpression.fixed(
    #"(www\.)|(https?://)|([A-Za-z0-9_.+-]{1,100}@)|(mailto:|xmpp:)"#)
  private static let bareURL = NSRegularExpression.fixed(
    #"[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+(:[0-9]+)?(/[^\#(space)<]*)?"#)
  private static let lastTwoDomainWords = NSRegularExpression.fixed(#"[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+($|[/:])"#)
  private static let trailingEntity = NSRegularExpression.fixed(#"&(?:#[0-9]+|#x[a-f0-9]+|[A-Za-z0-9_]+);$"#)
  private static let email = NSRegularExpression.fixed(#"[A-Za-z0-9_.+-]+@[A-Za-z0-9_-]+(\.[A-Za-z0-9_.-]+)+"#)
  private static let xmppResource = NSRegularExpression.fixed(#"/[a-zA-Z0-9@.]+"#)
  private static let noBracket = NSRegularExpression.fixed(#"([^\[\]]|\[[^\]]*\])*"#)

  private func bareLink(_ absolute: Int) -> Int? {
    let position = absolute - offset
    if position > 0 && Self.isWord(Int(text[position - 1])) { return nil }
    guard let start = match(Self.bareLinkStart, at: absolute) else { return nil }
    var linkEnd = -1
    if start.range(at: 1).location != NSNotFound || start.range(at: 2).location != NSNotFound {
      linkEnd = urlEnd(position + start.range.length)
      if linkEnd > -1 && hasOpenLink {
        let slice = NSRange(location: position, length: linkEnd - position)
        let found = Self.noBracket.firstMatch(in: string, options: [.anchored, .withoutAnchoringBounds], range: slice)
        linkEnd = position + (found?.range.length ?? 0)
      }
    } else if start.range(at: 3).location != NSNotFound {
      linkEnd = emailEnd(position)
    } else {
      linkEnd = emailEnd(position + start.range.length)
      if linkEnd > -1, source.substring(with: start.range) == "xmpp:",
        let resource = match(Self.xmppResource, at: linkEnd + offset)
      {
        linkEnd = resource.range.location + resource.range.length
      }
    }
    guard linkEnd >= 0 else { return nil }
    return append(Element(kind: .url, from: absolute, to: linkEnd + offset))
  }

  private func urlEnd(_ from: Int) -> Int {
    guard let found = match(Self.bareURL, at: from + offset) else { return -1 }
    let matched = source.substring(with: found.range)
    guard
      let last = Self.lastTwoDomainWords.firstMatch(
        in: matched, range: NSRange(location: 0, length: (matched as NSString).length)),
      !(matched as NSString).substring(with: last.range).contains("_")
    else { return -1 }
    var end = from + found.range.length
    while true {
      let last = text[end - 1]
      if "?!.,:*_~".utf16.contains(last) {
        end -= 1
      } else if last == 41 && count(41, from, end) > count(40, from, end) {
        end -= 1
      } else if last == 59,
        let entity = Self.trailingEntity.firstMatch(in: string, range: NSRange(location: from, length: end - from))
      {
        end = entity.range.location
      } else {
        break
      }
    }
    return end
  }

  private func count(_ unit: UInt16, _ from: Int, _ to: Int) -> Int {
    var result = 0
    for index in from..<to where text[index] == unit { result += 1 }
    return result
  }

  private func emailEnd(_ from: Int) -> Int {
    guard let found = match(Self.email, at: from + offset) else { return -1 }
    let last = text[from + found.range.length - 1]
    if last == 95 || last == 45 { return -1 }
    return from + found.range.length - (last == 46 ? 1 : 0)
  }

  private var hasOpenLink: Bool {
    parts.contains {
      if case .delimiter(let part)? = $0 { return part.type == .linkStart || part.type == .imageStart }
      return false
    }
  }

  // MARK: Delimiters

  private func resolveMarkers(_ from: Int) -> [Element] {
    var i = from
    while i < parts.count {
      defer { i += 1 }
      guard case .delimiter(let close)? = parts[i], close.type.resolve != nil, close.side & Self.close != 0 else {
        continue
      }
      let emphasis = close.type == .emphasisUnderscore || close.type == .emphasisAsterisk
      let closeSize = close.to - close.from
      var opening: Delimiter?
      var j = i - 1
      while j >= from {
        if case .delimiter(let part)? = parts[j], part.side & Self.open != 0, part.type == close.type,
          !(emphasis && (close.side & Self.open != 0 || part.side & Self.close != 0)
            && (part.size + close.size) % 3 == 0 && (part.size % 3 != 0 || close.size % 3 != 0))
        {
          opening = part
          break
        }
        j -= 1
      }
      guard let open = opening, var kind = close.type.resolve else { continue }
      var start = open.from
      var end = close.to
      if emphasis {
        let size = min(2, open.to - open.from, closeSize)
        start = open.to - size
        end = close.from + size
        kind = size == 1 ? .emphasis : .strongEmphasis
      }
      var content: [Element] = []
      if let mark = open.type.mark { content.append(Element(kind: mark, from: start, to: open.to)) }
      for k in (j + 1)..<i {
        if case .element(let element)? = parts[k] { content.append(element) }
        parts[k] = nil
      }
      if let mark = close.type.mark { content.append(Element(kind: mark, from: close.from, to: end)) }
      let element = Element(kind: kind, from: start, to: end, children: content)
      parts[j] =
        emphasis && open.from != start
        ? .delimiter(Delimiter(type: open.type, from: open.from, to: start, side: open.side, size: open.size)) : nil
      if emphasis && close.to != end {
        parts[i] = .delimiter(Delimiter(type: close.type, from: end, to: close.to, side: close.side, size: close.size))
        parts.insert(.element(element), at: i)
      } else {
        parts[i] = .element(element)
      }
    }
    var result: [Element] = []
    for index in from..<parts.count {
      if case .element(let element)? = parts[index] { result.append(element) }
    }
    return result
  }

  private func takeContent(_ start: Int) -> [Element] {
    let content = resolveMarkers(start)
    parts.removeSubrange(start...)
    return content
  }

  private func skipSpace(_ from: Int) -> Int {
    var position = from
    while position < end, Self.isLineSpace(char(position)) { position += 1 }
    return position
  }

  // MARK: Characters

  private static func isDigit(_ character: Int) -> Bool { (48...57).contains(character) }

  private static func isLetterOrDigit(_ character: Int) -> Bool { character != 95 && isWord(character) }

  /// Punctuation that ends or separates, which no emphasis of a short text starts with. Quotation marks are
  /// neither these nor `opens`: which side opens differs by language (`“a”`, `„a“`, `»a«`).
  private static func closes(_ unit: UInt16) -> Bool {
    if ",;，。、；：！？".utf16.contains(unit) { return true }
    return Unicode.Scalar(unit)?.properties.generalCategory == .closePunctuation
  }

  /// Punctuation that opens, which no emphasis of a short text ends with.
  private static func opens(_ unit: UInt16) -> Bool {
    Unicode.Scalar(unit)?.properties.generalCategory == .openPunctuation
  }

  /// JavaScript's `\w`.
  private static func isWord(_ character: Int) -> Bool {
    isDigit(character) || (65...90).contains(character) || (97...122).contains(character) || character == 95
  }

  /// The parser's `space`: a space, a tab or a line break.
  private static func isLineSpace(_ character: Int) -> Bool {
    character == 32 || character == 9 || character == 10 || character == 13
  }

  /// The desktop's `Punctuation`, `[\p{S}|\p{P}]`, of one UTF-16 unit (a lone surrogate is neither).
  static func isPunctuation(_ unit: UInt16) -> Bool {
    guard let scalar = Unicode.Scalar(unit) else { return false }
    switch scalar.properties.generalCategory {
    case .connectorPunctuation, .dashPunctuation, .openPunctuation, .closePunctuation, .initialPunctuation,
      .finalPunctuation, .otherPunctuation, .mathSymbol, .currencySymbol, .modifierSymbol, .otherSymbol:
      return true
    default:
      return false
    }
  }
}
