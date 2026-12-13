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
    let text = "Title\n---\nplain"
    #expect(texts(LiveMarkdown.render(text, selection: range(12, 0)).hidden, in: text) == ["---"])
    #expect(LiveMarkdown.render(text, selection: range(7, 0)).hidden.isEmpty)
    #expect(LiveMarkdown.render(text, selection: range(0, 12)).hidden.isEmpty)
    // Only the underline's own line shows it, not the heading's text above.
    #expect(texts(LiveMarkdown.render(text, selection: range(2, 0)).hidden, in: text) == ["---"])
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
    // Only the nested item's typed indentation is hidden, drawn as its level's step.
    #expect(rendering.hidden == [range(6, 2)])
    #expect(rendering.spans.contains(.init(range(0, 1), .listMark)))
    #expect(rendering.spans.contains(.init(range(8, 2), .listMark)))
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
  @Test func anImagesSourceShowsInTheLinkColour() {
    let text = "see ![alt](https://x/a.png) here"
    let rendering = LiveMarkdown.render(text, selection: nil)
    #expect(rendering.hidden.isEmpty)
    #expect(rendering.spans.contains(.init(range(4, 23), .link)))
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
    #expect(rendering.spans.contains(.init(range(0, 13), .quote(depth: 1))))
    #expect(rendering.spans.contains(.init(range(14, 9), .heading(3))))
    #expect(rendering.spans.contains { $0.style == .emphasis })
    #expect(texts(rendering.hidden, in: text).sorted() == ["### ", "*", "*", "> "].sorted())
  }

  @Test func aLinksMarksShowWhileTheCaretIsInItAndAreInTheLinkColour() {
    let text = "go [here](https://x) now"
    #expect(LiveMarkdown.render(text, selection: range(5, 0)).hidden.isEmpty)
    let away = LiveMarkdown.render(text, selection: range(23, 0))
    #expect(texts(away.hidden, in: text) == ["[", "](https://x)"])
    #expect(away.spans.contains(.init(range(3, 17), .link)))
  }

  @Test func anUntickedTaskBoxIsMarkedNotDone() {
    let rendering = LiveMarkdown.render("- [ ] todo", selection: nil)
    #expect(rendering.spans.contains(.init(range(2, 3), .task(done: false))))
  }
}

/// The desktop's rules for a line's leading marks (`leadingMarks.ts`, `liveMarkdown.ts`), on the same texts.
@Suite struct LiveMarkdownLeadingMarksTests {
  @Test func aLinesLeadingMarksAreHiddenOrDrawnWhereverTheCaretIs() {
    let text = "# Title\n> quoted\n- item"
    for caret in [nil, range(3, 0), range(11, 0), range(20, 0), range(0, 23)] {
      let rendering = LiveMarkdown.render(text, selection: caret)
      #expect(texts(rendering.hidden, in: text) == ["# ", "> "])
      #expect(rendering.spans.contains(.init(range(17, 1), .listMark)))
      #expect(rendering.leadingMarks == [range(0, 2), range(8, 2), range(17, 2)])
    }
  }

  @Test func aHeadingsHashesAreHiddenOnceTheSpaceAfterThemIsTyped() {
    for text in ["#", "#Title", "##"] {
      let rendering = LiveMarkdown.render(text, selection: range((text as NSString).length, 0))
      #expect(rendering.spans.isEmpty)
      #expect(rendering.hidden.isEmpty)
      #expect(rendering.leadingMarks.isEmpty)
    }
    let rendering = LiveMarkdown.render("## ", selection: range(3, 0))
    #expect(rendering.hidden == [range(0, 3)])
    #expect(rendering.spans == [.init(range(0, 3), .heading(2))])
  }

  @Test func aHeadingsClosingHashesShowOnTheLinesTheSelectionTouches() {
    let text = "## Title ##\nnext"
    #expect(texts(LiveMarkdown.render(text, selection: range(14, 0)).hidden, in: text) == ["## ", "##"])
    #expect(texts(LiveMarkdown.render(text, selection: range(4, 0)).hidden, in: text) == ["## "])
    #expect(texts(LiveMarkdown.render("# a#", selection: nil).hidden, in: "# a#") == ["# "])
  }

  @Test func aQuotesMarkIsHiddenOnceASpaceOrTextFollowsIt() {
    let tight = LiveMarkdown.render(">text", selection: range(5, 0))
    #expect(tight.hidden == [range(0, 1)])
    #expect(tight.spans.contains(.init(range(0, 5), .quote(depth: 1))))
    #expect(LiveMarkdown.render("> text", selection: nil).hidden == [range(0, 2)])
    #expect(LiveMarkdown.render("> ", selection: range(2, 0)).hidden == [range(0, 2)])
  }

  @Test func aLoneMarkOnAQuotesFirstLineReadsAsTypedFocusedOrNot() {
    for text in [">", ">>", "a\n\n>"] {
      for selection in [nil, range((text as NSString).length, 0)] {
        let rendering = LiveMarkdown.render(text, selection: selection)
        #expect(rendering.hidden.isEmpty)
        #expect(!rendering.spans.contains { if case .quote = $0.style { true } else { false } })
        #expect(rendering.leadingMarks.isEmpty)
      }
    }
    // Inside a quote drawn, a quote just begun shows its mark.
    let nested = LiveMarkdown.render("> >", selection: nil)
    #expect(nested.hidden == [range(0, 2)])
    #expect(nested.spans == [.init(range(0, 3), .quote(depth: 1))])
  }

  @Test func aLoneMarkOnALaterLineIsABlankLineOfTheQuote() {
    let text = "> a\n>\n>> b"
    let rendering = LiveMarkdown.render(text, selection: range(5, 0))
    #expect(rendering.hidden == [range(0, 2), range(4, 1), range(6, 1), range(7, 2)])
    #expect(rendering.spans.contains(.init(range(4, 1), .quote(depth: 1))))
    #expect(rendering.spans.contains(.init(range(6, 4), .quote(depth: 2))))
  }

