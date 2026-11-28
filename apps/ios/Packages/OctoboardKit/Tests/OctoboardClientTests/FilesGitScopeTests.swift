import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

@Suite struct FilesGitScopeTests {
  private func repository() throws -> ControlOutput.GitSourceInfo {
    try FilesFixture.git(
      own: "wt-main",
      [
        FilesFixture.worktreeFields("wt-main", main: true, branch: "main"),
        FilesFixture.worktreeFields("wt-feat", branch: "feat/x"),
      ])
  }

  private func list(
    upstream: Bool = true, defaultBranch: Bool = false, complete: Bool = true, upstreamsComplete: Bool = true
  )
    throws -> BranchList
  {
    BranchList(
      branches: [
        try FilesFixture.branch("main", commit: "m1", upstream: upstream ? ("origin/main", "o1") : nil),
        try FilesFixture.branch("feat/x", commit: "f1"), try FilesFixture.branch("old", commit: "d1"),
      ], complete: complete, upstreamsComplete: upstreamsComplete,
      defaultBranch: defaultBranch ? ControlOutput.UpstreamInfo(name: "origin/trunk", commit: "t1") : nil)
  }

  @Test func theDefaultBranchIsTheOneCheckedOutWhereTheProjectIs() throws {
    let scope = GitScope(git: try repository(), chosen: nil, branches: try list())
    #expect(scope.ownBranch == "main" && scope.branch == "main")
    #expect(scope.holder?.id == "wt-main")
    #expect(scope.holderID == nil)
  }

  @Test func aChosenBranchReadsItsUncommittedChangesFromTheWorktreeThatHasIt() throws {
    let scope = GitScope(git: try repository(), chosen: "feat/x", branches: try list())
    #expect(scope.branch == "feat/x")
    #expect(scope.holderID == "wt-feat")
    #expect(scope.committed == .compare(base: "main", kind: .local, branch: "feat/x"))
  }

  @Test func aBranchCheckedOutNowhereHasNoUncommittedChangesButIsStillCompared() throws {
    let scope = GitScope(git: try repository(), chosen: "old", branches: try list())
    #expect(scope.holder == nil && scope.holderID == nil)
    #expect(scope.committed == .compare(base: "main", kind: .local, branch: "old"))
  }

  @Test func theMainWorkingCopysBranchIsComparedWithItsRemoteBranch() throws {
    #expect(
      GitScope(git: try repository(), chosen: nil, branches: try list()).committed
        == .compare(base: "origin/main", kind: .remote, branch: "main"))
    #expect(
      GitScope(git: try repository(), chosen: nil, branches: try list(upstream: false, defaultBranch: true)).committed
        == .compare(base: "origin/trunk", kind: .remote, branch: "main"))
  }

  @Test func withNoRemoteBranchAtAllItsWholeHistoryIsItsOwnUnlessTheLookupGaveUp() throws {
    #expect(
      GitScope(git: try repository(), chosen: nil, branches: try list(upstream: false)).committed
        == .compare(base: "", kind: .empty, branch: "main"))
    #expect(
      GitScope(git: try repository(), chosen: nil, branches: try list(upstream: false, upstreamsComplete: false))
        .committed == .none)
    #expect(GitScope(git: try repository(), chosen: nil, branches: nil).committed == .none)
  }

  @Test func aMainWorkingCopyOnNoBranchCannotCompare() throws {
    let git = try FilesFixture.git(
      own: "wt-main", [FilesFixture.worktreeFields("wt-main", main: true, branch: nil, head: "h")])
    #expect(GitScope(git: git, chosen: nil, branches: try list()).committed == .none)
    let other = try FilesFixture.git(
      own: "wt-b",
      [
        FilesFixture.worktreeFields("wt-main", main: true, branch: nil),
        FilesFixture.worktreeFields("wt-b", branch: "b"),
      ])
    #expect(GitScope(git: other, chosen: nil, branches: try list()).committed == .noBase)
  }

  @Test func aBranchWithNoCommitYetIsNotCompared() throws {
    let git = try FilesFixture.git(
      own: "wt-main", [FilesFixture.worktreeFields("wt-main", main: true, branch: "main", head: nil)])
    #expect(GitScope(git: git, chosen: nil, branches: try list()).committed == .none)
  }

  @Test func aChosenBranchTheCompleteListLacksIsGoneButNotOneWithNoCommitYet() throws {
    let branches = try list()
    #expect(GitScope.isGone("merged", branches: branches, holder: nil))
    #expect(!GitScope.isGone("merged", branches: try list(complete: false), holder: nil))
    #expect(
      !GitScope.isGone(
        "unborn", branches: branches, holder: try FilesFixture.worktree("w", branch: "unborn", head: nil)))
    #expect(!GitScope.isGone("old", branches: branches, holder: nil))
  }

  @Test func theBranchListNamesTheBranchASessionIsResponsibleForByTheLatestOrigin() throws {
    func branch(_ name: String, session: String, since: Int) throws -> ControlOutput.BranchInfo {
      try decoded([
        "name": name, "commit": "c",
        "origin": ["responsible_session": session, "responsible_title": "t", "responsible_since": since]
          as [String: any Sendable],
      ])
    }
    let list = BranchList(branches: [
      try branch("a", session: "s1", since: 1), try branch("b", session: "s1", since: 5),
      try branch("c", session: "s2", since: 9),
    ])
    #expect(list.branch(of: "s1") == "b")
    #expect(list.branch(of: "s3") == nil)
  }

  @Test func aBranchListReadAfterTheComparisonMayShowItsBranchesMovedOrGone() throws {
    let left = ControlOutput.ComparisonEndpoint(branch: "main", commit: "m1")
    let right = ControlOutput.ComparisonEndpoint(branch: "feat/x", commit: "f0")
    let news = ComparisonNews(try list(), left: left, right: right)
    #expect(news.moved && news.gone.isEmpty)
    let gone = ComparisonNews(
      BranchList(branches: [try FilesFixture.branch("main", commit: "m1")]), left: left, right: right)
    #expect(gone.gone == ["feat/x"] && !gone.moved)
    let same = ComparisonNews(
      BranchList(branches: [
        try FilesFixture.branch("main", commit: "m1"), try FilesFixture.branch("feat/x", commit: "f0"),
      ]),
      left: left, right: right)
    #expect(!same.moved && same.gone.isEmpty)
    let empty = ComparisonNews(
      try list(), left: ControlOutput.ComparisonEndpoint(branch: "", commit: "e", empty: true), right: right)
    #expect(empty.moved)
  }

  @Test func aCommitIsNamedByItsFirstSevenCharacters() {
    #expect(shortCommit("0123456789abcdef") == "0123456")
    #expect(shortCommit("abc") == "abc")
  }
}
