import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

@Suite struct PathLinksTests {
  private func found(_ text: String, windows: Bool = false) -> [String] {
    PathLinks.candidates(Array(text.unicodeScalars), windows: windows).map { candidate in
      candidate.line.map { "\(candidate.path)@\($0)" } ?? candidate.path
    }
  }

  @Test func theShapesTakenForAPath() {
    #expect(found("see /tmp/a.log and ~/notes.md") == ["/tmp/a.log", "~/notes.md"])
    #expect(found("edit src/a.ts, ./b and ../c.") == ["src/a.ts", "./b", "../c"])
    #expect(found("a.ts:42 b.rs:7:3 README.md") == ["a.ts@42", "b.rs@7"])
    #expect(found("look at @src/a.ts") == ["src/a.ts"])
    #expect(found("src/a.ts(12,5): error") == ["src/a.ts@12"])
  }

  @Test func whatIsNoPath() {
    #expect(found("https://example.com/a/b //host/x") == [])
    #expect(found("app/[id]/page.tsx app/(group)/page.tsx") == [])
    #expect(found("README.md / ... -/-") == [])
    #expect(found("x" + String(repeating: "/a", count: 600)) == [])
  }

  @Test func wherePathsStartAndEnd() {
    #expect(found("（/tmp/图片.png）") == ["/tmp/图片.png"])
    #expect(found("x \"src/x.ts\" (lib/y.ts) `a/b.md`") == ["src/x.ts", "lib/y.ts", "a/b.md"])
    #expect(found("x)src/a.ts") == [])
    #expect(found("a|src/a.ts") == [])
  }

  @Test func aWindowsHostSpellsPathsWithBackslashes() {
    #expect(found(#"C:\work\a.txt src\b.ts"#, windows: true) == [#"C:\work\a.txt"#, #"src\b.ts"#])
    #expect(found(#"src\b.ts"#) == [])
  }

  private func reader(_ rows: [TerminalRow]) -> (Int) -> TerminalRow? {
    { y in y >= 1 && y <= rows.count ? rows[y - 1] : nil }
  }

  @Test func aCellNothingWasWrittenToReadsAsABlank() {
    #expect(TerminalRow.cellText("\u{0}", width: 1) == " ")
    #expect(TerminalRow.cellText("", width: 1) == " ")
    #expect(TerminalRow.cellText("a", width: 1) == "a")
    #expect(TerminalRow.cellText("中", width: 0) == "")
    // A path at the end of a line the program wrote no further, with the next row wrapped onto it, ends at its text.
    let cols = 16
    let written = Array("  a/main.swift".map(String.init))
    let blank = Array(repeating: TerminalRow.cellText("\u{0}", width: 1), count: cols - written.count)
    let rows = [
      TerminalRow(cells: written + blank), TerminalRow(cells: Array("See the docs".map(String.init)), wrapped: true),
    ]
    #expect(PathLinks.matches(reader(rows), from: 1, to: 2).map(\.path) == ["a/main.swift"])
  }

  @Test func aPathTheTerminalWrappedIsWholeAndCoversBothRows() {
    let rows = [TerminalRow(text: "see /tmp/abc", cols: 12), TerminalRow(text: "def.txt now", cols: 12, wrapped: true)]
    let matches = PathLinks.matches(reader(rows), from: 1, to: 2)
    let match = matches.first { $0.path == "/tmp/abcdef.txt" }
    #expect(match?.segments == [LinkSegment(y: 1, col: 4, width: 8), LinkSegment(y: 2, col: 0, width: 7)])
  }

  @Test func aPathTheProgramBrokeIsJoinedAndWinsOverItsPieces() {
    let cols = 41
    let rows = [
      TerminalRow(text: "  wrote /private/tmp/octoboard/some/long/", cols: cols),
      TerminalRow(text: "  dir/file.txt", cols: cols),
    ]
    let matches = PathLinks.matches(reader(rows), from: 1, to: 2)
    let joined = matches.first { $0.joined }
    #expect(joined?.path == "/private/tmp/octoboard/some/long/dir/file.txt")
    #expect(joined?.segments == [LinkSegment(y: 1, col: 8, width: 33), LinkSegment(y: 2, col: 2, width: 12)])
    // The pieces are candidates too; once the joined path is found, it alone is the link.
    #expect(matches.contains { $0.path == "/private/tmp/octoboard/some/long/" })
    let links = PathLinks.found(matches) { _ in true }
    #expect(links.map(\.path) == ["/private/tmp/octoboard/some/long/dir/file.txt"])
    // When only a piece names something, the piece is the link.
    let pieces = PathLinks.found(matches) { $0 == "dir/file.txt" }
    #expect(pieces.map(\.path) == ["dir/file.txt"])
  }

  @Test func aShortListingIsNotJoined() {
    let rows = [TerminalRow(text: "src/", cols: 80), TerminalRow(text: "lib/a.ts", cols: 80)]
    #expect(!PathLinks.matches(reader(rows), from: 1, to: 2).contains { $0.joined })
  }

