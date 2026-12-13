import Foundation

/// The composer's text as `MarkdownLists` edits it: its lines with their quotes and list items (`Context`), read from
/// `MarkdownLines`, and the items' places in their lists.
extension MarkdownLists {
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
    /// For an item, which of its line's items it is (`Line.items`), how many quote marks come before its mark on
    /// that line, and the column after them, where nothing of its list's can be further out.
    var slot = 0
    var quotes = 0
    var base = 0

    var isItem: Bool { kind != .quote }
    var ref: ItemRef { ItemRef(line: line, slot: slot) }
    var markColumn: Int { from + spaceBefore.utf16.count }

    /// The column an item's text starts at: after its bullet or number and the spaces after it (one where there are
    /// more than four, the rest being the text's own indentation).
    var contentColumn: Int {
      let spaces = to - markColumn - bulletLength
      return markColumn + bulletLength + (spaces >= 1 && spaces <= 4 ? spaces : 1)
    }

    /// The list item whose bullet or number is at `column` of `text`, the line at `line`: its marks to the end of
    /// the spaces after them (and a task's box), with no indentation before them, which its line's reading sets; the
    /// spaces past four after the mark are the text's own. Nil where no item's mark is there.
    static func mark(in text: NSString, at column: Int, line: Int) -> Context? {
      let range = NSRange(location: column, length: text.length - column)
      guard range.length > 0 else { return nil }
      if let found = Patterns.ordered.firstMatch(in: text as String, options: .anchored, range: range) {
        var after = text.substring(with: found.range(at: 4))
        guard !after.isEmpty || NSMaxRange(found.range) == text.length else { return nil }
        var length = found.range.length
        if after.count >= 4 {
          after.removeLast(4)
          length -= 4
        }
        return Context(
          kind: .ordered, line: line, from: column, to: column + length, spaceBefore: "", spaceAfter: after,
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
        kind: .bullet, line: line, from: column, to: column + length, spaceBefore: "", spaceAfter: after, type: type,
        number: nil, bulletLength: 1)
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

  /// A list item by where its mark is: its line, and which of the line's items (`Line.items`) it is.
  struct ItemRef: Hashable, Comparable {
    var line: Int
    var slot: Int

    static func < (a: ItemRef, b: ItemRef) -> Bool { (a.line, a.slot) < (b.line, b.slot) }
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
    /// Its list items, outermost first: its own item, then those starting the item's text (`- - a`, `- > - a`),
    /// each a list's item as much as one starting a line.
    var items: [Context] = []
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

    /// The line's marks, in order, as the desktop's syntax tree reads them: its quotes' marks, its item's bullet or
    /// number, and the quotes' and items' marks that start the item's text (`MarkdownLines.LineFacts.inner`). On a
    /// line of code, only the marks of the quotes its block is in.
    func marks() -> [LineMark] {
      var result = facts.quotes.map { mark in
        LineMark(isQuote: true, from: mark.column, to: mark.column + 1, shownEnd: mark.end, continued: mark.continued)
      }
      guard let item else { return result }
      result.append(
        LineMark(
          isQuote: false, from: item.markColumn, to: item.markColumn + item.bulletLength, shownEnd: nil,
          continued: false))
      for mark in facts.inner {
        switch mark {
        case .quote(let quote):
          result.append(
            LineMark(isQuote: true, from: quote.column, to: quote.column + 1, shownEnd: quote.end, continued: false))
        case .item(let column, let nested):
          let from = column + nested.indent
          result.append(
            LineMark(isQuote: false, from: from, to: from + nested.bulletLength, shownEnd: nil, continued: false))
        }
      }
      return result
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
        if var item = line.item {
          item.quotes = line.quotes.count
          item.base = line.base
          line.item = item
          line.items = [item] + nestedItems(of: line, index: lines.count)
        }
        lines.append(line)
      }
    }

    /// The items starting the text of `line`'s own item, after it and the quote marks between them.
    private func nestedItems(of line: Line, index: Int) -> [Context] {
      var result: [Context] = []
      var quotes = line.quotes.count
      var base = line.base
      for mark in line.facts.inner {
        switch mark {
        case .quote(let quote):
          quotes += 1
          base = quote.end ?? quote.column + 1
        case .item(let column, let nested):
          guard var context = Context.mark(in: line.text, at: column + nested.indent, line: index) else { continue }
          context.slot = result.count + 1
          context.quotes = quotes
          context.base = base
          result.append(context)
        }
      }
      return result
    }

    /// The marks of the line at `index` (`Line.marks`).
    func marks(of index: Int) -> [LineMark] { lines[index].marks() }

    /// The list item whose mark starts `line`: CommonMark's, where an empty item, or a numbered one not at 1, does
    /// not interrupt the paragraph on the line before unless a list of its kind is open.
    private func item(of line: Line, index: Int) -> Context? {
      let rest = line.text.substring(from: line.base)
      if MarkdownLines.isRule(rest) { return nil }
      let indent = line.leadingSpaces(from: line.base)
      guard var context = Context.mark(in: line.text, at: line.base + indent, line: index) else { return nil }
      context.from = line.base
      context.spaceBefore = String(repeating: " ", count: indent)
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
          let open =
            ancestors.contains { $0.kind == context.kind }
            || continuesList(context, before: index, quotes: line.quotes.count)
          if interrupts && !open && (empty || (context.kind == .ordered && context.number != 1)) { return nil }
        }
      }
      return context
    }

