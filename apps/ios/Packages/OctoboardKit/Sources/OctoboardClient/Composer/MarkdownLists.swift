import Foundation

/// How lists and quotes are edited in the composer's editor ("Lists and quotes continue on a new line" in
/// `docs/product/message-composer.md`): Return, Backspace, Tab and Shift+Tab, as the desktop's editor does them
/// (`listEditing.ts`, on CodeMirror's `insertNewlineContinueMarkup` and `deleteMarkupBackward`), ported over the same
/// syntax tree (`MarkdownTree`, `MarkdownListDocument.swift`). Offsets count UTF-16 units, as the editor's do.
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
  ///   the marks of the lists and quotes it is in, a blank line first in a loose list), the whitespace before the caret
  ///   dropped and the numbered items after it renumbered;
  /// - on an empty item, one level of marks taken away: a nested item becomes an item of the list it is in, with that
  ///   list's mark (renumbered), and an item at the top loses its mark and indentation;
  /// - on a lazy continuation, only the quote marks actually present on this line;
  /// - on an empty quote line after another at the same column, both lines' marks taken away, ending the quote.
  ///
  /// Nil outside a list item or quote, or with the caret in the marks, where the new line is the key's own.
  public static func newLine(in text: String, caret: Int) -> Edit? {
    let document = Document(text)
    let tree = document.tree
    guard caret >= 0, caret <= document.string.length else { return nil }
    let index = tree.lineIndex(at: caret)
    let line = tree.lines[index]
    let lineText = document.lineText(line)
    let column = caret - line.location
    // Match breakLazyQuoteLine before continuing the parser's enclosing quote. At the start of a line
    // the node on the right owns the break. Copy the exact prefix and keep the caret after it.
    let node = tree.resolveInner(caret, side: column == 0 ? 1 : -1)
    let depth = tree.path(from: node).filter { tree.kind($0) == .blockquote }.count
    if depth > 0 {
      let marks = tree.marks(on: line).filter { tree.kind($0) == .quoteMark }.count
      if QuoteRules.level(marked: marks >= depth, pending: false) == .outside,
        let prefix = QuoteRules.prefix.firstMatch(in: lineText as String), column >= prefix.range.length
      {
        let insert = "\n" + lineText.substring(to: prefix.range.length)
        return Edit(
          [Change(NSRange(location: caret, length: 0), insert)],
          selection: NSRange(location: caret + insert.utf16.count, length: 0))
      }
    }
    var contexts = document.contexts(of: tree.resolveInner(caret, side: -1))
    while let last = contexts.last, last.from > column { contexts.removeLast() }
    guard let inner = contexts.last else { return nil }
    if inner.to - inner.spaceAfter.utf16.count > column { return nil }
    let emptyLine = column >= inner.to - inner.spaceAfter.utf16.count && isBlank(lineText, from: inner.to)

    if let item = inner.item, emptyLine {
      if tree[item].from < line.location && !isQuoteOrBlank(lineText, to: inner.to) { return nil }
      let next = contexts.count > 1 ? contexts[contexts.count - 2] : nil
      var start: Int
      var insert = ""
      if let next, next.item != nil {
        start = line.location + next.from
        insert = document.marker(next, adding: 1)
      } else {
        start = line.location + (next?.to ?? 0)
      }
      var changes = [Change(NSRange(location: start, length: caret - start), insert)]
      if tree.kind(inner.node) == .orderedList { changes += document.renumbering(after: item, offset: -2) }
      if let next, let nextItem = next.item, tree.kind(next.node) == .orderedList {
        changes += document.renumbering(after: nextItem)
      }
      return Edit(sorted(changes), selection: NSRange(location: start + insert.utf16.count, length: 0))
    }

    if inner.item == nil && emptyLine && index > 0 {
      let previous = tree.lines[index - 1]
      let previousText = document.lineText(previous)
      if let quoted = Patterns.trailingQuote.firstMatch(
        in: previousText as String, range: NSRange(location: 0, length: previousText.length)),
        quoted.range.location == inner.from
      {
        let first = NSRange(
          location: previous.location + quoted.range.location, length: previousText.length - quoted.range.location)
        let second = NSRange(location: line.location + inner.from, length: lineText.length - inner.from)
        return Edit(
          [Change(first, ""), Change(second, "")],
          selection: NSRange(location: second.location - first.length, length: 0))
      }
    }

    var changes: [Change] = []
    if let item = inner.item, tree.kind(inner.node) == .orderedList { changes += document.renumbering(after: item) }
    let continued = inner.item.map { tree[$0].from < line.location } ?? false
    var insert = ""
    if !continued || leadingMarkupLength(lineText) >= inner.to {
      for (position, context) in contexts.enumerated() {
        let last = position == contexts.count - 1
        if last && !continued {
          insert += document.marker(context, adding: 1)
        } else {
          insert += context.blank(
            width: last ? nil : Self.column(of: lineText, at: contexts[position + 1].from) - insert.utf16.count)
        }
      }
    }
    var from = caret
    while from > line.location, JavaScriptSpace.contains(document.string.character(at: from - 1)) { from -= 1 }
    if document.isLoose(inner.node) { insert = document.blankLine(contexts, line: line) + "\n" + insert }
    changes.append(Change(NSRange(location: from, length: caret - from), "\n" + insert))
    let removed = caret - from
    let before = changes.filter { $0.range.location < from }.reduce(0) { $0 + $1.text.utf16.count - $1.range.length }
    return Edit(
      sorted(changes), selection: NSRange(location: caret + before - removed + 1 + insert.utf16.count, length: 0))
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
    let tree = document.tree
    guard caret > 0, caret <= document.string.length else { return nil }
    let line = tree.line(at: caret)
    let lineText = document.lineText(line)
    func remove(from start: Int) -> Edit {
      Edit(
        [Change(NSRange(location: start, length: caret - start), "")], selection: NSRange(location: start, length: 0))
    }
    let marks = tree.marks(on: line)
    if caret == NSMaxRange(line),
      let empty = Patterns.emptyMarkup.firstMatch(
        in: lineText as String, range: NSRange(location: 0, length: lineText.length))
    {
      let code = tree.path(from: tree.resolveInner(NSMaxRange(line), side: -1)).contains {
        tree.kind($0) == .fencedCode || tree.kind($0) == .codeBlock
      }
      if !code, let last = marks.last {
        if tree.kind(last) == .quoteMark, marks.count > 1 {
          let before = tree[last].from - 1
          let spaced =
            before >= 0
            && JavaScriptSpace.contains(document.string.character(at: before))
          let insert = spaced ? "" : " "
          return Edit(
            [Change(NSRange(location: tree[last].from, length: caret - tree[last].from), insert)],
            selection: NSRange(location: tree[last].from + insert.utf16.count, length: 0))
        }
        return remove(from: line.location + empty.range(at: 1).length)
      }
    }
    let lastMark = marks.last
    if let lastMark, tree.kind(lastMark) == .quoteMark, caret == NSMaxRange(line) {
      let markEnd = tree[lastMark].to
      if markEnd < NSMaxRange(line),
        NSMaxRange(document.string.rangeOfComposedCharacterSequence(at: markEnd)) == NSMaxRange(line),
        document.string.substring(with: NSRange(location: markEnd, length: NSMaxRange(line) - markEnd))
          .contains(where: { !$0.isJavaScriptSpace })
      {
        return Edit(
          [Change(NSRange(location: markEnd, length: caret - markEnd), " ")],
          selection: NSRange(location: markEnd + 1, length: 0))
      }
    }
    if caret > line.location {
      let mark = tree.resolveInner(caret - 1, side: -1)
      if tree.kind(mark) == .headerMark, tree.openingHeaderMarkEnd(mark) == caret {
        return remove(from: tree[mark].from)
      }
    }
    if let lastMark, tree.kind(lastMark) == .quoteMark, caret == (tree.quoteMarkEnd(lastMark) ?? tree[lastMark].to),
      line.location > 0
    {
      var code: Int?
      var quote: Int?
      for node in tree.path(from: tree.resolveInner(caret, side: 1)) {
        if tree.kind(node) == .blockquote {
          quote = node
          break
        }
        if tree.kind(node) == .fencedCode { code = node }
      }
      if let quote, tree[quote].from < line.location {
        let above = tree.line(at: line.location - 1)
        if let code, tree.line(at: tree[code].from) == above {
          return Edit([], selection: NSRange(location: NSMaxRange(above), length: 0))
        }
        // Only spaces, tabs and `>` make it blank here, where the desktop reads `[ \t>]`.
        let blank = (document.lineText(above) as String).utf16.allSatisfy { [0x20, 0x09, 0x3E].contains($0) }
        if code == nil, blank {
          let removed = line.location - above.location
          return Edit(
            [Change(NSRange(location: above.location, length: removed), "")],
            selection: NSRange(location: caret - removed, length: 0))
        }
        return remove(from: line.location - 1)
      }
    }
    return deleteMarkupBackward(document, caret: caret)
  }

  /// CodeMirror's `deleteMarkupBackward`: right after the marks of the quote or item the caret's line is in, extra
  /// spaces after them, or one level of them.
  private static func deleteMarkupBackward(_ document: Document, caret: Int) -> Edit? {
    let tree = document.tree
    let line = tree.line(at: caret)
    let lineText = document.lineText(line)
    guard let inner = document.contexts(of: contextNodeForDelete(tree, caret)).last else { return nil }
    let column = caret - line.location
    let spaceEnd = inner.to - inner.spaceAfter.utf16.count + (inner.spaceAfter.isEmpty ? 0 : 1)
    if column > spaceEnd, isBlank(lineText, from: spaceEnd, to: column) {
      return Edit(
        [Change(NSRange(location: line.location + spaceEnd, length: column - spaceEnd), "")],
        selection: NSRange(location: line.location + spaceEnd, length: 0))
    }
    // Only on the line the item starts on, or with nothing but indentation and quote marks before the marks.
    guard column == spaceEnd,
      inner.item.map({ line.location <= tree[$0].from }) ?? false || isQuoteOrBlank(lineText, to: inner.to)
    else { return nil }
    let start = line.location + inner.from
    if let item = inner.item, tree[inner.node].from < tree[item].from,
      !isBlank(lineText, from: inner.from, to: inner.to)
    {
      let insert = inner.blank(
        width: Self.column(of: lineText, at: inner.to) - Self.column(of: lineText, at: inner.from))
      return Edit(
        [Change(NSRange(location: start, length: line.location + inner.to - start), insert)],
        selection: NSRange(location: start + insert.utf16.count, length: 0))
    }
    guard start < caret else { return nil }
    return Edit(
      [Change(NSRange(location: start, length: caret - start), "")], selection: NSRange(location: start, length: 0))
  }

  /// The node whose quotes and items Backspace at `offset` takes a level of (`contextNodeForDelete`): past the marks
  /// before it, into the last item of a list that ends there.
  private static func contextNodeForDelete(_ tree: Tree, _ offset: Int) -> Int {
    var node = tree.resolveInner(offset, side: -1)
    var scan = offset
    func isMark(_ node: Int) -> Bool { tree.kind(node) == .quoteMark || tree.kind(node) == .listMark }
    if isMark(node), let parent = tree.parent(node) {
      scan = tree[node].from
      node = parent
    }
    // The children are in the text's order: the one before a mark is the child before it.
    var position = tree.lastChild(of: node, startingBefore: scan)
    while let index = position {
      let before = tree.nodes[node].children[index]
      if isMark(before) {
        scan = tree[before].from
        position = index > 0 ? index - 1 : nil
      } else if tree.kind(before).isList, let last = tree[before].children.last {
        node = last
        scan = tree[last].to
        position = tree.lastChild(of: node, startingBefore: scan)
      } else {
        break
      }
    }
    return node
  }

  // MARK: - Tab and Shift+Tab

  /// What Tab does with `selection` in a list: every item it touches (with its own lines and children) one level in,
  /// a child of the item before it with its mark under that item's text, the numbered lists then renumbered. An item
  /// with no item before it at its level stays. An edit with no changes where nothing could move, so Tab stays in the
  /// text; nil outside a list item.
  public static func indent(in text: String, selection: NSRange) -> Edit? {
    let document = Document(text)
    let tree = document.tree
    let items = touchedItems(tree, selection)
    guard !items.isEmpty else { return nil }
    let touched = Set(items)
    // The item before each touched one that stays, carried on to the touched ones after it.
    var staying: [Int: Int?] = [:]
    var shifts: [Change] = []
    for item in items {
      // The item before it that stays, so that several touched in a row become children of the same one; in a quote
      // the list holds the quote's marks of its lines between its items.
      var before = tree.previousSibling(item)
      while let candidate = before {
        if let known = staying[candidate] {
          before = known
          break
        }
        guard tree.kind(candidate) == .quoteMark || touched.contains(candidate) else { break }
        before = tree.previousSibling(candidate)
      }
      staying[item] = before
      guard let before, tree.kind(before) == .listItem else { continue }
      let delta = contentColumn(document, before) - markColumn(tree, item)
      if delta > 0 { shifts += shift(document, item, by: delta) }
    }
    return moved(document, shifts, selection: selection)
  }

  /// What Shift+Tab does with `selection` in a list: every item it touches one level out, its mark at the column of
  /// the item it was under, the items after it at its old level becoming its children, the numbered lists then
  /// renumbered. An item at the top stays. An edit with no changes where nothing could move; nil outside a list item.
  public static func outdent(in text: String, selection: NSRange) -> Edit? {
    let document = Document(text)
    let tree = document.tree
    let items = touchedItems(tree, selection)
    guard !items.isEmpty else { return nil }
    var shifts: [Change] = []
    for item in items {
      guard let list = tree.parent(item), let parent = tree.parent(list), tree.kind(parent) == .listItem else {
        continue
      }
      let delta = markColumn(tree, parent) - markColumn(tree, item)
      if delta < 0 { shifts += shift(document, item, by: delta) }
    }
    return moved(document, shifts, selection: selection)
  }

  /// The list items `selection` touches, outermost only, an item inside another that is touched moving with it: on
  /// each line, the item its first mark after its quote marks is in (the desktop's `touchedItems`).
  private static func touchedItems(_ tree: Tree, _ selection: NSRange) -> [Int] {
    var items = Set<Int>()
    for index in tree.lineIndex(at: selection.location)...tree.lineIndex(at: NSMaxRange(selection)) {
      let line = tree.lines[index]
      var start = line.location
      while start < NSMaxRange(line), [0x20, 0x09, 0x3E].contains(tree.string.character(at: start)) { start += 1 }
      guard let item = tree.path(from: tree.resolveInner(start, side: 1)).first(where: { tree.kind($0) == .listItem })
      else { continue }
      items.insert(item)
    }
    // An item inside another touched one is in that one's range: one of its ancestors.
    return items.filter { item in !tree.path(from: item).dropFirst().contains(where: items.contains) }
      .sorted { tree[$0].from < tree[$1].from }
  }

  /// The column an item starts at on its line (`markColumn`): where the spaces before its mark start, past the
  /// marks of the blocks it is in.
  private static func markColumn(_ tree: Tree, _ item: Int) -> Int {
    tree[item].from - tree.line(at: tree[item].from).location
  }

  /// The column an item's text starts at: after its mark and the spaces after it, one where there are more than four.
  private static func contentColumn(_ document: Document, _ item: Int) -> Int {
    let tree = document.tree
    guard let mark = tree.child(item, .listMark) else { return markColumn(tree, item) }
    let line = tree.line(at: tree[item].from)
    let after = document.string.substring(
      with: NSRange(location: tree[mark].to, length: NSMaxRange(line) - tree[mark].to))
    let spaces = after.prefix { $0 == " " }.count
    return tree[mark].to - line.location + (spaces >= 1 && spaces <= 4 ? spaces : 1)
  }

  /// Changes moving each line of `item` by `delta` columns at its indentation: spaces put in, or taken out as far as
  /// the line has them; blank lines left alone. Its indentation is after the quote marks its own mark is behind, as
  /// many of a line's leading quote marks as there are: where the desktop puts it after all of a line's quote marks,
  /// moving the text of a quote inside the item and leaving its mark, the item's lines here move with that mark.
  private static func shift(_ document: Document, _ item: Int, by delta: Int) -> [Change] {
    let tree = document.tree
    guard let mark = tree.child(item, .listMark) else { return [] }
    let first = tree.lineIndex(at: tree[item].from)
    let markColumn = tree[mark].from - tree.lines[first].location
    let quotes = quotePrefix(document.lineText(tree.lines[first]), upTo: markColumn).count
    func changes(after quotes: Int) -> [Change?] {
      (first...tree.lineIndex(at: tree[item].to)).map { index in
        let line = tree.lines[index]
        let text = document.lineText(line)
        guard !isBlank(text, from: 0) else { return nil }
        let at = line.location + (quotePrefix(text, upTo: nil).prefix(quotes).last ?? 0)
        if delta > 0 { return Change(NSRange(location: at, length: 0), String(repeating: " ", count: delta)) }
        var spaces = 0
        while at + spaces < NSMaxRange(line), document.string.character(at: at + spaces) == 0x20 { spaces += 1 }
        let taken = min(spaces, -delta)
        return taken > 0 ? Change(NSRange(location: at, length: taken), "") : nil
      }
    }
    var moving = changes(after: quotes)
    // Where its mark's line cannot move out (no spaces before the mark: a tab, or another item's mark), its lines
    // move as the desktop moves them, a quote's after all its marks, so no quote inside it moves out alone.
    if delta < 0, moving.first == .some(nil) { moving = changes(after: .max) }
    return moving.compactMap { $0 }
  }

  /// The ends of a line's leading quote marks, each with the space or tab after it (the desktop's `quotePrefix`),
  /// those ending by `limit` where given.
  private static func quotePrefix(_ text: NSString, upTo limit: Int?) -> [Int] {
    var ends: [Int] = []
    var at = 0
    while true {
      var position = at
      while position < text.length, text.character(at: position) == 0x20 || text.character(at: position) == 0x09 {
        position += 1
      }
      guard position < text.length, text.character(at: position) == 0x3E else { break }
      position += 1
      if position < text.length, text.character(at: position) == 0x20 || text.character(at: position) == 0x09 {
        position += 1
      }
      if let limit, position > limit { break }
      ends.append(position)
      at = position
    }
    return ends
  }

  /// `shifts` made and the numbered lists then renumbered, as one edit, with `selection` moved with the text.
  private static func moved(_ document: Document, _ shifts: [Change], selection: NSRange) -> Edit {
    guard !shifts.isEmpty else { return Edit([], selection: selection) }
    let shifted = Document(applying(Edit(shifts, selection: selection), to: document.string as String))
    // The numbers renumbered in the shifted text, put back at their places before the shifts, which change only the
    // indentation before them.
    // Both in the text's order, the shifts before each number are counted once.
    var next = 0
    var moved = 0
    let numbering = renumberingAll(shifted).sorted { $0.range.location < $1.range.location }.map { change -> Change in
      while next < shifts.count,
        shifts[next].range.location + moved + shifts[next].text.utf16.count
          <= change.range.location
      {
        moved += shifts[next].text.utf16.count - shifts[next].range.length
        next += 1
      }
      return Change(NSRange(location: change.range.location - moved, length: change.range.length), change.text)
    }
    let changes = sorted(shifts + numbering)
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

  /// Changes numbering each ordered list in order (the desktop's `renumber`): a list at the top from its first item's
  /// number, a nested one from 1.
  private static func renumberingAll(_ document: Document) -> [Change] {
    let tree = document.tree
    var changes: [Change] = []
    for list in tree.all(.orderedList) {
      let nested = tree.path(from: list).dropFirst().contains { tree.kind($0) == .listItem }
      var next: Int?
      for item in tree[list].children where tree.kind(item) == .listItem {
        guard let mark = tree.child(item, .listMark) else { continue }
        let text = document.string.substring(
          with: NSRange(location: tree[mark].from, length: tree[mark].to - tree[mark].from))
        guard let typed = Patterns.typedNumber.firstMatch(in: text),
          let number = Int((text as NSString).substring(with: typed.range(at: 1)))
        else { continue }
        let expected = next ?? (nested ? 1 : number)
        if number != expected {
          changes.append(
            Change(
              NSRange(location: tree[mark].from, length: tree[mark].to - tree[mark].from),
              String(expected) + (text as NSString).substring(with: typed.range(at: 2))))
        }
        next = expected + 1
      }
    }
    return changes
  }

  // MARK: - Reading the text

  static func sorted(_ changes: [Change]) -> [Change] {
    changes.sorted { first, second in
      if first.range.location != second.range.location { return first.range.location < second.range.location }
      return first.range.length == 0 && second.range.length > 0
    }
  }

  static func isBlank(_ text: NSString, from start: Int, to end: Int? = nil) -> Bool {
    let end = min(end ?? text.length, text.length)
    guard start < end else { return true }
    return text.substring(with: NSRange(location: start, length: end - start)).allSatisfy(\.isJavaScriptSpace)
  }

  /// Whether `text` holds nothing but quote marks and whitespace up to `column`.
  static func isQuoteOrBlank(_ text: NSString, to column: Int) -> Bool {
    text.substring(to: min(column, text.length)).allSatisfy { $0.isJavaScriptSpace || $0 == ">" }
  }

  static func leadingMarkupLength(_ text: NSString) -> Int {
    Patterns.leadingMarkup.firstMatch(in: text as String, range: NSRange(location: 0, length: text.length))?.range
      .length ?? 0
  }

  enum Patterns {
    static let quote = NSRegularExpression.fixed(#"^ *>( ?)"#)
    static let ordered = NSRegularExpression.fixed(#"^( *)[0-9]+([.)])( *)"#)
    static let bullet = NSRegularExpression.fixed(#"^( *)([-+*])( {1,4}\[[ xX]\])?( +)"#)
    static let number = NSRegularExpression.fixed(#"([\#(spaces)]*)([0-9]+)(?=[.)])"#)
    static let typedNumber = NSRegularExpression.fixed(#"^([0-9]+)([.)])\z"#)
    static let trailingQuote = NSRegularExpression.fixed(#">[\#(spaces)]*\z"#)
    static let emptyMarkup = NSRegularExpression.fixed(
      #"^([\#(spaces)]*)(?:(?:[-+*]|[0-9]{1,9}[.)])[\#(spaces)]+(?:\[[ xX]\][\#(spaces)]+)?|>[\#(spaces)]?)+\z"#)
    static let leadingMarkup = NSRegularExpression.fixed(#"^[\#(spaces)0-9.)\-+*>]*"#)
    private static let spaces = JavaScriptSpace.members
  }
}
