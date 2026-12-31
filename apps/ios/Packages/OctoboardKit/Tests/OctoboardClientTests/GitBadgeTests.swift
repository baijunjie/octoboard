import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private func status(_ fields: [String: any Sendable] = [:]) throws -> ControlOutput.GitStatus {
  var base: [String: any Sendable] = [
    "project": "p1", "repository": true, "branch": "main", "detached": false, "upstream": NSNull(), "ahead": 0,
    "behind": 0, "activity": "idle", "error": NSNull(), "error_code": NSNull(),
  ]
  for (key, value) in fields { base[key] = value }
  return try JSONDecoder().decode(
    ControlOutput.GitStatus.self, from: Data(ProtocolFixtures.frame(base).utf8))
}

@Suite struct GitBadgeTests {
  @Test func noBadgeWithoutAStatusOrOutsideARepository() throws {
    #expect(GitBadgeModel(nil) == nil)
    #expect(GitBadgeModel(try status(["repository": false])) == nil)
  }

  @Test func anIdleBranchShowsItsNameAndHowFarItIsFromItsUpstream() throws {
    let badge = try #require(GitBadgeModel(try status(["ahead": 2, "behind": 1])))
    #expect(badge.glyph == .branch)
    #expect(badge.branch == "main")
    #expect(badge.phrase == GitBadgeModel.Phrase(key: "sidebar.git.branch", branch: "main"))
    #expect(badge.ahead == 2 && badge.behind == 1)
  }

  @Test func aDetachedHeadHasItsOwnGlyphAndPhrase() throws {
    let badge = try #require(GitBadgeModel(try status(["detached": true, "branch": "a1b2c3d"])))
    #expect(badge.glyph == .detached)
    #expect(badge.phrase?.key == "sidebar.git.detachedBranch")
  }

  @Test func theActivityTakesTheGlyphAndNamesWhatRuns() throws {
    #expect(try #require(GitBadgeModel(try status(["activity": "checking"]))).glyph == .checking)
    let pulling = try #require(GitBadgeModel(try status(["activity": "pulling", "branch": NSNull()])))
    #expect(pulling.glyph == .working)
    #expect(pulling.pulling)
    #expect(pulling.phrase?.key == "sidebar.git.pullingUnknown")
    let pushing = try #require(GitBadgeModel(try status(["activity": "pushing"])))
    #expect(pushing.pushing)
    #expect(pushing.phrase == GitBadgeModel.Phrase(key: "sidebar.git.pushing", branch: "main"))
  }

  @Test func aRepositoryWithoutACommitSaysSo() throws {
    let badge = try #require(GitBadgeModel(try status(["branch": NSNull()])))
    #expect(badge.noCommitsYet)
    #expect(badge.phrase?.key == "sidebar.git.noCommitsYet")
  }

  @Test func aFailedCheckStandsInForTheIdleGlyphUntilTheNextRunEnds() throws {
    let failed = try #require(
      GitBadgeModel(try status(["error": "fatal: not a repo", "error_code": "binary_not_found"])))
    #expect(failed.glyph == .failed)
    #expect(failed.failure == "fatal: not a repo")
    #expect(failed.failureCode == "binary_not_found")
    let running = try #require(GitBadgeModel(try status(["error": "x", "activity": "checking"])))
    #expect(running.glyph == .checking)
    #expect(running.failure == nil)
    let unreadable = try #require(GitBadgeModel(try status(["error": "x", "branch": NSNull()])))
    #expect(!unreadable.noCommitsYet)
    #expect(unreadable.phrase == nil)
  }
}

@Suite struct GitPullTests {
  @Test func theOutcomesOfAPullMapToANoticeOrAMergeQuestion() throws {
    func outcome(_ fields: [String: any Sendable]) throws -> ControlOutput.PullOutcome {
      try JSONDecoder().decode(ControlOutput.PullOutcome.self, from: Data(ProtocolFixtures.frame(fields).utf8))
    }
    let upToDate = PullResult(try outcome(["kind": "up_to_date"]))
    #expect(upToDate == .upToDate)
    #expect(upToDate.noticeKey == "sidebar.project.pullUpToDate")
    let forwarded = PullResult(try outcome(["kind": "fast_forwarded"]))
    #expect(forwarded.noticeKey == "sidebar.project.pulled")
    let merge = PullResult(try outcome(["kind": "needs_merge", "ahead": 2, "behind": 3]))
    #expect(merge == .needsMerge(ahead: 2, behind: 3))
    #expect(merge.noticeKey == nil)
  }

  @Test func pullIsHeldOnADetachedHeadOrABranchWithNoUpstream() throws {
    #expect(ProjectGit.pullBlock(nil) == nil)
    #expect(ProjectGit.pullBlock(try status(["repository": false, "branch": NSNull()])) == nil)
    #expect(ProjectGit.pullBlock(try status(["detached": true, "branch": NSNull()])) == .detached)
    #expect(ProjectGit.pullBlock(try status()) == .noUpstream)
    #expect(ProjectGit.pullBlock(try status()).map(\.messageKey) == "sidebar.project.pullNoUpstream")
    #expect(ProjectGit.pullBlock(try status(["upstream": "origin/main"])) == nil)
    // A status not read yet names no branch: nothing is said of it.
    #expect(ProjectGit.pullBlock(try status(["branch": NSNull()])) == nil)
  }

  @Test func theRequestsNameTheirProjectAndBranch() {
    #expect(ProjectGit.pull("p1", merge: true) == .pullProjectBranch(.init(project: "p1", merge: true)))
    #expect(ProjectGit.push("p1") == .pushProjectBranch(.init(project: "p1")))
    #expect(ProjectGit.switchBranch("p1", to: "dev") == .switchProjectBranch(.init(project: "p1", branch: "dev")))
    #expect(ProjectGit.restoreChanges("p1") == .restoreProjectChanges(.init(project: "p1")))
    #expect(
      ProjectGit.restoreChanges("p1", expectedPath: "/work/api")
        == .restoreProjectChanges(.init(project: "p1", expectedPath: "/work/api")))
  }
}
