import Foundation

/// How the composer's editor shows Markdown as it is typed ("Markdown as it is typed" in
/// `docs/product/message-composer.md`, the desktop's `liveMarkdown.ts` and `leadingMarks.ts`): the styles of the text's
/// elements, a line's leading marks drawn or hidden always, and the other marks hidden where the caret is not. It
/// changes only how the text looks; the text stays the Markdown source. Ranges count UTF-16 units, as the editor's text
/// storage does. Images, tables and HTML are not rendered.
public enum LiveMarkdown {
  public enum Style: Hashable, Sendable {
    /// A heading's text, by level (1 to 6).
    case heading(Int)
    case strong
    case emphasis
    case strike
    /// Inline code, on a code background.
    case code
    /// A fenced code block's lines, fences included.
    case codeBlock
    /// A quoted line's text, behind its hidden marks: `depth` counts the quotes it is drawn in.
    case quote(depth: Int)
    /// A link's text.
    case link
    /// A list item's bullet, number or task box, drawn always; `level` counts its nesting from 0.
    case listMark(level: Int)
    /// A task item's box, ticked or not.
    case task(done: Bool)
    /// A thematic break.
    case rule
    /// A list item's lines, indented by its nesting level and its mark's width.
    case listItem(level: Int, markWidth: Int)
  }

  public struct Span: Equatable, Sendable {
    public var range: NSRange
    public var style: Style

    public init(_ range: NSRange, _ style: Style) {
      self.range = range
      self.style = style
    }
  }

  /// The styled text: its spans, the marks hidden, and each line's leading marks.
  public struct Rendering: Equatable, Sendable {
    public var spans: [Span] = []
    public var hidden: [NSRange] = []
    /// The part of each line its leading marks take where they are drawn or hidden — a quote's marks, a list item's
    /// mark, a heading's opening `#`s — from the line's start to where its own text starts, which the caret never rests
    /// in (`caretOutsideLeadingMarks`).
    public var leadingMarks: [NSRange] = []

    public init() {}
  }

  /// A mark the rendering hides unless the selection reveals it: its range, and the range the selection must touch to
  /// reveal it (an inline element, or the lines of a block).
  private struct Mark {
    var range: NSRange
    var scope: NSRange
  }

