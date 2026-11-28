import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

@Suite struct FilesChangeItemsTests {
  private typealias X = FilesFixture

  @Test func theStatusComesFromTheSidesAndAnUntrackedFileHasOneOfItsOwn() throws {
    #expect(X.item(try X.change("staged", old: X.absent, new: X.present("a"))).status == .added)
    #expect(X.item(try X.change("unstaged", old: X.present("a"), new: X.absent)).status == .deleted)
    #expect(X.item(try X.change("staged", old: X.present("a"), new: X.present("b"))).status == .renamed)
    #expect(
      X.item(try X.change("staged", old: X.present("a"), new: X.present("a", kind: "symlink"))).status == .typeChanged)
    #expect(X.item(try X.modified("unstaged", "a")).status == .modified)
    #expect(X.item(try X.change("untracked", old: X.absent, new: X.present("a"))).status == .untracked)
    #expect(X.item(try X.conflicted("a")).status == .conflicted)
    #expect(
      X.item(try X.change("staged", old: X.outOfScope("other/a"), new: X.present("a"))).status == .renamed)
  }

  @Test func theLettersAreTheDocumentedOnes() {
    #expect(
      [ChangeStatus.added, .modified, .deleted, .renamed, .typeChanged, .untracked, .conflicted].map(\.letter)
        == ["A", "M", "D", "R", "T", "U", "C"])
  }

  @Test func aRowIsNamedByItsNewPathElseItsOldOne() throws {
    #expect(
      X.item(try X.change("staged", old: X.present("src/old.txt"), new: X.present("lib/new.txt"))).path == "lib/new.txt"
    )
    let deleted = X.item(try X.change("unstaged", old: X.present("src/gone.txt"), new: X.absent))
    #expect(deleted.path == "src/gone.txt" && deleted.name == "gone.txt" && deleted.folder == "src")
    #expect(X.item(try X.conflicted("m.md")).path == "m.md")
  }

  @Test func aRenameSaysWhereItCameFromOrWentOutsideTheProject() throws {
    #expect(
      X.item(try X.change("staged", old: X.present("a/x"), new: X.present("b/x"))).renameDetail == .from("a/x"))
    #expect(
      X.item(try X.change("staged", old: X.outOfScope("lib/x"), new: X.present("x"))).renameDetail
        == .fromOutside("lib/x"))
    #expect(
      X.item(try X.change("staged", old: X.present("x"), new: X.outOfScope("lib/x"))).renameDetail
        == .toOutside("lib/x"))
    #expect(X.item(try X.modified("staged", "x")).renameDetail == nil)
  }

  @Test func theListIsOrderedBySectionThenTreeOrderOfThePath() throws {
    let items = ChangeItems.items([
      try X.modified("committed", "z.txt"), try X.modified("untracked", "n.txt"), try X.modified("staged", "src/b.txt"),
      try X.modified("staged", "a.txt"), try X.conflicted("m.md"), try X.modified("unstaged", "src/b.txt"),
    ])
    #expect(items.map(\.section) == [.conflicted, .staged, .staged, .unstaged, .untracked, .committed])
    #expect(items.filter { $0.section == .staged }.map(\.path) == ["src/b.txt", "a.txt"])
  }

  @Test func aFileStagedAndChangedAgainIsTwoChangesWithTheirOwnKeys() throws {
    let items = ChangeItems.items([try X.modified("staged", "a.txt"), try X.modified("unstaged", "a.txt")])
    #expect(items.count == 2 && items[0].key != items[1].key)
  }

  @Test func aChangeOfAGroupThisBuildDoesNotKnowIsLeftOut() throws {
    let unknown: ControlOutput.ChangeEntry = try decoded(["group": "from_the_future"])
    #expect(ChangeItems.items([unknown, try X.modified("staged", "a")]).count == 1)
  }

  @Test func theFilterMatchesTheFileNameOnlyIgnoringCaseAndSurroundingSpace() throws {
    let items = ChangeItems.items([try X.modified("staged", "src/Parser.swift"), try X.modified("staged", "src/b.txt")])
    #expect(ChangeItems.filter(items, text: "  PARSE ").map(\.path) == ["src/Parser.swift"])
    #expect(ChangeItems.filter(items, text: "src").isEmpty)
    #expect(ChangeItems.filter(items, text: "   ").count == 2)
  }

  @Test func theLineCountsComeFromTheListing() throws {
    let item = X.item(try X.change("staged", old: X.present("a"), new: X.present("a"), added: 3, removed: 1))
    #expect(item.stats?.added == 3 && item.stats?.removed == 1)
    #expect(X.item(try X.conflicted("a")).stats == nil)
  }

  @Test func sectionsKeepTheirOrderAndLeaveOutEmptyOnesExceptThoseKept() throws {
    let items = ChangeItems.items([try X.modified("staged", "a"), try X.modified("committed", "b")])
    #expect(ChangeSectionGroup.groups(items).map(\.section) == [.staged, .committed])
    #expect(ChangeSectionGroup.groups(items, kept: [.untracked]).map(\.section) == [.staged, .untracked, .committed])
  }

  @Test func commitsListTheirChangesNewestFirstAndAFileEveryCommitChangedIsARowOfEach() throws {
    let commits: [ControlOutput.CommitChanges] = [
      try decoded([
        "commit": "c2", "parent": "c1", "subject": "second",
        "changes": [
          ["group": "committed", "old": X.present("a"), "new": X.present("a")] as X.Fields
        ],
      ]),
      try decoded([
        "commit": "c1", "parent": NSNull(), "subject": "first",
        "changes": [
          ["group": "committed", "old": X.present("a"), "new": X.present("a")] as X.Fields,
          ["group": "committed", "old": X.absent, "new": X.present("0.txt")] as X.Fields,
        ],
      ]),
    ]
    let items = ChangeItems.commitItems(commits)
    #expect(items.map(\.path) == ["a", "0.txt", "a"])
    #expect(Set(items.map(\.key)).count == 3)
    let groups = ChangeSectionGroup.groups(items)
    #expect(groups.count == 1)
    #expect(groups[0].commits.map(\.commit.commit) == ["c2", "c1"])
    #expect(groups[0].commits[1].commit.parent == nil)
    #expect(groups[0].commits[1].items.count == 2)
  }
}