  @Test func aLineWithoutItsOwnMarkIsDrawnOutsideTheQuote() {
    let text = "> a\nb\n>> c\n> d"
    let quotes = LiveMarkdown.render(text, selection: nil).spans.filter {
      if case .quote = $0.style { true } else { false }
    }
    #expect(
      quotes == [
        .init(range(0, 3), .quote(depth: 1)), .init(range(6, 4), .quote(depth: 2)),
        .init(range(11, 3), .quote(depth: 1)),
      ])
  }

  @Test func aQuotesMarksAreHiddenOnItsHeadingItemAndCodeLines() {
    let heading = LiveMarkdown.render("> # a", selection: range(5, 0))
    #expect(heading.hidden == [range(0, 2), range(2, 2)])
    #expect(heading.spans.contains(.init(range(2, 3), .heading(1))))
    #expect(heading.leadingMarks == [range(0, 4)])

    let item = LiveMarkdown.render("> - a", selection: nil)
    #expect(item.spans.contains(.init(range(2, 1), .listMark)))
    #expect(item.leadingMarks == [range(0, 4)])

    let text = "> ```\n> **a**\n> ```"
    let code = LiveMarkdown.render(text, selection: nil)
    #expect(texts(code.hidden, in: text) == ["> ", "> ", "> ", "```", "```"])
    #expect(code.spans.contains(.init(range(2, 17), .codeBlock)))
    #expect(!code.spans.contains { $0.style == .strong })
    // Marks inside the code are its text.
    #expect(LiveMarkdown.render("> ```\n> > x", selection: nil).hidden.count == 3)
  }

  @Test func theCaretPutInLeadingMarksGoesToTheLinesText() {
    let rendering = LiveMarkdown.render("a\n> b\n  - c", selection: range(0, 0))
    #expect(LiveMarkdown.caretOutsideLeadingMarks(rendering, caret: 2, from: nil) == 4)
    #expect(LiveMarkdown.caretOutsideLeadingMarks(rendering, caret: 3, from: nil) == 4)
    #expect(LiveMarkdown.caretOutsideLeadingMarks(rendering, caret: 4, from: nil) == nil)
    #expect(LiveMarkdown.caretOutsideLeadingMarks(rendering, caret: 6, from: nil) == 10)
    #expect(LiveMarkdown.caretOutsideLeadingMarks(rendering, caret: 0, from: nil) == nil)
  }

  @Test func theCaretMovedBackFromTheLinesTextGoesPastItsMarksToTheLineBefore() {
    let rendering = LiveMarkdown.render("a\n> b", selection: range(4, 0))
    #expect(LiveMarkdown.caretOutsideLeadingMarks(rendering, caret: 3, from: 4) == 1)
    // Put further in from the text (a tap on the marks, Home, braille routing), it goes back to the text.
    #expect(LiveMarkdown.caretOutsideLeadingMarks(rendering, caret: 2, from: 4) == 4)
    #expect(LiveMarkdown.caretOutsideLeadingMarks(rendering, caret: 2, from: 5) == 4)
    #expect(LiveMarkdown.caretOutsideLeadingMarks(rendering, caret: 3, from: 5) == 4)
    // Coming in from the line before, it goes on to the text.
    #expect(LiveMarkdown.caretOutsideLeadingMarks(rendering, caret: 2, from: 1) == 4)
    // On the first line there is no line before.
    let first = LiveMarkdown.render("> b", selection: nil)
    #expect(LiveMarkdown.caretOutsideLeadingMarks(first, caret: 1, from: 2) == 2)
  }
}

/// A quote or a heading starting a list item's text, drawn as the desktop draws it.
@Suite struct LiveMarkdownItemTests {
  @Test func aQuoteStartingAnItemsTextIsDrawnItsMarkHidden() {
    let rendering = LiveMarkdown.render("- > a", selection: range(5, 0))
    #expect(rendering.hidden == [range(2, 2)])
    #expect(rendering.spans.contains(.init(range(0, 1), .listMark)))
    #expect(rendering.spans.contains(.init(range(0, 5), .quote(depth: 1))))
    #expect(rendering.leadingMarks == [range(0, 4)])
  }

  @Test func aHeadingStartingAnItemsTextIsDrawnItsMarksHidden() {
    let heading = LiveMarkdown.render("- # a", selection: nil)
    #expect(heading.hidden == [range(2, 2)])
    #expect(heading.spans.contains(.init(range(2, 3), .heading(1))))
    #expect(heading.leadingMarks == [range(0, 4)])
    let quoted = LiveMarkdown.render("- > ## a", selection: nil)
    #expect(quoted.hidden == [range(2, 2), range(4, 3)])
    #expect(quoted.spans.contains(.init(range(4, 4), .heading(2))))
    #expect(quoted.spans.contains(.init(range(0, 8), .quote(depth: 1))))
    #expect(quoted.leadingMarks == [range(0, 7)])
  }

  @Test func aQuoteOnAnItemsLaterLineIndentedToItsTextIsDrawn() {
    let text = "- a\n  > b\n1. c\n    > d"
    let rendering = LiveMarkdown.render(text, selection: nil)
    #expect(texts(rendering.hidden, in: text) == ["> ", "> "])
    #expect(rendering.hidden == [range(6, 2), range(19, 2)])
    #expect(rendering.spans.contains(.init(range(4, 5), .quote(depth: 1))))
    #expect(rendering.leadingMarks == [range(0, 2), range(4, 4), range(10, 3), range(15, 6)])
  }

  @Test func aMarkJustTypedAfterAnItemsReadsAsTypedAndALaterLoneMarkIsABlankLineOfTheQuote() {
    let typed = LiveMarkdown.render("- >", selection: range(3, 0))
    #expect(typed.hidden.isEmpty)
    #expect(!typed.spans.contains { if case .quote = $0.style { true } else { false } })
    #expect(typed.leadingMarks == [range(0, 2)])
    let later = LiveMarkdown.render("- > a\n  >", selection: range(9, 0))
    #expect(later.hidden == [range(2, 2), range(8, 1)])
    #expect(later.spans.contains(.init(range(6, 3), .quote(depth: 1))))
    // A lone mark on a line outside the item is no line of the item's quote: it reads as typed.
    let outside = LiveMarkdown.render("- > a\n>", selection: range(7, 0))
    #expect(outside.hidden == [range(2, 2)])
    #expect(outside.leadingMarks == [range(0, 4)])
  }

  @Test func afterATasksBoxTheTextIsTheItemsParagraph() {
    for text in ["- [ ] > a", "- [ ] # a", "- [x] ## b"] {
      let rendering = LiveMarkdown.render(text, selection: nil)
      #expect(rendering.hidden.isEmpty)
      #expect(!rendering.spans.contains { if case .quote = $0.style { true } else { false } })
      #expect(!rendering.spans.contains { if case .heading = $0.style { true } else { false } })
      #expect(rendering.leadingMarks == [range(0, 6)])
    }
  }

  @Test func anItemStartingAQuoteInAnItemsTextIsDrawn() {
    let rendering = LiveMarkdown.render("- > - a", selection: nil)
    #expect(rendering.hidden == [range(2, 2)])
    #expect(rendering.spans.contains(.init(range(4, 1), .listMark)))
    #expect(rendering.leadingMarks == [range(0, 6)])
  }

  @Test func aQuoteInsideAnItemOfAnItemsQuoteStaysOnTheOuterItemsLaterLines() {
    let text = "- a\n  > b\n  > - c\n    > d"
    let rendering = LiveMarkdown.render(text, selection: nil)
    #expect(rendering.hidden == [range(6, 2), range(12, 2), range(22, 2)])
    #expect(rendering.spans.contains(.init(range(18, 7), .quote(depth: 1))))
  }

