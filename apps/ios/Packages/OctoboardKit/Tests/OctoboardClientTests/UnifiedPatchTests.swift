import Testing

@testable import OctoboardClient

@Suite struct UnifiedPatchTests {
  private let modified = """
    diff --git a/src/a.swift b/src/a.swift
    index 1a2b3c4..5d6e7f8 100644
    --- a/src/a.swift
    +++ b/src/a.swift
    @@ -1,4 +1,5 @@ func main()
     one
    -two
    +TWO
    +two and a half
     three
     four
    @@ -10 +11 @@
    -ten
    +eleven
    """

  @Test func readsASectionWithItsHunksAndLineNumbers() {
    let patch = UnifiedPatch(parsing: modified)
    #expect(patch.sections.count == 1)
    let section = patch.sections[0]
    #expect(section.path == "src/a.swift")
    #expect(section.oldPath == "src/a.swift")
    #expect(section.header == ["index 1a2b3c4..5d6e7f8 100644"])
    #expect(section.hunks.count == 2)
    #expect(section.additions == 3)
    #expect(section.deletions == 2)

    let first = section.hunks[0]
    #expect(first.header == "@@ -1,4 +1,5 @@ func main()")
    #expect(first.heading == "func main()")
    #expect((first.oldStart, first.oldCount, first.newStart, first.newCount) == (1, 4, 1, 5))
    #expect(first.lines.map(\.kind) == [.context, .removed, .added, .added, .context, .context])
    #expect(first.lines.map(\.oldNumber) == [1, 2, nil, nil, 3, 4])
    #expect(first.lines.map(\.newNumber) == [1, nil, 2, 3, 4, 5])
    #expect(first.lines.map(\.text) == ["one", "two", "TWO", "two and a half", "three", "four"])

    let second = section.hunks[1]
    #expect((second.oldStart, second.oldCount, second.newStart, second.newCount) == (10, 1, 11, 1))
    #expect(second.heading == "")
    #expect(second.lines.map(\.text) == ["ten", "eleven"])
  }

  @Test func readsSeveralSections() {
    let text = """
      diff --git a/a.txt b/a.txt
      --- a/a.txt
      +++ b/a.txt
      @@ -1 +1 @@
      -x
      +y
      diff --git a/b.txt b/b.txt
      --- a/b.txt
      +++ b/b.txt
      @@ -1 +1 @@
      -p
      +q
      """
    let patch = UnifiedPatch(parsing: text)
    #expect(patch.sections.map(\.path) == ["a.txt", "b.txt"])
    #expect(patch.sections.map { $0.hunks.count } == [1, 1])
  }

  @Test func readsNewAndDeletedFiles() {
    let text = """
      diff --git a/new.txt b/new.txt
      new file mode 100644
      index 0000000..e69de29
      --- /dev/null
      +++ b/new.txt
      @@ -0,0 +1,2 @@
      +a
      +b
      diff --git a/old.txt b/old.txt
      deleted file mode 100644
      index e69de29..0000000
      --- a/old.txt
      +++ /dev/null
      @@ -1 +0,0 @@
      -gone
      """
    let patch = UnifiedPatch(parsing: text)
    let (added, deleted) = (patch.sections[0], patch.sections[1])
    #expect(added.isNewFile)
    #expect(added.oldPath == nil)
    #expect(added.path == "new.txt")
    #expect(added.hunks[0].lines.map(\.newNumber) == [1, 2])
    #expect(deleted.isDeletedFile)
    #expect(deleted.newPath == nil)
    #expect(deleted.path == "old.txt")
    #expect(deleted.hunks[0].lines[0].oldNumber == 1)
  }

  @Test func keepsTheNoNewlineMarkerAfterItsLine() {
    let text = """
      diff --git a/a b/a
      --- a/a
      +++ b/a
      @@ -1 +1 @@
      -old
      \\ No newline at end of file
      +new
      \\ No newline at end of file
      """
    let lines = UnifiedPatch(parsing: text).sections[0].hunks[0].lines
    #expect(lines.map(\.kind) == [.removed, .noNewlineMarker, .added, .noNewlineMarker])
    #expect(lines[1].text == "\\ No newline at end of file")
    #expect(lines[1].oldNumber == nil)
    #expect(lines[3].newNumber == nil)
  }

