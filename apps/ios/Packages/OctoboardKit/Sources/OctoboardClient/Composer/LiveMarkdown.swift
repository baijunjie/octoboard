import Foundation

/// How the composer's editor shows Markdown as it is typed ("Markdown as it is typed" in
/// `docs/product/message-composer.md`, the desktop's `liveMarkdown.ts` and `leadingMarks.ts`): the styles of the text's
/// elements, a line's leading marks drawn or hidden always, and the other marks hidden where the caret is not. It
/// changes only how the text looks; the text stays the Markdown source. Ranges count UTF-16 units, as the editor's text
/// storage does. Images and HTML are not rendered, and a table shows as its text with its cells styled.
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
    /// A quote's lazy continuation line, which Markdown takes into the quote: its text in the quote's colour, the line
    /// not drawn in the quote.
    case quoteText
    /// A link or an image, marks and target included, or an address: in the link colour.
    case link
    /// A list item's bullet or number, drawn always.
    case listMark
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
  /// It reads the text's syntax tree (`MarkdownTree`) node by node, as the desktop's `render` does.
  public static func render(_ text: String, selection: NSRange?) -> Rendering {
    let string = text as NSString
    let tree = MarkdownTree(string)
    var context = Context(string: string, tree: tree, selection: selection)
    context.visit(MarkdownTree.root)
    var rendering = context.rendering
    // A list item's mark just typed with its space where the item, empty, is not yet a list (after a paragraph's
    // line): drawn as an item's at once.
    if let line = context.caretLine, let pending = context.pendingListMark(line) {
      rendering.spans.append(Span(pending, .listMark))
    }
    for (line, depth) in context.quoteDepths.sorted(by: { $0.key < $1.key }) {
      rendering.spans.append(Span(tree.lines[line], .quote(depth: depth)))
    }
    for line in context.lazyLines.subtracting(context.quoteDepths.keys).sorted() {
      rendering.spans.append(Span(tree.lines[line], .quoteText))
    }
    rendering.leadingMarks = tree.lines.indices.compactMap { context.leadingMarkSpan($0) }
    rendering.hidden =
      (context.hidden
      + context.marks.filter { mark in
        guard let selection else { return true }
        return !reveals(selection, mark.scope)
      }.map(\.range)).filter { $0.length > 0 }
    return rendering
  }

  /// What rendering a text gathers as it goes through its tree.
  private struct Context {
    typealias Tree = MarkdownTree

    let string: NSString
    let tree: Tree
    let selection: NSRange?
    var rendering = Rendering()
    /// The marks hidden whatever the selection.
    var hidden: [NSRange] = []
    /// The inline elements' marks, hidden unless the selection reveals them.
    var marks: [Mark] = []
    /// The lines of a quote whose `>` was just typed, nothing after it yet, read as typed text: nothing in them is drawn
    /// as a block (a heading, a list item's mark). A quote is met before what it holds.
    var plainLines = Set<Int>()
    /// How many quotes each quoted line is drawn in.
    var quoteDepths: [Int: Int] = [:]
    /// The lines a quote takes in lazily, without its `>`: in the quote's colour, not drawn in it.
    var lazyLines = Set<Int>()
    /// The lines drawn as a list item's, by the first list mark on each.
    var itemLines = Set<Int>()
    /// How many quote marks each line holds, whichever quote each belongs to.
    let quoteMarksOn: [Int: Int]
    /// The lines the selection touches, while the editor has focus: where the marks show.
    let active: ClosedRange<Int>?
    /// The caret's line while the editor has focus and nothing is selected.
    let caretLine: Int?

    init(string: NSString, tree: Tree, selection: NSRange?) {
      self.string = string
      self.tree = tree
      self.selection = selection
      var counts: [Int: Int] = [:]
      for mark in tree.all(.quoteMark) { counts[tree.lineIndex(at: tree[mark].from), default: 0] += 1 }
      quoteMarksOn = counts
      active = selection.map { tree.lineIndex(at: $0.location)...tree.lineIndex(at: NSMaxRange($0)) }
      caretLine = selection.flatMap { $0.length == 0 ? tree.lineIndex(at: $0.location) : nil }
    }

    func isActive(_ offset: Int) -> Bool { active?.contains(tree.lineIndex(at: offset)) ?? false }

    /// Whether the selection touches `from`–`to` while the editor has focus.
    func touched(_ from: Int, _ to: Int) -> Bool {
      guard let selection else { return false }
      return selection.location <= to && NSMaxRange(selection) >= from
    }

    mutating func hide(_ from: Int, _ to: Int) {
      if from < to { hidden.append(NSRange(location: from, length: to - from)) }
    }

    /// The marks of a quote a block left undrawn is in: hidden as on the quote's other lines.
    mutating func hideQuoteMarks(_ block: Int) {
      for child in tree[block].children where tree.kind(child) == .quoteMark {
        if let end = tree.quoteMarkEnd(child) { hide(tree[child].from, end) }
      }
    }

    /// Where line `index`'s text starts after the marks of the quotes it is in, with the space after each.
    func afterQuoteMarks(_ index: Int) -> Int {
      let line = tree.lines[index]
      var at = line.location
      while true {
        let start = skipBlanks(at, to: NSMaxRange(line))
        let mark = tree.resolveInner(start, side: 1)
        guard tree.kind(mark) == .quoteMark, tree[mark].from == start else { return at }
        at = tree.quoteMarkEnd(mark) ?? tree[mark].to
      }
    }

    func skipBlanks(_ from: Int, to end: Int) -> Int {
      var at = from
      while at < end, string.character(at: at) == 0x20 || string.character(at: at) == 0x09 { at += 1 }
      return at
    }

    /// A list item's mark and space with nothing after them on the caret's line, inside a quote too, where Markdown
    /// does not take it for a list yet: an empty item cannot interrupt a paragraph, so it reads as the paragraph's
    /// text or, a `-`, as a heading's underline, until the item has text. The range of its bullet or number.
    func pendingListMark(_ index: Int) -> NSRange? {
      guard index == caretLine else { return nil }
      let line = tree.lines[index]
      let start = afterQuoteMarks(index)
      let rest = string.substring(with: NSRange(location: start, length: NSMaxRange(line) - start))
      guard let typed = LinePatterns.emptyItem.firstMatch(in: rest) else { return nil }
      let from = start + typed.range(at: 1).length
      if tree.kind(tree.resolveInner(from, side: 1)) == .listMark { return nil }
      return NSRange(location: from, length: typed.range(at: 2).length)
    }

    /// A lone `-` just typed on the line `index`, the caret at its end, inside a quote too: the start of a bullet more
    /// often than a heading's underline, which a longer run of `-`s or `=`s still makes.
    func typingDash(_ index: Int) -> Bool {
      let line = tree.lines[index]
      guard let selection, selection.length == 0, selection.location == NSMaxRange(line) else { return false }
      let start = afterQuoteMarks(index)
      let rest = string.substring(with: NSRange(location: start, length: NSMaxRange(line) - start))
      return LinePatterns.typingDash.firstMatch(in: rest) != nil
    }

    /// The part of line `index` its leading marks take where they are drawn or hidden, from its start to where its own
    /// text starts: a quote's marks, a list item's mark, a heading's opening `#`s, one inside another, each once it
    /// counts as typed; the whole line for a list item's mark drawn before Markdown takes it for one.
    func leadingMarkSpan(_ index: Int) -> NSRange? {
      let line = tree.lines[index]
      var at = line.location
      var end: Int?
      while true {
        at = skipBlanks(at, to: NSMaxRange(line))
        let node = tree.resolveInner(at, side: 1)
        guard tree[node].from == at else { break }
        let next: Int?
        switch tree.kind(node) {
        case .quoteMark: next = tree.quoteMarkEnd(node)
        case .listMark: next = tree.listMarkEnd(node)?.end
        case .headerMark: next = tree.openingHeaderMarkEnd(node)
        default: next = nil
        }
        guard let next else { break }
        at = next
        end = next
      }
      if pendingListMark(index) != nil { return line }
      return end.map { NSRange(location: line.location, length: $0 - line.location) }
    }

    /// The inline elements of a leaf's text from `from` to `to`, read across its lines as the desktop's parser reads
    /// a leaf (`MarkdownInline`): the marks of the quotes on its later lines read as spaces, as that parser scrubs
    /// them. In a table (`cells`), each row's cells are read on their own, as the desktop's parser splits them
    /// (`MarkdownTree.Parser.row`), and the delimiter row (its second line) is not read.
    mutating func inlineText(of leaf: Int, from: Int, to: Int, cells: Bool = false) {
      guard from < to else { return }
      if cells {
        let first = tree.lineIndex(at: from)
        for index in first...tree.lineIndex(at: to) where index != first + 1 {
          let line = tree.lines[index]
          inlineCells(of: leaf, max(from, line.location), min(to, NSMaxRange(line)))
        }
        return
      }
      var text = units(from, to)
      for child in tree.nodes[leaf].children where tree.nodes[child].kind == .quoteMark {
        let mark = tree.nodes[child]
        guard mark.from > from, mark.to <= to else { continue }
        for at in mark.from..<mark.to { text[at - from] = 0x20 }
      }
      for element in MarkdownInline.parse(text, offset: from) { style(element) }
    }

    /// Styles a table row's cells from `from` to `end`, each on its own, past the marks of the quotes it is in.
    mutating func inlineCells(of leaf: Int, _ from: Int, _ end: Int) {
      var start = from
      for child in tree.nodes[leaf].children where tree.nodes[child].kind == .quoteMark {
        let mark = tree.nodes[child]
        if mark.from >= start && mark.to <= end { start = mark.to }
      }
      start = skipBlanks(start, to: end)
      guard start < end else { return }
      let row = units(start, end)
      for cell in MarkdownTree.Parser.row(row).cells {
        let text = Array(row[cell])
        for element in MarkdownInline.parse(text, offset: start + cell.lowerBound) { style(element) }
      }
    }

    /// The text's UTF-16 units from `from` to `to`.
    func units(_ from: Int, _ to: Int) -> [UInt16] {
      [UInt16](unsafeUninitializedCapacity: to - from) { buffer, count in
        string.getCharacters(buffer.baseAddress!, range: NSRange(location: from, length: to - from))
        count = to - from
      }
    }

    /// Styles an inline element and those in it as the desktop's highlighter and `render` do: emphasis, strong, struck
    /// text and code with their marks hidden unless the selection touches the element; a link and an image in the link
    /// colour, marks included, and an autolink's and a bare link's address; a link's and an autolink's opening mark and
    /// what follows its text (an autolink's closing mark) hidden unless the selection touches it, an image's left as
    /// typed; an escape's backslash hidden unless the selection touches the escape.
    mutating func style(_ element: MarkdownInline.Element) {
      let range = NSRange(location: element.from, length: element.to - element.from)
      func hideMarks(_ kind: MarkdownInline.Kind) {
        for child in element.children where child.kind == kind {
          marks.append(Mark(range: NSRange(location: child.from, length: child.to - child.from), scope: range))
        }
      }
      switch element.kind {
      case .emphasis:
        rendering.spans.append(Span(range, .emphasis))
        hideMarks(.emphasisMark)
      case .strongEmphasis:
        rendering.spans.append(Span(range, .strong))
        hideMarks(.emphasisMark)
      case .strikethrough:
        rendering.spans.append(Span(range, .strike))
        hideMarks(.strikethroughMark)
      case .inlineCode:
        rendering.spans.append(Span(range, .code))
        hideMarks(.codeMark)
      case .link, .autolink:
        // A link's colour takes in its marks; an autolink's only its address (its `.url`), as the desktop's highlighter
        // gives the link tag to what a link holds and the URL tag to an autolink alone.
        if element.kind == .link { rendering.spans.append(Span(range, .link)) }
        let linkMarks = element.children.filter { $0.kind == .linkMark }
        if let opening = linkMarks.first {
          marks.append(Mark(range: NSRange(location: opening.from, length: opening.to - opening.from), scope: range))
        }
        if linkMarks.count > 1 {
          marks.append(
            Mark(range: NSRange(location: linkMarks[1].from, length: element.to - linkMarks[1].from), scope: range))
        }
      case .image, .url:
        rendering.spans.append(Span(range, .link))
      case .escape:
        marks.append(Mark(range: NSRange(location: element.from, length: 1), scope: range))
      default:
        break
      }
      for child in element.children { style(child) }
    }

    mutating func visit(_ node: Int) {
      let item = tree[node]
      var descend = true
      switch item.kind {
      case .heading(let level):
        descend = false
        let opening = tree.child(node, .headerMark)
        if plainLines.contains(tree.lineIndex(at: item.from)) { break }
        // `#`s with no space typed after them yet read as typed, plain text, until that space makes the heading.
        guard let opening, let start = tree.openingHeaderMarkEnd(opening) else { break }
        rendering.spans.append(Span(NSRange(location: item.from, length: item.to - item.from), .heading(level)))
        hide(item.from, start)
        var end = item.to
        if let closing = tree.child(node, .headerMark, after: opening) {
          end = tree[closing].from
          if !isActive(tree[closing].from) {
            let to = tree[closing].to
            hide(tree[closing].from, to < string.length && string.character(at: to) == 0x20 ? to + 1 : to)
          }
        }
        inlineText(of: node, from: start, to: end)
      case .setextHeading(let level):
        descend = false
        let underline = tree.lineIndex(at: item.to)
        let text = NSRange(location: item.from, length: max(0, tree.lines[underline].location - 1 - item.from))
        // A bullet just typed under a paragraph's line reads as a heading's underline until its item has text: the
        // line above stays plain text meanwhile, and so does a lone `-` while the caret is at its end.
        if pendingListMark(underline) != nil || typingDash(underline) {
          hideQuoteMarks(node)
          inlineText(of: node, from: text.location, to: NSMaxRange(text))
          break
        }
        if plainLines.contains(tree.lineIndex(at: item.from)) { break }
        rendering.spans.append(Span(text, .heading(level)))
        hideQuoteMarks(node)
        inlineText(of: node, from: text.location, to: NSMaxRange(text))
        // Its underline shows while the selection touches the underline's own line; hidden, its line break stays.
        if !isActive(item.to) { hide(tree.lines[underline].location, NSMaxRange(tree.lines[underline])) }
      case .fencedCode:
        descend = false
        let open = touched(item.from, item.to)
        let first = tree.lineIndex(at: item.from)
        let last = tree.lineIndex(at: item.to)
        let fence = item.children.last
        let closed =
          last > first
          && fence.map { tree.kind($0) == .codeMark && tree.lineIndex(at: tree[$0].from) == last }
            ?? false
        rendering.spans.append(Span(NSRange(location: item.from, length: item.to - item.from), .codeBlock))
        hideQuoteMarks(node)
        if !open {
          // Its fences, their line breaks kept; the marks of a quote it is in are hidden on their own.
          hide(item.from, NSMaxRange(tree.lines[first]))
          if closed, let fence { hide(tree[fence].from, NSMaxRange(tree.lines[last])) }
        }
      case .blockquote:
        // A line whose `>` was just typed, nothing after it yet, reads as typed text until a space or text makes it
        // the quote's, and so do the lines after it. A line without as many `>` as the quote is deep, which Markdown
        // takes into the quote lazily, is not drawn in it either, only its text in the quote's colour, as the desktop's
        // highlighter gives the whole quote its tag. Each line goes by this quote's own mark on it.
        var lineMarks: [Int: Int] = [:]
        func collect(_ parent: Int) {
          for child in tree[parent].children {
            if tree.kind(child) == .quoteMark {
              lineMarks[tree.lineIndex(at: tree[child].from)] = child
            } else if tree.kind(child) != .blockquote {
              collect(child)
            }
          }
        }
        collect(node)
        let depth = tree.path(from: node).filter { tree.kind($0) == .blockquote }.count
        var pending = false
        for index in tree.lineIndex(at: item.from)...tree.lineIndex(at: item.to) {
          if let mark = lineMarks[index] { pending = tree.quoteMarkEnd(mark) == nil }
          if quoteMarksOn[index, default: 0] < depth {
            lazyLines.insert(index)
            continue
          }
          if pending || plainLines.contains(index) {
            plainLines.insert(index)
          } else {
            quoteDepths[index, default: 0] += 1
          }
        }
      case .quoteMark:
        if let end = tree.quoteMarkEnd(node) { hide(item.from, end) }
      case .listMark:
        let index = tree.lineIndex(at: item.from)
        guard let mark = tree.listMarkEnd(node), !plainLines.contains(index) else { break }
        rendering.spans.append(Span(NSRange(location: item.from, length: item.to - item.from), .listMark))
        if let done = mark.done, let box = item.parent.flatMap({ tree.child($0, .task) }) {
          rendering.spans.append(Span(NSRange(location: tree[box].from, length: 3), .task(done: done)))
        }
        // A nested item's indentation, as typed, drawn as a step of its own per level.
        let line = tree.lines[index]
        guard itemLines.insert(index).inserted else { break }
        let lists = tree.path(from: node).filter { tree.kind($0).isList }.count - 1
        let indentation = skipBlanks(line.location, to: item.from) == item.from && item.from > line.location
        let nesting = lists > 0 && indentation ? min(lists, 4) : 0
        if nesting > 0 { hide(line.location, item.from) }
        rendering.spans.append(Span(line, .listItem(depth: nesting)))
      case .rule:
        // Greyed rather than hidden: the editor draws no line in its place.
        rendering.spans.append(Span(NSRange(location: item.from, length: item.to - item.from), .rule))
      case .paragraph:
        inlineText(of: node, from: item.from, to: item.to)
      case .table:
        // Drawn as its text, as on the desktop, with each cell's inline elements styled; its pipes and delimiter row
        // are left as typed, where the desktop shows them in the secondary colour ("In the iOS app").
        inlineText(of: node, from: item.from, to: item.to, cells: true)
      case .task:
        if let marker = tree.child(node, .taskMarker) { inlineText(of: node, from: tree[marker].to, to: item.to) }
      default:
        break
      }
      if descend { for child in item.children { visit(child) } }
    }
  }

  /// Where the caret goes from `caret`, put inside a line's leading marks, which show no text to be in: back to the
  /// end of the line before where it stepped back one unit from the start of the line's text in the same text (an
  /// arrow, VoiceOver's character navigation), so it can be moved back past them as past any line's start; to the
  /// start of the line's text otherwise (a point over the marks, which `previous` nil asks for, Home, a braille display's
  /// cursor routing, a line up or down), and on the first line. Nil where it stays.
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

  /// The expressions only the rendering reads lines with, compiled once.
  enum LinePatterns {
    /// A list item's mark and its one space with nothing after them.
    static let emptyItem = NSRegularExpression.fixed(#"^([ \t]*)([-+*]|[0-9]{1,9}[.)]) \z"#)
    /// A lone `-`, the start of a bullet more often than a heading's underline.
    static let typingDash = NSRegularExpression.fixed(#"^[ \t]*-\z"#)
  }
}
