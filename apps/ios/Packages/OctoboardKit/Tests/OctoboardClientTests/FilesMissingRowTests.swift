import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

@Suite struct FilesMissingRowTests {
  private func tree(complete: Bool = true) throws -> FileTreeState {
    var tree = FileTreeState()
    let root = [
      try FilesFixture.entry("src", kind: "directory"), try FilesFixture.entry("a.txt"),
      try FilesFixture.entry("c.txt"),
    ]
    tree.apply(DirectoryListing(directory: "", entries: root, complete: complete), to: "", rootID: "r")
    return tree
  }

  @Test func aSelectedFileGoneFromItsFolderStaysInItsPlaceMarkedRemoved() throws {
    let tree = try tree()
    let rows = tree.rows(selected: "b.txt")
    #expect(rows.map(\.id) == ["src", "a.txt", "b.txt", "c.txt"])
    #expect(rows[2].kind == .missing(path: "b.txt", removed: true))
    // Listed, it is an ordinary row; no selection, no extra row.
    #expect(tree.rows(selected: "a.txt").map(\.id) == ["src", "a.txt", "c.txt"])
    #expect(tree.rows().map(\.id) == ["src", "a.txt", "c.txt"])
  }

  @Test func itGoesAfterTheFoldersAndAtTheEndWhenLast() throws {
    let tree = try tree()
    #expect(tree.rows(selected: "0.txt").map(\.id) == ["src", "0.txt", "a.txt", "c.txt"])
    #expect(tree.rows(selected: "z.txt").map(\.id) == ["src", "a.txt", "c.txt", "z.txt"])
  }

  @Test func aCutShortListingSaysNotListed() throws {
    let tree = try tree(complete: false)
    #expect(tree.rows(selected: "b.txt")[2].kind == .missing(path: "b.txt", removed: false))
  }

  @Test func insideAnOpenFolderOnlyAndInPlaceOfItsEmptyRow() throws {
    var tree = try tree()
    // A closed folder shows none of its files, the selected one neither.
    #expect(tree.rows(selected: "src/x.ts").map(\.id) == ["src", "a.txt", "c.txt"])
    tree.toggle("src")
    tree.apply(DirectoryListing(directory: "src", entries: [], complete: true), to: "src", rootID: "r")
    let rows = tree.rows(selected: "src/x.ts")
    #expect(rows.map(\.id) == ["src", "src/x.ts", "a.txt", "c.txt"])
    #expect(rows[1].depth == 1)
  }

  @Test func previousAndNextMoveToTheFilesBesideIt() throws {
    let tree = try tree()
    let files = FileNeighbours.visibleFiles(
      tree: tree, isFiltering: false, matches: nil, foldedMatches: [], selected: "b.txt")
    #expect(files == ["a.txt", "b.txt", "c.txt"])
    #expect(FileNeighbours.around("b.txt", in: files) == .init(previous: "a.txt", next: "c.txt"))
  }
}
