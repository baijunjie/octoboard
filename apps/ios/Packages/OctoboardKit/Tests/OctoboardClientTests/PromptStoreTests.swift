import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func event(_ frame: String) throws -> ControlOutput.Event {
  try JSONDecoder().decode(ControlOutput.Event.self, from: Data(frame.utf8))
}

private func trustPrompt(session: String, project: String = "p1", dir: String? = "/home/dev") -> String {
  F.frame([
    "type": "trust_prompt", "session": session, "agent": "claude", "project": project, "path": "/home/dev/api",
    "trust_dir": dir.map { $0 as any Sendable } ?? NSNull(),
  ])
}

private func sessionRequest(
  id: String, session: String = "s1", action: String = "start", at: Int = 0, _ fields: F.Fields = [:]
) -> String {
  F.frame(
    F.merged(
      [
        "type": "session_request", "request_id": id, "session": session, "action": action, "kind": "project",
        "workspace": "c1", "project": "p1", "agent": "claude", "target": NSNull(), "owner": NSNull(),
        "reopened_owners": [String](), "account": NSNull(), "conversation": NSNull(), "branches": [String](),
        "compatibility": F.Fields(), "requested_at": at,
      ], fields))
}

@MainActor
@Suite struct PromptStoreTests {
  private func store(projects: [F.Fields] = [F.project(id: "p1", workspace: "c1", name: "api")]) throws -> PromptStore {
    let prompts = PromptStore()
    prompts.apply(
      try event(
        F.snapshot(
          workspaces: [F.workspace(id: "c1", name: "Work")], projects: projects,
          sessions: [F.session(id: "s1", workspace: "c1", project: "p1", title: "Fix", status: "waiting_user")])))
    return prompts
  }

  @Test func aTrustPromptWaitsOnceAndGoesWhenDismissed() throws {
    let prompts = try store()
    prompts.apply(try event(trustPrompt(session: "s1")))
    prompts.apply(try event(trustPrompt(session: "s1")))
    #expect(prompts.trustPrompts.map(\.session) == ["s1"])
    guard case .trust(let shown)? = prompts.current else {
      Issue.record("no trust prompt")
      return
    }
    #expect(shown.trustDir == "/home/dev")
    prompts.dismissTrustPrompt(session: "s1")
    #expect(prompts.current == nil)
  }

  @Test func aProjectThatHasThePermissionNeedsNoAnswer() throws {
    let prompts = try store(projects: [F.project(id: "p1", workspace: "c1", name: "api", ["trust_consent": true])])
    prompts.apply(try event(trustPrompt(session: "s1")))
    #expect(prompts.trustPrompts.isEmpty)
    let waiting = try store()
    waiting.apply(try event(trustPrompt(session: "s1")))
    waiting.apply(
      try event(F.projectUpserted(F.project(id: "p1", workspace: "c1", name: "api", ["trust_consent": true]))))
    #expect(waiting.trustPrompts.isEmpty)
  }

  @Test func aTrustPromptGoesWhenItsSessionStopsWaitingOrIsDeleted() throws {
    let prompts = try store()
    prompts.apply(try event(trustPrompt(session: "s1")))
    prompts.apply(
      try event(F.sessionUpserted(F.session(id: "s1", workspace: "c1", project: "p1", title: "Fix", status: "working")))
    )
    #expect(prompts.trustPrompts.isEmpty)
    prompts.apply(try event(trustPrompt(session: "s1")))
    prompts.apply(try event(F.sessionDeleted("s1")))
    #expect(prompts.trustPrompts.isEmpty)
  }

  @Test func aFailedGoAheadLeavesTheConfirmationToTheTerminal() throws {
    let prompts = try store()
    prompts.apply(try event(trustPrompt(session: "s1")))
    prompts.apply(
      try event(
        F.frame([
          "type": "session_notice", "session": "s1", "code": "trust_answer_failed", "params": [String: String](),
          "message": "x",
        ])))
    #expect(prompts.trustPrompts.isEmpty)
  }

