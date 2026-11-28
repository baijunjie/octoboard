import Foundation
import Testing

@testable import OctoboardClient

/// The case table of the composer's live Markdown (`apps/ios/scripts/markdown-cases.json`), which the app's scripts
/// generate from the desktop's editor and a test of them (`markdown-cases.test.mjs`) holds to a fresh run: the app's
/// tree (`MarkdownTree`), inline parser (`MarkdownInline`) and rendering (`LiveMarkdown`), unfocused, give every case
/// the desktop's block nodes, hidden marks, styles and lines in the quote's colour, or the app's own where a case
/// records a difference.
@Suite struct MarkdownDesktopCaseTests {
  struct Result: Decodable, Sendable {
    var tree: String?
    var hidden: [[Int]]?
    var styles: [String: [[Int]]]?
    var quoted: [Int]?
  }

  struct LineBreak: Decodable, Sendable {
    var at: Int
    var text: String
    var caret: Int
  }

  struct Case: Decodable, Sendable, CustomTestStringConvertible {
    var rule: String
    var input: String
    var tree: String
    var hidden: [[Int]]
    var styles: [String: [[Int]]]
    /// The lines in the quote's colour, left out where none is.
    var quoted: [Int]?
    /// Each quoted line, its rule count and its start inset at the default text size.
    var quoteLayout: [[Int]]?
    /// The marks, by offset, of the lists the desktop widens, and the lines, by number, of the nested items it indents
    /// further for them, each with how many digits past two it does so by; left out where there are none.
    var wide: [[Int]]?
    var indentWide: [[Int]]?
    var enter: [LineBreak]?
    /// The app's result, field by field, where it does otherwise on purpose (`difference` says why).
    var ios: Result?
    var difference: String?

    var testDescription: String { "\(rule): \(input.debugDescription)" }
  }

  private struct Table: Decodable {
    var cases: [Case]
  }

  static let cases: [Case] = {
    let file = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("scripts/markdown-cases.json")
    // swift-format-ignore: NeverUseForceTry
    return try! JSONDecoder().decode(Table.self, from: Data(contentsOf: file)).cases
  }()

  private static let styles: [String: LiveMarkdown.Style] = [
    "emphasis": .emphasis, "strong": .strong, "strike": .strike, "code": .code, "link": .link,
  ]

  @Test func theTableHasCases() {
    #expect(Self.cases.count > 50)
  }

  @Test(arguments: cases)
  func theAppReadsEveryCaseAsTheDesktopDoes(_ example: Case) {
    let tree = MarkdownTree(example.input as NSString)
    #expect(Self.describe(tree, MarkdownTree.root) == example.ios?.tree ?? example.tree, "tree")
    let rendering = LiveMarkdown.render(example.input, selection: nil)
    #expect(Self.merged(rendering.hidden) == example.ios?.hidden ?? example.hidden, "hidden")
    var styles: [String: [[Int]]] = [:]
    for (name, style) in Self.styles {
      let ranges = Self.merged(rendering.spans.filter { $0.style == style }.map(\.range))
      if !ranges.isEmpty { styles[name] = ranges }
    }
    #expect(styles == example.ios?.styles ?? example.styles, "styles")
    let layout = rendering.spans.compactMap { span -> [Int]? in
      guard case .quote(let depth) = span.style else { return nil }
      return [tree.lineIndex(at: span.range.location), depth, QuoteRules.insets[depth]]
    }
    #expect(layout.map { $0[0] } == example.ios?.quoted ?? example.quoted ?? [], "quoted")
    #expect(layout == example.quoteLayout ?? [], "quote layout")
    let digits = { (number: String) in max(0, number.count - 1 - 2) }
    let wide = rendering.longestNumbers.map { [$0.key, digits($0.value)] }.filter { $0[1] > 0 }
    #expect(wide.sorted { $0[0] < $1[0] } == example.wide ?? [], "widened marks")
    let indentWide = rendering.numbersAround
      .map { [tree.lineIndex(at: $0.key), $0.value.map(digits).reduce(0, +)] }.filter { $0[1] > 0 }
    #expect(indentWide.sorted { $0[0] < $1[0] } == example.indentWide ?? [], "widened indents")
    for expected in example.enter ?? [] {
      let edit = MarkdownLists.newLine(in: example.input, caret: expected.at)
      let result =
        edit.map { MarkdownLists.applying($0, to: example.input) }
        ?? (example.input as NSString).replacingCharacters(in: NSRange(location: expected.at, length: 0), with: "\n")
      #expect(result == expected.text, "Return at \(expected.at)")
      let selection = edit?.selection ?? NSRange(location: expected.at + 1, length: 0)
      #expect(selection == NSRange(location: expected.caret, length: 0), "caret after Return")
    }
  }

  /// A node as the table writes the desktop's: `Name from-to`, its children in parentheses.
  static func describe(_ tree: MarkdownTree, _ node: Int) -> String {
    let item = tree[node]
    let name: String =
      switch item.kind {
      case .document: "Document"
      case .blockquote: "Blockquote"
      case .bulletList: "BulletList"
      case .orderedList: "OrderedList"
      case .listItem: "ListItem"
      case .paragraph: "Paragraph"
      case .task: "Task"
      case .table: "Table"
      case .fencedCode: "FencedCode"
      case .codeBlock: "CodeBlock"
      // A description's alone, which the composer reads as text.
      case .formula: "Formula"
      case .heading(let level): "ATXHeading\(level)"
      case .setextHeading(let level): "SetextHeading\(level)"
      case .rule: "HorizontalRule"
      case .quoteMark: "QuoteMark"
      case .listMark: "ListMark"
      case .headerMark: "HeaderMark"
      case .codeMark: "CodeMark"
      case .taskMarker: "TaskMarker"
      }
    let children = item.children.map { describe(tree, $0) }
    return "\(name) \(item.from)-\(item.to)" + (children.isEmpty ? "" : " (\(children.joined(separator: " ")))")
  }

  /// `ranges` sorted and merged where they touch, as the table writes them.
  static func merged(_ ranges: [NSRange]) -> [[Int]] {
    var result: [[Int]] = []
    for range in ranges.sorted(by: { ($0.location, $0.length) < ($1.location, $1.length) }) where range.length > 0 {
      if let last = result.last, range.location <= last[1] {
        result[result.count - 1][1] = max(last[1], NSMaxRange(range))
      } else {
        result.append([range.location, NSMaxRange(range)])
      }
    }
    return result
  }
}
