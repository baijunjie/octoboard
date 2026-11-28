import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

@Suite struct FilesChangeReadingTests {
  private typealias X = FilesFixture

  private let patch = """
    diff --git a/a.txt b/a.txt
    index 1a2b3c4..5d6e7f8 100644
    --- a/a.txt
    +++ b/a.txt
    @@ -3,3 +3,3 @@
     three
    -four
    +FOUR
     five

    """

  private func load(
    _ entry: ControlOutput.ChangeEntry, old: ControlOutput.SideRead, new: ControlOutput.SideRead, patch: String?
  ) throws -> LoadedChange {
    LoadedChange(
      item: X.item(entry), old: old, new: new, patch: try patch.map { try X.fileContent($0) })
  }

  @Test func aTextChangeIsADiffOfItsPatch() throws {
    let loaded = try load(
      X.modified("unstaged", "a.txt"), old: X.read("a.txt", lines: 6), new: X.read("a.txt", lines: 6), patch: patch)
    #expect(loaded.presentation == .text(patch: patch))
    #expect(!loaded.isLarge && loaded.noNewline == nil)
  }

  @Test func anEmptyPatchSaysTheSidesAreTheSameAndARenameSaysNothingElseChanged() throws {
    let same = try load(X.modified("staged", "a"), old: X.read("a"), new: X.read("a"), patch: "")
    #expect(same.presentation == .identical)
    let renamed = try load(
      X.change("staged", old: X.present("a"), new: X.present("b")), old: X.read("a"), new: X.read("b"),
      patch: "diff --git a/a b/b\nsimilarity index 100%\nrename from a\nrename to b\n")
    #expect(renamed.presentation == .renamedUnchanged)
    let modeToo = try load(
      X.change("staged", old: X.present("a"), new: X.present("b")), old: X.read("a"), new: X.read("b"),
      patch: "diff --git a/a b/b\nold mode 100644\nnew mode 100755\nrename from a\nrename to b\n")
    if case .text = modeToo.presentation {} else { Issue.record("a rename that changed the mode is a change") }
  }

  @Test func anUntrackedFileIsShownAsTheFileItself() throws {
    let file = X.textFile("hello\n")
    let loaded = try load(
      X.change("untracked", old: X.absent, new: X.present("n.txt")), old: X.sideRead(X.absent),
      new: X.read("n.txt", file: file), patch: nil)
    #expect(loaded.presentation == .single(.text("hello\n", size: 6)))
  }

  @Test func anUntrackedFileIsShownByItsKindAndARasterImageAsAnImageChange() throws {
    func untracked(_ path: String, _ file: ProtocolFixtures.Fields) throws -> ChangePresentation {
      try load(
        X.change("untracked", old: X.absent, new: X.present(path)), old: X.sideRead(X.absent),
        new: X.read(path, file: file), patch: nil
      ).presentation
    }
    #expect(try untracked("a.svg", X.textFile("<svg/>")) == .single(.text("<svg/>", size: 6)))
    #expect(try untracked("a.bin", X.binaryFile(size: 10)) == .single(.binary(size: 10)))
    if case .image(nil, .some) = try untracked("a.png", X.binaryFile(size: 4, mediaType: "image/png")) {
    } else {
      Issue.record("an untracked raster image is an image change with no Before")
    }
  }

  @Test func onlyAChangeWithNoLinesShowsItsFileWhole() throws {
    #expect(ChangePresentation.identical.showsWholeFile)
    #expect(ChangePresentation.renamedUnchanged.showsWholeFile)
    #expect(!ChangePresentation.text(patch: "x").showsWholeFile)
    #expect(!ChangePresentation.single(.binary(size: 1)).showsWholeFile)
  }

  @Test func aSymbolicLinkAloneHasNoContentToShow() throws {
    let loaded = try load(
      X.change("untracked", old: X.absent, new: X.present("l", kind: "symlink")), old: X.sideRead(X.absent),
      new: X.read("l", kind: "symlink"), patch: nil)
    #expect(loaded.presentation == .notFile(.symlink))
  }

