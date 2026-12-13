import Foundation

/// The composer's text as `MarkdownLists` edits it: its syntax tree (`MarkdownLines.parse`), and what CodeMirror's
/// Markdown commands read from a tree — the quotes and list items a position is in (`getContext`), items' numbers, a
/// line's marks — over it.
extension MarkdownLists {
  typealias Tree = MarkdownLines.Tree

  /// A list item or quote a position is in, as CodeMirror's `Context`: its marks on the line it starts on (`from` to
  /// `to`, columns of that line), the spaces before and after the mark, and what a new item writes (`type`: `>`, the
  /// bullet with its box, or the number's delimiter); for an item, its list (`node`) and itself (`item`).
  struct Context: Equatable {
    var node: Int
    var from: Int
    var to: Int
    var spaceBefore: String
    var spaceAfter: String
    var type: String
    var item: Int?

    /// The marks a line inside the item or quote writes in its place: a quote's `>`, an item's blank, `width` wide
    /// where it is followed by a nested one's marks; the space after them where `trailing`.
    func blank(width: Int?, trailing: Bool = true) -> String {
      var result = spaceBefore + (item == nil ? ">" : "")
      if let width {
        while result.utf16.count < width { result += " " }
        return result
      }
      let pad = to - from - result.utf16.count - spaceAfter.utf16.count
      if pad > 0 { result += String(repeating: " ", count: pad) }
      return result + (trailing ? spaceAfter : "")
    }
  }

  /// The text with its tree.
  struct Document {
    let string: NSString
    let tree: Tree

    init(_ text: String) {
      string = text as NSString
      tree = MarkdownLines.parse(string)
    }

    func lineText(_ range: NSRange) -> NSString { string.substring(with: range) as NSString }

    /// The quotes and list items `node` is in, outermost first (`getContext`): none inside a fenced code block.
    func contexts(of node: Int) -> [Context] {
      var nodes: [Int] = []
      for current in tree.path(from: node) {
        if tree.kind(current) == .fencedCode { return [] }
        if tree.kind(current) == .listItem || tree.kind(current) == .blockquote { nodes.append(current) }
      }
      var result: [Context] = []
      for node in nodes.reversed() {
        let line = tree.line(at: tree[node].from)
        let start = tree[node].from - line.location
        let rest = lineText(line).substring(from: start)
        let whole = NSRange(location: 0, length: (rest as NSString).length)
        if tree.kind(node) == .blockquote {
          guard let found = Patterns.quote.firstMatch(in: rest, range: whole) else { continue }
          result.append(
            Context(
              node: node, from: start, to: start + found.range.length, spaceBefore: "",
              spaceAfter: (rest as NSString).substring(with: found.range(at: 1)), type: ">", item: nil))
          continue
        }
        guard let list = tree.parent(node) else { continue }
        if tree.kind(list) == .orderedList, let found = Patterns.ordered.firstMatch(in: rest, range: whole) {
          var after = (rest as NSString).substring(with: found.range(at: 3))
          var length = found.range.length
          if after.utf16.count >= 4 {
            after = String(after.dropLast(4))
            length -= 4
          }
          result.append(
            Context(
              node: list, from: start, to: start + length,
              spaceBefore: (rest as NSString).substring(with: found.range(at: 1)), spaceAfter: after,
              type: (rest as NSString).substring(with: found.range(at: 2)), item: node))
        } else if tree.kind(list) == .bulletList, let found = Patterns.bullet.firstMatch(in: rest, range: whole) {
          var after = (rest as NSString).substring(with: found.range(at: 4))
          var length = found.range.length
          if after.utf16.count > 4 {
            after = String(after.dropLast(4))
            length -= 4
          }
          var type = (rest as NSString).substring(with: found.range(at: 2))
          if found.range(at: 3).location != NSNotFound {
            let box = (rest as NSString).substring(with: found.range(at: 3))
            type += box.replacingOccurrences(of: "x", with: " ").replacingOccurrences(of: "X", with: " ")
          }
          result.append(
            Context(
              node: list, from: start, to: start + length,
              spaceBefore: (rest as NSString).substring(with: found.range(at: 1)), spaceAfter: after, type: type,
              item: node))
        }
      }
      return result
    }

    /// The marks a new item or quote line writes for `context`: the next number where `adding` is 1.
    func marker(_ context: Context, adding: Int) -> String {
      var number = ""
      if tree.kind(context.node) == .orderedList, let item = context.item, let current = itemNumber(item) {
        number = String(current.number + adding)
      }
      return context.spaceBefore + number + context.type + context.spaceAfter
    }

    /// An ordered item's number, and the range of its digits (`itemNumber`).
    func itemNumber(_ item: Int) -> (number: Int, digits: NSRange)? {
      let from = tree[item].from
      let range = NSRange(location: from, length: min(10, string.length - from))
      guard let found = Patterns.number.firstMatch(in: string as String, options: .anchored, range: range),
        let number = Int(string.substring(with: found.range(at: 2)))
      else { return nil }
      return (number, found.range(at: 2))
    }

    /// The numbers of the items after `item` in its list renumbered on from its own, by `offset` more
    /// (`renumberList`): each following item numbered one past the one before it while they run on in order.
    func renumbering(after item: Int, offset: Int = 0) -> [Change] {
      var changes: [Change] = []
      var previous = -1
      var node: Int? = item
      while let current = node {
        if tree.kind(current) == .listItem {
          guard let found = itemNumber(current) else { return changes }
          if previous >= 0 {
            if found.number != previous + 1 { return changes }
            changes.append(Change(found.digits, String(previous + 2 + offset)))
          }
          previous = found.number
        }
        node = tree.nextSibling(current)
      }
      return changes
    }

    /// Whether `list` is a list whose first two items have a blank line between them (`nonTightList`).
    func isLoose(_ list: Int) -> Bool {
      guard tree.kind(list).isList, let first = tree.child(list, .listItem),
        let second = tree.child(list, .listItem, after: first)
      else { return false }
      let line1 = tree.lineIndex(at: tree[first].to)
      let line2 = tree.lineIndex(at: tree[second].from)
      let text = lineText(tree.lines[line1]) as String
      let empty = text.allSatisfy { character in character == ">" || character.isWhitespace }
      return line1 + (empty ? 0 : 1) < line2
    }

    /// The blank marks of a line between a loose list's items (`blankLine`).
    func blankLine(_ contexts: [Context], line: NSRange) -> String {
      var insert = ""
      let last = contexts.count - 2
      guard last >= 0 else { return "" }
      for index in 0...last {
        insert += contexts[index].blank(
          width: index < last ? column(of: lineText(line), at: contexts[index + 1].from) - insert.utf16.count : nil,
          trailing: index < last)
      }
      return insert
    }
  }

  /// The column `at` units into `text`, a tab to the next multiple of four (`countColumn`).
  static func column(of text: NSString, at: Int) -> Int {
    var column = 0
    for index in 0..<min(at, text.length) {
      column += text.character(at: index) == 9 ? 4 - column % 4 : 1
    }
    return column + max(0, at - text.length)
  }
}

extension MarkdownLists.Document {
  func column(of text: NSString, at: Int) -> Int { MarkdownLists.column(of: text, at: at) }
}
