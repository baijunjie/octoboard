import Foundation
import Testing

@testable import OctoboardClient

private func range(_ location: Int, _ length: Int) -> NSRange { NSRange(location: location, length: length) }

/// The texts `ranges` cover in `text`.
private func texts(_ ranges: [NSRange], in text: String) -> [String] {
  ranges.map { (text as NSString).substring(with: $0) }
}

@Suite struct LiveMarkdownTests {
  @Test func withoutFocusEveryMarkIsHiddenAndTheElementsStyled() {
    let text = "# Title\n**bold** and *it* ~~gone~~ `code` [link](https://x)"
    let rendering = LiveMarkdown.render(text, selection: nil)
    #expect(
      texts(rendering.hidden, in: text).sorted()
        == ["# ", "](https://x)", "*", "*", "**", "**", "[", "`", "`", "~~", "~~"].sorted())
    let styles = Set(rendering.spans.map(\.style))
    #expect(styles.isSuperset(of: [.heading(1), .strong, .emphasis, .strike, .code, .link]))
  }

  @Test func anInlineElementsMarksShowWhileTheCaretIsInItOrAtItsEdge() {
    let text = "a **b** c"
    #expect(LiveMarkdown.render(text, selection: range(4, 0)).hidden.isEmpty)
    // Right after the closing marks, still at the edge.
    #expect(LiveMarkdown.render(text, selection: range(7, 0)).hidden.isEmpty)
    // A space typed after them hides both.
    #expect(LiveMarkdown.render(text, selection: range(8, 0)).hidden == [range(2, 2), range(5, 2)])
  }

  @Test func aBlocksMarksShowOnTheLinesTheSelectionTouches() {
    let text = "## One\n> quoted\nplain"
    #expect(texts(LiveMarkdown.render(text, selection: range(3, 0)).hidden, in: text) == ["> "])
    #expect(texts(LiveMarkdown.render(text, selection: range(10, 0)).hidden, in: text) == ["## "])
    #expect(LiveMarkdown.render(text, selection: range(0, 12)).hidden.isEmpty)
  }

  @Test func aFencedBlocksFencesShowWhileTheSelectionIsInTheBlockAndNothingInsideIsStyled() {
    let text = "```swift\nlet **a** = 1\n```\nafter"
    let away = LiveMarkdown.render(text, selection: range(30, 0))
    #expect(texts(away.hidden, in: text) == ["```swift", "```"])
    #expect(away.spans.contains(.init(range(0, 26), .codeBlock)))
    #expect(!away.spans.contains { $0.style == .strong })
    #expect(LiveMarkdown.render(text, selection: range(12, 0)).hidden.isEmpty)
  }

  @Test func aListItemsMarkIsDrawnAlwaysWithItsLevelAndTaskBox() {
    let text = "- one\n  1. two\n- [x] done"
    let rendering = LiveMarkdown.render(text, selection: nil)
    #expect(rendering.hidden.isEmpty)
    #expect(rendering.spans.contains(.init(range(0, 1), .listMark(level: 0))))
    #expect(rendering.spans.contains(.init(range(8, 2), .listMark(level: 1))))
    #expect(rendering.spans.contains(.init(range(17, 3), .task(done: true))))
  }

  @Test func aLoneBulletIsNoItemUntilItsSpaceIsTyped() {
    #expect(
      !LiveMarkdown.render("-", selection: nil).spans.contains { if case .listMark = $0.style { true } else { false } })
  }

  @Test func aSetextUnderlineMakesTheLineAboveAHeadingAndAnEscapeHidesItsBackslash() {
    let text = "Title\n===\n\\*not\\*"
    let rendering = LiveMarkdown.render(text, selection: nil)
    #expect(rendering.spans.contains(.init(range(0, 5), .heading(1))))
    #expect(texts(rendering.hidden, in: text) == ["===", "\\", "\\"])
    #expect(!rendering.spans.contains { $0.style == .emphasis })
  }

  @Test func aRuleIsDrawnAndAWordsUnderscoresAreNotEmphasis() {
    #expect(LiveMarkdown.render("---", selection: nil).spans == [.init(range(0, 3), .rule)])
    #expect(LiveMarkdown.render("snake_case_name", selection: nil).spans.isEmpty)
  }
}

@Suite struct LiveMarkdownElementTests {
  @Test func anImagesSourceShowsAndIsNotRenderedAsALink() {
    let text = "see ![alt](https://x/a.png) here"
    let rendering = LiveMarkdown.render(text, selection: nil)
    #expect(rendering.hidden.isEmpty)
    #expect(!rendering.spans.contains { $0.style == .link })
  }

