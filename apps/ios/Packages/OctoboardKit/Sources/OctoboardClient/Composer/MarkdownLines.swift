import Foundation

/// The composer's text read line by line as the desktop's Markdown syntax tree reads it, for what its live rendering
/// (`LiveMarkdown`) and its list and quote editing (`MarkdownLists`) both need: each line's quote marks (whether each
/// reads as typed, and whether its quote started on an earlier line), the list item, quotes and heading that start the
/// rest of the line, and the fenced code block it is in (`leadingMarks.ts`'s rules). Columns count UTF-16 units of
/// the line, as the editor's text storage does.
enum MarkdownLines {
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
    /// Whether it is inside a list item: indented to an item's text on a later line of it (`- a` then `  > b`), after
    /// such a mark, or starting an item's text.
    var inItem = false

    /// Whether the space after it is typed.
    var spaced: Bool { end == column + 2 }
  }

  /// A heading's opening `#`s once the space after them is typed: the column of the first, the column after the space,
  /// and the heading's level.
  struct Heading: Equatable {
    var column: Int
    var end: Int
    var level: Int
  }

  /// A mark starting a list item's text after the item's own: a quote's, or a nested item's (`- > - a`), its offsets
  /// from `column`.
  enum Inner: Equatable {
    case quote(QuoteMark)
    case item(column: Int, ListItem)
  }

  /// What a line is as the quotes, list items and fenced code blocks around it read it.
  struct LineFacts {
    /// The line in the text, without its line break.
    var range: NSRange
    /// Its quote marks, outermost first, a quote inside a list item's later lines among them; inside a fenced code
    /// block, only those of the quotes the block is in.
    var quotes: [QuoteMark]
    /// The column after its quote marks and the one space each takes after it, where the rest of the line starts.
    var base: Int
    /// The line opening the fenced code block this line is in, its fences included; nil outside code.
    var fence: Int?
    /// Whether it is the closing fence of its block.
    var closesFence = false
    /// The list item whose mark starts the rest of the line, its offsets from `base`, as its line alone reads it: an
    /// empty one may yet be a paragraph's text (`LiveMarkdown`, `MarkdownLists` judge that from the lines around it).
    var item: ListItem?
    /// The marks that start the item's text, in order, up to one that reads as typed (`- > a`, `- > - a`); none
    /// for an empty item, or after a task's box, whose text is the item's paragraph whatever it starts with.
    var inner: [Inner] = []
    /// The heading that starts the line's text after its marks (`# a`, `> # a`, `- # a`, `- > # a`, and on an item's
    /// later line indented to its text, `- a` then `    # b`).
    var heading: Heading?
    /// Whether it continues the paragraph of a quote it has fewer marks of (a lazy continuation line), and the line
    /// that paragraph starts on.
    var lazy = false
    var paragraph: Int?
    /// The lines of the list items it is inside, outermost first, its own item not among them: by its indentation
    /// after the quote marks before each item's (`- a` then `  b`, `  > c`).
    var items: [Int] = []

    /// How deep its own item is nested: the items it is inside, each a list around its own (the desktop's list
    /// ancestors, which its `md-indent-*` counts).
    var depth: Int { items.count }

    /// The quotes the line is drawn in: those before the first mark that reads as typed.
    var drawnQuotes: Int { quotes.firstIndex { $0.end == nil } ?? quotes.count }

    /// The quotes starting the item's text.
    var innerQuotes: [QuoteMark] {
      inner.compactMap { if case .quote(let mark) = $0 { mark } else { nil } }
    }

    /// What follows its quote marks.
    var body: NSRange { NSRange(location: range.location + base, length: range.length - base) }

    func location(of column: Int) -> Int { range.location + column }
  }

  /// The lines of `string`, each with its marks and the fenced code block it is in. A quote stays open from line to
  /// line while each has its mark, and past a line of text without it that continues a paragraph of the quote (a lazy
  /// continuation line); a blank line, a line starting another block, or the end of a fenced block's quote ends it. A
  /// quote inside a list item stays open only on the item's lines, a lazy one included. A later line of a list item
  /// indented to its text may start with a quote or a heading of its own (`- a` then `  > b`), its mark further in
  /// than three spaces.
  static func facts(_ string: NSString) -> [LineFacts] {
    var result: [LineFacts] = []
    // The quotes open after the line before, each whether it is inside a list item; whether that line's text is a
    // paragraph a line can continue lazily, and the line the paragraph starts on.
    var open: [Bool] = []
    var lazy = false
    var paragraph: Int?
    var fence: (line: Int, marker: String, quotes: Int)?
    // The list items the lines are in, outermost first.
    var lists: [List] = []
    for range in lineRanges(string) {
      let index = result.count
      let text = string.substring(with: range) as NSString
      var read = quoteMarks(text, from: 0, limit: fence?.quotes, lists: lists)
      if let current = fence, read.columns.count < current.quotes {
        // The quote the block is in has ended, and the block with it.
        fence = nil
        read = quoteMarks(text, from: 0, limit: nil, lists: lists)
      }
      let base = read.base
      let rest = text.substring(from: base)
      let quotes = read.columns.enumerated().map { level, column in
        let continued = level < open.count && (!open[level] || read.inItem[level])
        return QuoteMark(
          column: column, end: quoteMarkEnd(text, column: column, continued: continued), continued: continued,
          inItem: read.inItem[level])
      }
      var line = LineFacts(range: range, quotes: quotes, base: base, fence: nil)
      let blank = rest.trimmingCharacters(in: .whitespaces).isEmpty
      let before = lists
      if !blank {
        while let last = lists.last, !inside(last, text, lists.dropLast()) { lists.removeLast() }
      } else if let end = lists.firstIndex(where: { list in
        // A blank line stays in an item only where its quote marks are those before the item's mark and the item's own
        // (`- a`, `  >`): a quote mark further out ends the list (`- a`, `>`).
        quotes.count < list.quotes || !quotes[list.quotes...].allSatisfy(\.inItem)
      }) {
        lists.removeSubrange(end...)
      }
      line.items = lists.map(\.line)
      if let current = fence {
        line.fence = current.line
        if isFence(rest, closing: current.marker) {
          line.closesFence = true
          fence = nil
        }
        open = quotes.map(\.inItem)
        lazy = false
      } else if line.drawnQuotes == quotes.count, let marker = fenceMarker(rest) {
        line.fence = index
        fence = (index, marker, quotes.count)
        open = quotes.map(\.inItem)
        lazy = false
      } else {
        let indent = lists.last.flatMap { $0.quotes == quotes.count ? $0.offset : nil } ?? 0
        readText(of: &line, text, indent: indent)
        let marks = quotes.map(\.inItem) + line.innerQuotes.map { _ in true }
        if blank {
          open = marks
          lazy = false
        } else if marks.count < open.count || lists.count < before.count, lazy, startsParagraph(rest) == true,
          quotes.allSatisfy(\.continued)
        {
          // A lazy continuation line, short of a quote's mark or an item's indentation and opening no quote of its
          // own: the quotes and items stay open.
          line.lazy = true
          line.paragraph = paragraph
          lists = before
          line.items = lists.map(\.line)
        } else {
          open = marks
          lazy = startsParagraph(rest) != nil
          paragraph = index
        }
        if !blank, let item = line.item {
          lists.append(List(quotes: quotes.count, offset: item.contentOffset, line: index))
          // A nested item's later lines are indented to its text after the quote marks before it.
          var quotes = quotes.count
          var after = base
          for mark in line.inner {
            switch mark {
            case .quote(let quote):
              quotes += 1
              after = quote.end ?? quote.column + 1
            case .item(let column, let inner):
              lists.append(List(quotes: quotes, offset: column - after + inner.contentOffset, line: index))
            }
          }
        }
      }
      result.append(line)
    }
    return result
  }

  /// A list item lines can be inside: how many quote marks come before its mark, its text's offset after them, and
  /// its line.
  private struct List {
    var quotes: Int
    var offset: Int
    var line: Int
  }

  /// Reads what starts the line's text after its quote marks: a list item's mark, the quotes and items starting the
  /// item's text, and a heading's opening `#`s, which on a line inside an item (`indent` its text's offset) may come
  /// that far further in.
  private static func readText(of line: inout LineFacts, _ text: NSString, indent: Int) {
    guard line.drawnQuotes == line.quotes.count else { return }
    var start = line.base
    if let item = listItem(text.substring(from: start)) {
      line.item = item
      start += item.markLength
      // After a task's box the text is the item's paragraph, whatever it starts with.
      guard item.task == nil else { return }
      while start < text.length {
        let (columns, after, _) = quoteMarks(text, from: start, limit: nil, lists: [])
        let quotes = columns.map { column in
          QuoteMark(
            column: column, end: quoteMarkEnd(text, column: column, continued: false), continued: false, inItem: true)
        }
        line.inner += quotes.map { .quote($0) }
        if quotes.contains(where: { $0.end == nil }) { return }
        if !columns.isEmpty { start = after }
        guard let nested = listItem(text.substring(from: start)) else { break }
        line.inner.append(.item(column: start, nested))
        start += nested.markLength
        if nested.task != nil { return }
      }
    } else if indent > 0, (text.substring(from: start) as String).prefix(while: { $0 == " " }).count >= indent {
      start += indent
    }
    let rest = text.substring(from: start)
    if let found = match(Patterns.heading, rest) {
      line.heading = Heading(
        column: start + found.range(at: 1).location, end: start + found.range.length, level: found.range(at: 1).length)
    }
  }

  /// Whether `text` is still a line of the list item `list`: indented to the item's text after its quote marks
  /// (`outer` the items it is inside).
  private static func inside(_ list: List, _ text: NSString, _ outer: ArraySlice<List>) -> Bool {
    let read = quoteMarks(text, from: 0, limit: list.quotes, lists: Array(outer))
    guard read.columns.count == list.quotes else { return false }
    var spaces = 0
    while read.base + spaces < text.length, text.character(at: read.base + spaces) == 0x20 { spaces += 1 }
    return spaces >= list.offset
  }

  /// A line's quote marks from `start`, at most `limit` of them: the columns of their `>`s, each after at most three
  /// spaces (or, inside an item of `lists` with as many quote marks before it as are read, after the item's
  /// indentation and at most three more), the column after the last and the one space it takes after it, and whether
  /// each is inside an item.
  private static func quoteMarks(
    _ text: NSString, from start: Int, limit: Int?, lists: [List]
  ) -> (columns: [Int], base: Int, inItem: [Bool]) {
    var columns: [Int] = []
    var inItem: [Bool] = []
    var position = start
    while limit.map({ columns.count < $0 }) ?? true {
      var spaces = 0
      while position + spaces < text.length, text.character(at: position + spaces) == 0x20 { spaces += 1 }
      let level = columns.count
      let indented = lists.contains { $0.quotes == level && spaces >= $0.offset && spaces <= $0.offset + 3 }
      let at = position + spaces
      guard spaces <= 3 || indented, at < text.length, text.character(at: at) == 0x3E else { break }
      columns.append(at)
      inItem.append(indented || (inItem.last ?? false))
      position = at + 1
      if position < text.length, text.character(at: position) == 0x20 { position += 1 }
    }
    return (columns, position, inItem)
  }

  /// Where the quote mark at `column` stops showing (`QuoteMark.end`): after the space typed after it, at its end
  /// before text or another mark with a space, else at its end only on a later line of its quote (`continued`).
  static func quoteMarkEnd(_ text: NSString, column: Int, continued: Bool) -> Int? {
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

  /// The expressions lines are read with, compiled once.
  enum Patterns {
    /// An ATX heading's opening `#`s with the space after them, which makes the heading.
    static let heading = expression(#"^ {0,3}(#{1,6}) "#)
    static let fence = expression(#"^ {0,3}(`{3,}|~{3,})"#)
    static let setext1 = expression(#"^ {0,3}=+[ \t]*$"#)
    static let setext2 = expression(#"^ {0,3}-+[ \t]*$"#)
    static let rule = expression(#"^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$"#)
    static let listItem = expression(#"^([ \t]*)([-*+]|(\d{1,9})([.)]))( +|$)(\[[ xX]\](?: |$))?"#)

    /// A fixed pattern, which always compiles.
    static func expression(_ pattern: String) -> NSRegularExpression {
      // swift-format-ignore: NeverUseForceTry
      try! NSRegularExpression(pattern: pattern)
    }
  }

  static func match(_ expression: NSRegularExpression, _ text: String) -> NSTextCheckingResult? {
    expression.firstMatch(in: text, range: NSRange(location: 0, length: (text as NSString).length))
  }

  /// The fence a line opens a code block with (three or more backticks or tildes, indented at most three spaces).
  static func fenceMarker(_ line: String) -> String? {
    guard let found = match(Patterns.fence, line) else { return nil }
    let marker = (line as NSString).substring(with: found.range(at: 1))
    // A backtick fence's info string holds no backtick.
    if marker.hasPrefix("`"), (line as NSString).substring(from: NSMaxRange(found.range)).contains("`") { return nil }
    return marker
  }

  /// Whether a line closes the block `marker` opened: the same character, at least as many, and nothing after.
  static func isFence(_ line: String, closing marker: String) -> Bool {
    guard let character = marker.first else { return false }
    let trimmed = line.trimmingCharacters(in: .whitespaces)
    return trimmed.count >= marker.count && trimmed.allSatisfy { $0 == character }
      && line.prefix { $0 == " " }.count <= 3
  }

  /// The level of the setext heading a line of `=`s (1) or `-`s (2) underlines; nil for any other line.
  static func setextLevel(_ line: String) -> Int? {
    if match(Patterns.setext1, line) != nil { return 1 }
    if match(Patterns.setext2, line) != nil { return 2 }
    return nil
  }

  static func isRule(_ line: String) -> Bool {
    match(Patterns.rule, line) != nil
  }

  /// A list item's marks: its indentation, its bullet or number (`bulletLength`), the whole mark with the space after
  /// it and a task box (`markLength`), and whether its task is done; nil for a line that is no list item, a rule made
  /// of bullets among them.
  struct ListItem: Equatable {
    var indent: Int
    var bulletLength: Int
    var markLength: Int
    /// The spaces after the bullet or number.
    var spaces: Int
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

    /// Where the item's text starts, which its later lines are indented to: after the spaces after its bullet or
    /// number, one of them where there are more than four (CommonMark's rule).
    var contentOffset: Int { indent + bulletLength + (spaces >= 1 && spaces <= 4 ? spaces : 1) }
  }

  static func listItem(_ line: String) -> ListItem? {
    // A thematic break made of bullets (`- ---`, `* * *`) is a rule, not an item.
    guard !isRule(line), let found = match(Patterns.listItem, line) else { return nil }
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
      indent: indent, bulletLength: bullet, markLength: found.range.length, spaces: found.range(at: 5).length,
      task: task, taskOffset: task == nil ? nil : box.location, number: number, delimiter: delimiter)
  }
}
