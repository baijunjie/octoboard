import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func event(_ frame: String) throws -> ControlOutput.Event {
  try JSONDecoder().decode(ControlOutput.Event.self, from: Data(frame.utf8))
}

private func request(_ fields: F.Fields) throws -> ControlOutput.Event.SessionRequest {
  let merged = F.merged(
    [
      "type": "session_request", "request_id": "r", "session": "s1", "action": "start", "kind": "project",
      "workspace": "c1", "project": "p1", "agent": "claude", "target": NSNull(), "owner": NSNull(),
      "reopened_owners": [String](), "account": NSNull(), "conversation": NSNull(), "branches": [String](),
      "compatibility": F.Fields(), "requested_at": 0,
    ], fields)
  guard case .sessionRequest(let value) = try event(F.frame(merged)) else {
    throw DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: ""))
  }
  return value
}

/// Words every message as its key and arguments, so the sentence's structure shows.
private let words = RequestSentence.Words(
  shared: { key, arguments in "\(key)[\(arguments.map { "\($0)" }.joined(separator: "|"))]" },
  app: { key, arguments in "app:\(key)[\(arguments.map { "\($0)" }.joined(separator: "|"))]" })

@MainActor
@Suite struct PromptSentenceTests {
  private func store() throws -> DeviceStore {
    let store = DeviceStore()
    store.apply(
      try event(
        F.snapshot(
          workspaces: [F.workspace(id: "c1", name: "Work"), F.workspace(id: "c2", name: "Home")],
          projects: [
            F.project(id: "p1", workspace: "c1", name: "api"), F.project(id: "p2", workspace: "c2", name: "web"),
          ],
          sessions: [
            F.session(id: "s1", workspace: "c1", project: "p1", title: "Fix login"),
            F.session(id: "s2", workspace: "c2", project: "p2", title: "Elsewhere"),
            F.session(id: "s3", workspace: "c1", title: "Plan"),
            F.session(
              id: "t1", workspace: "c1", project: "p1", title: "Old task", status: "archived", ["account_id": "acc1"]),
          ],
          providers: [F.provider(id: "claude", label: "Claude Code")],
          settings: [
            "accounts": [
              [
                "id": "acc1", "agent": "claude", "name": "Team", "config_dir": "/x", "share_default_config": false,
                "share_default_config_incomplete": false, "disabled": false, "versions": F.Fields(),
              ] as F.Fields
            ]
          ])))
    return store
  }