  @Test func aTableCellIsReadOnItsOwn() {
    let rows = [TerminalRow(text: "│ src/a.ts │ notes │", cols: 30)]
    let match = PathLinks.matches(reader(rows), from: 1, to: 1).first { $0.path == "src/a.ts" }
    #expect(match?.segments == [LinkSegment(y: 1, col: 2, width: 8)])
  }

  @Test func aRemoteClientTakesAFolderWithoutAnEntryFileForNone() throws {
    let folder = ControlOutput.PathLink(path: "src", kind: .directory)
    #expect(PathAnswer(remote: folder) == .none)
    let readme = ControlOutput.PathLink(path: "src", kind: .directory, view: .init(path: "src/README.md"))
    #expect(PathAnswer(remote: readme).kind == .directory)
    let file = ControlOutput.PathLink(path: "a.py", kind: .file, viewerOnly: true)
    #expect(PathAnswer(remote: file) == PathAnswer(kind: .file, viewerOnly: true))
  }

  @Test func aTapOpensTheFileWhereItLies() {
    let view = ControlOutput.PathLinkView(worktree: "wt", path: "src/a.ts")
    let file = PathLinkTarget(path: "src/a.ts", line: 4, answer: PathAnswer(kind: .file, view: view))
    #expect(
      PathLinkOpening(file, project: "p") == .projectFile(project: "p", worktree: "wt", path: "src/a.ts", line: 4))
    let temp = PathLinkTarget(path: "/tmp/x.log", line: 2, answer: PathAnswer(kind: .file))
    #expect(PathLinkOpening(temp, project: nil) == .linkedFile(project: nil, path: "/tmp/x.log", line: 2))
    let readme = PathLinkView(path: "docs/README.md")
    let folder = PathLinkTarget(path: "docs:3", line: 3, answer: PathAnswer(kind: .directory, view: readme))
    #expect(
      PathLinkOpening(folder, project: "p")
        == .projectFile(project: "p", worktree: nil, path: "docs/README.md", line: nil))
    #expect(PathLinkOpening(PathLinkTarget(path: "d", answer: PathAnswer(kind: .directory)), project: "p") == nil)
  }
}

private typealias PathLinkView = ControlOutput.PathLinkView

