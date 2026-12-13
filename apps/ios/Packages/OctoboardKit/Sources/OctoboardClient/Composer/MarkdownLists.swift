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
      if inner.kind == .ordered { changes += document.renumbering(after: inner.ref, offset: -2) }
      if let next, next.kind == .ordered { changes += document.renumbering(after: next.ref, offset: 0) }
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
    if inner.kind == .ordered { changes += document.renumbering(after: inner.ref, offset: 0) }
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
    if inner.isItem, document.previousSibling(of: inner.ref) != nil, !line.isBlank(from: inner.from, to: inner.to) {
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
      guard let before, let mark = document.item(item), let parent = document.item(before) else { continue }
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
      guard let mark = document.item(item),
        let parent = document.contexts(of: item).dropLast().last(where: \.isItem)
      else { continue }
      let delta = parent.markColumn - mark.markColumn
      if delta < 0 { shifts += document.shift(item, by: delta) }
    }
    return document.moved(shifts, selection: selection)
  }

  // MARK: - Reading the text

  static func sorted(_ changes: [Change]) -> [Change] {
    changes.sorted { first, second in
      if first.range.location != second.range.location { return first.range.location < second.range.location }
      return first.range.length == 0 && second.range.length > 0
    }
  }

  enum Patterns {
    static let ordered = MarkdownLines.Patterns.expression(#"^( *)(\d{1,9})([.)])( *)"#)
    static let bullet = MarkdownLines.Patterns.expression(#"^( *)([-+*])( {1,4}\[[ xX]\])?( +)"#)
    static let trailingQuote = MarkdownLines.Patterns.expression(#">\s*$"#)
    static let emptyMarkup = MarkdownLines.Patterns.expression(
      #"^(\s*)(?:(?:[-+*]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?|>\s?)+$"#)
    static let leadingMarkup = MarkdownLines.Patterns.expression(#"^[\s\d.)\-+*>]*"#)
  }
}