  @Test func aBinaryChangeSaysItCannotBeShownWithTheSizesAndTwoImagesAreShownAsImages() throws {
    let binary = X.binaryFile(size: 10)
    let loaded = try load(
      X.modified("unstaged", "a.bin"), old: X.read("a.bin", file: binary),
      new: X.read("a.bin", file: X.binaryFile(size: 12)),
      patch: "Binary files a/a.bin and b/a.bin differ\n")
    #expect(loaded.presentation == .binary(old: 10, new: 12))
    let image = X.binaryFile(size: 4, mediaType: "image/png")
    let images = try load(
      X.modified("unstaged", "a.png"), old: X.read("a.png", file: image), new: X.read("a.png", file: image),
      patch: "Binary files a/a.png and b/a.png differ\n")
    if case .image(let old, let new) = images.presentation {
      #expect(old != nil && new != nil)
    } else {
      Issue.record("an image change shows the images")
    }
  }

  @Test func aRenameAcrossTheProjectsBoundaryShowsOnlyTheSideInsideWithItsRepositoryPath() throws {
    let file = X.textFile("inside\n")
    let loaded = try load(
      X.change("staged", old: X.outOfScope("other/a.txt"), new: X.present("a.txt")),
      old: X.sideRead(["state": "out_of_scope"]),
      new: X.read("a.txt", file: file), patch: nil)
    #expect(
      loaded.presentation == .restricted(hidden: .old, repositoryPath: "other/a.txt", shown: .text("inside\n", size: 7))
    )
  }

  @Test func aMissingNewlineIsToldBySideAndIsNoLineOfTheDiff() {
    #expect(LoadedChange.noNewline(in: "@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n") == .old)
    #expect(LoadedChange.noNewline(in: "@@ -1 +1 @@\n-a\n+b\n\\ No newline at end of file\n") == .new)
    #expect(
      LoadedChange.noNewline(in: "@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n\\ No newline at end of file\n")
        == .both)
    #expect(LoadedChange.noNewline(in: "@@ -1 +1 @@\n-a\n+b\n") == nil)
  }

  @Test func aBinaryPatchThatIsNotUTF8IsReadWithReplacementCharacters() throws {
    let content = try X.binary(size: 3, data: Data([0x61, 0xFF, 0x62]).base64EncodedString())
    #expect(LoadedChange.text(content) == "a\u{FFFD}b")
  }

  // MARK: Requests

  private func entry() throws -> ChangeItem { X.item(try X.modified("unstaged", "a.txt")) }

  @Test func aWorktreeChangeIsReadByItsGroupAndSidesFromItsWorktree() throws {
    let body = try #require(ChangeReads.read(project: "p", item: try entry(), origin: .worktree("wt-feat")))
    guard case .readProjectChange(let read) = body else { Issue.record("not a change read"); return }
    #expect(read.worktree == "wt-feat" && read.change.group == .unstaged)
    #expect(read.change.old == .present(.init(path: "a.txt")))
  }

  @Test func aConflictedPathIsReadLiveAsAFileAndAnAbsentSideNamesNoPath() throws {
    let conflicted = X.item(try X.conflicted("m.md"))
    guard case .readProjectFile(let file)? = ChangeReads.read(project: "p", item: conflicted, origin: .worktree(nil))
    else { Issue.record("not a file read"); return }
    #expect(file.path == "m.md" && file.from == nil)
    let added = X.item(try X.change("staged", old: X.absent, new: X.present("n")))
    guard case .readProjectChange(let read)? = ChangeReads.read(project: "p", item: added, origin: .worktree(nil))
    else { Issue.record("not a change read"); return }
    #expect(read.change.old == .absent)
  }

  @Test func aCommittedChangeIsReadFromItsComparisonOrItsCommit() throws {
    let item = X.item(try X.modified("committed", "a.txt", source: X.commit()))
    let left = ControlOutput.ComparisonEndpoint(branch: "main", commit: "m1")
    let right = ControlOutput.ComparisonEndpoint(branch: "feat", commit: "f1")
    guard
      case .readProjectComparisonChange(let compared)? = ChangeReads.read(
        project: "p", item: item, origin: .comparison(left: left, right: right, base: "b0"))
    else { Issue.record("not a comparison read"); return }
    #expect(compared.base == "b0" && compared.right.commit == "f1")
    guard
      case .readProjectCommitChange(let commit)? = ChangeReads.read(
        project: "p", item: item, origin: .commit(CommitRef(commit: "c2", parent: nil, subject: "s")))
    else { Issue.record("not a commit read"); return }
    #expect(commit.commit == "c2")
    if case .null = commit.parent {} else { Issue.record("a commit with no parent names null") }
  }

  @Test func theBodiesRequestNamesTheVersionsTheReplyReportedAndIsNilForANonFileSide() throws {
    let item = try entry()
    let old = try X.sideRead(X.present("a.txt", source: X.index("b1")))
    let new = try X.sideRead(X.present("a.txt", source: X.live("v9")))
    guard
      case .readProjectChangeBodies(let bodies)? = ChangeReads.bodies(
        project: "p", item: item, origin: .worktree(nil), old: old, new: new)
    else { Issue.record("not a bodies read"); return }
    #expect(bodies.change.group == .unstaged)
    if case .present(let present) = bodies.new, case .live(let live) = present.source {
      #expect(live.version == "v9")
    } else {
      Issue.record("the live version is named")
    }
    let link = try X.sideRead(X.present("a.txt", kind: "symlink"))
    #expect(ChangeReads.bodies(project: "p", item: item, origin: .worktree(nil), old: link, new: new) == nil)
    #expect(
      ChangeReads.bodies(project: "p", item: item, origin: .worktree(nil), old: try X.sideRead(X.absent), new: new)
        == nil)
  }

  @Test func theBodiesRefusalsThatCanNeverChangeAreToldFromAFailedRead() {
    func refusal(_ code: String, _ params: [String: String] = [:]) -> BrowseFailure {
      .daemon(DaemonError(code: code, params: params, message: ""))
    }
    #expect(ChangeReads.neverDelivers(refusal("clean_filtered")))
    #expect(ChangeReads.neverDelivers(refusal("limit_exceeded", ["limit": "file_bytes"])))
    #expect(!ChangeReads.neverDelivers(refusal("limit_exceeded", ["limit": "something"])))
    #expect(!ChangeReads.neverDelivers(refusal("source_changed")))
    #expect(!ChangeReads.neverDelivers(.connectionLost))
  }

  @Test func theFileBehindAChangeIsReadFromTheSideItsSourceNames() throws {
    #expect(
      ChangeReads.fileSource(try entry(), origin: .worktree("wt-feat"))
        == ChangeReads.FileSource(worktree: "wt-feat", path: "a.txt", from: nil))
    let staged = X.item(try X.modified("staged", "a.txt", source: X.index()))
    #expect(
      ChangeReads.fileSource(staged, origin: .worktree(nil))
        == ChangeReads.FileSource(worktree: "wt-main", path: "a.txt", from: .index))
    let committed = X.item(try X.modified("committed", "a.txt", source: X.commit("c9")))
    #expect(
      ChangeReads.fileSource(committed, origin: .commit(CommitRef(commit: "c9", parent: nil, subject: "")))
        == ChangeReads.FileSource(worktree: nil, path: "a.txt", from: .commit(.init(commit: "c9"))))
    let deleted = X.item(try X.change("staged", old: X.present("gone", source: X.commit("c1")), new: X.absent))
    #expect(ChangeReads.fileSource(deleted, origin: .worktree(nil))?.path == "gone")
    let link = X.item(try X.change("staged", old: X.absent, new: X.present("l", kind: "symlink")))
    #expect(ChangeReads.fileSource(link, origin: .worktree(nil)) == nil)
  }
}
