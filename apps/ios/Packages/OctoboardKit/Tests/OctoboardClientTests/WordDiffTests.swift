import Testing

@testable import OctoboardClient

private func line(_ kind: UnifiedPatch.LineKind, _ text: String) -> UnifiedPatch.Line {
  UnifiedPatch.Line(kind: kind, text: text, oldNumber: nil, newNumber: nil)
}

@Suite struct WordDiffTests {
  @Test func anEditedWordIsMarkedOnBothSides() {
    let changes = WordDiff.changes(in: [line(.removed, "let count = 1"), line(.added, "let total = 1")])
    #expect(changes[0] == [4..<9])
    #expect(changes[1] == [4..<9])
  }

  @Test func aRemovedRunPairsWithTheAddedRunAfterItLineByLine() {
    let changes = WordDiff.changes(in: [
      line(.context, "a"),
      line(.removed, "one two"),
      line(.removed, "three four"),
      line(.added, "one 2"),
      line(.added, "three four five"),
      line(.added, "unpaired line"),
    ])
    #expect(changes[1] == [4..<7])
    #expect(changes[3] == [4..<5])
    #expect(changes[2] == nil)
    #expect(changes[4] == [10..<15])
    // A line with no partner, and a context line, are not marked.
    #expect(changes[5] == nil)
    #expect(changes[0] == nil)
  }

  @Test func aBlankCommonToBothStaysUnmarkedBetweenChangedWords() {
    let changes = WordDiff.changes(in: [line(.removed, "keep old words end"), line(.added, "keep new text end")])
    #expect(changes[0] == [5..<8, 9..<14])
    #expect(changes[1] == [5..<8, 9..<13])
  }

  @Test func aLineRewrittenWholeIsMarkedAllTheSame() {
    let changes = WordDiff.changes(in: [line(.removed, "alpha beta;"), line(.added, "gamma delta;")])
    #expect(changes[0] == [0..<5, 6..<10])
    #expect(changes[1] == [0..<5, 6..<11])
  }

  @Test func onlyLatinLettersRunTogetherAsAWord() {
    // Each character of another script is a word of its own, as jsdiff tokenizes.
    let changes = WordDiff.changes(in: [line(.removed, "日本語"), line(.added, "日本人")])
    #expect(changes[0] == [2..<3])
    #expect(changes[1] == [2..<3])
    let latin = WordDiff.changes(in: [line(.removed, "café"), line(.added, "cafés")])
    #expect(latin[0] == [0..<4])
  }

  @Test func identicalLinesHaveNothingToMark() {
    let changes = WordDiff.changes(in: [line(.removed, "same"), line(.added, "same")])
    #expect(changes.isEmpty)
  }

  @Test func offsetsCountCharactersNotBytes() {
    let changes = WordDiff.changes(in: [line(.removed, "é 日本 a"), line(.added, "é 日本 b")])
    #expect(changes[0] == [5..<6])
    #expect(changes[1] == [5..<6])
  }

  @Test func aPairWithALinePastTheLimitIsNotMarked() {
    let fill = String(repeating: "w ", count: (WordDiff.maxLineLength - 2) / 2)
    let atLimit = WordDiff.changes(in: [line(.removed, fill + "xx"), line(.added, fill + "yy")])
    #expect((fill + "xx").utf16.count == WordDiff.maxLineLength)
    #expect(atLimit[0] == [fill.count..<fill.count + 2])
    let past = WordDiff.changes(in: [line(.removed, fill + "xxx"), line(.added, fill + "yy")])
    #expect(past.isEmpty)
  }

  @Test func aRunOfBlanksIsAWordOfItsOwn() {
    let changes = WordDiff.changes(in: [line(.removed, "  call()"), line(.added, "    call()")])
    #expect(changes[0] == [0..<2])
    #expect(changes[1] == [0..<4])
  }

  @Test func onlyARemovedRunDirectlyFollowedByAnAddedRunIsPaired() {
    let changes = WordDiff.changes(in: [
      line(.removed, "let a = 1"), line(.context, "mid"), line(.added, "let b = 1"),
      line(.added, "only added one"), line(.removed, "only removed one"),
    ])
    #expect(changes.isEmpty)
  }

  @Test func eachChangedRunIsPairedOnItsOwn() {
    let changes = WordDiff.changes(in: [
      line(.removed, "x one"), line(.added, "x two"), line(.context, "same"), line(.removed, "y red"),
      line(.added, "y blue"),
    ])
    #expect(changes[0] == [2..<5])
    #expect(changes[1] == [2..<5])
    #expect(changes[3] == [2..<5])
    #expect(changes[4] == [2..<6])
  }
}
