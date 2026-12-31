import OctoboardClient
import OctoboardProtocol
import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// A field's name and description stand above its card, never as a row of it, where they would read as an option.
@MainActor
@Suite struct QuestionFieldsTests {
  private typealias F = ProtocolFixtures

  nonisolated private static let options: [F.Fields] = [
    ["value": "a", "label": "Type check"], ["value": "b", "label": "Unit tests"],
  ]
  /// A field of each type, with the rows its control alone takes.
  nonisolated private static let fields: [(type: String, more: F.Fields, rows: Int)] = [
    ("radio", ["options": options, "default": "a"], 2),
    ("checkboxes", ["options": options], 2),
    ("select", ["options": options], 1),
    ("text", [:], 1),
    ("textarea", [:], 1),
    ("number", [:], 1),
    ("date", [:], 1),
    ("time", [:], 1),
    ("datetime", [:], 1),
    ("slider", ["min": 0, "max": 10], 1),
    ("toggle", [:], 1),
  ]

  @Test(arguments: fields.map(\.type))
  func aFieldsLabelIsNoRowOfItsCard(type: String) async throws {
    let field = try #require(Self.fields.first { $0.type == type })
    let base: F.Fields = ["type": type, "name": "field", "label": "Which checks should run?"]
    let named = base.merging(field.more) { $1 }
    let described = named.merging(["description": "They run one after another."]) { $1 }
    // The second field of its page, so that the page's own heading is in another section's header.
    let first: F.Fields = ["type": "toggle", "name": "first", "label": "Run now"]
    var heights: [CGFloat] = []
    for shown in [named, described] {
      let form = try await form([["type": "section", "heading": "Before merging", "children": [first, shown]]])
      try #require(form.list.numberOfSections == 2)
      #expect(form.list.numberOfItems(inSection: 1) == field.rows)
      heights.append(form.header(1))
    }
    // A switch is named in its row, and only its description stands above.
    #expect(type == "toggle" ? heights[0] < 1 : heights[0] >= 20)
    #expect(heights[1] >= heights[0] + 15)
    if type != "toggle" {
      // The written field's row holds 8 pt above the editor to make room for its shadow.
      let controlTopInset: CGFloat = type == "textarea" ? 8 : 0
      let gap = heights[0] + controlTopInset - UIFont.preferredFont(forTextStyle: .headline).lineHeight
      #expect(abs(gap - 8) < 0.5)
    }
  }

  @Test(arguments: ["radio", "checkboxes"])
  func aQuestionNamedByItsFieldShowsTheNameOnce(type: String) async throws {
    let options = Self.options + [["value": "other", "other": true]]
    let field: F.Fields = [
      "type": type, "name": "field", "label": "Which checks?", "options": options,
      "default": type == "radio" ? "a" : ["a"],
    ]
    let short = try await form([field])
    #expect(short.list.numberOfItems(inSection: 0) == 3)
    // As tall as the heading alone, which a page whose first field shows no label has, but closer to its options: they
    // are no field of another name.
    let alone = try await form([
      [
        "type": "section", "heading": "Which checks?",
        "children": [["type": "toggle", "name": "first", "label": "Run now"] as F.Fields],
      ]
    ])
    #expect(abs(short.header(0) - (alone.header(0) - 12)) < 1)
    let titled = try await form([["type": "section", "heading": "Which checks?", "children": [field]]])
    // The same distance to the field's name as to the switch, then the name and its gap to the options.
    let name = UIFont.preferredFont(forTextStyle: .headline).lineHeight
    #expect(abs(titled.header(0) - (alone.header(0) + name + 8)) < 1)
  }

