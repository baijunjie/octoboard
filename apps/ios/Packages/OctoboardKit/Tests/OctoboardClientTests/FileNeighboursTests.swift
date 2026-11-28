import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

@Suite struct FileNeighboursTests {
  private let files = ["a/x.txt", "a/y.txt", "b.txt", "c.txt"]

  @Test func aFileHasTheRowsAroundIt() {
    #expect(FileNeighbours.around("a/y.txt", in: files) == .init(previous: "a/x.txt", next: "b.txt"))
  }

  @Test func theEndsStop() {
    #expect(FileNeighbours.around("a/x.txt", in: files) == .init(previous: nil, next: "a/y.txt"))
    #expect(FileNeighbours.around("c.txt", in: files) == .init(previous: "b.txt", next: nil))
  }

  @Test func aLoneFileHasNone() {
    #expect(FileNeighbours.around("a", in: ["a"]) == .none)
    #expect(FileNeighbours.around("a", in: []) == .none)
  }

  @Test func aRemovedFileKeepsItsPlace() {
    // A folder comes before a file, so a file in a folder sorts above a file of the top level.
    #expect(FileNeighbours.around("a/xa.txt", in: files) == .init(previous: "a/x.txt", next: "a/y.txt"))
    #expect(FileNeighbours.around("b2.txt", in: files) == .init(previous: "b.txt", next: "c.txt"))
    #expect(FileNeighbours.around("a.txt", in: files) == .init(previous: "a/y.txt", next: "b.txt"))
    #expect(FileNeighbours.around("z.txt", in: files) == .init(previous: "c.txt", next: nil))
    #expect(FileNeighbours.around("0/q.txt", in: files) == .init(previous: nil, next: "a/x.txt"))
  }

  @Test func theTreeGivesItsFileRowsAndSkipsFoldersAndCollapsedOnes() throws {
    var tree = FileTreeState()
    func list(_ directory: String, _ entries: [ControlOutput.BrowseEntry]) {
      tree.apply(DirectoryListing(directory: directory, entries: entries, complete: true), to: directory, rootID: "r")
    }
    list(
      "",
      [
        try FilesFixture.entry("src", kind: "directory"), try FilesFixture.entry("old", kind: "directory"),
        try FilesFixture.entry("a.txt"), try FilesFixture.entry("dead", kind: "symlink", target: "missing"),
      ])
    list("src", [try FilesFixture.entry("b.txt")])
    list("old", [try FilesFixture.entry("c.txt")])
    _ = tree.toggle("src")
    let files = FileNeighbours.visibleFiles(tree: tree, isFiltering: false, matches: nil, foldedMatches: [])
    #expect(files == ["src/b.txt", "a.txt"])
  }

  @Test func aFilterGivesItsVisibleResultsInDisplayOrder() {
    let matches = FileMatches(phase: .loaded, paths: ["z.txt", "a/b.txt", "a/c/d.txt"], ignored: [], complete: true)
    #expect(
      FileNeighbours.visibleFiles(tree: FileTreeState(), isFiltering: true, matches: matches, foldedMatches: [])
        == ["a/c/d.txt", "a/b.txt", "z.txt"])
    #expect(
      FileNeighbours.visibleFiles(tree: FileTreeState(), isFiltering: true, matches: matches, foldedMatches: ["a"])
        == ["z.txt"])
    #expect(
      FileNeighbours.visibleFiles(tree: FileTreeState(), isFiltering: true, matches: nil, foldedMatches: []).isEmpty)
  }
}