  @Test func tablesAndHTMLAreNotRendered() {
    let text = "| a | b |\n|---|---|\n| 1 | 2 |\n<b>x</b>"
    let rendering = LiveMarkdown.render(text, selection: nil)
    #expect(rendering.spans.isEmpty)
    #expect(rendering.hidden.isEmpty)
  }

  @Test func inlineCodeHoldsWhateverMarksItHoldsUnstyled() {
    let text = "`**a** _b_`"
    let rendering = LiveMarkdown.render(text, selection: nil)
    #expect(rendering.spans == [.init(range(0, 11), .code)])
    #expect(rendering.hidden == [range(0, 1), range(10, 1)])
  }

  @Test func aQuoteIsStyledBehindItsMarkAndHeadingsKeepTheirLevel() {
    let text = "> quoted *it*\n### three"
    let rendering = LiveMarkdown.render(text, selection: nil)
    #expect(rendering.spans.contains(.init(range(0, 13), .quote)))
    #expect(rendering.spans.contains(.init(range(14, 9), .heading(3))))
    #expect(rendering.spans.contains { $0.style == .emphasis })
    #expect(texts(rendering.hidden, in: text).sorted() == ["### ", "*", "*", "> "].sorted())
  }

  @Test func aLinksMarksShowWhileTheCaretIsInItAndOnlyItsTextIsStyledOtherwise() {
    let text = "go [here](https://x) now"
    #expect(LiveMarkdown.render(text, selection: range(5, 0)).hidden.isEmpty)
    let away = LiveMarkdown.render(text, selection: range(23, 0))
    #expect(texts(away.hidden, in: text) == ["[", "](https://x)"])
    #expect(away.spans.contains(.init(range(4, 4), .link)))
  }

  @Test func anUntickedTaskBoxIsMarkedNotDone() {
    let rendering = LiveMarkdown.render("- [ ] todo", selection: nil)
    #expect(rendering.spans.contains(.init(range(2, 3), .task(done: false))))
  }
}

/// Runs `key` on `input`, whose `|` is the caret (and `^` the end of a selection), giving the text after it with the
/// caret, or the selection, marked the same way; nil where the key is left to do what it does.
private func typed(_ key: (String, NSRange) -> MarkdownLists.Edit?, _ input: String) -> String? {
  let caret = (input as NSString).range(of: "|").location
  var text = input.replacingOccurrences(of: "|", with: "")
  var selection = NSRange(location: caret, length: 0)
  let end = (text as NSString).range(of: "^").location
  if end != NSNotFound {
    text = text.replacingOccurrences(of: "^", with: "")
    selection.length = end - caret
  }
  guard let edit = key(text, selection) else { return nil }
  let result = MarkdownLists.applying(edit, to: text) as NSString
  let marked = result.replacingCharacters(
    in: NSRange(location: NSMaxRange(edit.selection), length: 0), with: edit.selection.length > 0 ? "^" : "")
  return (marked as NSString).replacingCharacters(in: NSRange(location: edit.selection.location, length: 0), with: "|")
}

private func returned(_ input: String) -> String? {
  typed({ MarkdownLists.newLine(in: $0, caret: $1.location) }, input)
}

private func backspaced(_ input: String) -> String? {
  typed({ MarkdownLists.backspace(in: $0, caret: $1.location) }, input)
}

private func tabbed(_ input: String) -> String? {
  typed({ MarkdownLists.indent(in: $0, selection: $1) }, input)
}

private func shiftTabbed(_ input: String) -> String? {
  typed({ MarkdownLists.outdent(in: $0, selection: $1) }, input)
}

/// The cases' results are those of the desktop's editor (`listEditing.ts`), run on the same texts.
@Suite struct MarkdownListsTests {
  @Test(arguments: [
    ("- one|", "- one\n- |"),
    ("  3) one|", "  3) one\n  4) |"),
    ("- [x] done|", "- [x] done\n- [ ] |"),
    ("* x|", "* x\n* |"),
    ("> - item|", "> - item\n> - |"),
    ("> > a|", "> > a\n> > |"),
  ])
  func aNewLineInAnItemOrQuoteStartsTheNextWithTheSameMarks(input: String, result: String) {
    #expect(returned(input) == result)
  }

  @Test func aNewLineInTheMiddleOfAnItemSplitsItDroppingTheWhitespaceBeforeTheCaret() {
    #expect(returned("- one   |two") == "- one\n- |two")
  }