  @Test func aHeadingOnAnItemsLaterLineMayBeIndentedToItsText() {
    let rendering = LiveMarkdown.render("- a\n    # b", selection: nil)
    #expect(rendering.hidden == [range(8, 2)])
    #expect(rendering.spans.contains(.init(range(8, 3), .heading(1))))
  }

  @Test(arguments: ["> - a\nTitle\n---", "> b\nc\n---", "- a\n> q\nTitle\n---", "- a\n  > q\nTitle\n---"])
  func aLazyLineTakesNoUnderlineSoTheDashesAreARule(text: String) {
    let rendering = LiveMarkdown.render(text, selection: nil)
    let dashes = (text as NSString).range(of: "---")
    #expect(rendering.spans.contains(.init(dashes, .rule)))
    #expect(!rendering.spans.contains { if case .heading = $0.style { true } else { false } })
  }

  @Test func aLazyLineInsideAQuoteKeepsItsLineCountsSoItsOwnUnderlineIsARule() {
    let text = "> - a\n>> b\n> Title\n> ---"
    let rendering = LiveMarkdown.render(text, selection: nil)
    #expect(rendering.spans.contains(.init(range(21, 3), .rule)))
  }
}

/// A nested item's typed indentation, drawn as the desktop draws it (`md-indent-*`): hidden, a fixed step a level.
@Suite struct LiveMarkdownIndentTests {
  @Test(arguments: [2, 3, 4])
  func aNestedItemsSpacesAreHiddenHoweverManyWereTyped(spaces: Int) {
    let text = "- a\n" + String(repeating: " ", count: spaces) + "- b"
    for selection in [nil, range(NSMaxRange(range(0, (text as NSString).length)), 0)] {
      let rendering = LiveMarkdown.render(text, selection: selection)
      #expect(rendering.hidden == [range(4, spaces)])
      #expect(rendering.spans.contains(.init(range(4, spaces + 3), .listItem(depth: 1))))
      #expect(rendering.leadingMarks == [range(0, 2), range(4, spaces + 2)])
    }
  }

  @Test func eachLevelOfNestingIsAStepUpToFour() {
    let text = "- a\n  - b\n    - c\n      - d\n        - e\n          - f"
    let depths = LiveMarkdown.render(text, selection: nil).spans.compactMap { span -> Int? in
      if case .listItem(let depth) = span.style { depth } else { nil }
    }
    #expect(depths == [0, 1, 2, 3, 4, 4])
    let mixed = "1. a\n   - b\n     1. c"
    #expect(texts(LiveMarkdown.render(mixed, selection: nil).hidden, in: mixed) == ["   ", "     "])
  }

  @Test func spacesBehindQuoteMarksOrBeforeAnItemAtTheTopShowAsTyped() {
    let quoted = LiveMarkdown.render("> - a\n>   - b", selection: nil)
    #expect(quoted.hidden == [range(0, 2), range(6, 2)])
    #expect(quoted.spans.contains(.init(range(6, 7), .listItem(depth: 0))))
    let top = LiveMarkdown.render("  - a", selection: nil)
    #expect(top.hidden.isEmpty)
    #expect(top.spans.contains(.init(range(0, 5), .listItem(depth: 0))))
  }

  @Test func theCaretKeepsOutOfTheHiddenSpacesAsOutOfTheMark() {
    let rendering = LiveMarkdown.render("- a\n  - b", selection: range(9, 0))
    #expect(LiveMarkdown.caretOutsideLeadingMarks(rendering, caret: 5, from: nil) == 8)
    #expect(LiveMarkdown.caretOutsideLeadingMarks(rendering, caret: 7, from: 8) == 3)
  }
}

/// Which item Tab and Shift+Tab move on a line of items, and where a quote mark ends a list, as the desktop's editor
/// does them on the same texts.
@Suite struct MarkdownListsLineItemTests {
  @Test(arguments: [
    ("- a\n- - |b", "- a\n  - - |b"),
    ("- a\n- > - |b", "- a\n  - > - |b"),
    ("- a\n- 1. |b", "- a\n  - 1. |b"),
    ("- a\n  - b\n  - 1. |c", "- a\n  - b\n    - 1. |c"),
    ("- 1. a\n  2. 1. |b", "- 1. a\n     1. 1. |b"),
  ])
  func tabOnALineOfItemsMovesItsFirst(input: String, expected: String) {
    #expect(tabbed(input) == expected)
  }

  @Test(arguments: [
    ("- a\n  - - |b", "- a\n- - |b"),
    ("- a\n  - > - |b", "- a\n- > - |b"),
    ("- a\n  - 1. |b", "- a\n- 1. |b"),
    // Its first item is at the top: nothing moves.
    ("   - > b\n- - b|\n  > # c d", "   - > b\n- - b|\n  > # c d"),
  ])
  func shiftTabOnALineOfItemsMovesItsFirst(input: String, expected: String) {
    #expect(shiftTabbed(input) == expected)
  }

  @Test func aQuoteMarkOutsideAnItemEndsItsListOnABlankLine() {
    // The item after it starts a list of its own: Tab has no item before it to go under.
    #expect(tabbed("- a\n> \n- |b") == "- a\n> \n- |b")
    #expect(tabbed("- a\n>\n- |b") == "- a\n>\n- |b")
    #expect(tabbed("- a\n  - x\n> \n  - |b") == "- a\n  - x\n> \n  - |b")
    // Indented under the item that ended, it is no nested item: its spaces show as typed.
    let rendering = LiveMarkdown.render("- a\n> \n  - b", selection: nil)
    #expect(rendering.spans.contains(.init(range(7, 5), .listItem(depth: 0))))
    #expect(!rendering.hidden.contains(range(7, 2)))
    // Behind the item's indentation, the quote mark is the item's own: the list goes on.
    let inside = LiveMarkdown.render("- a\n  >\n  - b", selection: nil)
    #expect(inside.spans.contains(.init(range(8, 5), .listItem(depth: 1))))
  }

  @Test func aRuleMadeOfBulletsIsNoItem() {
    #expect(LiveMarkdown.render("- ---", selection: nil).spans.contains(.init(range(0, 5), .rule)))
    #expect(LiveMarkdown.render("* * *", selection: nil).spans.contains(.init(range(0, 5), .rule)))
    #expect(tabbed("- a\n- ---|") == nil)
    // A rule starting an item's text is the item's.
    #expect(tabbed("- a\n- * * *|") == "- a\n  - * * *|")
  }
}

/// The desktop's setext rules (`liveMarkdown.ts`'s `pendingListMark` and `typingDash`), on the same texts.
@Suite struct LiveMarkdownSetextTests {
  private func isHeading(_ rendering: LiveMarkdown.Rendering) -> Bool {
    rendering.spans.contains { if case .heading = $0.style { true } else { false } }
  }