  /// Renders `text`: with `selection` nil (the editor has no focus) every mark is hidden; otherwise a line's leading
  /// marks are hidden or drawn all the same, and another mark shows while the selection is in or at the edge of its
  /// inline element, or touches the lines of its block (a fenced block's fences while the selection is in the block).
  public static func render(_ text: String, selection: NSRange?) -> Rendering {
    let string = text as NSString
    var rendering = Rendering()
    var marks: [Mark] = []
    var always: [NSRange] = []
    let lines = facts(string)
    // The caret's line while the editor has focus and nothing is selected: where a list item's mark, or a lone `-`,
    // just typed under a line of text reads as the start of an item rather than a heading's underline.
    let caret = selection.flatMap { $0.length == 0 ? $0.location : nil }
    let caretLine = caret.map { offset in lines.lastIndex { $0.range.location <= offset } ?? 0 }
    // The paragraph line just above, and how many quote marks it has: a setext underline makes it a heading.
    var previousParagraph: (range: NSRange, quotes: Int)?
    // Whether a list item has been met since the last blank line: the lines of text after it are the list's, which a
    // setext underline does not make a heading.
    var inList = false
    var block: (open: Int, last: Int, closed: Bool)?

    func endBlock() {
      guard let open = block else { return }
      let start = lines[open.open].location(of: lines[open.open].base)
      let end = NSMaxRange(lines[open.last].range)
      let scope = NSRange(location: start, length: end - start)
      rendering.spans.append(Span(scope, .codeBlock))
      marks.append(Mark(range: lines[open.open].body, scope: scope))
      if open.closed { marks.append(Mark(range: lines[open.last].body, scope: scope)) }
      block = nil
    }

    for (index, line) in lines.enumerated() {
      let drawn = line.drawnQuotes
      for mark in line.quotes.prefix(drawn) {
        if let end = mark.end {
          always.append(NSRange(location: line.location(of: mark.column), length: end - mark.column))
        }
      }
      if drawn > 0 { rendering.spans.append(Span(line.range, .quote(depth: drawn))) }
      var leadingEnd = drawn > 0 ? line.quotes[drawn - 1].end : nil
      defer {
        if let leadingEnd {
          rendering.leadingMarks.append(NSRange(location: line.range.location, length: leadingEnd))
        }
      }
      if let open = block, line.fence != open.open { endBlock() }
      if let fence = line.fence {
        if fence == index {
          block = (index, index, false)
        } else {
          block?.last = index
          block?.closed = line.closesFence
        }
        previousParagraph = nil
        continue
      }
      // A quote mark just typed with nothing after it reads as typed text, and so does the rest of its line.
      guard drawn == line.quotes.count else {
        previousParagraph = nil
        continue
      }
      let body = line.body
      let rest = string.substring(with: body)
      let blank = rest.trimmingCharacters(in: .whitespaces).isEmpty
      let paragraph = previousParagraph.flatMap { $0.quotes == line.quotes.count ? $0.range : nil }
      previousParagraph = nil
      if blank {
        inList = false
        continue
      }
      let onCaretLine = caretLine == index
      if let paragraph {
        // An empty list item, or a lone `-` with the caret at its end, just typed under a line of text: the start of
        // an item rather than the text's continuation or its heading's underline, while the editor has focus.
        if onCaretLine, let item = pendingItem(rest) {
          rendering.spans.append(
            Span(NSRange(location: body.location + item.location, length: item.length), .listMark(level: 0)))
          leadingEnd = line.range.length
          previousParagraph = (paragraph, line.quotes.count)
          continue
        }
        if onCaretLine, caret == NSMaxRange(line.range), match(Patterns.typingDash, rest) != nil { continue }
        if let level = setextLevel(rest) {
          rendering.spans.append(Span(paragraph, .heading(level)))
          let scope = NSRange(location: paragraph.location, length: NSMaxRange(line.range) - paragraph.location)
          marks.append(Mark(range: body, scope: scope))
          continue
        }
        // An empty item cannot interrupt a paragraph: the line continues it.
        if match(Patterns.emptyItem, rest) != nil {
          inline(string, body, &rendering, &marks)
          previousParagraph = (body, line.quotes.count)
          continue
        }
      }
      if let heading = match(Patterns.heading, rest) {
        let markLength = heading.range.length
        let level = heading.range(at: 1).length
        rendering.spans.append(Span(body, .heading(level)))
        always.append(NSRange(location: body.location, length: markLength))
        leadingEnd = line.base + markLength
        var content = NSRange(location: body.location + markLength, length: body.length - markLength)
        // Its closing `#`s show on the lines the selection touches.
        if let closing = Patterns.closingHashes.firstMatch(in: text, range: content) {
          marks.append(Mark(range: closing.range(at: 1), scope: line.range))
          content.length = closing.range.location - content.location
        }
        inline(string, content, &rendering, &marks)
      } else if isRule(rest) {
        rendering.spans.append(Span(body, .rule))
      } else if let item = listItem(rest) {
        inList = true
        let level = item.indent / 2
        rendering.spans.append(Span(line.range, .listItem(level: level, markWidth: item.markLength - item.indent)))
        let mark = NSRange(location: body.location + item.indent, length: item.bulletLength)
        rendering.spans.append(Span(mark, .listMark(level: level)))
        if let done = item.task, let box = item.taskOffset {
          rendering.spans.append(Span(NSRange(location: body.location + box, length: 3), .task(done: done)))
        }
        leadingEnd = line.base + item.drawnLength
        inline(
          string, NSRange(location: body.location + item.markLength, length: body.length - item.markLength),
          &rendering, &marks)
      } else {
        if !inList { previousParagraph = (body, line.quotes.count) }
        inline(string, body, &rendering, &marks)
      }
    }
    endBlock()
    rendering.hidden =
      always
      + marks.filter { mark in
        guard let selection else { return true }
        return !reveals(selection, mark.scope)
      }.map(\.range)
    rendering.hidden = rendering.hidden.filter { $0.length > 0 }
    return rendering
  }

