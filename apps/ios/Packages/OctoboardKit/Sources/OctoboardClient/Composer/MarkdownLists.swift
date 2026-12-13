import Foundation

/// How lists and quotes are edited in the composer's editor ("Lists and quotes continue on a new line" in
/// `docs/product/message-composer.md`): Return, Backspace, Tab and Shift+Tab, as the desktop's editor does them
/// (`listEditing.ts`, on CodeMirror's `insertNewlineContinueMarkup` and `deleteMarkupBackward`). The desktop reads the
/// text's Markdown syntax tree; this reads its lines, with CommonMark's rules for which line is a list item and which
/// item another's child. Offsets count UTF-16 units, as the editor's do.
public enum MarkdownLists {
  /// A part of the text replaced: `range`, in the text before the edit, by `text`.
  public struct Change: Equatable, Sendable {
    public var range: NSRange
    public var text: String

    public init(_ range: NSRange, _ text: String) {
      self.range = range
      self.text = text
    }
  }

  /// An edit the editor makes in place of the key's own, as one step: its changes, which do not overlap and are in
  /// the text's order (by where each starts, an insertion before a replacement starting where it does, so it goes in
  /// before the text replaced), each touching only marks, indentation and whitespace (never a chip), and the selection
  /// after it. They are made from the last.
  public struct Edit: Equatable, Sendable {
    public var changes: [Change]
    public var selection: NSRange

    public init(_ changes: [Change], selection: NSRange) {
      self.changes = changes
      self.selection = selection
    }
  }

  /// `text` with `edit`'s changes made.
  public static func applying(_ edit: Edit, to text: String) -> String {
    let result = NSMutableString(string: text)
    for change in edit.changes.reversed() { result.replaceCharacters(in: change.range, with: change.text) }
    return result as String
  }

  // MARK: - Return

  /// What Return at `caret` does in a list item or a quote (`insertNewlineContinueMarkup`, its lists kept tight):
  /// - in an item or quote with text, a new line with the same marks (the next number, an unticked box after a task,
  ///   the marks of the lists and quotes it is in), the whitespace before the caret dropped and the numbered items
  ///   after it renumbered;
  /// - on an empty item, one level of marks taken away: a nested item becomes an item of the list it is in, at that
  ///   item's column with its mark (renumbered), and an item at the top loses its mark and indentation;
  /// - on an empty quote line after another, both lines' marks taken away, ending the quote; after a line with text, a
  ///   new quote line.
  ///
  /// Nil outside a list item or quote, or with the caret in the marks, where the new line is the key's own.
  public static func newLine(in text: String, caret: Int) -> Edit? {
    let document = Document(text)
    guard caret >= 0, caret <= document.string.length else { return nil }
    let index = document.lineIndex(at: caret)
    let line = document.lines[index]
    // A line of code continues nothing, whatever its text looks like.
    guard !line.isCode else { return nil }
    let column = caret - line.range.location
    var contexts = document.editContexts(of: index)
    while let last = contexts.last, last.from > column { contexts.removeLast() }
    guard let inner = contexts.last else { return nil }
    if inner.to - inner.spaceAfter.utf16.count > column { return nil }
    let emptyLine = column >= inner.to - inner.spaceAfter.utf16.count && line.isBlank(from: inner.to)

    if inner.isItem && emptyLine {
      // A blank line inside an item's text, past its marks, is left to the key.
      if inner.line < index && !line.isQuoteOrBlank(to: inner.to) { return nil }
      let next = contexts.count > 1 ? contexts[contexts.count - 2] : nil
      var start: Int
      var insert = ""
      if let next, next.isItem {
        start = line.range.location + next.from
        insert = next.marker(adding: 1)
      } else {
        start = line.range.location + (next?.to ?? 0)
      }
      var changes = [Change(NSRange(location: start, length: caret - start), insert)]
      if inner.kind == .ordered { changes += document.renumbering(after: inner.line, offset: -2) }
      if let next, next.kind == .ordered { changes += document.renumbering(after: next.line, offset: 0) }
      return Edit(sorted(changes), selection: NSRange(location: start + insert.utf16.count, length: 0))
    }

    if inner.kind == .quote && emptyLine && index > 0 {
      let previous = document.lines[index - 1]
      if let quoted = Patterns.trailingQuote.firstMatch(
        in: previous.text as String, range: NSRange(location: 0, length: previous.text.length)),
        quoted.range.location == inner.markColumn
      {
        let first = NSRange(
          location: previous.range.location + quoted.range.location,
          length: previous.text.length - quoted.range.location)
        let second = NSRange(
          location: line.range.location + inner.markColumn, length: line.text.length - inner.markColumn)
        let removed = first.length
        return Edit(
          [Change(first, ""), Change(second, "")], selection: NSRange(location: second.location - removed, length: 0))
      }
    }

    var changes: [Change] = []
    if inner.kind == .ordered { changes += document.renumbering(after: inner.line, offset: 0) }
    let continued = inner.isItem && inner.line < index
    var insert = ""
    if !continued || line.leadingMarkupLength >= inner.to {
      for (position, context) in contexts.enumerated() {
        let last = position == contexts.count - 1
        if last && !continued {
          insert += context.marker(adding: 1)
        } else {
          insert += context.blank(width: last ? nil : contexts[position + 1].from - insert.utf16.count)
        }
      }
    }
    var from = caret
    while from > line.range.location,
      let scalar = Unicode.Scalar(document.string.character(at: from - 1)),
      CharacterSet.whitespaces.contains(scalar)
    {
      from -= 1
    }
    changes.append(Change(NSRange(location: from, length: caret - from), "\n" + insert))
    return Edit(sorted(changes), selection: NSRange(location: from + 1 + insert.utf16.count, length: 0))
  }

