import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

@Suite struct FilesTreeTests {
  private func listing(_ directory: String, _ entries: [ControlOutput.BrowseEntry], complete: Bool = true)
    -> DirectoryListing
  {
    DirectoryListing(directory: directory, entries: entries, complete: complete)
  }

  @Test func foldersComeFirstThenFilesInNaturalCaseInsensitiveOrder() throws {
    let entries = [
      try FilesFixture.entry("item 10"), try FilesFixture.entry("Item 2"),
      try FilesFixture.entry("zeta", kind: "directory"),
      try FilesFixture.entry("Alpha", kind: "directory"),
      try FilesFixture.entry("link", kind: "symlink", target: "directory"),
      try FilesFixture.entry("broken", kind: "symlink", target: "missing"),
    ]
    let names = listing("", entries).nodes.map(\.entry.name)
    #expect(names == ["Alpha", "link", "zeta", "broken", "Item 2", "item 10"])
  }

  @Test func theNamesAnOperatingSystemLeavesBehindAreNotListedAtAnyCase() throws {
    let entries = try [".git", ".DS_Store", "Thumbs.db", "Desktop.ini", "._x", ".gitignore", "src"].map {
      try FilesFixture.entry($0)
    }
    #expect(listing("src", entries).nodes.map(\.entry.name) == [".gitignore", "src"])
    #expect(listing("src", entries).nodes.first?.path == "src/.gitignore")
  }

  @Test func aLinkToAFolderOpensAsOneAndADeadLinkAsNothing() throws {
    let folder = FileNode(directory: "", entry: try FilesFixture.entry("l", kind: "symlink", target: "directory"))
    let file = FileNode(directory: "", entry: try FilesFixture.entry("f", kind: "symlink", target: "file"))
    let outside = FileNode(directory: "", entry: try FilesFixture.entry("o", kind: "symlink", target: "outside"))
    #expect(folder.isFolder && !folder.isOpenable)
    #expect(file.isOpenable && !file.isFolder)
    #expect(outside.isDeadLink)
  }

  @Test func rowsFollowTheOpenFoldersAndSayLoadingAndEmpty() throws {
    var tree = FileTreeState()
    tree.apply(
      listing("", [try FilesFixture.entry("src", kind: "directory"), try FilesFixture.entry("a.txt")]), to: "",
      rootID: "r")
    #expect(tree.rows().map(\.id) == ["src", "a.txt"])
    let opened = tree.toggle("src")
    #expect(opened)
    tree.begin("src")
    #expect(tree.rows().map(\.kind)[1] == .loading)
    tree.apply(listing("src", []), to: "src", rootID: "r")
    #expect(tree.rows().map(\.kind)[1] == .empty)
    tree.apply(listing("src", [try FilesFixture.entry("b.txt")]), to: "src", rootID: "r")
    #expect(tree.rows().map(\.id) == ["src", "src/b.txt", "a.txt"])
    #expect(tree.rows()[1].depth == 1)
    #expect(tree.visibleFolders() == ["", "src"])
    #expect(tree.hasOpenFolder)
    tree.collapseAll()
    #expect(tree.rows().map(\.id) == ["src", "a.txt"])
    #expect(!tree.hasOpenFolder)
  }

  @Test func aFolderThatCouldNotBeListedIsDrawnClosedAndNeverCountsAsOpen() throws {
    var tree = FileTreeState()
    tree.apply(listing("", [try FilesFixture.entry("src", kind: "directory")]), to: "", rootID: "r")
    tree.toggle("src")
    tree.fail("src", .daemon(DaemonError(code: "permission_denied", message: "no")))
    #expect(tree.rows().map(\.id) == ["src"])
    #expect(!tree.isOpen("src"))
    #expect(!tree.hasOpenFolder)
    #expect(tree.listings["src"]?.failure?.code == "permission_denied")
  }

  @Test func aLostConnectionKeepsWhatWasListedAndAnyOtherFailureReplacesIt() throws {
    var tree = FileTreeState()
    tree.apply(listing("", [try FilesFixture.entry("a")]), to: "", rootID: "r")
    tree.begin("")
    #expect(tree.root?.refreshing == true)
    tree.fail("", .connectionLost)
    #expect(tree.root?.phase == .loaded)
    #expect(tree.root?.refreshing == false)
    tree.fail("", .unreadable)
    #expect(tree.root?.failure == .unreadable)
  }

  @Test func theDirectoryReplacedAtTheSamePathDropsEverythingListedFromTheOldOne() throws {
    var tree = FileTreeState()
    tree.apply(listing("", [try FilesFixture.entry("src", kind: "directory")]), to: "", rootID: "one")
    tree.toggle("src")
    tree.apply(listing("src", [try FilesFixture.entry("a")]), to: "src", rootID: "one")
    tree.apply(listing("", [try FilesFixture.entry("lib", kind: "directory")]), to: "", rootID: "two")
    #expect(tree.listings["src"] == nil)
    #expect(tree.rows().map(\.id) == ["lib"])
  }

  @Test func revealingAPathOpensTheFoldersLeadingToIt() {
    var tree = FileTreeState()
    let opened = tree.reveal("a/b/c.txt")
    #expect(opened == ["a/b", "a"])
    #expect(tree.isExpanded("a") && tree.isExpanded("a/b"))
  }

  @Test func pathsAreComparedFolderBeforeFileAtEachLevel() {
    #expect(FilePaths.comparePaths("a/z.txt", "b.txt") == .orderedAscending)
    #expect(FilePaths.comparePaths("a.txt", "b/c.txt") == .orderedDescending)
    #expect(FilePaths.comparePaths("a/x", "a/x") == .orderedSame)
    #expect(FilePaths.comparePaths("dir2/f", "dir10/f") == .orderedAscending)
  }

  @Test func theAbsolutePathJoinsTheResolvedRootAndTheShownPath() {
    #expect(FilePaths.absolute(root: "/home/dev/app", path: "src/a b.txt") == "/home/dev/app/src/a b.txt")
    #expect(FilePaths.absolute(root: "/home/dev/app/", path: "src/%E3%81%82") == "/home/dev/app/src/\u{3042}")
    #expect(FilePaths.absolute(root: "C:\\app", path: "src/a.txt") == "C:\\app\\src\\a.txt")
    #expect(FilePaths.absolute(root: "/app", path: "") == "/app")
  }
}

@Suite struct FilesMatchesTests {
  @Test func resultsFormATreeOfTheFoldersLeadingToThem() {
    let matches = FileMatches(
      phase: .loaded, paths: ["src/b.swift", "README.md", "src/a/x.swift", "src/a2.swift"],
      ignored: ["src/a2.swift"], complete: true)
    let rows = matches.rows(folded: [])
    #expect(rows.map(\.path) == ["src", "src/a", "src/a/x.swift", "src/a2.swift", "src/b.swift", "README.md"])
    #expect(rows.map(\.depth) == [0, 1, 2, 1, 1, 0])
    #expect(rows[3].ignored && !rows[4].ignored)
  }

  @Test func aFoldedFolderHidesItsResultsAndAFolderIsDimmedOnlyWhenEveryResultBeneathItIs() {
    let matches = FileMatches(
      phase: .loaded, paths: ["dist/a.js", "dist/b.js", "src/c.js"], ignored: ["dist/a.js", "dist/b.js"],
      complete: true)
    let rows = matches.rows(folded: ["src"])
    #expect(rows.map(\.path) == ["dist", "dist/a.js", "dist/b.js", "src"])
    #expect(rows[0].ignored && !rows[3].ignored)
    #expect(!rows[3].isOpen)
  }
}