  @Test func anEmptyItemTypedUnderALineKeepsItPlainWhileTheCaretIsOnIt() {
    let typing = LiveMarkdown.render("Title\n- ", selection: range(8, 0))
    #expect(!isHeading(typing))
    #expect(typing.spans.contains(.init(range(6, 1), .listMark)))
    #expect(typing.leadingMarks == [range(6, 2)])
    #expect(isHeading(LiveMarkdown.render("Title\n- ", selection: nil)))
    #expect(isHeading(LiveMarkdown.render("Title\n- ", selection: range(2, 0))))
  }

  @Test func aLoneDashWithTheCaretAtItsEndKeepsTheLineAbovePlain() {
    let typing = LiveMarkdown.render("Title\n-", selection: range(7, 0))
    #expect(typing.spans.isEmpty)
    #expect(typing.hidden.isEmpty)
    // Only with the caret right at its end.
    #expect(isHeading(LiveMarkdown.render("Title\n-", selection: range(6, 0))))
    let away = LiveMarkdown.render("Title\n-", selection: range(2, 0))
    #expect(away.spans == [.init(range(0, 5), .heading(2))])
    #expect(LiveMarkdown.render("Title\n-", selection: nil).hidden == [range(6, 1)])
  }

  @Test func aLongerRunOrEqualsMakesTheHeadingAtOnce() {
    #expect(LiveMarkdown.render("Title\n--", selection: range(8, 0)).spans.contains(.init(range(0, 5), .heading(2))))
    #expect(LiveMarkdown.render("Title\n=", selection: range(7, 0)).spans.contains(.init(range(0, 5), .heading(1))))
  }

  @Test func bothHoldInsideAQuote() {
    let dash = LiveMarkdown.render("> Title\n> -", selection: range(11, 0))
    #expect(!isHeading(dash))
    let item = LiveMarkdown.render("> Title\n> - ", selection: range(12, 0))
    #expect(!isHeading(item))
    #expect(item.hidden == [range(0, 2), range(8, 2)])
    #expect(item.spans.contains(.init(range(10, 1), .listMark)))
    #expect(isHeading(LiveMarkdown.render("> Title\n> - ", selection: nil)))
    #expect(isHeading(LiveMarkdown.render(">> Title\n>> -", selection: nil)))
    #expect(!isHeading(LiveMarkdown.render(">> Title\n>> -", selection: range(13, 0))))
  }

  @Test func aListEndsAtAHeadingSoATitleAfterItTakesItsUnderline() {
    let text = "- a\n# H\nTitle\n---"
    #expect(LiveMarkdown.render(text, selection: nil).spans.contains(.init(range(8, 5), .heading(2))))
    // A line of the list's own text takes none.
    #expect(!LiveMarkdown.render("- a\nTitle\n---", selection: nil).spans.contains(.init(range(4, 5), .heading(2))))
  }

  @Test func anEmptyItemCannotInterruptAParagraphUntilItHasText() {
    #expect(!LiveMarkdown.render("Title\n1. ", selection: nil).spans.contains { $0.style == .listMark })
    #expect(
      LiveMarkdown.render("Title\n1. ", selection: range(9, 0)).spans.contains(.init(range(6, 2), .listMark)))
    #expect(LiveMarkdown.render("- a\n- ", selection: nil).spans.contains(.init(range(4, 1), .listMark)))
  }
}