  // MARK: - Backspace

  /// What Backspace deleting `range`, the one character before the caret, does right after a line's marks, which the
  /// editor hides or draws once typed (`LiveMarkdown`), so that it takes away what the line visibly loses (the
  /// desktop's `deleteMarkup`):
  /// - after the marks of an empty list item or quote, all of them, the line left at its indentation; after an empty
  ///   quote's inside another quote or a list item, only its own, so each press takes one level away;
  /// - after the only character of a quote's text that follows its mark with no space, a space in its place, so the
  ///   quote stays, empty, for the next press;
  /// - after a heading's opening `#`s and their space, them;
  /// - after the marks of a quote's line other than its first, them and the line break, joining the line to the one
  ///   above; after a blank line of the quote, that line instead; on a fenced block's first line, the caret to the end
  ///   of the fence, nothing deleted;
  /// - elsewhere right after the marks, one level of them (`deleteMarkupBackward`): extra spaces after them, then a
  ///   later item's mark replaced by spaces (joining its text to the item before) or a first item's or quote's mark
  ///   deleted.
  ///
  /// None of it on a line of code, whose text only looks like marks. Nil anywhere else, where the key deletes as it
  /// does.
  public static func backspace(in text: String, deleting range: NSRange) -> Edit? {
    // The key deletes one character, which may take several units (an emoji): the rules apply to it as to one.
    let string = text as NSString
    guard range.length > 0, NSMaxRange(range) <= string.length,
      string.rangeOfComposedCharacterSequence(at: range.location) == range
    else { return nil }
    return backspace(in: text, caret: NSMaxRange(range))
  }

