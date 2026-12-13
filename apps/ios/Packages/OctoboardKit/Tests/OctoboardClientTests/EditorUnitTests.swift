import Foundation
import Testing

@testable import OctoboardClient

@Suite struct EditorUnitTests {
  private func units(_ text: String) -> [EditorUnit] { text.utf16.map(EditorUnit.code) }

  @Test func onlyWhatChangedLiesBetweenTheCommonEnds() {
    let common = EditorUnit.common(units("see @fo now"), units("see a.rs now"))
    #expect(common.prefix == 4)
    #expect(common.suffix == 4)
  }

  @Test func aChipIsOneUnitComparedByItsToken() {
    let file = ComposerToken.mention(.init(kind: .file, label: "a.rs", content: "src/a.rs"))
    let other = ComposerToken.mention(.init(kind: .file, label: "b.rs", content: "src/b.rs"))
    let common = EditorUnit.common(
      units("a") + [.chip(file)] + units("b"), units("a") + [.chip(other)] + units("b"))
    #expect(common == (1, 1))
  }

  @Test func theEndsNeverSplitACharactersTwoHalves() {
    // U+1F600 and U+1F603 share their lead surrogate, U+1F600 and U+1F200 their trail one.
    #expect(EditorUnit.common(units("x\u{1F600}"), units("x\u{1F603}")).prefix == 1)
    #expect(EditorUnit.common(units("\u{1F600}x"), units("\u{1F200}x")).suffix == 1)
  }

  @Test func theEndsNeverOverlapWhereTextIsRepeated() {
    let common = EditorUnit.common(units("aa"), units("aaa"))
    #expect(common.prefix + common.suffix == 2)
  }

  @Test func aCaretAtTheEndStaysAtTheEndOfWhatIsAppendedAndOneElsewhereStays() {
    let draft = "note"
    let quoted = QuotedText.appending("said", to: draft) as NSString
    let appended = NSRange(location: 4, length: 0)
    let length = quoted.length - 4
    #expect(
      EditorUnit.selection(NSRange(location: 4, length: 0), replacing: appended, by: length)
        == NSRange(location: quoted.length, length: 0))
    #expect(
      EditorUnit.selection(NSRange(location: 2, length: 0), replacing: appended, by: length)
        == NSRange(location: 2, length: 0))
    #expect(
      EditorUnit.selection(NSRange(location: 1, length: 2), replacing: appended, by: length)
        == NSRange(location: 1, length: 2))
    // An empty composer's caret is at its end.
    #expect(
      EditorUnit.selection(NSRange(location: 0, length: 0), replacing: NSRange(location: 0, length: 0), by: 7)
        == NSRange(location: 7, length: 0))
  }

  @Test func aCaretPastAChangeMovesWithItAndOneInWhatIsReplacedGoesAfterIt() {
    #expect(
      EditorUnit.selection(NSRange(location: 8, length: 1), replacing: NSRange(location: 2, length: 3), by: 1)
        == NSRange(location: 6, length: 1))
    #expect(
      EditorUnit.selection(NSRange(location: 3, length: 0), replacing: NSRange(location: 2, length: 3), by: 4)
        == NSRange(location: 6, length: 0))
  }
}
