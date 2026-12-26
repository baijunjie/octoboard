import Foundation
import OctoboardClient
import OctoboardProtocol
import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// How the composer's editor lays out numbered lists ("Markdown as it is typed" and "In the iOS app" in
/// `docs/product/message-composer.md`): the items of one list start their text in line, with room for its longest
/// number, and what is nested in it moves along.
@MainActor
@Suite struct ComposerListTests {
  private typealias F = ProtocolFixtures

  /// The composer's editor with what its coordinator styles, without a screen to show it.
  @MainActor private struct Editor {
    let view = ComposerUITextView(frame: CGRect(x: 0, y: 0, width: 320, height: 400))
    let coordinator = ComposerTextView.Coordinator()
    let placeholder = UILabel()
    let client = DeviceClient(id: "d", name: "Mac", link: ScriptedLink(deviceID: "d"), errors: ErrorCenter())
    let session: ControlOutput.Session

    init(_ draft: String) throws {
      session = try JSONDecoder().decode(
        ControlOutput.Session.self,
        from: JSONSerialization.data(withJSONObject: F.session(id: "s", workspace: "c", title: "Lists")))
      view.textContainerInset = .zero
      view.textContainer.lineFragmentPadding = 0
      view.delegate = coordinator
      coordinator.attach(view, placeholder: placeholder)
      write(draft)
    }

    /// Takes `draft` as a change to the text it holds.
    func write(_ draft: String) {
      coordinator.editor = ComposerEditor(
        draft: .constant(draft), attachments: [], placeholder: "", name: "Message", maxLines: 20,
        focused: .constant(false), caretRequest: .constant(nil), client: client, session: session)
      coordinator.update()
      view.layoutIfNeeded()
    }

    /// Each paragraph's first-line and wrapped-line indents, as the text storage holds them.
    var indents: [[CGFloat]] {
      starts.map { start in
        let style = view.textStorage.attribute(.paragraphStyle, at: start, effectiveRange: nil) as? NSParagraphStyle
        return [style?.firstLineHeadIndent ?? -1, style?.headIndent ?? -1]
      }
    }

    var decorations: [ComposerDecoration] { starts.map { view.markdown.paragraphs[$0] ?? .init() } }

    private var starts: [Int] {
      var start = 0
      return view.text.components(separatedBy: "\n").map { line in
        defer { start += (line as NSString).length + 1 }
        return start
      }
    }

    /// How far from the edge its line starts at the caret before the first `character` stands.
    func start(of character: String, rtl: Bool = false) throws -> CGFloat {
      let offset = (view.text as NSString).range(of: character).location
      let position = try #require(view.position(from: view.beginningOfDocument, offset: offset))
      let x = view.caretRect(for: position).midX
      return rtl ? view.bounds.width - x : x
    }
  }

  private static let scale = UIFont.preferredFont(forTextStyle: .body).pointSize / 17

  private func width(_ number: String) -> CGFloat {
    let face = UIFont.monospacedDigitSystemFont(ofSize: 17, weight: .regular)
    return (number as NSString).size(withAttributes: [.font: face]).width
  }

  @Test(arguments: [("9. a\n10. b", "10."), ("99. a\n100. b", "100."), ("9) a\n10) b", "10)")])
  func aListsItemsStartInLineWithRoomForItsLongestNumber(text: String, longest: String) throws {
    let editor = try Editor(text)
    #expect(abs(try editor.start(of: "a") - editor.start(of: "b")) < 1)
    #expect(Set(editor.indents).count == 1)
    for decoration in editor.decorations {
      // The whole number fits between the edge, where the text view clips, and its end.
      #expect(decoration.markerEnd(0) >= width(longest))
      #expect(decoration.firstIndent == decoration.markerEnd(0) + 6)
      // A wrapped line starts under the marks, however wide they are.
      #expect(decoration.indent == 0)
    }
  }

