import Foundation
import OctoboardClient
import Testing
import UIKit

@testable import OctoboardFeatures

/// A tap on a line's leading marks (an item's bullet or number, its indentation, a quote's mark, a task's box) puts the
/// caret at the start of the line's text, as the caret never rests in a line's leading marks ("Markdown as it is typed"
/// in `docs/product/message-composer.md`): the composer's text view resolves every point over the marks there, as a
/// tap's position comes from it.
@MainActor
@Suite struct ComposerTapTests {
  struct Case: Sendable, CustomTestStringConvertible {
    var text: String
    /// The line whose marks are tapped, counted from 0.
    var line: Int
    /// Where that line's text starts, which every point over its marks resolves to.
    var start: Int

    var testDescription: String { text.debugDescription }
  }

  nonisolated static let cases: [Case] = [
    Case(text: "- a\n- b", line: 1, start: 6),
    Case(text: "1. a\n2. b", line: 1, start: 8),
    Case(text: "- a\n  - b", line: 1, start: 8),
    Case(text: "- a\n  > b", line: 1, start: 8),
    Case(text: "> - a\n> - b", line: 1, start: 10),
    Case(text: "- [ ] a\n- [ ] b", line: 1, start: 14),
  ]

  /// A text view laid out as the composer's, unstyled (its marks show as typed), with `text` and its leading marks as
  /// the editor reads them.
  private func view(_ text: String) -> ComposerUITextView {
    let view = ComposerUITextView(frame: CGRect(x: 0, y: 0, width: 320, height: 200))
    view.textContainerInset = .zero
    view.textContainer.lineFragmentPadding = 0
    view.font = .preferredFont(forTextStyle: .body)
    view.text = text
    let rendering = LiveMarkdown.render(
      text, selection: NSRange(location: (text as NSString).length, length: 0))
    view.textStart = { LiveMarkdown.caretOutsideLeadingMarks(rendering, caret: $0, from: nil) }
    view.layoutIfNeeded()
    return view
  }

  private func offset(_ view: ComposerUITextView, at point: CGPoint) -> Int? {
    view.closestPosition(to: point).map { view.offset(from: view.beginningOfDocument, to: $0) }
  }

  @Test(arguments: cases)
  func aPointOverALinesMarksResolvesToTheStartOfItsText(_ example: Case) throws {
    let view = view(example.text)
    let lineStart = example.text.components(separatedBy: "\n").prefix(example.line)
      .reduce(0) { $0 + ($1 as NSString).length + 1 }
    let first = try #require(view.position(from: view.beginningOfDocument, offset: lineStart))
    let textStart = try #require(view.position(from: view.beginningOfDocument, offset: example.start))
    let middle = view.caretRect(for: first).midY
    let end = view.caretRect(for: textStart).minX
    #expect(end > 1)
    // Every point across the marks, from the line's edge up to its text.
    for x in stride(from: 0, to: end - 0.5, by: 1) {
      #expect(offset(view, at: CGPoint(x: x, y: middle)) == example.start, "at x \(x)")
    }
    // A point over the text itself stays where it is: past the first character, the caret goes past it.
    let past = try #require(view.position(from: textStart, offset: 1))
    #expect(offset(view, at: CGPoint(x: view.caretRect(for: past).minX + 1, y: middle)) == example.start + 1)
  }

  /// Within a range, a point over the marks goes to the start of the text only when the range reaches it.
  @Test func withinARangeAPointOverTheMarksStaysInTheRange() throws {
    let view = view("- a\n- b")
    let line = try #require(view.position(from: view.beginningOfDocument, offset: 4))
    let point = CGPoint(x: 1, y: view.caretRect(for: line).midY)
    func within(_ end: UITextPosition) throws -> Int? {
      let range = try #require(view.textRange(from: line, to: end))
      return view.closestPosition(to: point, within: range).map { view.offset(from: view.beginningOfDocument, to: $0) }
    }
    #expect(try within(view.endOfDocument) == 6)
    let mark = try #require(view.position(from: line, offset: 1))
    #expect(try within(mark) == 4)
  }

  @Test func aPointOverAnotherLinesTextIsLeftAlone() throws {
    let view = view("- a\n- b")
    let a = try #require(view.position(from: view.beginningOfDocument, offset: 3))
    let rect = view.caretRect(for: a)
    #expect(offset(view, at: CGPoint(x: rect.minX + 2, y: rect.midY)) == 3)
  }
}