  /// Where the caret goes from `caret`, put inside a line's leading marks (a tap, a line up or down): to the start of
  /// the line's own text. Nil where it stays.
  public static func caretOutsideLeadingMarks(_ rendering: Rendering, caret: Int) -> Int? {
    guard let span = rendering.leadingMarks.first(where: { $0.location <= caret && caret < NSMaxRange($0) }) else {
      return nil
    }
    return NSMaxRange(span)
  }

  /// Where the arrow toward a line's start takes the caret from the start of the line's own text, past its leading
  /// marks: to the end of the line before. Nil where the arrow moves the caret as it does.
  public static func backPastLeadingMarks(_ rendering: Rendering, caret: Int) -> Int? {
    guard let span = rendering.leadingMarks.first(where: { NSMaxRange($0) == caret && $0.length > 0 }),
      span.location > 0
    else { return nil }
    return span.location - 1
  }

  /// Whether `selection` reveals the marks of an element over `scope`: an inline element's while it is in it or at its
  /// edge; a block's while it touches the block's lines.
  private static func reveals(_ selection: NSRange, _ scope: NSRange) -> Bool {
    // Both edges count: a caret right after an inline element's closing mark is at its edge, and one at the end of a
    // block's last line (before its line break) is on that line.
    selection.location <= NSMaxRange(scope) && NSMaxRange(selection) >= scope.location
  }

  /// An empty list item's mark and its one space with nothing after them (`- `, `1. `): the bullet's range in `rest`.
  private static func pendingItem(_ rest: String) -> NSRange? {
    match(Patterns.emptyItem, rest)?.range(at: 2)
  }

  // MARK: - The lines' quotes and code

  /// A quote's mark on a line (`leadingMarks.ts`'s `quoteMarkEnd`).
  struct QuoteMark: Equatable {
    /// The column of its `>`.
    var column: Int
    /// The column it stops showing at: after the space typed after it, or at its end before the line's text or another
    /// mark. Nil while it reads as typed: with nothing after it on its quote's first line, just typed; on a later line
    /// it is a blank line of the quote.
    var end: Int?
    /// Whether its quote started on an earlier line.
    var continued: Bool
  }

  /// What a line is as the quotes and fenced code blocks around it read it.
  struct LineFacts {
    /// The line in the text, without its line break.
    var range: NSRange
    /// Its quote marks, outermost first; inside a fenced code block, only those of the quotes the block is in.
    var quotes: [QuoteMark]
    /// The column after its quote marks and the one space each takes after it, where the rest of the line starts.
    var base: Int
    /// The line opening the fenced code block this line is in, its fences included; nil outside code.
    var fence: Int?
    /// Whether it is the closing fence of its block.
    var closesFence = false

    /// The quotes the line is drawn in: those before the first mark that reads as typed.
    var drawnQuotes: Int { quotes.firstIndex { $0.end == nil } ?? quotes.count }

    /// What follows its quote marks.
    var body: NSRange { NSRange(location: range.location + base, length: range.length - base) }

    func location(of column: Int) -> Int { range.location + column }
  }

