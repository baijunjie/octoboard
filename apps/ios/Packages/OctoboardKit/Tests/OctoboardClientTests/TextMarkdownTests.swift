import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

/// The case table of the Markdown in short texts and descriptions (`apps/ios/scripts/text-markdown-cases.json`), which the app's scripts
/// generate from the desktop's reader: the app's port gives every case the desktop's nodes, blocks, plain text and description.
@Suite struct TextMarkdownTests {
  struct Case: Decodable, Sendable, CustomTestStringConvertible {
    var rule: String
    var input: String
    var line: JSONValue
    var plain: String
    var blocks: JSONValue
    /// The blocks as a description, where they are not `blocks`.
    var description: JSONValue?

    var testDescription: String { "\(rule): \(input.debugDescription)" }
  }

  private struct Table: Decodable {
    var cases: [Case]
  }

  static let cases: [Case] = {
    let file = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("scripts/text-markdown-cases.json")
    // swift-format-ignore: NeverUseForceTry
    return try! JSONDecoder().decode(Table.self, from: Data(contentsOf: file)).cases
  }()

  @Test func theTableHasCases() {
    #expect(Self.cases.count > 50)
  }

  @Test(arguments: cases)
  func theAppReadsEveryCaseAsTheDesktopDoes(_ example: Case) {
    #expect(Self.nodes(TextMarkdown.inline(example.input)) == example.line, "line")
    #expect(TextMarkdown.withoutMarks(example.input) == example.plain, "plain")
    #expect(Self.blocks(TextMarkdown.blocks(example.input)) == example.blocks, "blocks")
    #expect(
      Self.blocks(TextMarkdown.description(example.input)) == example.description ?? example.blocks, "description")
  }

  @Test func severalLinesReadWithTheirMarkers() {
    #expect(
      TextMarkdown.linesWithoutMarks("**a：**b\n\nf\n1. c\n\n2. e") == "a：b\n\nf\n1. c\n\n2. e")
  }

  @Test func aDescriptionReadsWithEverythingItShows() {
    let text = """
      # Plan

      | Way | **Cost** |
      |---|---|
      | `a\\|b` | [low](https://example.com) |

      ---

      > quoted
      - [x] done
      - [ ] left

      ```sh
      ls
      ```
      ![chart](https://example.com/a.png)
      """
    #expect(
      TextMarkdown.descriptionWithoutMarks(text)
        == "Plan\n\nWay\tCost\na|b\tlow\n\nquoted\n\n\u{2611} done\n\u{2610} left\n\nls\n\nchart")
  }

  /// Views draw what is read, and both go into it level by level: past a limit, the marks are text.
  @Test(arguments: ["> ", "- ", "- > ", "**a *b ", "[", "~~a **"])
  func aTextNestedWithoutEndIsRead(_ mark: String) {
    let text = String(repeating: mark, count: 1000) + "end"
    for blocks in [TextMarkdown.description(text), TextMarkdown.blocks(text)] {
      #expect(Self.depth(blocks) <= 16)
      #expect(TextMarkdown.lines(blocks).hasSuffix("end"))
    }
  }

  @Test func quotesInQuotesAreAllRead() {
    func text(_ depth: Int) -> [TextMarkdown.Block] {
      TextMarkdown.description(String(repeating: "> ", count: depth) + "end")
    }
    #expect(Self.depth(text(12)) == 12)
    #expect(TextMarkdown.lines(text(12)) == "end")
    #expect(Self.depth(text(24)) == 16)
    #expect(TextMarkdown.lines(text(24)) == String(repeating: "> ", count: 8) + "end")
  }

  @Test func aMailAddressAfterALongTextWithoutSpacesIsFound() {
    let text = String(repeating: "a.", count: 100_000)
    #expect(TextMarkdown.descriptionWithoutMarks(text) == text)
    #expect(
      TextMarkdown.description("a.b@example.com") == [
        .text([.link(href: "mailto:a.b@example.com", [.text("a.b@example.com")])], gap: false)
      ])
  }

  private static func depth(_ blocks: [TextMarkdown.Block]) -> Int {
    blocks.map { block in
      switch block {
      case .quote(let blocks, _): 1 + depth(blocks)
      case .list(let items, _, _): 1 + (items.map(depth).max() ?? 0)
      default: 0
      }
    }.max() ?? 0
  }

  @Test func aRuleAtTheStartLeavesNoLine() {
    #expect(TextMarkdown.descriptionWithoutMarks("---\n\ntext") == "text")
  }

  @Test func onlyAnEmbeddedImageHasASource() {
    #expect(
      TextMarkdown.description("![a](data:image/png;base64,AA==) ![b](https://example.com/b.png)") == [
        .text(
          [
            .image(description: "a", source: "data:image/png;base64,AA=="), .text(" "),
            .image(description: "b", source: nil),
          ], gap: false)
      ])
  }

  @Test func aTableIsSortedAndFilteredByItsTextWithoutMarks() {
    let table = ControlOutput.Component.Table(
      columns: [.init(label: "Name")], rows: [[.string("**b**")], [.string("`a`")], [.string("c")]])
    func rows(_ sorting: ReportTable.Sorting?, _ query: String) -> [Int] {
      ReportTable.shownRows(
        of: table, sorting: sorting, query: query, locale: Locale(identifier: "en"), yes: "Yes", no: "No")
    }
    #expect(rows(.init(column: 0), "") == [1, 0, 2])
    #expect(rows(nil, "*") == [])
    #expect(rows(nil, "b") == [0])
  }

  @Test func aChartsTextsLoseTheirMarks() throws {
    let option: [String: JSONValue] = [
      "title": .object(["text": .string("**T**")]),
      "xAxis": .object(["type": .string("category"), "data": .array([.string("*a*")])]),
      "yAxis": .object(["type": .string("value")]),
      "series": .array([
        .object(["type": .string("bar"), "name": .string("`s`"), "data": .array([.number(1)])])
      ]),
    ]
    let chart = try #require(ReportChart(option: option))
    #expect(chart.title == "T")
    guard case .cartesian(let plot) = chart.plot else {
      Issue.record("not a cartesian chart")
      return
    }
    #expect(plot.xAxis.categories == ["a"])
    #expect(plot.series.map(\.name) == ["s"])
  }

  /// The nodes as the table writes the desktop's.
  static func nodes(_ nodes: [TextMarkdown.Inline]) -> JSONValue {
    .array(
      nodes.map { node in
        switch node {
        case .text(let text): .string(text)
        case .code(let text): .object(["code": .string(text)])
        case .strong(let children): .object(["strong": Self.nodes(children)])
        case .emphasis(let children): .object(["emphasis": Self.nodes(children)])
        case .strike(let children): .object(["strike": Self.nodes(children)])
        case .link(let href, let children):
          .object(["link": Self.nodes(children)].merging(href.map { ["href": .string($0)] } ?? [:]) { $1 })
        case .image(let description, _): .object(["image": .string(description)])
        case .formula(let source): .object(["formula": .string(source)])
        case .checked(let checked): .object(["checked": .bool(checked)])
        }
      })
  }

  static func blocks(_ blocks: [TextMarkdown.Block]) -> JSONValue {
    .array(
      blocks.map { block in
        var fields: [String: JSONValue]
        switch block {
        case .text(let nodes, _):
          fields = ["text": Self.nodes(nodes)]
        case .list(let items, let start, _):
          fields = ["list": .array(items.map(Self.blocks))]
          if let start { fields["start"] = .number(Double(start)) }
        case .heading(let level, let nodes, _): fields = ["heading": .number(Double(level)), "text": Self.nodes(nodes)]
        case .quote(let blocks, _): fields = ["quote": Self.blocks(blocks)]
        case .code(let text, let language, _):
          fields = ["code": .string(text)]
          if let language { fields["language"] = .string(language) }
        case .formula(let source, _): fields = ["formula": .string(source)]
        case .table(let rows, let alignment, _):
          fields = ["table": .array(rows.map { .array($0.map(Self.nodes)) })]
          if alignment.contains(where: { $0 != nil }) {
            fields["align"] = .array(alignment.map { $0.map { .string(String(describing: $0)) } ?? .null })
          }
        case .rule: fields = ["rule": .bool(true)]
        }
        if block.gap { fields["gap"] = .bool(true) }
        return .object(fields)
      })
  }
}