  @Test func whatIsNestedMovesByWhatEachListAroundItIsWidenedBy() throws {
    let editor = try Editor("9. a\n10. b\n    1. c\n    2. d\n       - e")
    let two = ComposerDecoration.widening(for: "00.")
    let one = ComposerDecoration.widening(for: "0.")
    #expect(two > one)
    let decorations = editor.decorations
    #expect(decorations.map(\.indent) == [0, 0, 20 + two, 20 + two, 40 + two + one])
    // A nested mark stands under its parent item's text.
    #expect(decorations[2].indent == decorations[1].firstIndent)
    #expect(decorations[4].indent == decorations[3].firstIndent)
    #expect(abs(try editor.start(of: "c") - editor.start(of: "d")) < 1)
    // A bullet list keeps the plain slot.
    #expect(decorations[4].firstIndent == decorations[4].indent + 20)
  }

  @Test func aRightToLeftListStartsInLineFromTheRight() throws {
    let editor = try Editor("9. אב\n10. גד")
    let first = try editor.start(of: "א", rtl: true)
    #expect(abs(first - (try editor.start(of: "ג", rtl: true))) < 1)
    #expect(abs(first - editor.decorations[1].firstIndent * Self.scale) < 2)
    #expect(editor.decorations.map(\.rtl) == [true, true])
    // Each line has its own direction.
    let mixed = try Editor("9. אב\n10. b")
    #expect(mixed.decorations.map(\.rtl) == [true, false])
    #expect(abs(first - (try mixed.start(of: "b"))) < 1)
  }

  @Test func aTasksNumberMakesNoRoomButItsBoxStandsInLine() throws {
    let unwidened = try Editor("9. a\n10. [ ] b")
    #expect(unwidened.decorations.map(\.firstIndent) == (try Editor("8. a\n9. b")).decorations.map(\.firstIndent))
    let widened = try Editor("10. a\n11. [x] b")
    #expect(widened.decorations[1].markers.map(\.kind) == [.task(true)])
    #expect(Set(widened.decorations.map(\.firstIndent)).count == 1)
    #expect(abs(try widened.start(of: "a") - widened.start(of: "b")) < 1)
  }

  /// Only the paragraphs whose styling changed are restyled: the others of a list, whose text stays, are among them.
  @Test(arguments: [
    ("8. a\n9. b\n   - c", "8. a\n9. b\n   - c\n10. d"),
    ("9. a\n10. b", "9. a\n1. b"),
    ("98. a\n99. b", "98. a\n99. b\n100. c"),
    ("9. a\n10.b", "9. a\n10. b"),
    ("9. a\n10. b", "9. a\n10. [ ] b"),
  ])
  func aListIsLaidOutAgainAsItsLongestNumberChanges(before: String, after: String) throws {
    let editor = try Editor(before)
    let indents = editor.indents
    editor.write(after)
    #expect(editor.view.text == after)
    let fresh = try Editor(after)
    #expect(editor.indents == fresh.indents)
    #expect(editor.decorations == fresh.decorations)
    #expect(editor.indents[0] != indents[0])
  }

  @Test func onlyAHeadingWithTextPutsItsNumberOnTheBaseline() throws {
    #expect(try Editor("9. # a\n10. b").decorations.map(\.heading) == [true, false])
    #expect(try Editor("9. # a\n10. b").decorations.map(\.firstIndent).allSatisfy { $0 > 20 })
    #expect(try Editor("1. # ").decorations.map(\.heading) == [false])
  }
}

/// The lines under an account's name (`QuotaSummary`) are all of the meters' size, smaller than the name.
@MainActor
@Suite struct QuotaSummaryTests {
  @Test func aLineInTheMetersPlaceIsOfTheirSize() throws {
    let empty = ControlOutput.AccountQuota(agent: "claude", fetchedAt: 0, windows: [])
    for reading in [QuotaReading.loading, .none, .read(empty)] {
      let l = Localizer(language: "en")
      let words = reading == .loading ? l.shared("quota.loading") : l.shared("quota.noReading")
      let shown = size(QuotaSummary(reading: reading, provider: nil, now: 0).environment(\.localizer, l))
      #expect(shown == size(Text(verbatim: words).font(.caption)))
      #expect(shown.height < size(Text(verbatim: words).font(.subheadline)).height)
    }
  }

  private func size(_ view: some View) -> CGSize {
    UIHostingController(rootView: view).sizeThatFits(in: CGSize(width: 1000, height: 1000))
  }
}