  /// What Backspace does with the caret at `caret` (`backspace(in:deleting:)`).
  static func backspace(in text: String, caret: Int) -> Edit? {
    let document = Document(text)
    guard caret > 0, caret <= document.string.length else { return nil }
    let index = document.lineIndex(at: caret)
    let line = document.lines[index]
    let column = caret - line.range.location
    func remove(from start: Int) -> Edit {
      Edit(
        [Change(NSRange(location: start, length: caret - start), "")], selection: NSRange(location: start, length: 0))
    }
    let marks = document.marks(of: index)
    if column == line.text.length,
      let empty = Patterns.emptyMarkup.firstMatch(in: line.text as String, range: NSRange(location: 0, length: column)),
      !line.isCode, let last = marks.last
    {
      if last.isQuote, marks.count > 1 {
        let spaced = last.from > 0 && line.isBlank(from: last.from - 1, to: last.from)
        let start = line.range.location + last.from
        let insert = spaced ? "" : " "
        return Edit(
          [Change(NSRange(location: start, length: caret - start), insert)],
          selection: NSRange(location: start + insert.utf16.count, length: 0))
      }
      return remove(from: line.range.location + empty.range(at: 1).length)
    }
    let last = marks.last
    if let last, last.isQuote, column == line.text.length, last.to < column {
      let after = line.text.substring(from: last.to)
      if after.count == 1, after.contains(where: { !$0.isWhitespace }) {
        let start = line.range.location + last.to
        return Edit(
          [Change(NSRange(location: start, length: caret - start), " ")],
          selection: NSRange(location: start + 1, length: 0))
      }
    }
    if let heading = line.headingMarks, column == NSMaxRange(heading) {
      return remove(from: line.range.location + heading.location)
    }
    if let last, last.isQuote, column == (last.shownEnd ?? last.to), index > 0, last.continued {
      let above = document.lines[index - 1]
      if line.isCode, line.facts.fence == index - 1 {
        return Edit([], selection: NSRange(location: NSMaxRange(above.range), length: 0))
      }
      if !line.isCode, above.isQuoteOrBlank(to: above.text.length) {
        let removed = line.range.location - above.range.location
        return Edit(
          [Change(NSRange(location: above.range.location, length: removed), "")],
          selection: NSRange(location: caret - removed, length: 0))
      }
      return remove(from: line.range.location - 1)
    }
    guard let inner = document.editContexts(of: index).last else { return nil }
    let spaceEnd = inner.to - inner.spaceAfter.utf16.count + (inner.spaceAfter.isEmpty ? 0 : 1)
    if column > spaceEnd, line.isBlank(from: spaceEnd, to: column) {
      return remove(from: line.range.location + spaceEnd)
    }
    guard column == spaceEnd, (inner.isItem && inner.line == index) || line.isQuoteOrBlank(to: inner.to) else {
      return nil
    }
    // A quote's mark goes, not the indentation before it, which is its item's.
    let start = line.range.location + (inner.isItem ? inner.from : inner.markColumn)
    if inner.isItem, document.previousSibling(of: inner.line) != nil, !line.isBlank(from: inner.from, to: inner.to) {
      let insert = inner.blank(width: inner.to - inner.from)
      return Edit(
        [Change(NSRange(location: start, length: line.range.location + inner.to - start), insert)],
        selection: NSRange(location: start + insert.utf16.count, length: 0))
    }
    guard start < caret else { return nil }
    return remove(from: start)
  }

  // MARK: - Tab and Shift+Tab

  /// What Tab does with `selection` in a list: every item it touches (with its own lines and children) one level in,
  /// a child of the item before it with its mark under that item's text, the numbered lists then renumbered. An item
  /// with no item before it at its level stays. An edit with no changes where nothing could move, so Tab stays in the
  /// text; nil outside a list item.
  public static func indent(in text: String, selection: NSRange) -> Edit? {
    let document = Document(text)
    let items = document.touchedItems(selection)
    guard !items.isEmpty else { return nil }
    var shifts: [Change] = []
    for item in items {
      var before = document.previousSibling(of: item)
      while let candidate = before, items.contains(candidate) { before = document.previousSibling(of: candidate) }
      guard let before, let mark = document.lines[item].item, let parent = document.lines[before].item else { continue }
      let delta = parent.contentColumn - mark.markColumn
      if delta > 0 { shifts += document.shift(item, by: delta) }
    }
    return document.moved(shifts, selection: selection)
  }

  /// What Shift+Tab does with `selection` in a list: every item it touches one level out, its mark at the column of
  /// the item it was under, the items after it at its old level becoming its children, the numbered lists then
  /// renumbered. An item at the top stays. An edit with no changes where nothing could move; nil outside a list item.
  public static func outdent(in text: String, selection: NSRange) -> Edit? {
    let document = Document(text)
    let items = document.touchedItems(selection)
    guard !items.isEmpty else { return nil }
    var shifts: [Change] = []
    for item in items {
      guard let mark = document.lines[item].item,
        let parent = document.contexts(of: item).dropLast().last(where: \.isItem)
      else { continue }
      let delta = parent.markColumn - mark.markColumn
      if delta < 0 { shifts += document.shift(item, by: delta) }
    }
    return document.moved(shifts, selection: selection)
  }

  // MARK: - Reading the text

  private static func sorted(_ changes: [Change]) -> [Change] {
    changes.sorted { first, second in
      if first.range.location != second.range.location { return first.range.location < second.range.location }
      return first.range.length == 0 && second.range.length > 0
    }
  }