  @Test func aSessionInTheProjectItAsksInIsNamedByItself() throws {
    let text = RequestSentence.text(try request([:]), store: try store(), words)
    #expect(
      text
        == "dialog.sessionRequest.question.project[dialog.sessionRequest.requester.session[Fix login]|Claude Code|api|Work]"
    )
  }

  @Test func everyNameTheSentenceGivesIsIsolatedButTheWordsAroundIt() throws {
    let marked = RequestSentence.Words(
      shared: words.shared, app: words.app, isolate: { "<\($0)>" })
    let text = RequestSentence.text(
      try request(["session": "s2", "branches": ["feat/a", "b"]]), store: try store(), marked)
    #expect(text.contains("requester.projectElsewhere[<Elsewhere>|<web>|<Home>]"))
    #expect(text.contains("|<Claude Code>|<api>|<Work>]"))
    #expect(text.contains("dialog.sessionRequest.branches[<feat/a>, <b>|2]"))
    // The branches are one phrase in the language's list form.
    let listed = RequestSentence.Words(
      shared: words.shared, app: words.app, isolate: { "<\($0)>" }, list: { $0.joined(separator: " & ") })
    let joined = RequestSentence.text(
      try request(["session": "s2", "branches": ["feat/a", "b"]]), store: try store(), listed)
    #expect(joined.contains("dialog.sessionRequest.branches[<feat/a> & <b>|2]"))
    let reopen = RequestSentence.text(
      try request(["action": "reopen", "target": "t1", "owner": "s3"]), store: try store(), marked)
    #expect(reopen.contains("]|<Old task>|<Claude Code>|<Team>|<api>|<Work>|"))
    #expect(reopen.contains("reportsTo.owner[<Plan>]"))
  }

  @Test func aRequesterElsewhereIsNamedByItsProjectAndWorkspace() throws {
    let text = RequestSentence.text(try request(["session": "s2"]), store: try store(), words)
    #expect(text.contains("requester.projectElsewhere[Elsewhere|web|Home]"))
    let workspaceText = RequestSentence.text(
      try request(["session": "s3", "kind": "hub", "project": NSNull()]), store: try store(), words)
    #expect(
      workspaceText.hasPrefix("dialog.sessionRequest.question.hub[dialog.sessionRequest.requester.hub[Plan]"))
  }

  @Test func branchesAreSaidAfterTheQuestion() throws {
    let text = RequestSentence.text(try request(["branches": ["feat/a", "feat/b"]]), store: try store(), words)
    #expect(text.hasPrefix("dialog.sessionRequest.withBranches["))
    #expect(text.hasSuffix("dialog.sessionRequest.branches[feat/a, feat/b|2]]"))
  }

  @Test func aClaimNamesTheProjectAndListsTheBranchesItWouldHold() throws {
    // The project by its name, the branches as the user knows them (a wire-escaped `%` is shown as itself), and no
    // agent, workspace or report line: nothing starts.
    let text = RequestSentence.text(
      try request(["action": "claim_branches", "branches": ["fix/refunds", "100%25-done"]]), store: try store(), words)
    #expect(
      text
        == "dialog.sessionRequest.withBranches[dialog.sessionRequest.question.claim[dialog.sessionRequest.requester.session[Fix login]|api]|dialog.sessionRequest.claim.branches[fix/refunds, 100%-done|2]]"
    )
  }

  @Test func aReopenNamesTheTargetItsAccountAndWhomItReportsTo() throws {
    let text = RequestSentence.text(
      try request(["action": "reopen", "target": "t1", "owner": "s3"]), store: try store(), words)
    #expect(text.hasPrefix("dialog.sessionRequest.question.reopen["))
    #expect(text.contains("|Old task|Claude Code|Team|api|Work|dialog.sessionRequest.reportsTo.owner[Plan]]"))
    let withOwners = RequestSentence.text(
      try request(["action": "resume", "target": "t1", "reopened_owners": ["s3"]]), store: try store(), words)
    #expect(withOwners.hasPrefix("dialog.sessionRequest.withOwners["))
    #expect(withOwners.contains("reportsTo.user[]"))
    #expect(withOwners.hasSuffix("dialog.sessionRequest.reopenedOwners[Plan|1]]"))
  }

  @Test func aTargetTheStoreDoesNotKnowStandsInAsItsId() throws {
    let text = RequestSentence.text(try request(["action": "reopen", "target": "gone"]), store: try store(), words)
    #expect(text.contains("|gone|Claude Code|—|"))
  }

  @Test func aConversationRecordNamesItsAccountOrTheDefaultOne() throws {
    let text = RequestSentence.text(
      try request(["action": "resume_record", "conversation": "conv-1", "account": "acc1"]), store: try store(), words)
    #expect(text.contains("question.record["))
    #expect(text.contains("|conv-1|Claude Code|Team|api|Work]"))
    let defaulted = RequestSentence.text(
      try request(["action": "resume_record", "conversation": "conv-1"]), store: try store(), words)
    #expect(defaulted.contains("|Claude Code|settings.accounts.defaultName[]|"))
  }

  @Test func aSwitchAndAHandoffNameTheirSessionAndAccount() throws {
    let text = RequestSentence.text(
      try request(["action": "switch", "target": "s1", "account": "acc1"]), store: try store(), words)
    #expect(text.hasPrefix("dialog.sessionRequest.question.switchAndContinueLaunch["))
    #expect(text.hasSuffix("|Fix login|Claude Code|Team]"))
    let handoff = RequestSentence.text(try request(["action": "handoff", "target": "s1"]), store: try store(), words)
    #expect(handoff.hasPrefix("dialog.sessionRequest.question.handoffLaunch["))
  }

  @Test func theTitleAndConfirmFollowTheAction() {
    #expect(RequestSentence.titleKey(.start) == "dialog.sessionRequest.title")
    #expect(RequestSentence.titleKey(.resumeRecord) == "dialog.sessionRequest.record.title")
    #expect(RequestSentence.titleKey(.claimBranches) == "dialog.sessionRequest.claim.title")
    #expect(RequestSentence.confirmKey(.claimBranches) == "dialog.sessionRequest.claim.confirm")
    #expect(RequestSentence.confirmKey(.handoff) == "dialog.sessionRequest.handoff.confirm")
    #expect(RequestSentence.confirmKey(.start) == "dialog.sessionRequest.confirm")
  }
}

@MainActor
@Suite struct ProjectRemovalTests {
  @Test func theRunningSessionsOfTheProjectAreStoppedWithIt() throws {
    let store = DeviceStore()
    store.apply(
      try event(
        F.snapshot(
          workspaces: [F.workspace(id: "c1", name: "Work")],
          projects: [F.project(id: "p1", workspace: "c1", name: "api")],
          sessions: [
            F.session(id: "a", workspace: "c1", project: "p1", title: "Live", status: "working"),
            F.session(id: "b", workspace: "c1", project: "p1", title: "Done", status: "archived"),
            F.session(id: "c", workspace: "c1", title: "Workspace", status: "idle"),
          ])))
    var plan = ProjectRemovalPlan(project: "p1", store: store)
    #expect(plan.running.map(\.id) == ["a"])
    #expect(plan.request() == .deleteProject(.init(project: "p1", stopSessions: true, trashDirectory: false)))
    plan.trashFolder = true
    plan.inspection = "token"
    #expect(
      plan.request()
        == .deleteProject(.init(project: "p1", stopSessions: true, trashDirectory: true, inspection: "token")))
    let idle = ProjectRemovalPlan(project: "p1", running: [])
    #expect(idle.request() == .deleteProject(.init(project: "p1", stopSessions: nil, trashDirectory: false)))
  }

  @Test func thePathTheUserConfirmedIsSentWithTheRemoval() {
    var plan = ProjectRemovalPlan(project: "p1", running: [])
    plan.expectedPath = "/work/api"
    #expect(
      plan.request()
        == .deleteProject(.init(project: "p1", expectedPath: "/work/api", stopSessions: nil, trashDirectory: false)))
  }

  @Test func anInspectionsAnswerIsKeptForTheRemoval() throws {
    var plan = ProjectRemovalPlan(project: "p1", running: [])
    let reply = try event(
      F.frame([
        "type": "project_removal_inspected", "items": [F.Fields](), "processes": [F.Fields](), "inspection": "t1",
      ]))
    guard case .projectRemovalInspected(let inspected) = reply else {
      Issue.record("not inspected")
      return
    }
    plan.apply(inspected)
    #expect(plan.inspection == "t1")
    #expect(plan.inspectRequest == .inspectProjectRemoval(.init(project: "p1")))
    #expect(ProjectRemovalPlan.folderRefusals.contains("project_directory_protected"))
  }
}
