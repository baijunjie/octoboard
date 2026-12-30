import Testing

@testable import OctoboardClient

@Suite struct FilesDiffExpansionTests {
  /// A 100-line file with lines 30 and 70 changed, as a patch of two hunks with three lines of context each: runs of
  /// 26 lines before the first hunk, 33 between the hunks and 27 after the last.
  private static func hunk(_ line: Int) -> String {
    var text = "@@ -\(line - 3),7 +\(line - 3),7 @@\n"
    for number in (line - 3)..<line { text += " line \(number)\n" }
    text += "-line \(line)\n+LINE \(line)\n"
    for number in (line + 1)...(line + 3) { text += " line \(number)\n" }
    return text
  }

  private static let patch = UnifiedPatch(
    parsing: "diff --git a/f b/f\n--- a/f\n+++ b/f\n" + hunk(30) + hunk(70))
  private static let old = (1...100).map { "line \($0)" }.joined(separator: "\n") + "\n"
  private static let new =
    (1...100).map { $0 == 30 || $0 == 70 ? "LINE \($0)" : "line \($0)" }.joined(separator: "\n") + "\n"

  private func expansion(fileLines: Int? = nil, provided: Bool = true) throws -> DiffExpansion {
    var result = try #require(DiffExpansion(patch: Self.patch, fileLines: fileLines))
    if provided {
      let ok = result.provide(old: Self.old, new: Self.new)
      #expect(ok)
    }
    return result
  }

  @Test func theSeparatorsCountTheRunsThePatchLeavesOut() throws {
    let unread = try expansion(provided: false)
    #expect(unread.separators.map(\.hidden) == [26, 33])
    // The run after the last hunk is of unknown length until the file's is.
    #expect(unread.trailing == DiffExpansion.Separator(run: 2, hidden: nil, isLast: true))
    #expect(try expansion(fileLines: 100, provided: false).trailing?.hidden == 27)
    #expect(try expansion().trailing?.hidden == 27)
  }

  @Test func aFileThatEndsWithTheLastHunkHasNoTrailingSeparator() throws {
    var short = try #require(DiffExpansion(patch: Self.patch, fileLines: 73))
    #expect(short.trailing == nil)
    short = try #require(DiffExpansion(patch: Self.patch, fileLines: nil))
    #expect(short.trailing != nil)
  }

  @Test func theControlsAreThoseOfTheRunsPlace() throws {
    let list = try expansion()
    #expect(list.separators[0].controls == [.bottom])
    #expect(list.separators[1].controls == [.top, .bottom])
    #expect(list.trailing?.controls == [.top])
  }

  @Test func oneExpansionRevealsTwentyLinesAtTheEndOfTheRunTheControlNames() throws {
    var list = try expansion()
    list.reveal(1, .top)
    #expect(list.separators[1].hidden == 13)
    let first = try #require(list.display.sections[0].hunks.first)
    // The 20 lines at the run's top follow the hunk above it: line 34 to 53.
    #expect(first.lines.last == UnifiedPatch.Line(kind: .context, text: "line 53", oldNumber: 53, newNumber: 53))
    #expect(first.lines.count == 7 + 1 + 20)
    #expect(first.header == "@@ -27,27 +27,27 @@")
    var below = try expansion()
    below.reveal(1, .bottom)
    let second = try #require(below.display.sections[0].hunks.last)
    // And those at its bottom come before the hunk below it: line 47 to 66.
    #expect(second.lines.first == UnifiedPatch.Line(kind: .context, text: "line 47", oldNumber: 47, newNumber: 47))
    #expect(second.oldStart == 47 && second.oldCount == 27)
    #expect(below.separators[1].hidden == 13)
  }

  @Test func theThirdExpansionOfARunRevealsWhatIsLeftOfItWhicheverControlIsUsed() throws {
    // 83 lines between the hunks.
    let text = "diff --git a/f b/f\n--- a/f\n+++ b/f\n" + Self.hunk(30) + Self.hunk(120)
    var list = try #require(DiffExpansion(patch: UnifiedPatch(parsing: text), fileLines: 150))
    let old = (1...150).map { "line \($0)" }.joined(separator: "\n") + "\n"
    let new = (1...150).map { $0 == 30 || $0 == 120 ? "LINE \($0)" : "line \($0)" }.joined(separator: "\n") + "\n"
    let ok = list.provide(old: old, new: new)
    #expect(ok)
    #expect(list.separators[1].hidden == 83)
    list.reveal(1, .top)
    #expect(list.separators[1].hidden == 63)
    list.reveal(1, .bottom)
    #expect(list.separators[1].hidden == 43)
    list.reveal(1, .bottom)
    #expect(list.display.sections[0].hunks.count == 1)
    #expect(list.separators.map(\.hidden) == [26])
  }

  @Test func theRunBeforeTheFirstHunkGrowsTowardsTheTopOfTheFileFromTheHunk() throws {
    var list = try expansion()
    list.reveal(0, .bottom)
    #expect(list.separators[0].hidden == 6)
    let first = try #require(list.display.sections[0].hunks.first)
    #expect(first.lines.first?.text == "line 7" && first.oldStart == 7)
  }

  @Test func theRunAfterTheLastHunkGrowsFromTheLastHunk() throws {
    var list = try expansion()
    list.reveal(2, .top)
    #expect(list.trailing?.hidden == 7)
    let last = try #require(list.display.sections[0].hunks.last)
    #expect(last.lines.last?.text == "line 93" && last.oldCount == 27)
  }