  @Test func aFieldStandsFartherFromTheNextThanItsNameFromItsOptions() async throws {
    func field(_ name: String) -> F.Fields {
      ["type": "radio", "name": name, "label": "Which \(name)?", "description": "Pick one.", "options": Self.options]
    }
    let form = try await form([
      ["type": "section", "heading": "Before merging", "children": [field("checks"), field("way")]]
    ])
    let last = try #require(form.list.layoutAttributesForItem(at: IndexPath(item: 2, section: 0))).frame
    let next = try #require(
      form.list.layoutAttributesForSupplementaryElement(
        ofKind: UICollectionView.elementKindSectionHeader, at: IndexPath(item: 0, section: 1))
    ).frame
    #expect(abs(next.minY - last.maxY - 24) < 1)
  }

  @Test(arguments: ["radio", "checkboxes"])
  func aTagLeavesItsOptionsRowOneLineHigh(type: String) async throws {
    let options: [F.Fields] = [
      ["value": "a", "label": "Type check", "recommended": true], ["value": "b", "label": "Unit tests"],
    ]
    let field: F.Fields = ["type": type, "name": "field", "label": "Which checks?", "options": options]
    let form = try await form([["type": "section", "heading": "Before merging", "children": [field]]])
    let rows = try (0..<2).map { try #require(form.list.cellForItem(at: IndexPath(item: $0, section: 0))).frame.height }
    #expect(abs(rows[0] - rows[1]) < 1)
  }

  @Test func aWideTableScrollsInsideItsDescriptionAlone() async throws {
    func table(_ columns: Int) -> String {
      func row(_ cell: String) -> String { "|" + String(repeating: " \(cell) |", count: columns) }
      return [row("Name"), row("---"), row("Value")].joined(separator: "\n")
    }
    for (columns, scrolls) in [(2, false), (9, true)] {
      let field: F.Fields = [
        "type": "radio", "name": "field", "label": "Which way?", "description": table(columns), "options": Self.options,
      ]
      let form = try await form([["type": "section", "heading": "Before merging", "children": [field]]])
      let strips = scrollViews(in: form.list).filter { $0.contentSize.width > $0.bounds.width + 1 }
      #expect(strips.count == (scrolls ? 1 : 0))
      #expect(form.list.contentSize.width <= form.list.bounds.width)
      for strip in strips { #expect(strip.bounds.width <= form.list.bounds.width - 32) }
    }
  }

  // MARK: Reading the form

  private func scrollViews(in view: UIView) -> [UIScrollView] {
    view.subviews.flatMap { (($0 as? UIScrollView).map { [$0] } ?? []) + scrollViews(in: $0) }
  }

  /// Holds the window, which the form's rows and headers live in.
  private struct Form {
    let window: UIWindow
    let list: UICollectionView

    /// The height of a section's header, 0 where it has none.
    @MainActor func header(_ section: Int) -> CGFloat {
      list.supplementaryView(
        forElementKind: UICollectionView.elementKindSectionHeader, at: IndexPath(item: 0, section: section)
      )?.frame.height ?? 0
    }
  }

  private struct Page: View {
    @State var draft: QuestionDraft
    let page: QuestionPage
    let client: DeviceClient
    let session: ControlOutput.Session
    let labels = QuestionLabels()

    var body: some View {
      ScrollViewReader { scroll in
        QuestionFields(
          question: page, draft: $draft, showingIssues: false, client: client, session: session, scroll: scroll,
          labels: labels, reveal: AnswerReveal())
      }
    }
  }

  private func form(_ body: [F.Fields]) async throws -> Form {
    let set: ControlOutput.QuestionSet = try decoded([
      "session_id": "s", "id": "q", "created_at": 0, "content": ["body": body] as F.Fields,
    ])
    let draft = QuestionDraft(set)
    let page = Page(
      draft: draft, page: try #require(draft.currentPage),
      client: DeviceClient(id: "d", name: "Mac", link: ScriptedLink(deviceID: "d"), errors: ErrorCenter()),
      session: try decoded(F.session(id: "s", workspace: "c", title: "Check the layout")))
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    let host = UIHostingController(rootView: page)
    window.rootViewController = host
    window.isHidden = false
    _ = await drawn(host.view)
    return Form(window: window, list: try #require(list(in: host.view)))
  }

  private func list(in view: UIView) -> UICollectionView? {
    if let list = view as? UICollectionView { return list }
    return view.subviews.lazy.compactMap { self.list(in: $0) }.first
  }

  private func decoded<Value: Decodable>(_ fields: F.Fields) throws -> Value {
    try JSONDecoder().decode(Value.self, from: JSONSerialization.data(withJSONObject: fields))
  }
}