  @Test(arguments: [
    ("1. a|\n2. b\n   - x\n3. c\nafter", "1. a\n2. |\n3. b\n   - x\n4. c\nafter"),
    ("5. a|\n6. b\n8. c", "5. a\n6. |\n7. b\n8. c"),
    ("1. a\n   1. x|\n   2. y\n2. b", "1. a\n   1. x\n   2. |\n   3. y\n2. b"),
  ])
  func theNumberedItemsAfterANewOneAreRenumberedWhileTheyRunOnInOrder(input: String, result: String) {
    #expect(returned(input) == result)
  }

  @Test(arguments: [
    ("- a\n  - |", "- a\n- |"),
    ("1. a\n   1. |\n2. b", "1. a\n2. |\n3. b"),
    ("- a\n  - b\n    - |", "- a\n  - b\n  - |"),
    ("- a\n\n  - |", "- a\n\n- |"),
  ])
  func anEmptyNestedItemBecomesAnItemOfTheListItIsIn(input: String, result: String) {
    #expect(returned(input) == result)
  }

  @Test(arguments: [
    ("  - |", "|"),
    ("1. a\n2. |\n3. b\n4. c", "1. a\n|\n2. b\n3. c"),
    ("> - |", "> |"),
  ])
  func anEmptyItemAtTheTopLosesItsMarksAndIndentationAndTheItemsAfterAreRenumbered(input: String, result: String) {
    #expect(returned(input) == result)
  }

  @Test func anEmptyQuoteLineEndsTheQuoteOnlyAfterAnotherEmptyOne() {
    #expect(returned("> |") == ">\n> |")
    #expect(returned("> a\n> |") == "> a\n>\n> |")
    #expect(returned("> a\n>\n> |") == "> a\n\n|")
  }

  @Test func aLineInsideAnItemContinuesAtItsTextAndAnEmptyItemCannotInterruptAParagraph() {
    #expect(returned("- a\n  more|") == "- a\n  more\n  |")
    #expect(returned("- a\n  1. |") == "- a\n  1.\n  |")
    #expect(returned("a\n  - |") == nil)
  }

  @Test func outsideAListOrQuoteOrInsideAMarkTheNewLineIsTheKeysOwn() {
    #expect(returned("plain|") == nil)
    #expect(returned("1|. one") == nil)
    #expect(returned("- one\n|") == nil)
  }

  @Test(arguments: [
    ("  - [ ] |", "  |"),
    ("1. |", "|"),
    ("> |", "|"),
    ("- a\n  - |", "- a\n  |"),
  ])
  func aBackspaceRightAfterAnEmptyItemsMarksTakesThemAllAway(input: String, result: String) {
    #expect(backspaced(input) == result)
  }

  @Test(arguments: [
    ("- |a", "|a"),
    ("> |a", "|a"),
    ("- a\n  - |b", "- a\n  |b"),
    ("- a\n- |b", "- a\n  |b"),
    ("- a\n  |b", "- a\n|b"),
    ("> - |x", "> |x"),
    ("-  |x", "- |x"),
  ])
  func aBackspaceRightAfterMarksTakesOneLevelAway(input: String, result: String) {
    #expect(backspaced(input) == result)
  }

  @Test func aBackspaceElsewhereDeletesAsItDoes() {
    #expect(backspaced("-| ") == nil)
    #expect(backspaced("plain|") == nil)
    #expect(backspaced("- a   |") == nil)
  }

  @Test(arguments: [
    ("- a\n- |b", "- a\n  - |b"),
    ("1. a\n2. |b\n3. c", "1. a\n   1. |b\n2. c"),
    ("- a\n- |b\n- c^", "- a\n  - |b\n  - c^"),
    ("- a\n- b|\n  more", "- a\n  - b|\n    more"),
    ("> - a\n> - |b", "> - a\n>   - |b"),
    ("- a\n  - b\n- |c\n  - d", "- a\n  - b\n  - |c\n    - d"),
  ])
  func tabMovesTheItemsTouchedInUnderTheItemBefore(input: String, result: String) {
    #expect(tabbed(input) == result)
  }

  @Test(arguments: [
    ("- a\n  - |b\n  - c", "- a\n- |b\n  - c"),
    ("1. a\n   1. |x\n2. b", "1. a\n2. |x\n3. b"),
  ])
  func shiftTabMovesTheItemsTouchedOutToTheItemTheyWereUnder(input: String, result: String) {
    #expect(shiftTabbed(input) == result)
  }

  @Test func anItemThatCannotMoveKeepsTheKeyAndTextOutsideAListLeavesIt() {
    #expect(MarkdownLists.indent(in: "- a", selection: NSRange(location: 2, length: 0))?.changes == [])
    #expect(MarkdownLists.outdent(in: "- a", selection: NSRange(location: 2, length: 0))?.changes == [])
    #expect(tabbed("plain|") == nil)
  }
}