  /// The lines of `string`, each with its quote marks and the fenced code block it is in. A quote stays open from line
  /// to line while each has its mark, and past a line of text without it that continues a paragraph of the quote (a
  /// lazy continuation line); a blank line, a line starting another block, or the end of a fenced block's quote ends it.
  static func facts(_ string: NSString) -> [LineFacts] {
    var result: [LineFacts] = []
    // The quotes open after the line before, and whether that line's text is a paragraph a line can continue lazily.
    var open = 0
    var lazy = false
    var fence: (line: Int, marker: String, quotes: Int)?
    for range in lineRanges(string) {
      let index = result.count
      let text = string.substring(with: range) as NSString
      var (columns, base) = quoteMarks(text, limit: fence?.quotes)
      if let current = fence, columns.count < current.quotes {
        // The quote the block is in has ended, and the block with it.
        fence = nil
        (columns, base) = quoteMarks(text, limit: nil)
      }
      let rest = text.substring(from: base)
      let quotes = columns.enumerated().map { level, column in
        QuoteMark(
          column: column, end: quoteMarkEnd(text, column: column, continued: level < open), continued: level < open)
      }
      var line = LineFacts(range: range, quotes: quotes, base: base, fence: nil)
      let blank = rest.trimmingCharacters(in: .whitespaces).isEmpty
      if let current = fence {
        line.fence = current.line
        if isFence(rest, closing: current.marker) {
          line.closesFence = true
          fence = nil
        }
        open = columns.count
        lazy = false
      } else if line.drawnQuotes == columns.count, let marker = fenceMarker(rest) {
        line.fence = index
        fence = (index, marker, columns.count)
        open = columns.count
        lazy = false
      } else if blank {
        open = columns.count
        lazy = false
      } else if columns.count < open, lazy, startsParagraph(rest) == true {
        // A lazy continuation line: the quotes stay open.
      } else {
        open = columns.count
        lazy = startsParagraph(rest) != nil
      }
      result.append(line)
    }
    return result
  }

  /// A line's quote marks, at most `limit` of them: the columns of their `>`s, each after at most three spaces, and the
  /// column after the last and the one space it takes after it.
  private static func quoteMarks(_ text: NSString, limit: Int?) -> (columns: [Int], base: Int) {
    var columns: [Int] = []
    var position = 0
    while limit.map({ columns.count < $0 }) ?? true {
      var at = position
      while at < text.length, at - position < 3, text.character(at: at) == 0x20 { at += 1 }
      guard at < text.length, text.character(at: at) == 0x3E else { break }
      columns.append(at)
      position = at + 1
      if position < text.length, text.character(at: position) == 0x20 { position += 1 }
    }
    return (columns, position)
  }

  /// Where the quote mark at `column` stops showing (`QuoteMark.end`).
  private static func quoteMarkEnd(_ text: NSString, column: Int, continued: Bool) -> Int? {
    let rest = text.substring(from: column + 1)
    if rest.hasPrefix(" ") { return column + 2 }
    if rest.contains(where: { $0 != ">" && !$0.isWhitespace }) || rest.contains("> ") { return column + 1 }
    return continued ? column + 1 : nil
  }

  /// Whether `rest` (a line after its quote marks, not blank) is text a later line can continue lazily: true for a
  /// paragraph's line, false for a list item with text (whose paragraph a later line continues, though it starts a
  /// block of its own), nil for a line no line continues (a heading, a rule, a fence, an empty item).
  private static func startsParagraph(_ rest: String) -> Bool? {
    if match(Patterns.heading, rest) != nil || isRule(rest) || fenceMarker(rest) != nil { return nil }
    if let item = listItem(rest) {
      return (rest as NSString).length > item.markLength ? false : nil
    }
    return true
  }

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