    /// Whether an item of `context`'s list comes before it at its column, its own lines and children between: it
    /// goes on that list rather than starting one.
    private func continuesList(_ context: Context, before index: Int, quotes: Int) -> Bool {
      var position = index - 1
      while position >= 0 {
        guard let level = level(position, quotes: quotes) else {
          guard insideItem(position, quotes: quotes) else { return false }
          position -= 1
          continue
        }
        if let same = level.items.first(where: { $0.markColumn == context.markColumn }) {
          return sameList(same, context)
        }
        if level.items.contains(where: { $0.markColumn < context.markColumn }) { return false }
        guard level.empty || level.column > context.markColumn else { return false }
        position -= 1
      }
      return false
    }

    func lineIndex(at offset: Int) -> Int {
      lines.lastIndex { $0.range.location <= offset } ?? 0
    }

    /// The item `ref` names.
    func item(_ ref: ItemRef) -> Context? {
      let items = lines[ref.line].items
      return ref.slot < items.count ? items[ref.slot] : nil
    }

    /// Every list item, in the text's order.
    var allItems: [ItemRef] {
      lines.indices.flatMap { line in lines[line].items.indices.map { ItemRef(line: line, slot: $0) } }
    }

    /// The line at `position` as a list behind `quotes` quote marks reads it: the items of that list's level on it
    /// (its own and those starting its item's text after as many marks), the column its text starts at there, and
    /// whether it is blank; nil for a line with more quote marks, or with fewer and no item behind as many, which ends
    /// such a list unless it is inside one of its items.
    private func level(_ position: Int, quotes: Int) -> (items: [Context], column: Int, empty: Bool)? {
      let line = lines[position]
      let items = line.items.filter { $0.quotes == quotes }
      if line.quotes.count == quotes { return (items, line.column, line.isEmpty) }
      guard line.quotes.count < quotes, let first = items.first else { return nil }
      return (items, first.markColumn, false)
    }

    /// Whether the line at `position`, with more quote marks than a list behind `quotes`, is a line of one of its
    /// items behind quote marks of its own (`- a` then `  > b`).
    private func insideItem(_ position: Int, quotes: Int) -> Bool {
      lines[position].quotes.count > quotes && !lines[position].facts.items.isEmpty
    }

