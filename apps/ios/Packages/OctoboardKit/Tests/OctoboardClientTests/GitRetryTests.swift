import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private func rechecked(_ status: [String: any Sendable]?) throws -> ControlOutput.Event {
  var base: [String: any Sendable] = ["type": "project_git_rechecked", "id": "r1"]
  base["status"] = status ?? NSNull()
  return try JSONDecoder().decode(ControlOutput.Event.self, from: Data(ProtocolFixtures.frame(base).utf8))
}

private func status(_ fields: [String: any Sendable] = [:]) -> [String: any Sendable] {
  var base: [String: any Sendable] = [
    "project": "p1", "repository": true, "branch": NSNull(), "detached": false, "upstream": NSNull(), "ahead": 0,
    "behind": 0, "activity": "idle", "error": "git: not found", "error_code": "binary_not_found",
  ]
  for (key, value) in fields { base[key] = value }
  return base
}

@Suite struct GitRetryTests {
  @Test func onlyAMissingGitGetsTheRemedyAndTryAgain() {
    #expect(GitRetry.isGitMissing("binary_not_found"))
    #expect(!GitRetry.isGitMissing(nil))
    #expect(!GitRetry.isGitMissing("git_remote_unreachable"))
  }

  @Test func tryAgainAsksTheDaemonToCheckTheProjectOnce() {
    #expect(GitRetry.request("p1") == .refreshProjectGitStatus(.init(project: "p1")))
  }

  @Test func theDownloadLinkIsGitsOwnPage() {
    #expect(GitRetry.downloadURL.absoluteString == "https://git-scm.com/downloads")
  }

  @Test func aCheckThatFindsNoGitAgainIsTheOneOutcomeAnnounced() throws {
    #expect(GitRetry.isStillMissing(try rechecked(status())))
  }

  @Test func aCheckThatFindsGitOrFailsOtherwiseSaysNothing() throws {
    #expect(
      !GitRetry.isStillMissing(try rechecked(status(["error": NSNull(), "error_code": NSNull(), "branch": "main"]))))
    #expect(!GitRetry.isStillMissing(try rechecked(status(["error_code": "git_remote_unreachable"]))))
    #expect(!GitRetry.isStillMissing(try rechecked(status(["activity": "checking"]))))
    #expect(!GitRetry.isStillMissing(try rechecked(status(["repository": false]))))
  }

  @Test func anAnswerWithNoStatusOrOfAnotherKindSaysNothing() throws {
    #expect(!GitRetry.isStillMissing(try rechecked(nil)))
    let ack = try JSONDecoder().decode(ControlOutput.Event.self, from: Data(ProtocolFixtures.ack(id: "r1").utf8))
    #expect(!GitRetry.isStillMissing(ack))
  }
}