  /// The expressions the rendering reads the text with, compiled once.
  enum Patterns {
    /// An ATX heading's opening `#`s with the space after them, which makes the heading.
    static let heading = expression(#"^ {0,3}(#{1,6}) "#)
    /// A heading's closing `#`s, after a space or as its whole text, and the spaces after them.
    static let closingHashes = expression(#"(?:^|[ \t]+)(#+)[ \t]*$"#)
    /// A list item's mark and its one space with nothing after them.
    static let emptyItem = expression(#"^([ \t]*)([-+*]|\d{1,9}[.)]) $"#)
    /// A lone `-`, the start of a bullet more often than a heading's underline.
    static let typingDash = expression(#"^[ \t]*-$"#)
    static let fence = expression(#"^ {0,3}(`{3,}|~{3,})"#)
    static let setext1 = expression(#"^ {0,3}=+[ \t]*$"#)
    static let setext2 = expression(#"^ {0,3}-+[ \t]*$"#)
    static let rule = expression(#"^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$"#)
    static let listItem = expression(#"^([ \t]*)([-*+]|(\d{1,9})([.)]))( +|$)(\[[ xX]\](?: |$))?"#)
    static let code = expression(#"(`+)(?!`)(.+?)(?<!`)\1(?!`)"#)
    static let escape = expression(#"\\[!-/:-@\[-`{-~]"#)
    /// An image, whose source shows as typed: it is matched before a link so its `[alt](url)` is not one.
    static let image = expression(#"!\[[^\]\n]*\]\([^)\s]*\)"#)
    static let link = expression(#"\[([^\]\n]+)\]\(([^)\s]*)\)"#)
    static let strong = expression(#"(\*\*|__)(?=\S)(.+?)(?<=\S)\1"#)
    static let strike = expression(#"~~(?=\S)(.+?)(?<=\S)~~"#)
    static let starEmphasis = expression(#"(?<![*\\])\*(?=[^\s*])([^*]+?)(?<=[^\s*\\])\*(?!\*)"#)
    static let underscoreEmphasis = expression(#"(?<![\w_\\])_(?=[^\s_])([^_]+?)(?<=[^\s_\\])_(?![\w_])"#)

    /// A fixed pattern, which always compiles.
    static func expression(_ pattern: String) -> NSRegularExpression {
      // swift-format-ignore: NeverUseForceTry
      try! NSRegularExpression(pattern: pattern)
    }
  }

  private static func match(_ expression: NSRegularExpression, _ text: String) -> NSTextCheckingResult? {
    expression.firstMatch(in: text, range: NSRange(location: 0, length: (text as NSString).length))
  }

  /// The fence a line opens a code block with (three or more backticks or tildes, indented at most three spaces).
  private static func fenceMarker(_ line: String) -> String? {
    guard let found = match(Patterns.fence, line) else { return nil }
    let marker = (line as NSString).substring(with: found.range(at: 1))
    // A backtick fence's info string holds no backtick.
    if marker.hasPrefix("`"), (line as NSString).substring(from: NSMaxRange(found.range)).contains("`") { return nil }
    return marker
  }

  /// Whether a line closes the block `marker` opened: the same character, at least as many, and nothing after.
  private static func isFence(_ line: String, closing marker: String) -> Bool {
    guard let character = marker.first else { return false }
    let trimmed = line.trimmingCharacters(in: .whitespaces)
    return trimmed.count >= marker.count && trimmed.allSatisfy { $0 == character }
      && line.prefix { $0 == " " }.count <= 3
  }

  private static func setextLevel(_ line: String) -> Int? {
    if match(Patterns.setext1, line) != nil { return 1 }
    if match(Patterns.setext2, line) != nil { return 2 }
    return nil
  }

  static func isRule(_ line: String) -> Bool {
    match(Patterns.rule, line) != nil
  }

  /// A list item's marks: its indentation, its bullet or number (`bulletLength`), the whole mark with the space after
  /// it and a task box (`markLength`), and whether its task is done; nil for a line that is no list item.
  struct ListItem: Equatable {
    var indent: Int
    var bulletLength: Int
    var markLength: Int
    var task: Bool?
    /// Where a task item's box starts in its line.
    var taskOffset: Int?
    /// The number of an ordered item, and the character after it (`.` or `)`).
    var number: Int?
    var delimiter: Character?

    /// The length of the mark as it is drawn (`leadingMarks.ts`'s `listMark`), from the line's start: to the end of
    /// the space after the bullet or number, a task's box with it once the space after the box is typed too.
    var drawnLength: Int {
      if let box = taskOffset, markLength == box + 4 { return box + 4 }
      return indent + bulletLength + 1
    }
  }

  static func listItem(_ line: String) -> ListItem? {
    guard let found = match(Patterns.listItem, line) else { return nil }
    let string = line as NSString
    let indent = found.range(at: 1).length
    let bullet = found.range(at: 2).length
    var task: Bool?
    let box = found.range(at: 6)
    if box.location != NSNotFound {
      task = string.substring(with: NSRange(location: box.location + 1, length: 1)).lowercased() == "x"
    }
    let numberRange = found.range(at: 3)
    let number = numberRange.location == NSNotFound ? nil : Int(string.substring(with: numberRange))
    let delimiterRange = found.range(at: 4)
    let delimiter = delimiterRange.location == NSNotFound ? nil : string.substring(with: delimiterRange).first
    // An item's mark needs the space after it: a bare `-` at the end of the line is not one yet.
    guard found.range(at: 5).length > 0 else { return nil }
    return ListItem(
      indent: indent, bulletLength: bullet, markLength: found.range.length, task: task,
      taskOffset: task == nil ? nil : box.location, number: number,
      delimiter: delimiter)
  }

  /// The inline elements of `range`: code spans first, whose content nothing else styles, then escapes, images (left as
  /// typed), links, strong, struck and emphasised text.
  private static func inline(_ string: NSString, _ range: NSRange, _ rendering: inout Rendering, _ marks: inout [Mark])
  {
    guard range.length > 0 else { return }
    var taken: [NSRange] = []
    func free(_ candidate: NSRange) -> Bool {
      !taken.contains { NSIntersectionRange($0, candidate).length > 0 }
    }
    func each(_ expression: NSRegularExpression, _ body: (NSTextCheckingResult) -> Void) {
      for found in expression.matches(in: string as String, range: range) where free(found.range) { body(found) }
    }
    each(Patterns.code) { found in
      let open = found.range(at: 1)
      let close = NSRange(location: NSMaxRange(found.range) - open.length, length: open.length)
      rendering.spans.append(Span(found.range, .code))
      marks.append(Mark(range: open, scope: found.range))
      marks.append(Mark(range: close, scope: found.range))
      taken.append(found.range)
    }
    each(Patterns.escape) { found in
      marks.append(Mark(range: NSRange(location: found.range.location, length: 1), scope: found.range))
      taken.append(found.range)
    }
    each(Patterns.image) { found in taken.append(found.range) }
    each(Patterns.link) { found in
      let label = found.range(at: 1)
      rendering.spans.append(Span(label, .link))
      marks.append(Mark(range: NSRange(location: found.range.location, length: 1), scope: found.range))
      let tail = NSRange(location: NSMaxRange(label), length: NSMaxRange(found.range) - NSMaxRange(label))
      marks.append(Mark(range: tail, scope: found.range))
      taken.append(tail)
    }
    func delimited(_ expression: NSRegularExpression, _ width: Int, _ style: Style) {
      each(expression) { found in
        rendering.spans.append(Span(found.range, style))
        marks.append(Mark(range: NSRange(location: found.range.location, length: width), scope: found.range))
        marks.append(
          Mark(range: NSRange(location: NSMaxRange(found.range) - width, length: width), scope: found.range))
      }
    }
    delimited(Patterns.strong, 2, .strong)
    delimited(Patterns.strike, 2, .strike)
    delimited(Patterns.starEmphasis, 1, .emphasis)
    delimited(Patterns.underscoreEmphasis, 1, .emphasis)
  }
}