  enum Patterns {
    /// A list item's bullet or number starting an item's text, with the spaces after it.
    static let innerMark = MarkdownLines.Patterns.expression(#"([-+*]|\d{1,9}[.)])(?: +|$)"#)
    static let ordered = MarkdownLines.Patterns.expression(#"^( *)(\d{1,9})([.)])( *)"#)
    static let bullet = MarkdownLines.Patterns.expression(#"^( *)([-+*])( {1,4}\[[ xX]\])?( +)"#)
    static let box = MarkdownLines.Patterns.expression(#"\[[ xX]\]"#)
    static let trailingQuote = MarkdownLines.Patterns.expression(#">\s*$"#)
    static let emptyMarkup = MarkdownLines.Patterns.expression(
      #"^(\s*)(?:(?:[-+*]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?|>\s?)+$"#)
    static let leadingMarkup = MarkdownLines.Patterns.expression(#"^[\s\d.)\-+*>]*"#)
  }

  /// A list or quote a line is in, as CodeMirror's `Context`: its marks on the line it starts (`from` to `to`, columns
  /// of that line), the spaces before and after the mark, and what a new item writes (`type`: `>`, the bullet with its
  /// box, or the number's delimiter).
  struct Context: Equatable {
    enum Kind { case quote, bullet, ordered }
    var kind: Kind
    /// The line the item or quote's marks are on.
    var line: Int
    var from: Int
    var to: Int
    var spaceBefore: String
    var spaceAfter: String
    var type: String
    var number: Int?
    /// The bullet or number with its delimiter, without the box, from `markColumn`.
    var bulletLength: Int

    var isItem: Bool { kind != .quote }
    var markColumn: Int { from + spaceBefore.utf16.count }

    /// The column an item's text starts at: after its bullet or number and the spaces after it (one where there are
    /// more than four, the rest being the text's own indentation).
    var contentColumn: Int {
      let spaces = to - markColumn - bulletLength
      return markColumn + bulletLength + (spaces >= 1 && spaces <= 4 ? spaces : 1)
    }

    /// The marks a new item or quote line writes: the next number where `adding` is 1.
    func marker(adding: Int) -> String {
      let number = kind == .ordered ? String((self.number ?? 0) + adding) : ""
      return spaceBefore + number + type + spaceAfter
    }

    /// The marks a line inside the item or quote writes in its place: a quote's `>`, an item's blank, `width` wide
    /// where it is followed by a nested one's marks.
    func blank(width: Int?) -> String {
      var result = spaceBefore + (kind == .quote ? ">" : "")
      if let width {
        while result.utf16.count < width { result += " " }
        return result
      }
      let pad = to - from - result.utf16.count - spaceAfter.utf16.count
      if pad > 0 { result += String(repeating: " ", count: pad) }
      return result + spaceAfter
    }
  }

  /// A quote's or list item's mark on a line, by its columns: a quote's `>` (`shownEnd` where it stops showing, nil
  /// while it reads as typed, and whether its quote started on an earlier line), or an item's bullet or number.
  struct LineMark: Equatable {
    var isQuote: Bool
    var from: Int
    var to: Int
    var shownEnd: Int?
    var continued: Bool
  }

  /// One line: its range in the text (without its line break), its quote marks, and the list item whose mark starts
  /// it, if one does.
  struct Line {
    var range: NSRange
    var text: NSString
    var quotes: [Context]
    var item: Context?
    /// The column after its quote marks.
    var base: Int
    /// What the line is as the quotes and fenced code blocks around it read it.
    var facts: MarkdownLines.LineFacts

    /// Whether the line is in a fenced code block, its fences included.
    var isCode: Bool { facts.fence != nil }

    /// Its heading's opening `#`s and the space after them, after its quote marks, its item's mark and the quotes
    /// starting the item's text, which the editor hides; nil for a line that is no ATX heading, or whose `#`s have no
    /// space after them yet.
    var headingMarks: NSRange? {
      guard !isCode, let heading = facts.heading else { return nil }
      return NSRange(location: heading.column, length: heading.end - heading.column)
    }

    /// The column its text starts at after its quote marks: its mark's, for an item.
    var column: Int {
      if let item { return item.markColumn }
      return base + leadingSpaces(from: base)
    }

    var isEmpty: Bool { isBlank(from: base) }

    func leadingSpaces(from column: Int) -> Int {
      var count = 0
      while column + count < text.length, text.character(at: column + count) == 0x20 { count += 1 }
      return count
    }

    func isBlank(from start: Int, to end: Int? = nil) -> Bool {
      let end = min(end ?? text.length, text.length)
      guard start < end else { return true }
      return text.substring(with: NSRange(location: start, length: end - start))
        .allSatisfy { $0 == " " || $0 == "\t" }
    }

    /// Whether the line holds nothing but quote marks and whitespace up to `column`.
    func isQuoteOrBlank(to column: Int) -> Bool {
      let end = min(column, text.length)
      return text.substring(to: end).allSatisfy { $0 == " " || $0 == "\t" || $0 == ">" }
    }

    var leadingMarkupLength: Int {
      Patterns.leadingMarkup.firstMatch(in: text as String, range: NSRange(location: 0, length: text.length))?.range
        .length ?? 0
    }
  }

  /// The text read as lines of quotes and list items.
  struct Document {
    let string: NSString
    var lines: [Line] = []

    init(_ text: String) {
      string = text as NSString
      for facts in MarkdownLines.facts(string) {
        let lineText = string.substring(with: facts.range) as NSString
        var previous = 0
        let quotes = facts.quotes.enumerated().map { level, mark in
          // Like an item's, it starts where the spaces before its mark do, which a new line inside it writes too
          // (`- a` then `  > b`, `>  > b`); only a first quote outside an item writes none.
          let from = level == 0 && !mark.inItem ? mark.column : previous
          previous = mark.column + (mark.spaced ? 2 : 1)
          return Context(
            kind: .quote, line: lines.count, from: from, to: previous,
            spaceBefore: String(repeating: " ", count: mark.column - from), spaceAfter: mark.spaced ? " " : "",
            type: ">", number: nil, bulletLength: 1)
        }
        var line = Line(range: facts.range, text: lineText, quotes: quotes, item: nil, base: facts.base, facts: facts)
        // A line of code holds no item, whatever its text looks like.
        if !line.isCode { line.item = item(of: line, index: lines.count) }
        lines.append(line)
      }
    }

    /// The marks of the line at `index`, in order, as the desktop's syntax tree reads them: its quotes' marks, its
    /// item's bullet or number, and the quotes' and items' marks that start the item's text. On a line of code, only
    /// the marks of the quotes its block is in.
    func marks(of index: Int) -> [LineMark] {
      let line = lines[index]
      var result = line.facts.quotes.map { mark in
        LineMark(isQuote: true, from: mark.column, to: mark.column + 1, shownEnd: mark.end, continued: mark.continued)
      }
      guard let item = line.item else { return result }
      result.append(
        LineMark(
          isQuote: false, from: item.markColumn, to: item.markColumn + item.bulletLength, shownEnd: nil,
          continued: false))
      // After a task's box the text is the item's paragraph, whatever it starts with.
      if line.facts.item?.task != nil || item.type.contains("[") { return result }
      var position = item.to
      while true {
        position += line.leadingSpaces(from: position)
        let rest = NSRange(location: position, length: line.text.length - position)
        if position < line.text.length, line.text.character(at: position) == 0x3E {
          let end = MarkdownLines.quoteMarkEnd(line.text, column: position, continued: false)
          result.append(LineMark(isQuote: true, from: position, to: position + 1, shownEnd: end, continued: false))
          position = end ?? position + 1
        } else if let found = Patterns.innerMark.firstMatch(in: line.text as String, options: .anchored, range: rest) {
          result.append(
            LineMark(
              isQuote: false, from: position, to: position + found.range(at: 1).length, shownEnd: nil,
              continued: false))
          position = NSMaxRange(found.range)
          if Patterns.box.firstMatch(
            in: line.text as String, options: .anchored,
            range: NSRange(location: position, length: line.text.length - position)) != nil
          {
            break
          }
        } else {
          break
        }
      }
      return result
    }

    /// The list item whose mark starts `line`: CommonMark's, where an empty item, or a numbered one not at 1, does
    /// not interrupt the paragraph on the line before unless a list of its kind is open.
    private func item(of line: Line, index: Int) -> Context? {
      let rest = line.text.substring(from: line.base)
      let restRange = NSRange(location: 0, length: (rest as NSString).length)
      if MarkdownLines.isRule(rest) { return nil }
      var context: Context
      if let found = Patterns.ordered.firstMatch(in: rest, range: restRange) {
        var after = (rest as NSString).substring(with: found.range(at: 4))
        guard !after.isEmpty || NSMaxRange(found.range) == restRange.length else { return nil }
        var length = found.range.length
        if after.count >= 4 {
          after.removeLast(4)
          length -= 4
        }
        let indent = found.range(at: 1).length
        context = Context(
          kind: .ordered, line: index, from: line.base, to: line.base + length,
          spaceBefore: String(repeating: " ", count: indent), spaceAfter: after,
          type: (rest as NSString).substring(with: found.range(at: 3)),
          number: Int((rest as NSString).substring(with: found.range(at: 2))),
          bulletLength: found.range(at: 2).length + 1)
      } else if let found = Patterns.bullet.firstMatch(in: rest, range: restRange) {
        var after = (rest as NSString).substring(with: found.range(at: 4))
        var length = found.range.length
        if after.count > 4 {
          after.removeLast(4)
          length -= 4
        }
        var type = (rest as NSString).substring(with: found.range(at: 2))
        if found.range(at: 3).location != NSNotFound {
          type += (rest as NSString).substring(with: found.range(at: 3)).replacingOccurrences(of: "x", with: " ")
            .replacingOccurrences(of: "X", with: " ")
        }
        let indent = found.range(at: 1).length
        context = Context(
          kind: .bullet, line: index, from: line.base, to: line.base + length,
          spaceBefore: String(repeating: " ", count: indent), spaceAfter: after, type: type, number: nil,
          bulletLength: 1)
      } else {
        return nil
      }
      let empty = line.isBlank(from: context.to)
      let ancestors = ancestors(ofColumn: context.markColumn, before: index, quotes: line.quotes.count)
      // An item nested in the item before starts where that item's text does.
      if let parent = ancestors.last {
        let from = max(line.base, min(context.markColumn, parent.to))
        context.spaceBefore = String(repeating: " ", count: context.markColumn - from)
        context.from = from
      }
      if index > 0 {
        let previous = lines[index - 1]
        if previous.quotes.count == line.quotes.count, !previous.isEmpty {
          let interrupts: Bool
          if let item = previous.item {
            interrupts = !previous.isBlank(from: item.to) && context.markColumn >= item.to
          } else {
            interrupts = true
          }
          // As the desktop's parser reads it: an item can interrupt a paragraph where a list of its kind is open;
          // elsewhere only one with text, and a numbered one only from 1.
          let open = ancestors.contains { $0.kind == context.kind }
          if interrupts && !open && (empty || (context.kind == .ordered && context.number != 1)) { return nil }
        }
      }
      return context
    }

    func lineIndex(at offset: Int) -> Int {
      lines.lastIndex { $0.range.location <= offset } ?? 0
    }

    /// The items a line starting at `column` is nested in, among the lines before `index`, outermost first: each the
    /// nearest item above at a smaller column whose text starts at or before the column of the one inside it.
    private func ancestors(ofColumn column: Int, before index: Int, quotes: Int) -> [Context] {
      var result: [Context] = []
      var column = column
      var limit = column
      var position = index - 1
      while position >= 0 {
        let line = lines[position]
        guard line.quotes.count == quotes else { break }
        if line.isEmpty {
          position -= 1
          continue
        }
        if let item = line.item {
          if item.markColumn < limit {
            if column >= item.to {
              result.insert(item, at: 0)
              column = item.markColumn
            }
            limit = item.markColumn
            if limit <= line.base { break }
          }
        } else if line.column < limit {
          // A line of text further out continues the paragraph before it, if there is one; otherwise it ends the list.
          guard position > 0, !lines[position - 1].isEmpty else { break }
        }
        position -= 1
      }
      return result
    }

    /// The quotes and lists the line at `index` is in, outermost first, as CodeMirror's `getContext` gives them: its
    /// quote marks, the items it is nested in, and its own item.
    func contexts(of index: Int) -> [Context] {
      let line = lines[index]
      var result = line.quotes
      result += ancestors(ofColumn: line.column, before: index, quotes: line.quotes.count)
      if let item = line.item { result.append(item) }
      return result
    }

    /// `contexts(of:)` with the quotes and items that start the text of the line's own item after it (`- > `,
    /// `- > - `), as the desktop's `getContext` gives them for the caret there.
    func innerContexts(of index: Int) -> [Context] {
      var result = contexts(of: index)
      let line = lines[index]
      guard let item = line.item else { return result }
      for mark in marks(of: index).drop(while: { $0.from <= item.markColumn }) {
        if mark.isQuote {
          let spaced = mark.shownEnd == mark.to + 1
          result.append(
            Context(
              kind: .quote, line: index, from: mark.from, to: mark.to + (spaced ? 1 : 0), spaceBefore: "",
              spaceAfter: spaced ? " " : "", type: ">", number: nil, bulletLength: 1))
        } else if let nested = nestedItem(at: mark.from, of: index) {
          result.append(nested)
        }
      }
      return result
    }

    /// The contexts the caret on the line at `index` is in for Return and Backspace: on a lazy continuation line,
    /// those of the paragraph it continues, whose quote it lacks the marks of (`- > a` then `  b`).
    func editContexts(of index: Int) -> [Context] {
      let line = lines[index]
      if line.facts.lazy, let start = line.facts.paragraph { return innerContexts(of: start) }
      return innerContexts(of: index)
    }

    /// The item whose bullet or number is at `column` of the line at `index`, starting its item's text.
    private func nestedItem(at column: Int, of index: Int) -> Context? {
      let text = lines[index].text
      let range = NSRange(location: column, length: text.length - column)
      if let found = Patterns.ordered.firstMatch(in: text as String, options: .anchored, range: range) {
        var after = text.substring(with: found.range(at: 4))
        var length = found.range.length
        if after.count >= 4 {
          after.removeLast(4)
          length -= 4
        }
        return Context(
          kind: .ordered, line: index, from: column, to: column + length, spaceBefore: "", spaceAfter: after,
          type: text.substring(with: found.range(at: 3)), number: Int(text.substring(with: found.range(at: 2))),
          bulletLength: found.range(at: 2).length + 1)
      }
      guard let found = Patterns.bullet.firstMatch(in: text as String, options: .anchored, range: range) else {
        return nil
      }
      var after = text.substring(with: found.range(at: 4))
      var length = found.range.length
      if after.count > 4 {
        after.removeLast(4)
        length -= 4
      }
      var type = text.substring(with: found.range(at: 2))
      if found.range(at: 3).location != NSNotFound {
        type += text.substring(with: found.range(at: 3)).replacingOccurrences(of: "x", with: " ")
          .replacingOccurrences(of: "X", with: " ")
      }
      return Context(
        kind: .bullet, line: index, from: column, to: column + length, spaceBefore: "", spaceAfter: after, type: type,
        number: nil, bulletLength: 1)
    }

    /// The next item of the same list after the item at `index`, its own children and lines passed over.
    func nextSibling(of index: Int) -> Int? {
      guard let mark = lines[index].item else { return nil }
      var position = index + 1
      while position < lines.count {
        let line = lines[position]
        guard line.quotes.count == lines[index].quotes.count else { return nil }
        if line.isEmpty {
          position += 1
          continue
        }
        if line.column > mark.markColumn && (line.item == nil || line.column >= mark.to) {
          position += 1
          continue
        }
        guard let item = line.item, item.markColumn == mark.markColumn, sameList(item, mark) else { return nil }
        return position
      }
      return nil
    }

    /// The item of the same list before the item at `index`.
    func previousSibling(of index: Int) -> Int? {
      guard let mark = lines[index].item else { return nil }
      var position = index - 1
      while position >= 0 {
        let line = lines[position]
        guard line.quotes.count == lines[index].quotes.count else { return nil }
        if line.isEmpty || line.column > mark.markColumn {
          position -= 1
          continue
        }
        guard let item = line.item, item.markColumn == mark.markColumn, sameList(item, mark) else {
          // A line of text further out is the paragraph of an item before it, lazily continued.
          if line.item == nil, position > 0, !lines[position - 1].isEmpty {
            position -= 1
            continue
          }
          return nil
        }
        return position
      }
      return nil
    }

    private func sameList(_ a: Context, _ b: Context) -> Bool {
      guard a.kind == b.kind else { return false }
      return a.kind == .ordered ? a.type == b.type : a.type.prefix(1) == b.type.prefix(1)
    }

    /// The numbers of the items after the item at `index` in its list renumbered on from its own, by `offset` more
    /// (`renumberList`): each following item numbered one past the one before it while they run on in order.
    func renumbering(after index: Int, offset: Int) -> [Change] {
      guard var previous = lines[index].item?.number else { return [] }
      var changes: [Change] = []
      var next = nextSibling(of: index)
      while let position = next, let item = lines[position].item, let number = item.number {
        guard number == previous + 1 else { break }
        let digits = item.bulletLength - 1
        changes.append(
          Change(
            NSRange(location: lines[position].range.location + item.markColumn, length: digits),
            String(previous + 2 + offset)))
        previous = number
        next = nextSibling(of: position)
      }
      return changes
    }

    /// The list items `selection` touches, outermost only: an item inside another that is touched moves with it.
    func touchedItems(_ selection: NSRange) -> [Int] {
      let first = lineIndex(at: selection.location)
      let last = lineIndex(at: NSMaxRange(selection))
      var items: [Int] = []
      for index in first...last {
        // A line inside an item behind quote marks of its own (`- a` then `  > b`) is the item's too.
        let item =
          lines[index].item != nil
          ? index : contexts(of: index).last(where: \.isItem)?.line ?? lines[index].facts.items.last
        if let item, !items.contains(item) { items.append(item) }
      }
      return items.filter { item in
        !contexts(of: item).dropLast().contains { $0.isItem && items.contains($0.line) }
      }.sorted()
    }

    /// The lines of the item at `index`: its own and those after it further in, up to the next line at its column or
    /// further out.
    func extent(of index: Int) -> ClosedRange<Int> {
      guard let mark = lines[index].item else { return index...index }
      var end = index
      var position = index + 1
      while position < lines.count {
        let line = lines[position]
        if line.facts.items.contains(index) {
          // A line of the item behind quote marks of its own.
          if !line.isEmpty { end = position }
          position += 1
          continue
        }
        guard line.quotes.count == lines[index].quotes.count else { break }
        if !line.isEmpty {
          guard line.column > mark.markColumn else { break }
          end = position
        }
        position += 1
      }
      return index...end
    }

    /// Changes moving each line of the item at `index` by `delta` columns at its indentation (after the quote marks
    /// its item's line has): spaces put in, or taken out as far as the line has them. Empty lines are left alone.
    func shift(_ index: Int, by delta: Int) -> [Change] {
      let quotes = lines[index].quotes.count
      return extent(of: index).compactMap { position in
        let line = lines[position]
        guard !line.isEmpty, line.quotes.count >= quotes else { return nil }
        let column = quotes == 0 ? 0 : line.quotes[quotes - 1].to
        let at = line.range.location + column
        if delta > 0 { return Change(NSRange(location: at, length: 0), String(repeating: " ", count: delta)) }
        let spaces = min(line.leadingSpaces(from: column), -delta)
        return spaces > 0 ? Change(NSRange(location: at, length: spaces), "") : nil
      }
    }

    /// `shifts` made and the numbered lists then renumbered, as one edit, with `selection` moved with the text.
    func moved(_ shifts: [Change], selection: NSRange) -> Edit {
      guard !shifts.isEmpty else { return Edit([], selection: selection) }
      let shifted = Document(applying(Edit(shifts, selection: selection), to: string as String))
      // The numbers renumbered in the shifted text, put back at their places before the shifts, which change only the
      // indentation before them.
      let numbering = shifted.renumberingAll().map { change -> Change in
        var location = change.range.location
        var moved = 0
        for shift in shifts {
          let shiftedAt = shift.range.location + moved
          guard shiftedAt + shift.text.utf16.count <= location else { break }
          moved += shift.text.utf16.count - shift.range.length
        }
        location -= moved
        return Change(NSRange(location: location, length: change.range.length), change.text)
      }
      let changes = MarkdownLists.sorted(shifts + numbering)
      func map(_ position: Int) -> Int {
        var result = position
        for change in changes {
          if NSMaxRange(change.range) <= position {
            result += change.text.utf16.count - change.range.length
          } else if change.range.location < position {
            result += change.range.location - position
          }
        }
        return result
      }
      let start = map(selection.location)
      let end = map(NSMaxRange(selection))
      return Edit(changes, selection: NSRange(location: start, length: max(0, end - start)))
    }

    /// Changes numbering each numbered list in order: a list at the top from its first item's number, a nested one
    /// from 1.
    func renumberingAll() -> [Change] {
      var changes: [Change] = []
      for index in lines.indices {
        guard let first = lines[index].item, first.kind == .ordered, previousSibling(of: index) == nil else { continue }
        let nested = contexts(of: index).dropLast().contains(where: \.isItem)
        var next = nested ? 1 : first.number ?? 1
        var position: Int? = index
        while let current = position, let item = lines[current].item {
          if item.number != next {
            changes.append(
              Change(
                NSRange(location: lines[current].range.location + item.markColumn, length: item.bulletLength - 1),
                String(next)))
          }
          next += 1
          position = nextSibling(of: current)
        }
      }
      return changes
    }
  }
}