  @Test func readsABinaryFileWithoutHunks() {
    let text = """
      diff --git a/logo.png b/logo.png
      index 1111111..2222222 100644
      Binary files a/logo.png and b/logo.png differ
      """
    let section = UnifiedPatch(parsing: text).sections[0]
    #expect(section.isBinary)
    #expect(section.path == "logo.png")
    #expect(section.hunks.isEmpty)
    #expect(section.header.last == "Binary files a/logo.png and b/logo.png differ")
  }

  @Test func readsAModeChangeWithoutHunks() {
    let text = """
      diff --git a/run.sh b/run.sh
      old mode 100644
      new mode 100755
      """
    let section = UnifiedPatch(parsing: text).sections[0]
    #expect(section.path == "run.sh")
    #expect(section.modeChange?.old == "100644")
    #expect(section.modeChange?.new == "100755")
    #expect(section.hunks.isEmpty)
    #expect(!section.isBinary)
  }

  @Test func readsARename() {
    let text = """
      diff --git a/old name.txt b/new name.txt
      similarity index 90%
      rename from old name.txt
      rename to new name.txt
      --- a/old name.txt
      +++ b/new name.txt
      @@ -1 +1 @@
      -a
      +b
      """
    let section = UnifiedPatch(parsing: text).sections[0]
    #expect(section.oldPath == "old name.txt")
    #expect(section.newPath == "new name.txt")
    #expect(section.header.contains("similarity index 90%"))
  }

  @Test func readsAPathWithSpacesFromTheDiffLine() {
    let text = """
      diff --git a/my file.txt b/my file.txt
      old mode 100644
      new mode 100755
      """
    let section = UnifiedPatch(parsing: text).sections[0]
    #expect(section.oldPath == "my file.txt")
    #expect(section.newPath == "my file.txt")
  }

  @Test func unquotesAQuotedPath() {
    let text = """
      diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"
      --- "a/caf\\303\\251.txt"
      +++ "b/caf\\303\\251.txt"
      @@ -1 +1 @@
      -a
      +b
      """
    #expect(UnifiedPatch(parsing: text).sections[0].path == "café.txt")
  }

  @Test func readsAPlainUnifiedPatchWithoutDiffLines() {
    let text = """
      --- a/x.txt\t2026-01-01
      +++ b/x.txt\t2026-01-02
      @@ -1 +1 @@
      -a
      +b
      --- a/y.txt
      +++ b/y.txt
      @@ -1,2 +1,2 @@
       same
      -c
      +d
      """
    let patch = UnifiedPatch(parsing: text)
    #expect(patch.sections.map(\.path) == ["x.txt", "y.txt"])
    #expect(patch.sections[1].hunks[0].lines.map(\.kind) == [.context, .removed, .added])
  }

  @Test func aRemovedLineThatLooksLikeAFileHeaderStaysALine() {
    // A removed line "-- a" prints as `--- a`; the counts say the hunk is not over, so it is a line.
    let text = """
      diff --git a/a.sql b/a.sql
      --- a/a.sql
      +++ b/a.sql
      @@ -1,2 +1 @@
      --- a
      -b
      """
    let hunk = UnifiedPatch(parsing: text).sections[0].hunks[0]
    #expect(hunk.lines.map(\.text) == ["-- a", "b"])
    #expect(hunk.lines.map(\.kind) == [.removed, .removed])
  }

  @Test func readsCRLFLinesAndAnEmptyContextLine() {
    let text = "diff --git a/a b/a\r\n--- a/a\r\n+++ b/a\r\n@@ -1,3 +1,3 @@\r\n one\r\n\r\n-x\r\n+y\r\n"
    let lines = UnifiedPatch(parsing: text).sections[0].hunks[0].lines
    #expect(lines.map(\.text) == ["one", "", "x", "y"])
    #expect(lines.map(\.kind) == [.context, .context, .removed, .added])
  }

  @Test func anEmptyOrDiffFreeTextHasNoSections() {
    #expect(UnifiedPatch(parsing: "").sections.isEmpty)
    #expect(UnifiedPatch(parsing: "nothing to see\n").sections.isEmpty)
  }
}
