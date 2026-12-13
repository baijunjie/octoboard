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
    /// A list item's lines, indented a fixed step per `depth`: its nesting (up to four), where its typed indentation,
    /// hidden, is nothing but spaces; 0 for an item at the top, or one behind quote marks, whose spaces show as typed.
    /// Its wrapped lines start where its first line does, under its mark.
    case listItem(depth: Int)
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
    typealias Lines = MarkdownLines
    let string = text as NSString
    var rendering = Rendering()
    var marks: [Mark] = []
    var always: [NSRange] = []
    let lines = Lines.facts(string)
    // The caret's line while the editor has focus and nothing is selected: where a list item's mark, or a lone `-`,
    // just typed under a line of text reads as the start of an item rather than a heading's underline.
    let caret = selection.flatMap { $0.length == 0 ? $0.location : nil }
    let caretLine = caret.map { offset in lines.lastIndex { $0.range.location <= offset } ?? 0 }
    // The paragraph line just above, and how many quote marks it has: a setext underline makes it a heading.
    var previousParagraph: (range: NSRange, quotes: Int)?
    // How many quote marks come before the list met since the last block that ends it (a blank line, a heading, a
    // rule, a fence, a line of another quote): the lines of text after it are the list's, which a setext underline
    // does not make a heading.
    var list: Int?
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

    func hide(_ quotes: some Sequence<Lines.QuoteMark>, on line: Lines.LineFacts) {
      for mark in quotes {
        if let end = mark.end {
          always.append(NSRange(location: line.location(of: mark.column), length: end - mark.column))
        }
      }
    }

    /// Draws a heading starting at `heading`, its opening marks hidden and its closing ones shown on the lines the
    /// selection touches, with the inline elements of its text.
    func draw(_ heading: Lines.Heading, on line: Lines.LineFacts) {
      let start = line.location(of: heading.column)
      rendering.spans.append(
        Span(NSRange(location: start, length: NSMaxRange(line.range) - start), .heading(heading.level)))
      var content = NSRange(location: line.location(of: heading.end), length: line.range.length - heading.end)
      always.append(NSRange(location: line.location(of: heading.column), length: heading.end - heading.column))
      if let closing = LinePatterns.closingHashes.firstMatch(in: text, range: content) {
        marks.append(Mark(range: closing.range(at: 1), scope: line.range))
        content.length = closing.range.location - content.location
      }
      inline(string, content, &rendering, &marks)
    }

    for (index, line) in lines.enumerated() {
      let drawn = line.drawnQuotes
      hide(line.quotes.prefix(drawn), on: line)
      var depth = drawn
      var leadingEnd = drawn > 0 ? line.quotes[drawn - 1].end : nil
      defer {
        if depth > 0 { rendering.spans.append(Span(line.range, .quote(depth: depth))) }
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
        list = nil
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
      if line.lazy {
        // It continues the paragraph above in its quote, which keeps its list, and a setext underline under it at
        // its own fewer quotes is no underline of that paragraph.
        if let above = previousParagraph { previousParagraph = (body, above.quotes) }
        inline(string, body, &rendering, &marks)
        continue
      }
      let paragraph = previousParagraph.flatMap { $0.quotes == line.quotes.count ? $0.range : nil }
      previousParagraph = nil
      if list != nil && list != line.quotes.count { list = nil }
      if blank {
        list = nil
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
        if onCaretLine, caret == NSMaxRange(line.range), Lines.match(LinePatterns.typingDash, rest) != nil {
          continue
        }
        if let level = Lines.setextLevel(rest) {
          // Its underline shows while the selection touches the underline's own line.
          rendering.spans.append(Span(paragraph, .heading(level)))
          marks.append(Mark(range: body, scope: line.range))
          continue
        }
        // An empty item cannot interrupt a paragraph: the line continues it.
        if Lines.match(LinePatterns.emptyItem, rest) != nil {
          inline(string, body, &rendering, &marks)
          previousParagraph = (body, line.quotes.count)
          continue
        }
      }
      if let item = line.item {
        list = line.quotes.count
        let level = item.indent / 2
        // A nested item's typed indentation, behind nothing but spaces, is drawn as a step a level of nesting (the
        // desktop's `md-indent-*`): hidden however many spaces were typed, as the line's other leading marks are.
        let nesting = line.quotes.isEmpty && item.indent > 0 ? min(line.depth, 4) : 0
        if nesting > 0 { always.append(NSRange(location: line.range.location, length: item.indent)) }
        rendering.spans.append(Span(line.range, .listItem(depth: nesting)))
        let mark = NSRange(location: body.location + item.indent, length: item.bulletLength)
        rendering.spans.append(Span(mark, .listMark(level: level)))
        if let done = item.task, let box = item.taskOffset {
          rendering.spans.append(Span(NSRange(location: body.location + box, length: 3), .task(done: done)))
        }
        leadingEnd = line.base + item.drawnLength
        var start = line.base + item.markLength
        // A quote, a nested item or a heading starting the item's text is drawn as one, its marks hidden or drawn as
        // at a line's start; a quote mark that reads as typed leaves the rest as typed.
        marks: for mark in line.inner {
          switch mark {
          case .quote(let quote):
            guard let end = quote.end else { break marks }
            hide([quote], on: line)
            depth += 1
            leadingEnd = end
            start = end
          case .item(let column, let nested):
            let at = line.location(of: column)
            rendering.spans.append(
              Span(NSRange(location: at + nested.indent, length: nested.bulletLength), .listMark(level: level + 1)))
            if let done = nested.task, let box = nested.taskOffset {
              rendering.spans.append(Span(NSRange(location: at + box, length: 3), .task(done: done)))
            }
            leadingEnd = column + nested.drawnLength
            start = column + nested.markLength
          }
        }
        if line.innerQuotes.contains(where: { $0.end == nil }) { continue }
        if let heading = line.heading {
          leadingEnd = heading.end
          draw(heading, on: line)
          continue
        }
        inline(
          string, NSRange(location: line.location(of: start), length: line.range.length - start), &rendering, &marks)
      } else if let heading = line.heading {
        list = nil
        leadingEnd = heading.end
        draw(heading, on: line)
      } else if Lines.isRule(rest) {
        list = nil
        rendering.spans.append(Span(body, .rule))
      } else {
        if list == nil { previousParagraph = (body, line.quotes.count) }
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

  /// Where the caret goes from `caret`, put inside a line's leading marks, which show no text to be in: back to the
  /// end of the line before where it stepped back one unit from the start of the line's text in the same text (an
  /// arrow, VoiceOver's character navigation), so it can be moved back past them as past any line's start; to the
  /// start of the line's text otherwise (a tap on the marks, Home, a braille display's cursor routing, a line up or
  /// down), and on the first line. Nil where it stays.
  public static func caretOutsideLeadingMarks(_ rendering: Rendering, caret: Int, from previous: Int?) -> Int? {
    guard let span = rendering.leadingMarks.first(where: { $0.location <= caret && caret < NSMaxRange($0) }) else {
      return nil
    }
    if previous == NSMaxRange(span), caret == NSMaxRange(span) - 1, span.location > 0 { return span.location - 1 }
    return NSMaxRange(span)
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
    MarkdownLines.match(LinePatterns.emptyItem, rest)?.range(at: 2)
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
    each(InlinePatterns.code) { found in
      let open = found.range(at: 1)
      let close = NSRange(location: NSMaxRange(found.range) - open.length, length: open.length)
      rendering.spans.append(Span(found.range, .code))
      marks.append(Mark(range: open, scope: found.range))
      marks.append(Mark(range: close, scope: found.range))
      taken.append(found.range)
    }
    each(InlinePatterns.escape) { found in
      marks.append(Mark(range: NSRange(location: found.range.location, length: 1), scope: found.range))
      taken.append(found.range)
    }
    each(InlinePatterns.image) { found in taken.append(found.range) }
    each(InlinePatterns.link) { found in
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
    delimited(InlinePatterns.strong, 2, .strong)
    delimited(InlinePatterns.strike, 2, .strike)
    delimited(InlinePatterns.starEmphasis, 1, .emphasis)
    delimited(InlinePatterns.underscoreEmphasis, 1, .emphasis)
  }

  /// The expressions only the rendering reads lines with, compiled once.
  enum LinePatterns {
    /// A heading's closing `#`s, after a space or as its whole text, and the spaces after them.
    static let closingHashes = MarkdownLines.Patterns.expression(#"(?:^|[ \t]+)(#+)[ \t]*$"#)
    /// A list item's mark and its one space with nothing after them.
    static let emptyItem = MarkdownLines.Patterns.expression(#"^([ \t]*)([-+*]|\d{1,9}[.)]) $"#)
    /// A lone `-`, the start of a bullet more often than a heading's underline.
    static let typingDash = MarkdownLines.Patterns.expression(#"^[ \t]*-$"#)
  }

  /// The expressions inline elements are read with, compiled once.
  enum InlinePatterns {
    static let code = MarkdownLines.Patterns.expression(#"(`+)(?!`)(.+?)(?<!`)\1(?!`)"#)
    static let escape = MarkdownLines.Patterns.expression(#"\\[!-/:-@\[-`{-~]"#)
    /// An image, whose source shows as typed: it is matched before a link so its `[alt](url)` is not one.
    static let image = MarkdownLines.Patterns.expression(#"!\[[^\]\n]*\]\([^)\s]*\)"#)
    static let link = MarkdownLines.Patterns.expression(#"\[([^\]\n]+)\]\(([^)\s]*)\)"#)
    static let strong = MarkdownLines.Patterns.expression(#"(\*\*|__)(?=\S)(.+?)(?<=\S)\1"#)
    static let strike = MarkdownLines.Patterns.expression(#"~~(?=\S)(.+?)(?<=\S)~~"#)
    static let starEmphasis = MarkdownLines.Patterns.expression(
      #"(?<![*\\])\*(?=[^\s*])([^*]+?)(?<=[^\s*\\])\*(?!\*)"#)
    static let underscoreEmphasis = MarkdownLines.Patterns.expression(
      #"(?<![\w_\\])_(?=[^\s_])([^_]+?)(?<=[^\s_\\])_(?![\w_])"#)
  }
}
