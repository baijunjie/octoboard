import Foundation

/// How the composer's editor shows Markdown as it is typed ("Markdown as it is typed" in
/// `docs/product/message-composer.md`, the desktop's `liveMarkdown.ts`): the styles of the text's elements and the marks
/// hidden where the caret is not. It changes only how the text looks; the text stays the Markdown source. Ranges count
/// UTF-16 units, as the editor's text storage does. Images, tables and HTML are not rendered.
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
    /// A quote's text, behind its mark.
    case quote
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

  /// The styled text: its spans, and the marks hidden.
  public struct Rendering: Equatable, Sendable {
    public var spans: [Span] = []
    public var hidden: [NSRange] = []
  }

  /// A mark the rendering hides unless the selection reveals it: its range, and the range the selection must touch to
  /// reveal it (an inline element, or the lines of a block).
  private struct Mark {
    var range: NSRange
    var scope: NSRange
  }

  /// Renders `text`: with `selection` nil (the editor has no focus) every mark is hidden; otherwise a mark shows while
  /// the selection is in or at the edge of its inline element, or touches the lines of its block (a fenced block's
  /// fences while the selection is in the block).
  public static func render(_ text: String, selection: NSRange?) -> Rendering {
    let string = text as NSString
    var rendering = Rendering()
    var marks: [Mark] = []
    let lines = lineRanges(string)
    var fence: (open: Int, marker: String)?
    var previousParagraph: NSRange?
    var index = 0
    while index < lines.count {
      let line = lines[index]
      let content = string.substring(with: line)
      // A fenced code block: its lines code, its fences marks shown while the selection is in the block.
      if let open = fence {
        if isFence(content, closing: open.marker) {
          let block = NSRange(location: lines[open.open].location, length: NSMaxRange(line) - lines[open.open].location)
          rendering.spans.append(Span(block, .codeBlock))
          marks.append(Mark(range: lines[open.open], scope: block))
          marks.append(Mark(range: line, scope: block))
          fence = nil
        }
        index += 1
        continue
      }
      if let marker = fenceMarker(content) {
        fence = (index, marker)
        previousParagraph = nil
        index += 1
        continue
      }
      // A setext heading's underline under a paragraph line.
      if let paragraph = previousParagraph, let level = setextLevel(content) {
        rendering.spans.append(Span(paragraph, .heading(level)))
        let block = NSRange(location: paragraph.location, length: NSMaxRange(line) - paragraph.location)
        marks.append(Mark(range: line, scope: block))
        previousParagraph = nil
        index += 1
        continue
      }
      previousParagraph = nil
      if let heading = match(Patterns.heading, content) {
        let markLength = heading.range.length
        let level = heading.range(at: 1).length
        rendering.spans.append(Span(line, .heading(level)))
        marks.append(Mark(range: NSRange(location: line.location, length: markLength), scope: line))
        inline(
          string, NSRange(location: line.location + markLength, length: line.length - markLength), &rendering, &marks)
      } else if isRule(content) {
        rendering.spans.append(Span(line, .rule))
      } else if let quote = match(Patterns.quote, content) {
        let markLength = quote.range.length
        rendering.spans.append(Span(line, .quote))
        marks.append(Mark(range: NSRange(location: line.location, length: markLength), scope: line))
        inline(
          string, NSRange(location: line.location + markLength, length: line.length - markLength), &rendering, &marks)
      } else if let item = listItem(content) {
        let level = item.indent / 2
        rendering.spans.append(Span(line, .listItem(level: level, markWidth: item.markLength - item.indent)))
        let mark = NSRange(location: line.location + item.indent, length: item.bulletLength)
        rendering.spans.append(Span(mark, .listMark(level: level)))
        if let done = item.task, let box = item.taskOffset {
          rendering.spans.append(Span(NSRange(location: line.location + box, length: 3), .task(done: done)))
        }
        inline(
          string, NSRange(location: line.location + item.markLength, length: line.length - item.markLength),
          &rendering, &marks)
      } else {
        if !content.trimmingCharacters(in: .whitespaces).isEmpty { previousParagraph = line }
        inline(string, line, &rendering, &marks)
      }
      index += 1
    }
    // An unclosed fence: its block runs to the end of the text.
    if let open = fence {
      let start = lines[open.open].location
      let block = NSRange(location: start, length: string.length - start)
      rendering.spans.append(Span(block, .codeBlock))
      marks.append(Mark(range: lines[open.open], scope: block))
    }
    rendering.hidden = marks.filter { mark in
      guard let selection else { return true }
      return !reveals(selection, mark.scope)
    }.map(\.range).filter { $0.length > 0 }
    return rendering
  }

  /// Whether `selection` reveals the marks of an element over `scope`: an inline element's while it is in it or at its
  /// edge; a block's while it touches the block's lines.
  private static func reveals(_ selection: NSRange, _ scope: NSRange) -> Bool {
    // Both edges count: a caret right after an inline element's closing mark is at its edge, and one at the end of a
    // block's last line (before its line break) is on that line.
    selection.location <= NSMaxRange(scope) && NSMaxRange(selection) >= scope.location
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
    static let heading = expression(#"^ {0,3}(#{1,6})(?:[ \t]+|$)"#)
    static let quote = expression(#"^ {0,3}> ?"#)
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
