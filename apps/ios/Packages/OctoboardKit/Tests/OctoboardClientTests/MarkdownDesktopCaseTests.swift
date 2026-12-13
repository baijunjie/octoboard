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

  struct Case: Decodable, Sendable, CustomTestStringConvertible {
    var rule: String
    var input: String
    var tree: String
    var hidden: [[Int]]
    var styles: [String: [[Int]]]
    /// The lines in the quote's colour, left out where none is.
    var quoted: [Int]?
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
    let quoted = Set(
      rendering.spans.filter { span in
        guard span.range.length > 0 else { return false }
        if case .quote = span.style { return true }
        return span.style == .quoteText
      }.map { tree.lineIndex(at: $0.range.location) })
    #expect(quoted.sorted() == example.ios?.quoted ?? example.quoted ?? [], "quoted")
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