    /// The items a line starting at `column` is nested in, among the lines before `index`, outermost first: each the
    /// nearest item above at a smaller column whose text starts at or before the column of the one inside it.
    private func ancestors(ofColumn column: Int, before index: Int, quotes: Int) -> [Context] {
      var result: [Context] = []
      var column = column
      var limit = column
      var position = index - 1
      while position >= 0 {
        guard let level = level(position, quotes: quotes) else {
          if insideItem(position, quotes: quotes) {
            position -= 1
            continue
          }
          break
        }
        if level.items.isEmpty {
          if level.empty {
            position -= 1
            continue
          }
          if level.column < limit {
            // A line of text further out continues the paragraph before it, if there is one; otherwise it ends the
            // list.
            guard position > 0, !lines[position - 1].isEmpty else { break }
          }
        } else {
          for item in level.items.reversed() where item.markColumn < limit {
            if column >= item.to {
              result.insert(item, at: 0)
              column = item.markColumn
            }
            limit = item.markColumn
          }
          if let first = level.items.first, limit <= first.base { break }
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

    /// The quotes and lists the item `ref` is in, itself last.
    func contexts(of ref: ItemRef) -> [Context] {
      guard ref.slot > 0 else { return contexts(of: ref.line) }
      let all = innerContexts(of: ref.line)
      guard let end = all.firstIndex(where: { $0.isItem && $0.ref == ref }) else { return all }
      return Array(all[...end])
    }

    /// `contexts(of:)` with the quotes and items that start the text of the line's own item after it (`- > `,
    /// `- > - `), as the desktop's `getContext` gives them for the caret there.
    func innerContexts(of index: Int) -> [Context] {
      var result = contexts(of: index)
      let line = lines[index]
      guard line.item != nil else { return result }
      var nested = line.items.dropFirst().makeIterator()
      for mark in line.facts.inner {
        switch mark {
        case .quote(let quote):
          let spaced = quote.spaced
          result.append(
            Context(
              kind: .quote, line: index, from: quote.column, to: quote.column + (spaced ? 2 : 1), spaceBefore: "",
              spaceAfter: spaced ? " " : "", type: ">", number: nil, bulletLength: 1))
        case .item:
          if let next = nested.next() { result.append(next) }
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

    /// The next item of the same list after `ref`, its own children and lines passed over, at any depth of quotes
    /// and items.
    func nextSibling(of ref: ItemRef) -> ItemRef? {
      guard let mark = item(ref) else { return nil }
      var position = ref.line + 1
      while position < lines.count {
        guard let level = level(position, quotes: mark.quotes) else {
          if insideItem(position, quotes: mark.quotes) {
            position += 1
            continue
          }
          return nil
        }
        guard let outer = level.items.first else {
          if level.empty || level.column > mark.markColumn {
            position += 1
            continue
          }
          return nil
        }
        if let same = level.items.first(where: { $0.markColumn == mark.markColumn }) {
          return sameList(same, mark) ? same.ref : nil
        }
        // An item further in than the mark's text is its child; one between them, or further out, ends the list.
        guard outer.markColumn >= mark.to else { return nil }
        position += 1
      }
      return nil
    }

    /// The item of the same list before `ref`.
    func previousSibling(of ref: ItemRef) -> ItemRef? {
      guard let mark = item(ref) else { return nil }
      var position = ref.line - 1
      while position >= 0 {
        guard let level = level(position, quotes: mark.quotes) else {
          if insideItem(position, quotes: mark.quotes) {
            position -= 1
            continue
          }
          return nil
        }
        if let same = level.items.first(where: { $0.markColumn == mark.markColumn }) {
          return sameList(same, mark) ? same.ref : nil
        }
        if level.items.contains(where: { $0.markColumn < mark.markColumn }) { return nil }
        if level.empty || level.column > mark.markColumn {
          position -= 1
          continue
        }
        // A line of text further out is the paragraph of an item before it, lazily continued.
        if level.items.isEmpty, position > 0, !lines[position - 1].isEmpty {
          position -= 1
          continue
        }
        return nil
      }
      return nil
    }

    private func sameList(_ a: Context, _ b: Context) -> Bool {
      guard a.kind == b.kind else { return false }
      return a.kind == .ordered ? a.type == b.type : a.type.prefix(1) == b.type.prefix(1)
    }

    /// The numbers of the items after `ref` in its list renumbered on from its own, by `offset` more
    /// (`renumberList`): each following item numbered one past the one before it while they run on in order.
    func renumbering(after ref: ItemRef, offset: Int) -> [Change] {
      guard var previous = item(ref)?.number else { return [] }
      var changes: [Change] = []
      var next = nextSibling(of: ref)
      while let current = next, let item = item(current), let number = item.number {
        guard number == previous + 1 else { break }
        let digits = item.bulletLength - 1
        changes.append(
          Change(
            NSRange(location: lines[current.line].range.location + item.markColumn, length: digits),
            String(previous + 2 + offset)))
        previous = number
        next = nextSibling(of: current)
      }
      return changes
    }

    /// The list items `selection` touches, outermost only: an item inside another that is touched moves with it.
    /// On a line, the item its first mark after its quote marks belongs to, as the desktop resolves it: on a line of
    /// items, its first (`- - a` moves the outer item); elsewhere, the item the line is a line of.
    func touchedItems(_ selection: NSRange) -> [ItemRef] {
      let first = lineIndex(at: selection.location)
      let last = lineIndex(at: NSMaxRange(selection))
      var items: [ItemRef] = []
      for index in first...last {
        let line = lines[index]
        // A line inside an item behind quote marks of its own (`- a` then `  > b`) is the item's too.
        let item =
          line.items.isEmpty
          ? contexts(of: index).last(where: \.isItem)?.ref
            ?? line.facts.items.last.map { ItemRef(line: $0, slot: max(0, lines[$0].items.count - 1)) }
          : ItemRef(line: index, slot: 0)
        if let item, !items.contains(item) { items.append(item) }
      }
      return items.filter { item in
        !contexts(of: item).dropLast().contains { $0.isItem && items.contains($0.ref) }
      }.sorted()
    }

    /// The lines of the item `ref`: its own and those after it further in, up to the next line at its column or
    /// further out.
    func extent(of ref: ItemRef) -> ClosedRange<Int> {
      guard let mark = item(ref) else { return ref.line...ref.line }
      var end = ref.line
      var position = ref.line + 1
      while position < lines.count {
        guard let level = level(position, quotes: mark.quotes) else {
          guard insideItem(position, quotes: mark.quotes) else { break }
          // A line of the item behind quote marks of its own.
          if !lines[position].isEmpty { end = position }
          position += 1
          continue
        }
        if !level.empty {
          guard level.column > mark.markColumn else { break }
          end = position
        }
        position += 1
      }
      return ref.line...end
    }

    /// Changes moving each line of the item `ref` by `delta` columns at its indentation (after the quote marks before
    /// its mark; on its own line, before the mark of an item starting another's text): spaces put in, or taken out as
    /// far as the line has them. Empty lines are left alone.
    func shift(_ ref: ItemRef, by delta: Int) -> [Change] {
      guard let mark = item(ref) else { return [] }
      let quotes = mark.quotes
      return extent(of: ref).compactMap { position in
        let line = lines[position]
        guard !line.isEmpty else { return nil }
        let column: Int
        if position == ref.line && ref.slot > 0 {
          column = mark.from
        } else if line.quotes.count >= quotes {
          column = quotes == 0 ? 0 : line.quotes[quotes - 1].to
        } else if let nested = line.items.first(where: { $0.quotes == quotes }) {
          column = nested.from
        } else {
          return nil
        }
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
      for ref in allItems {
        guard let first = item(ref), first.kind == .ordered, previousSibling(of: ref) == nil else { continue }
        let nested = contexts(of: ref).dropLast().contains(where: \.isItem)
        var next = nested ? 1 : first.number ?? 1
        var position: ItemRef? = ref
        while let current = position, let item = item(current) {
          if item.number != next {
            changes.append(
              Change(
                NSRange(location: lines[current.line].range.location + item.markColumn, length: item.bulletLength - 1),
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