  @Test func aShortRunIsRevealedWholeByOneExpansionAndTheHunksBecomeOne() throws {
    let text = "diff --git a/f b/f\n--- a/f\n+++ b/f\n" + Self.hunk(8) + Self.hunk(22)
    var list = try #require(DiffExpansion(patch: UnifiedPatch(parsing: text), fileLines: 30))
    let old = (1...30).map { "line \($0)" }.joined(separator: "\n") + "\n"
    let new = (1...30).map { $0 == 8 || $0 == 22 ? "LINE \($0)" : "line \($0)" }.joined(separator: "\n") + "\n"
    let ok = list.provide(old: old, new: new)
    #expect(ok)
    // 12 lines between the hunks: one control, no more than it offers.
    #expect(list.separators[1].controls == [.top])
    list.reveal(1, .top)
    #expect(list.display.sections[0].hunks.count == 1)
    #expect(list.separators.count == 1)
  }

  @Test func theSeparatorsTextRevealsTheWholeRunAtOnce() throws {
    var list = try expansion()
    list.reveal(1, .run)
    #expect(list.display.sections[0].hunks.count == 1)
    #expect(list.separators.map(\.hidden) == [26])
  }

  @Test func showingTheWholeFileLeavesNoSeparator() throws {
    var list = try expansion()
    list.revealAll()
    let hunks = list.display.sections[0].hunks
    #expect(hunks.count == 1)
    #expect(hunks[0].lines.count == 102)
    #expect(hunks[0].lines.first == UnifiedPatch.Line(kind: .context, text: "line 1", oldNumber: 1, newNumber: 1))
    #expect(hunks[0].lines.last == UnifiedPatch.Line(kind: .context, text: "line 100", oldNumber: 100, newNumber: 100))
    #expect(hunks[0].header == "@@ -1,100 +1,100 @@")
    #expect(!list.hasHidden)
    #expect(list.trailing == nil)
  }

  @Test func showingTheWholeFileAfterPartialExpansionKeepsEveryLineAcrossManyHunks() throws {
    let fileLength = 9_600
    let changed = Set(stride(from: 40, to: fileLength, by: 40))
    let old = (1...fileLength).map { "line \($0)" }
    let new = (1...fileLength).map { changed.contains($0) ? "LINE \($0)" : "line \($0)" }
    var section = Self.patch.sections[0]
    let template = try #require(section.hunks.first)
    section.hunks = changed.sorted().map { number in
      var hunk = template
      hunk.oldStart = number - 3
      hunk.newStart = number - 3
      hunk.header = "@@ -\(hunk.oldStart),7 +\(hunk.newStart),7 @@"
      hunk.lines = ((number - 3)...(number + 3)).flatMap { line -> [UnifiedPatch.Line] in
        if line == number {
          return [
            .init(kind: .removed, text: old[line - 1], oldNumber: line, newNumber: nil),
            .init(kind: .added, text: new[line - 1], oldNumber: nil, newNumber: line),
          ]
        }
        return [.init(kind: .context, text: old[line - 1], oldNumber: line, newNumber: line)]
      }
      return hunk
    }
    var list = try #require(DiffExpansion(patch: UnifiedPatch(sections: [section]), fileLines: fileLength))
    let fits = list.provide(old: old.joined(separator: "\n") + "\n", new: new.joined(separator: "\n") + "\n")
    try #require(fits)
    list.reveal(0, .bottom)
    list.reveal(1, .top)
    list.reveal(2, .bottom)
    list.reveal(3, .run)
    list.reveal(section.hunks.count, .top)
    try #require(list.hasHidden)

    list.revealAll()
    let hunks = list.display.sections[0].hunks
    try #require(hunks.count == 1)
    let whole = hunks[0]
    #expect(!list.hasHidden)
    #expect(whole.header == "@@ -1,\(fileLength) +1,\(fileLength) @@")
    #expect(whole.lines.compactMap(\.oldNumber) == Array(1...fileLength))
    #expect(whole.lines.compactMap(\.newNumber) == Array(1...fileLength))
    #expect(whole.lines.filter { $0.oldNumber != nil }.map(\.text) == old)
    #expect(whole.lines.filter { $0.newNumber != nil }.map(\.text) == new)
  }

  @Test func nothingIsRevealedBeforeTheBodiesAreRead() throws {
    var list = try expansion(provided: false)
    list.reveal(1, .run)
    list.revealAll()
    #expect(list.display == Self.patch)
    #expect(list.hasHidden)
  }

  @Test func bodiesThatDoNotFitThePatchAreRefused() throws {
    var list = try expansion(provided: false)
    let mismatch = list.provide(old: "a\n", new: "a\nB\n")
    #expect(!mismatch)
    #expect(!list.hasBodies)
    // A side with another number of lines after the last hunk than the other.
    let extra = list.provide(old: Self.old, new: Self.new + "extra\n")
    #expect(!extra)
  }

  @Test func onlyOneSectionOfTextHunksIsExpanded() {
    #expect(DiffExpansion(patch: UnifiedPatch(parsing: "")) == nil)
    #expect(DiffExpansion(patch: UnifiedPatch(parsing: "diff --git a/f b/f\nBinary files a/f and b/f differ\n")) == nil)
    let added = DiffExpansion(
      patch: UnifiedPatch(
        parsing: "diff --git a/f b/f\nnew file mode 100644\n--- /dev/null\n+++ b/f\n@@ -0,0 +1,2 @@\n+x\n+y\n"))
    #expect(added?.separators.map(\.hidden) == [0])
  }

  @Test func theCountsOfAPatchAloneAreTheLinesBeforeEachHunk() {
    #expect(DiffExpansion.hiddenBefore(Self.patch.sections[0]) == [26, 33])
  }
}
