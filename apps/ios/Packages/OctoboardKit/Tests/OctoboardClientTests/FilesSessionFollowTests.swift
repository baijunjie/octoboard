import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

@Suite struct FilesSessionFollowTests {
  private typealias X = FilesFixture

  private let selected = Date(timeIntervalSince1970: 1_000)
  private var before: Date { selected.addingTimeInterval(-5) }
  private var after: Date { selected.addingTimeInterval(5) }

  private func branch(_ name: String, session: String?, since: Int = 1) throws -> BranchList {
    try list([(name, session, since)])
  }

  private func list(_ entries: [(String, String?, Int)]) throws -> BranchList {
    BranchList(
      branches: try entries.map { name, session, since in
        var fields: FilesFixture.Fields = ["name": name, "commit": "c0"]
        if let session {
          fields["origin"] =
            ["responsible_session": session, "responsible_title": "t", "responsible_since": since]
            as FilesFixture.Fields
        }
        return try decoded(fields) as ControlOutput.BranchInfo
      })
  }

  private func reading(
    source: Date?, checkedOut: Set<String> = ["feat/a"], branches: SessionFollow.Branches, inRepository: Bool = true
  ) -> SessionFollow.Reading {
    SessionFollow.Reading(
      sourceSentAt: source, inRepository: inRepository, checkedOut: checkedOut, branches: branches)
  }

  @Test func theSessionsBranchIsTheOneItBecameResponsibleForLast() throws {
    let branches = try list([("old", "s1", 5), ("new", "s1", 9), ("other", "s2", 99), ("none", nil, 0)])
    #expect(branches.branch(of: "s1") == "new")
    #expect(branches.branch(of: "s3") == nil)
  }

  @Test func nothingIsSetFromWhatWasReadBeforeTheSelectionAndItIsAskedForAgainWhileShown() throws {
    var follow = SessionFollow(session: "s1", since: selected)
    let stale = reading(source: before, branches: .loaded(try branch("feat/a", session: "s1"), sentAt: before))
    // Not on screen: nothing is asked and nothing set.
    #expect(follow.next(stale, active: false) == SessionFollow.Outcome())
    // Shown: both reads are asked for again, once.
    let asked = follow.next(stale, active: true)
    #expect(asked.refreshSource && asked.refreshBranches && asked.set == nil)
    #expect(follow.next(stale, active: true) == SessionFollow.Outcome())
  }

  @Test func theBranchIsSetOnceBothReadsAreInAndTheSessionIsSettledWhenSomeWorktreeHasIt() throws {
    var follow = SessionFollow(session: "s1", since: selected)
    let fresh = reading(source: after, branches: .loaded(try branch("feat/a", session: "s1"), sentAt: after))
    let outcome = follow.next(fresh, active: true)
    #expect(outcome.set == SessionFollow.Followed(branch: "feat/a"))
    #expect(!outcome.refreshSource && !outcome.refreshBranches && !outcome.retryWorktrees)
    #expect(follow.settled)
    // Later lists leave the selector alone, even one naming another branch.
    let later = reading(source: after, branches: .loaded(try branch("feat/b", session: "s1", since: 99), sentAt: after))
    #expect(follow.next(later, active: true).set == nil)
  }

  @Test func aBranchNoWorktreeHasCheckedOutIsSetAtOnceAndTheWorktreesAreAskedForOnce() throws {
    var follow = SessionFollow(session: "s1", since: selected)
    let list = try branch("feat/a", session: "s1")
    let first = follow.next(
      reading(source: after, checkedOut: [], branches: .loaded(list, sentAt: after)), active: true)
    #expect(first.set == SessionFollow.Followed(branch: "feat/a") && first.retryWorktrees && !follow.settled)
    // The worktrees read since still have none: set again, and no more asking.
    let later = Date().addingTimeInterval(10)
    let second = follow.next(
      reading(source: later, checkedOut: [], branches: .loaded(list, sentAt: after)), active: true)
    #expect(second.set == SessionFollow.Followed(branch: "feat/a") && !second.retryWorktrees)
    #expect(follow.settled)
  }

  @Test func aSessionWithNoBranchSetsTheDefaultAndOneThatTurnsUpLaterIsFollowedThen() throws {
    var follow = SessionFollow(session: "s1", since: selected)
    let none = reading(source: after, branches: .loaded(try branch("feat/a", session: nil), sentAt: after))
    #expect(follow.next(none, active: true).set == SessionFollow.Followed(branch: nil))
    #expect(!follow.settled)
    let turned = reading(
      source: after, branches: .loaded(try branch("feat/a", session: "s1"), sentAt: after.addingTimeInterval(1)))
    #expect(follow.next(turned, active: true).set == SessionFollow.Followed(branch: "feat/a"))
    #expect(follow.settled)
  }

  @Test func aBranchListThatCouldNotBeReadCountsAsNamingNoBranch() {
    var follow = SessionFollow(session: "s1", since: selected)
    let outcome = follow.next(reading(source: after, branches: .failed), active: true)
    #expect(outcome.refreshBranches)
    #expect(outcome.set == SessionFollow.Followed(branch: nil))
  }

  @Test func theUsersChoiceSettlesWhatTheSessionSet() throws {
    var follow = SessionFollow(session: "s1", since: selected)
    follow.choose()
    let fresh = reading(source: after, branches: .loaded(try branch("feat/a", session: "s1"), sentAt: after))
    #expect(follow.next(fresh, active: true) == SessionFollow.Outcome())
  }

  @Test func nothingIsDoneWhileTheListsAreLoadingOrOutsideARepository() throws {
    var follow = SessionFollow(session: "s1", since: selected)
    #expect(follow.next(reading(source: nil, branches: .loading), active: true) == SessionFollow.Outcome())
    #expect(follow.next(reading(source: after, branches: .loading), active: true) == SessionFollow.Outcome())
    let list = try branch("feat/a", session: "s1")
    #expect(
      follow.next(reading(source: after, branches: .loaded(list, sentAt: after), inRepository: false), active: true).set
        == nil)
  }
}