@MainActor
@Suite(.timeLimit(.minutes(1))) struct PathLinkCacheTests {
  final class Recorder {
    var batches: [[String]] = []
    var answers: (String) -> PathAnswer = { _ in PathAnswer(kind: .file) }
    var fails = false
  }

  private func cache(_ recorder: Recorder, now: @escaping () -> Date = Date.init) -> PathLinkCache {
    PathLinkCache(
      probe: { paths in
        recorder.batches.append(paths)
        if recorder.fails { throw CancellationError() }
        return paths.map(recorder.answers)
      }, now: now, delay: .zero)
  }

  @Test func pathsAreAskedAboutOnceInOneBatch() async {
    let recorder = Recorder()
    recorder.answers = { $0 == "a" ? PathAnswer(kind: .file) : .none }
    let cache = cache(recorder)
    var changes = 0
    cache.onChange = { changes += 1 }
    cache.want(["a", "b"])
    cache.want(["a"])
    await eventually { cache.answer("a") != nil }
    #expect(recorder.batches == [["a", "b"]])
    #expect(cache.answer("a")?.kind == .file)
    #expect(cache.answer("b") == nil)
    #expect(changes == 1)
    // Paths with an answer are not asked about again: the next batch, which "c" makes, holds neither.
    cache.want(["a", "b", "c"])
    await eventually { recorder.batches.count == 2 }
    #expect(recorder.batches == [["a", "b"], ["c"]])
  }

  @Test func aPathThatLeftTheScreenIsNotAskedAbout() async {
    let recorder = Recorder()
    let cache = cache(recorder)
    cache.setVisible(["a"])
    cache.want(["a", "gone"])
    await eventually { !recorder.batches.isEmpty }
    #expect(recorder.batches == [["a"]])
  }

  @Test func anOldAnswerIsAskedForAgain() async {
    let recorder = Recorder()
    var now = Date(timeIntervalSince1970: 0)
    let cache = cache(recorder, now: { now })
    cache.want(["a"])
    await eventually { cache.answer("a") != nil }
    now += PathLinkCache.foundTTL - 1
    // Still fresh: the batch that "c" makes does not hold it.
    cache.want(["a", "c"])
    await eventually { recorder.batches.count == 2 }
    #expect(recorder.batches == [["a"], ["c"]])
    now += 2
    cache.want(["a"])
    await eventually { recorder.batches.count == 3 }
    #expect(recorder.batches.last == ["a"])
  }

  @Test func aFailedProbeKeepsWhatWasKnown() async {
    let recorder = Recorder()
    var now = Date(timeIntervalSince1970: 0)
    let cache = cache(recorder, now: { now })
    cache.want(["a"])
    await eventually { cache.answer("a") != nil }
    recorder.fails = true
    now += 60
    cache.want(["a", "b"])
    await eventually { recorder.batches.count == 2 }
    // The recorder's probe answers without suspending, so the cache has taken its failure by the time the test, which
    // shares the main actor, sees the batch.
    #expect(cache.answer("a")?.kind == .file)
    #expect(cache.answer("b") == nil)
  }

  @Test func clearingForgetsAnswersAndDropsThoseOnTheirWay() async {
    let recorder = Recorder()
    let cache = cache(recorder)
    cache.want(["a"])
    await eventually { cache.answer("a") != nil }
    cache.clear()
    #expect(cache.answer("a") == nil)
  }

  @Test func theTerminalsLinksAreTheCellsOfFoundPaths() async {
    let recorder = Recorder()
    recorder.answers = { $0 == "src/a.ts" ? PathAnswer(kind: .file, view: .init(path: "src/a.ts")) : .none }
    let links = TerminalPathLinks(cache: cache(recorder))
    let rows = [TerminalRow(text: "open src/a.ts:3 or lib/b.ts", cols: 30)]
    let read: (Int) -> TerminalRow? = { $0 == 1 ? rows[0] : nil }
    #expect(ShownTerminalLink.segments(of: links.links(read, from: 1, to: 1)).isEmpty)
    await eventually { links.cache.answer("src/a.ts") != nil }
    let shown = links.links(read, from: 1, to: 1)
    #expect(ShownTerminalLink.segments(of: shown) == [LinkSegment(y: 1, col: 5, width: 10)])
    let answer = PathAnswer(kind: .file, view: .init(path: "src/a.ts"))
    #expect(shown.map(\.target) == [.path(PathLinkTarget(path: "src/a.ts", line: 3, answer: answer))])
  }

  @Test func eachLinkOnScreenComesWithItsTargetCellsAndLabel() async {
    let recorder = Recorder()
    recorder.answers = { $0 == "lib/b.ts" ? .init(kind: .file) : .none }
    let links = TerminalPathLinks(cache: cache(recorder))
    let rows = [TerminalRow(text: "open src/a.ts:3", cols: 30), TerminalRow(text: "and lib/b.ts", cols: 30)]
    let read: (Int) -> TerminalRow? = { (1...2).contains($0) ? rows[$0 - 1] : nil }
    #expect(links.links(read, from: 1, to: 2).isEmpty)
    await eventually { links.cache.answer("lib/b.ts") != nil }
    #expect(links.links(read, from: 1, to: 1).isEmpty)
    let shown = links.links(read, from: 1, to: 2)
    #expect(shown.map(\.segments) == [[LinkSegment(y: 2, col: 4, width: 8)]])
    #expect(shown.map(\.text) == ["lib/b.ts"])
    #expect(shown.map(\.target) == [.path(PathLinkTarget(path: "lib/b.ts", answer: .init(kind: .file)))])
    #expect(ShownTerminalLink.segments(of: shown) == [LinkSegment(y: 2, col: 4, width: 8)])
  }

  @Test func aLinksTextIsWhatItsCellsShowOverEveryRow() async {
    let recorder = Recorder()
    let links = TerminalPathLinks(cache: cache(recorder))
    let rows = [
      TerminalRow(text: "see ./src/lib/a", cols: 15), TerminalRow(text: "pp.ts:12 now", cols: 15, wrapped: true),
    ]
    let read: (Int) -> TerminalRow? = { (1...2).contains($0) ? rows[$0 - 1] : nil }
    _ = links.links(read, from: 1, to: 2)
    await eventually { links.cache.answer("./src/lib/app.ts") != nil }
    // Only the second row is asked for, but the name is the whole link's.
    let shown = links.links(read, from: 2, to: 2)
    #expect(shown.map(\.text) == ["./src/lib/app.ts:12"])
    #expect(shown.first?.segments == [LinkSegment(y: 2, col: 0, width: 8)])
    // It starts where its first row is, though only the second is shown.
    #expect(shown.first?.origin == LinkSegment(y: 1, col: 4, width: 11))
  }

  @Test func aLinksFingerprintIsTheRowAboveAndItsOwnRowUpToItsEnd() async {
    let recorder = Recorder()
    let links = TerminalPathLinks(cache: cache(recorder))
    func context(_ above: String, _ own: String, at row: Int) -> String? {
      let rows = [TerminalRow(text: above, cols: 20), TerminalRow(text: own, cols: 20)]
      let read: (Int) -> TerminalRow? = { $0 == row - 1 ? rows[0] : $0 == row ? rows[1] : nil }
      return links.links(read, from: row - 1, to: row).first?.context
    }
    _ = context("intro", "see src/a.ts here", at: 2)
    await eventually { links.cache.answer("src/a.ts") != nil }
    let first = context("intro", "see src/a.ts here", at: 2)
    #expect(first != nil)
    // The same text renumbered reads the same.
    #expect(context("intro", "see src/a.ts here", at: 9) == first)
    // Other text before it does not.
    #expect(context("other", "see src/a.ts here", at: 2) != first)
    #expect(context("intro", "saw src/a.ts here", at: 2) != first)
    // What follows it on its row, which may still be printed, does not count.
    #expect(context("intro", "see src/a.ts then more", at: 2) == first)
  }
}