/// Runs `key` on `input`, whose `caret` (`|` unless the text has pipes of its own) is the caret (and `^` the end of a
/// selection), giving the text after it with the caret, or the selection, marked the same way; nil where the key is
/// left to do what it does.
private func typed(_ key: (String, NSRange) -> MarkdownLists.Edit?, _ input: String, caret marker: String = "|")
  -> String?
{
  let caret = (input as NSString).range(of: marker).location
  var text = input.replacingOccurrences(of: marker, with: "")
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
  return (marked as NSString).replacingCharacters(
    in: NSRange(location: edit.selection.location, length: 0), with: marker)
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

  @Test(arguments: [
    (">> |", "> |"),
    (">>|", "> |"),
    ("> a\n>> |", "> a\n> |"),
    ("- > > |", "- > |"),
    ("- > |", "- |"),
    ("> - |", "|"),
    ("> a\n> |", "> a\n|"),
    ("> a\n>|", "> a\n|"),
  ])
  func anEmptyQuoteInsideAnotherOrAnItemLosesOneLevelAPress(input: String, result: String) {
    #expect(backspaced(input) == result)
  }

  @Test(arguments: [(">d|", "> |"), (">>d|", ">> |")])
  func theOnlyCharacterOfATightQuoteBecomesASpace(input: String, result: String) {
    #expect(backspaced(input) == result)
  }

  @Test(arguments: [("# |a", "|a"), ("## |x", "|x"), ("># |a", ">|a"), ("- # |a", "- |a")])
  func aHeadingsMarksGoAtOnce(input: String, result: String) {
    #expect(backspaced(input) == result)
  }

  @Test(arguments: [
    ("> a\n> |b", "> a|b"),
    (">> a\n> |b", ">> a|b"),
    (">> a\n>> |b", ">> a|b"),
    ("> a\nb\n> |c", "> a\nb|c"),
    ("> a\n>\n> |b", "> a\n> |b"),
    ("> ```\n> code\n> |more", "> ```\n> code|more"),
    ("> ```\n> |code", "> ```|\n> code"),
    ("> a\n> > |b", "> a\n> |b"),
    ("> - a\n>   |b", "> - a\n> |b"),
  ])
  func onALaterLineOfAQuoteTheLineJoinsTheOneAbove(input: String, result: String) {
    #expect(backspaced(input) == result)
  }

  @Test(arguments: [
    ("- a\n  > |b", "- a\n  |b"),
    ("- > a\n  > |b", "- > a|b"),
    ("- > # |a", "- > |a"),
    ("- a\n  >|", "- a\n  |"),
    ("- > a\n  >|", "- > a\n  |"),
    ("1. a\n    > |b", "1. a\n    |b"),
    ("- a\n  > b\n  > |c", "- a\n  > b|c"),
    ("- > a\n> |b", "- > a\n|b"),
    ("> - a\n>   > |b", "> - a\n>   |b"),
    ("- > - |a", "- > |a"),
    ("- > - |", "|"),
    ("- a\n  > b\n  > - c\n    > |d", "- a\n  > b\n  > - c|d"),
  ])
  func aBackspaceInAQuoteInsideAnItemGoesAsOnTheDesktop(input: String, result: String) {
    #expect(backspaced(input) == result)
  }

  @Test(arguments: [
    ("- a\n  > b|", "- a\n  > b\n  > |"),
    ("- > a\n  > b|", "- > a\n  > b\n  > |"),
    ("1. a\n    > b|", "1. a\n    > b\n    > |"),
    ("- > # a|", "- > # a\n  > |"),
    ("> - a\n>   > b|", "> - a\n>   > b\n>   > |"),
    ("> - a\n>   > |", "> - a\n>   >\n>   > |"),
    ("- > - a|", "- > - a\n  > - |"),
    ("- > - |", "- > |"),
    ("- a\n  > b\n  > - c\n    > d|", "- a\n  > b\n  > - c\n    > d\n  >   |"),
    ("- > a\n  b|", "- > a\n  b\n  > |"),
  ])
  func aNewLineInAQuoteInsideAnItemKeepsItsIndentation(input: String, result: String) {
    #expect(returned(input) == result)
  }

  // An item starting another's text (`- - a`, `- > - a`) heads a list of its own, which later lines go on at any
  // depth of quotes and items.
  @Test(
    arguments: [
      ("- > - a\n  > - |b", "- > - a\n  >   |b"),
      ("- > 1. a\n  > 2. |b", "- > 1. a\n  >    |b"),
      ("- > 1. a\n  > 2. b\n  > 3. |c", "- > 1. a\n  > 2. b\n  >    |c"),
      ("- - a\n  - |b", "- - a\n    |b"),
      ("1. 1. a\n   2. |b", "1. 1. a\n      |b"),
      ("- > - a\n  >   - |c\n  > - b", "- > - a\n  >   |c\n  > - b"),
      ("- > - a\n  > - |", "- > - a\n  |"),
      ("- > 1. a\n  > 2. |", "- > 1. a\n  |"),
      ("> - > - a\n>   > - |b", "> - > - a\n>   >   |b"),
    ] as [(String, String?)])
  func aBackspaceAfterALaterItemOfANestedListJoinsItToTheItemBefore(input: String, result: String?) {
    #expect(backspaced(input) == result)
  }

  @Test(
    arguments: [
      ("- > 1. a|\n  > 2. b", "- > 1. a\n  > 2. |\n  > 3. b"),
      ("- > 1. a\n  > 2. b|\n  > 3. c", "- > 1. a\n  > 2. b\n  > 3. |\n  > 4. c"),
      ("- > 1. a\n  > 2. |\n  > 3. c", "- > 1. a\n  > |\n  > 2. c"),
      ("- > 1. a\n  >    1. |\n  > 2. c", "- > 1. a\n  > 2. |\n  > 3. c"),
      ("- - a\n  - b|", "- - a\n  - b\n  - |"),
      ("1. 1. a|\n   2. b", "1. 1. a\n   2. |\n   3. b"),
      ("- > - a\n  > - b|", "- > - a\n  > - b\n  > - |"),
      ("1. a\n   1. b\n      more\n3. c|", "1. a\n   1. b\n      more\n3. c\n4. |"),
    ] as [(String, String?)])
  func aNewLineInANestedListRenumbersItAsOnTheDesktop(input: String, result: String?) {
    #expect(returned(input) == result)
  }

  @Test(
    arguments: [
      ("- > - a\n  > - b|", "- > - a\n  >   - b|"),
      ("- > 1. a\n  > 2. b|\n  > 3. c", "- > 1. a\n  >    1. b|\n  > 2. c"),
      ("- - a\n  - b|", "- - a\n    - b|"),
      ("1. 1. a\n   2. b|\n   3. c", "1. 1. a\n      1. b|\n   2. c"),
      ("- > 1. a\n  > 2. b\n  >    more|\n  > 3. c", "- > 1. a\n  >    1. b\n  >       more|\n  > 2. c"),
    ] as [(String, String?)])
  func tabInANestedListMovesTheItemUnderTheOneBefore(input: String, result: String?) {
    #expect(tabbed(input) == result)
  }

  @Test(
    arguments: [
      ("- > 1. a\n  >    1. b|\n  > 2. c", "- > 1. a\n  > 2. b|\n  > 3. c"),
      ("- > - a\n  >   - b|", "- > - a\n  > - b|"),
      ("- - a\n    - b|", "- - a\n  - b|"),
      ("1. 1. a\n      1. b|\n   2. c", "1. 1. a\n   2. b|\n   3. c"),
      // An item whose mark's line has no spaces to lose (a tab) stays whole: its quote's line does not move alone.
      ("  -\t`y`\n\t- - `y`|\n      > a", "  -\t`y`\n\t- - `y`|\n      > a"),
    ] as [(String, String?)])
  func shiftTabInANestedListMovesTheItemOut(input: String, result: String?) {
    #expect(shiftTabbed(input) == result)
  }

  @Test func afterATasksBoxNothingIsReadAsAQuoteOrAHeading() {
    #expect(backspaced("- [ ] # |a") == nil)
    #expect(backspaced("- [ ] >|") == "|")
    #expect(returned("- [ ] > a|") == "- [ ] > a\n- [ ] |")
  }

  @Test func aLazyLineIsInTheQuoteItContinues() {
    #expect(backspaced("- > a\n  |b") == nil)
  }

  @Test func tabOnAQuoteLineInsideAnItemMovesTheItem() {
    // Differs from the desktop on purpose: the desktop puts its spaces after the line's quote marks, its indentation
    // being whatever follows them, so the quote's text moves and its mark stays (`- a\n  - b\n  >   c`), which leaves
    // the quote outside the moved item. Here the item's lines move with the mark, which stays at the item's text.
    #expect(tabbed("- a\n- b\n  > c|") == "- a\n  - b\n    > c|")
    #expect(shiftTabbed("- a\n  - b\n    > c|") == "- a\n- b\n  > c|")
  }

  @Test func aBackspaceDeletingOneCharacterOfSeveralUnitsTakesTheRulesAsOne() {
    let text = ">\u{1F600}"
    let edit = MarkdownLists.backspace(in: text, deleting: NSRange(location: 1, length: 2))
    #expect(edit.map { MarkdownLists.applying($0, to: text) } == "> ")
    #expect(edit?.selection == NSRange(location: 2, length: 0))
    // Half a character is not one.
    #expect(MarkdownLists.backspace(in: text, deleting: NSRange(location: 2, length: 1)) == nil)
  }

  @Test func aLineOfCodeThatLooksLikeMarksIsCode() {
    #expect(backspaced("> ```\n> > |") == nil)
    #expect(backspaced("```\n- |\n```") == nil)
    #expect(returned("> ```\n> - a|") == nil)
  }

  @Test func aNewLineInAQuoteInsideAnItemContinuesBoth() {
    #expect(returned("- > a|") == "- > a\n  > |")
    #expect(returned("- > |") == "- >\n  > |")
  }

  @Test func aBackspaceElsewhereDeletesAsItDoes() {
    #expect(backspaced("-| ") == nil)
    #expect(backspaced("plain|") == nil)
    #expect(backspaced("- a   |") == nil)
    #expect(backspaced("> d|") == nil)
    #expect(backspaced("#|x") == nil)
    #expect(backspaced("a\n- |") == nil)
    #expect(backspaced("- > |a") == nil)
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

/// The desktop's parsing rules (`@lezer/markdown`): the block rules `MarkdownTree` ports, which decide what a line is,
/// and the inline rules `LiveMarkdown` follows, each through the rendering and the keys, with the desktop's results on
/// the same texts as expectations. `¦` marks the caret.
@Suite struct MarkdownDesktopRuleTests {
  struct Case: Sendable, CustomTestStringConvertible {
    enum Check: Sendable {
      /// The rendering without focus: the marks hidden (in the text's order), spans drawn and styles not drawn.
      case render(hidden: [String], drawn: [LiveMarkdown.Span] = [], notDrawn: [LiveMarkdown.Style] = [])
      /// Return at the caret: the text after it, nil where the key does what it does.
      case newLine(String?)
      /// Backspace at the caret, likewise.
      case backspace(String?)
    }

    var rule: String
    var input: String
    var check: Check

    var testDescription: String { "\(rule): \(input.debugDescription)" }
  }

  static let cases: [Case] = [
    // " \t" reaches column 4, so the line is code: nothing in it is styled. A tab counted as one column would leave
    // it a paragraph, its strong text drawn.
    Case(
      rule: "a tab goes to the next multiple of four", input: " \t**a**",
      check: .render(hidden: [], notDrawn: [.strong])),
    Case(rule: "a tab goes to the next multiple of four", input: "\t- **a**¦", check: .newLine(nil)),
    Case(rule: "indented code holds no marks", input: "    - a", check: .render(hidden: [], notDrawn: [.listMark])),
    Case(rule: "indented code holds no marks", input: "    - a¦", check: .newLine(nil)),
    Case(rule: "indented code holds no marks", input: "    > ¦b", check: .backspace(nil)),
    // The fence's line keeps its line break where the desktop hides it with the fence ("In the iOS app").
    Case(
      rule: "a fence ends a lazy paragraph", input: "> a\n```\n**x**",
      check: .render(hidden: ["> ", "```"], drawn: [.init(range(4, 9), .codeBlock)], notDrawn: [.strong])),
    Case(
      rule: "an ATX heading ends a lazy paragraph", input: "> a\n# **h**",
      check: .render(hidden: ["> ", "# ", "**", "**"], drawn: [.init(range(4, 7), .heading(1))])),
    Case(
      rule: "a number other than 1 cannot interrupt a paragraph", input: "a\n2. **b**",
      check: .render(hidden: ["**", "**"], notDrawn: [.listMark])),
    Case(rule: "a number other than 1 cannot interrupt a paragraph", input: "a\n2. **b**¦", check: .newLine(nil)),
    Case(
      rule: "a number other than 1 cannot interrupt a paragraph", input: "a\n1. **b**¦",
      check: .newLine("a\n1. **b**\n2. ¦")),
    // The rule is greyed where the desktop hides its dashes ("In the iOS app").
    Case(
      rule: "a setext underline beats a rule only at full depth", input: "> a\n---",
      check: .render(hidden: ["> "], drawn: [.init(range(4, 3), .rule)], notDrawn: [.heading(2)])),
    // The underline's line keeps its line break where the desktop hides it with the underline ("In the iOS app").
    Case(
      rule: "a setext underline beats a rule only at full depth", input: "> a\n> ---",
      check: .render(hidden: ["> ", "> ", "> ---"], drawn: [.init(range(2, 1), .heading(2))], notDrawn: [.rule])),
    Case(
      rule: "a setext underline beats a rule only at full depth", input: "> a\n===",
      check: .render(hidden: ["> "], notDrawn: [.heading(1)])),
    Case(
      rule: "the quote marks of blank lines after indented code at the end are the quote's", input: ">     code\n> ",
      check: .render(hidden: ["> ", "> "], drawn: [.init(range(11, 2), .quote(depth: 1))])),
    Case(
      rule: "the quote marks of blank lines after indented code at the end are the quote's", input: ">     code\n> ¦",
      check: .backspace(">     code\n¦")),
    Case(
      rule: "the quote marks of blank lines after indented code at the end are the quote's", input: ">     code\n> ¦",
      check: .newLine(">     code\n>\n> ¦")),
    // A table's first line with its delimiter row under it is a table, not a task item's text: no box.
    Case(
      rule: "a table is a leaf of its own", input: "- [ ] a | b\n  --|--",
      check: .render(hidden: [], drawn: [.init(range(0, 1), .listMark)], notDrawn: [.task(done: false)])),
    Case(
      rule: "a table is a leaf of its own", input: "- [ ] a | b\n  -|",
      check: .render(hidden: [], drawn: [.init(range(2, 3), .task(done: false))])),
    // Each cell is read on its own, so no element spans a pipe, even inside backticks.
    Case(
      rule: "a table's cells are styled one by one", input: "a | *b*\n--|--\n*c | d* | `e|f`",
      check: .render(hidden: ["*", "*"], drawn: [.init(range(4, 3), .emphasis)], notDrawn: [.code])),
    // A pipe escaped is the cell's text, so the code span around it holds.
    Case(
      rule: "a table's cells are styled one by one", input: "`a \\| b` | c\n--|--",
      check: .render(hidden: ["`", "`"], drawn: [.init(range(0, 8), .code)])),
    // An escaped pipe does not split the row: two cells, as many as the delimiter row's, make it a table, which ends
    // the quote; split there, its three would leave it the quote's lazy line.
    Case(
      rule: "a table's cells are styled one by one", input: "> a\n`a \\| b` | c¦\n--|--", check: .newLine(nil)),
    // An escaped delimiter is text, inside an element as well as outside one, and an element holds the escapes and
    // code spans inside it.
    Case(
      rule: "an escaped delimiter is text", input: "*a \\* b*",
      check: .render(hidden: ["*", "\\", "*"], drawn: [.init(range(0, 8), .emphasis)])),
    Case(
      rule: "an escaped delimiter is text", input: "~~a \\~~ b~~",
      check: .render(hidden: ["~~", "\\", "~~"], drawn: [.init(range(0, 11), .strike)])),
    Case(
      rule: "an escaped delimiter is text", input: "*a \\\\* b*",
      check: .render(hidden: ["*", "\\", "*"], drawn: [.init(range(0, 6), .emphasis)])),
    Case(rule: "an escaped delimiter is text", input: "\\*a*", check: .render(hidden: ["\\"], notDrawn: [.emphasis])),
    Case(
      rule: "an escaped delimiter is text", input: "*a `b` c*",
      check: .render(
        hidden: ["*", "`", "`", "*"], drawn: [.init(range(0, 9), .emphasis), .init(range(3, 3), .code)])),
    // Next to punctuation, a delimiter opens or closes only with whitespace or punctuation on its other side.
    Case(rule: "a delimiter must be flanking", input: "a*\"b\"*c", check: .render(hidden: [], notDrawn: [.emphasis])),
    Case(
      rule: "a delimiter must be flanking", input: "*\"a\"*",
      check: .render(hidden: ["*", "*"], drawn: [.init(range(0, 5), .emphasis)])),
    Case(rule: "a delimiter must be flanking", input: "a**\"b\"**", check: .render(hidden: [], notDrawn: [.strong])),
    Case(rule: "a delimiter must be flanking", input: "x__a__", check: .render(hidden: [], notDrawn: [.strong])),
    // Inline elements as the desktop's parser reads them, its results for each (`MarkdownInline`).
    Case(
      rule: "emphasis nests in emphasis", input: "*a **b** c*",
      check: .render(
        hidden: ["*", "**", "**", "*"], drawn: [.init(range(0, 11), .emphasis), .init(range(3, 5), .strong)],
        notDrawn: [.strike, .code, .link])),
    Case(
      rule: "emphasis nests in emphasis", input: "**a **b** c**",
      check: .render(
        hidden: ["**", "**", "**", "**"], drawn: [.init(range(0, 13), .strong), .init(range(4, 5), .strong)],
        notDrawn: [.emphasis, .strike, .code, .link])),
    Case(
      rule: "emphasis nests in emphasis", input: "_a __b__ c_",
      check: .render(
        hidden: ["_", "__", "__", "_"], drawn: [.init(range(0, 11), .emphasis), .init(range(3, 5), .strong)],
        notDrawn: [.strike, .code, .link])),
    Case(
      rule: "emphasis inside a word", input: "a*b*c",
      check: .render(
        hidden: ["*", "*"], drawn: [.init(range(1, 3), .emphasis)], notDrawn: [.strong, .strike, .code, .link])),
    Case(
      rule: "emphasis inside a word", input: "a_b_c",
      check: .render(hidden: [], notDrawn: [.emphasis, .strong, .strike, .code, .link])),
    Case(
      rule: "emphasis inside a word", input: "a__b__",
      check: .render(hidden: [], notDrawn: [.emphasis, .strong, .strike, .code, .link])),
    Case(
      rule: "runs of delimiters", input: "***a***",
      check: .render(
        hidden: ["*", "**", "**", "*"], drawn: [.init(range(0, 7), .emphasis), .init(range(1, 5), .strong)],
        notDrawn: [.strike, .code, .link])),
    Case(
      rule: "runs of delimiters", input: "**a*",
      check: .render(
        hidden: ["*", "*"], drawn: [.init(range(1, 3), .emphasis)], notDrawn: [.strong, .strike, .code, .link])),
    Case(
      rule: "runs of delimiters", input: "*a**",
      check: .render(
        hidden: ["*", "*"], drawn: [.init(range(0, 3), .emphasis)], notDrawn: [.strong, .strike, .code, .link])),
    Case(
      rule: "runs of delimiters", input: "***a**",
      check: .render(
        hidden: ["**", "**"], drawn: [.init(range(1, 5), .strong)], notDrawn: [.emphasis, .strike, .code, .link])),
    Case(
      rule: "runs of delimiters", input: "*a**b*",
      check: .render(
        hidden: ["*", "*"], drawn: [.init(range(0, 6), .emphasis)], notDrawn: [.strong, .strike, .code, .link])),
    Case(
      rule: "runs of delimiters", input: "a***b***c",
      check: .render(
        hidden: ["*", "**", "**", "*"], drawn: [.init(range(1, 7), .emphasis), .init(range(2, 5), .strong)],
        notDrawn: [.strike, .code, .link])),
    Case(
      rule: "runs of delimiters", input: "a *******b",
      check: .render(hidden: [], notDrawn: [.emphasis, .strong, .strike, .code, .link])),
    Case(
      rule: "a delimiter must be flanking", input: "*„a„*",
      check: .render(
        hidden: ["*", "*"], drawn: [.init(range(0, 5), .emphasis)], notDrawn: [.strong, .strike, .code, .link])),
    Case(
      rule: "a delimiter must be flanking", input: "😀*a*",
      check: .render(
        hidden: ["*", "*"], drawn: [.init(range(2, 3), .emphasis)], notDrawn: [.strong, .strike, .code, .link])),
    Case(
      rule: "a delimiter must be flanking", input: "* a*",
      check: .render(hidden: [], notDrawn: [.emphasis, .strong, .strike, .code, .link])),
    Case(
      rule: "a delimiter must be flanking", input: "a*„b„*c",
      check: .render(hidden: [], notDrawn: [.emphasis, .strong, .strike, .code, .link])),
    Case(
      rule: "a delimiter must be flanking", input: "a*😀*b",
      check: .render(
        hidden: ["*", "*"], drawn: [.init(range(1, 4), .emphasis)], notDrawn: [.strong, .strike, .code, .link])),
    Case(
      rule: "emphasis reads across lines", input: "*a\nb*",
      check: .render(
        hidden: ["*", "*"], drawn: [.init(range(0, 5), .emphasis)], notDrawn: [.strong, .strike, .code, .link])),
    Case(
      rule: "emphasis reads across lines", input: "> *a\n> b*",
      check: .render(
        hidden: ["> ", "*", "> ", "*"], drawn: [.init(range(2, 7), .emphasis)],
        notDrawn: [.strong, .strike, .code, .link])),
    Case(
      rule: "emphasis reads across lines", input: "- *a\n  b*",
      check: .render(
        hidden: ["*", "*"], drawn: [.init(range(2, 7), .emphasis)], notDrawn: [.strong, .strike, .code, .link])),
    Case(
      rule: "emphasis reads across lines", input: "> *a\n>*",
      check: .render(hidden: ["> ", ">"], notDrawn: [.emphasis, .strong, .strike, .code, .link])),
    Case(
      rule: "an escape comes before code", input: "\\`a`",
      check: .render(hidden: ["\\"], notDrawn: [.emphasis, .strong, .strike, .code, .link])),
    Case(
      rule: "an escape comes before code", input: "`a\\`b`",
      check: .render(
        hidden: ["`", "`"], drawn: [.init(range(0, 4), .code)], notDrawn: [.emphasis, .strong, .strike, .link])),
    Case(
      rule: "a code span takes a run of the same length", input: "``a`b``",
      check: .render(
        hidden: ["``", "``"], drawn: [.init(range(0, 7), .code)], notDrawn: [.emphasis, .strong, .strike, .link])),
    Case(
      rule: "a code span takes a run of the same length", input: "```a``",
      check: .render(hidden: [], notDrawn: [.emphasis, .strong, .strike, .code, .link])),
    Case(
      rule: "a code span takes a run of the same length", input: "`a``",
      check: .render(hidden: [], notDrawn: [.emphasis, .strong, .strike, .code, .link])),
    Case(
      rule: "an element stays within a link's text", input: "*a [b* c](d)",
      check: .render(
        hidden: ["[", "](d)"], drawn: [.init(range(3, 9), .link), .init(range(10, 1), .link)],
        notDrawn: [.emphasis, .strong, .strike, .code])),
    Case(
      rule: "an element stays within a link's text", input: "[a *b](c) d*",
      check: .render(
        hidden: ["[", "](c)"], drawn: [.init(range(0, 9), .link), .init(range(7, 1), .link)],
        notDrawn: [.emphasis, .strong, .strike, .code])),
    Case(
      rule: "a link reads as on the desktop", input: "[a](b \"t\")",
      check: .render(
        hidden: ["[", "](b \"t\")"], drawn: [.init(range(0, 10), .link), .init(range(4, 1), .link)],
        notDrawn: [.emphasis, .strong, .strike, .code])),
    Case(
      rule: "a link reads as on the desktop", input: "[a][b]",
      check: .render(
        hidden: ["[", "][b]"], drawn: [.init(range(0, 6), .link)], notDrawn: [.emphasis, .strong, .strike, .code])),
    Case(
      rule: "a link reads as on the desktop", input: "[a]",
      check: .render(
        hidden: ["[", "]"], drawn: [.init(range(0, 3), .link)], notDrawn: [.emphasis, .strong, .strike, .code])),
    Case(
      rule: "a link reads as on the desktop", input: "[]",
      check: .render(hidden: [], notDrawn: [.emphasis, .strong, .strike, .code, .link])),
    Case(
      rule: "a link reads as on the desktop", input: "[a [b](c)](d)",
      check: .render(
        hidden: ["[", "](c)"], drawn: [.init(range(3, 6), .link), .init(range(7, 1), .link)],
        notDrawn: [.emphasis, .strong, .strike, .code])),
    Case(
      rule: "a link reads as on the desktop", input: "![a](b)",
      check: .render(
        hidden: [], drawn: [.init(range(0, 7), .link), .init(range(5, 1), .link)],
        notDrawn: [.emphasis, .strong, .strike, .code])),
    Case(
      rule: "a link reads as on the desktop", input: "<http://a.b>",
      check: .render(
        hidden: ["<", ">"], drawn: [.init(range(0, 12), .link), .init(range(1, 10), .link)],
        notDrawn: [.emphasis, .strong, .strike, .code])),
    Case(
      rule: "a link reads as on the desktop", input: "see http://x.y/z.",
      check: .render(hidden: [], drawn: [.init(range(4, 12), .link)], notDrawn: [.emphasis, .strong, .strike, .code])),
    Case(
      rule: "a link reads as on the desktop", input: "www.a.b)",
      check: .render(hidden: [], drawn: [.init(range(0, 7), .link)], notDrawn: [.emphasis, .strong, .strike, .code])),
    Case(
      rule: "a link reads as on the desktop", input: "mail a@b.co",
      check: .render(hidden: [], drawn: [.init(range(5, 6), .link)], notDrawn: [.emphasis, .strong, .strike, .code])),
    Case(
      rule: "a link reads as on the desktop", input: "[a www.b.c](d)",
      check: .render(
        hidden: ["[", "](d)"],
        drawn: [.init(range(0, 14), .link), .init(range(3, 7), .link), .init(range(12, 1), .link)],
        notDrawn: [.emphasis, .strong, .strike, .code])),
    Case(
      rule: "strikethrough takes two tildes", input: "~~a~~",
      check: .render(
        hidden: ["~~", "~~"], drawn: [.init(range(0, 5), .strike)], notDrawn: [.emphasis, .strong, .code, .link])),
    Case(
      rule: "strikethrough takes two tildes", input: "a ~~~b~~~ c",
      check: .render(
        hidden: ["~~", "~~"], drawn: [.init(range(3, 6), .strike)], notDrawn: [.emphasis, .strong, .code, .link])),
    Case(
      rule: "strikethrough takes two tildes", input: "a~~b~~c",
      check: .render(
        hidden: ["~~", "~~"], drawn: [.init(range(1, 5), .strike)], notDrawn: [.emphasis, .strong, .code, .link])),
    Case(
      rule: "subscript, superscript and emoji show as typed", input: "~a~ ^b^ :c:",
      check: .render(hidden: [], notDrawn: [.emphasis, .strong, .strike, .code, .link])),
    Case(
      rule: "subscript, superscript and emoji show as typed", input: "*~a~*",
      check: .render(
        hidden: ["*", "*"], drawn: [.init(range(0, 5), .emphasis)], notDrawn: [.strong, .strike, .code, .link])),
    Case(
      rule: "HTML and entities are text", input: "<b>*a*</b> &amp;*c*",
      check: .render(
        hidden: ["*", "*", "*", "*"], drawn: [.init(range(3, 3), .emphasis), .init(range(16, 3), .emphasis)],
        notDrawn: [.strong, .strike, .code, .link])),
    Case(
      rule: "a hard break is text", input: "*a  \nb*",
      check: .render(
        hidden: ["*", "*"], drawn: [.init(range(0, 7), .emphasis)], notDrawn: [.strong, .strike, .code, .link])),
    Case(
      rule: "subscript, superscript and emoji show as typed", input: "^*a^ b*",
      check: .render(hidden: [], notDrawn: [.emphasis, .strong, .strike, .code, .link])),
    Case(
      rule: "subscript, superscript and emoji show as typed", input: "~*a~ b*",
      check: .render(hidden: [], notDrawn: [.emphasis, .strong, .strike, .code, .link])),
    Case(
      rule: "subscript, superscript and emoji show as typed", input: "_x :a_: y",
      check: .render(hidden: [], notDrawn: [.emphasis, .strong, .strike, .code, .link])),
    Case(
      rule: "HTML and entities are text", input: "_a &b_; c",
      check: .render(hidden: [], notDrawn: [.emphasis, .strong, .strike, .code, .link])),
    Case(
      rule: "HTML and entities are text", input: "_a <b c_=1>",
      check: .render(hidden: [], notDrawn: [.emphasis, .strong, .strike, .code, .link])),
    Case(rule: "a table's first row ends a paragraph", input: "- a\nb | c¦\n--|--", check: .newLine(nil)),
    Case(rule: "a table's first row ends a paragraph", input: "> a\nb | c¦\n--|--", check: .newLine(nil)),
    Case(
      rule: "a table's first row ends a paragraph", input: "> a\nb | c¦\nd", check: .newLine("> a\nb | c\n> ¦\nd")),
    Case(
      rule: "a table's first row ends a paragraph", input: "- a\n  b | c¦\n  --|--",
      check: .newLine("- a\n  b | c\n  ¦\n  --|--")),
  ]

  @Test(arguments: cases)
  func aTextIsReadAsOnTheDesktop(_ example: Case) {
    switch example.check {
    case .render(let hidden, let drawn, let notDrawn):
      let rendering = LiveMarkdown.render(example.input, selection: nil)
      #expect(
        texts(rendering.hidden.sorted { ($0.location, $0.length) < ($1.location, $1.length) }, in: example.input)
          == hidden)
      for span in drawn { #expect(rendering.spans.contains(span)) }
      for style in notDrawn { #expect(!rendering.spans.contains { $0.style == style }) }
    case .newLine(let result):
      #expect(typed({ MarkdownLists.newLine(in: $0, caret: $1.location) }, example.input, caret: "¦") == result)
    case .backspace(let result):
      #expect(typed({ MarkdownLists.backspace(in: $0, caret: $1.location) }, example.input, caret: "¦") == result)
    }
  }
}