  @Test func requestsKeepTheOrderTheyWereMadeInAndCloseWhenTheDaemonSaysSo() throws {
    let prompts = try store()
    prompts.apply(try event(sessionRequest(id: "b", at: 20)))
    prompts.apply(try event(sessionRequest(id: "a", at: 10)))
    prompts.apply(try event(sessionRequest(id: "a", at: 10)))
    #expect(prompts.sessionRequests.map(\.requestId) == ["a", "b"])
    prompts.apply(try event(F.frame(["type": "session_request_closed", "request_id": "a", "reason": "approved"])))
    #expect(prompts.sessionRequests.map(\.requestId) == ["b"])
  }

  @Test func aRequestThatLacksWhatItsActionNeedsIsNotOffered() throws {
    let prompts = try store()
    prompts.apply(try event(sessionRequest(id: "r1", action: "reopen")))
    prompts.apply(try event(sessionRequest(id: "r2", action: "resume_record")))
    prompts.apply(try event(sessionRequest(id: "r3", action: "teleport")))
    prompts.apply(try event(sessionRequest(id: "r4", action: "switch", ["target": "s1"])))
    prompts.apply(try event(sessionRequest(id: "r5", action: "resume_record", ["conversation": "abc"])))
    prompts.apply(try event(sessionRequest(id: "r6", action: "claim_branches", ["branches": ["feat/a"]])))
    #expect(prompts.sessionRequests.map(\.requestId) == ["r4", "r5", "r6"])
  }

  @Test func trustPromptsComeBeforeRequestsAndASnapshotClearsBoth() throws {
    let prompts = try store()
    prompts.apply(try event(sessionRequest(id: "r")))
    prompts.apply(try event(trustPrompt(session: "s1")))
    #expect(prompts.current?.id == "trust:s1")
    prompts.dismissTrustPrompt(session: "s1")
    #expect(prompts.current?.id == "request:r")
    prompts.apply(try event(F.snapshot()))
    #expect(prompts.current == nil)
  }

  @Test func aDeletedRequestingSessionTakesItsRequestsAway() throws {
    let prompts = try store()
    prompts.apply(try event(sessionRequest(id: "r", session: "s1")))
    prompts.apply(try event(F.sessionDeleted("s1")))
    #expect(prompts.sessionRequests.isEmpty)
  }
}

@Suite struct PromptFailuresTests {
  @Test func aRefusalOfTheFolderKeepsTheDialogOpen() {
    for code in PromptFailures.trustRefused {
      #expect(PromptFailures.trust(DaemonError(code: code, message: "")) == .keepOpen)
    }
    #expect(PromptFailures.trust(DaemonError(code: "trust_not_waiting", message: "")) == .alreadyAnswered)
    #expect(PromptFailures.trust(DaemonError(code: "trust_not_carried_over", message: "")) == .answeredButNotCarried)
    #expect(PromptFailures.trust(DaemonError(code: "trust_answer_failed", message: "")) == .failed)
  }

  @Test func anAnswerAnotherClientGaveIsNoNews() {
    let answered = DaemonError(code: "session_request_answered", message: "")
    let notWaiting = DaemonError(code: "session_request_not_waiting", message: "")
    #expect(PromptFailures.isSilent(answered, approve: true))
    #expect(PromptFailures.isSilent(answered, approve: false))
    #expect(!PromptFailures.isSilent(notWaiting, approve: true))
    #expect(PromptFailures.isSilent(notWaiting, approve: false))
  }

  @Test func theRequestsCarryTheAnswer() throws {
    let prompt = try JSONDecoder().decode(
      ControlOutput.Event.TrustPrompt.self,
      from: Data(
        F.frame(["session": "s1", "agent": "claude", "project": "p1", "path": "/a", "trust_dir": NSNull()]).utf8))
    #expect(
      PromptFailures.confirmTrust(prompt, trustParentDir: true)
        == .confirmTrust(.init(session: "s1", remember: true, trustParentDir: true)))
  }
}
