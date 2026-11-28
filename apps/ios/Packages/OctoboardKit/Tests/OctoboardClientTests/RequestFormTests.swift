import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func request(
  action: String, agent: String = "claude", account: String? = nil, _ fields: F.Fields = [:]
) throws -> ControlOutput.Event.SessionRequest {
  let frame = F.frame(
    F.merged(
      [
        "type": "session_request", "request_id": "r1", "session": "s9", "action": action, "kind": "project",
        "console": "c1", "project": "p1", "agent": agent, "target": "s1", "owner": NSNull(),
        "reopened_owners": [String](), "account": account.map { $0 as any Sendable } ?? NSNull(),
        "conversation": NSNull(), "branches": [String](), "compatibility": F.Fields(), "requested_at": 0,
      ], fields))
  guard case .sessionRequest(let request) = try JSONDecoder().decode(ControlOutput.Event.self, from: Data(frame.utf8))
  else { throw RequestError.connectionLost }
  return request
}

private func sent(_ body: ControlInput.RequestBody) throws -> [String: Any] {
  let data = try JSONEncoder().encode(ControlInput.Request(body: body, id: "x"))
  return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
}

@Suite struct RequestFormAnswerTests {
  @Test func onlyASwitchAndAHandoffHaveAForm() {
    #expect(RequestForms.isEditable(.switch) && RequestForms.isEditable(.handoff))
    #expect(!RequestForms.isEditable(.start) && !RequestForms.isEditable(.reopen))
    #expect(!RequestForms.isEditable(.resume) && !RequestForms.isEditable(.resumeRecord))
  }

  @Test func anApprovalCarriesTheFormsValues() throws {
    var overrides = LaunchRules.Overrides()
    overrides.model = .value("m")
    overrides.effort = .null
    overrides.compatibility = ["x": true, "y": Bool?.none]
    let edits = RequestForms.Edits(agent: "codex", account: .null, overrides: overrides)
    let body = try sent(RequestForms.answer(try request(action: "handoff"), approve: true, edits: edits))
    #expect(body["type"] as? String == "answer_session_request" && body["approve"] as? Bool == true)
    #expect(body["agent"] as? String == "codex" && body["model"] as? String == "m")
    #expect(body["account"] is NSNull && body["effort"] is NSNull)
    let compatibility = try #require(body["compatibility"] as? [String: Any])
    #expect(compatibility["x"] as? Bool == true && compatibility["y"] is NSNull)
  }

  @Test func aRefusalAndAnUneditedKindCarryNothingElse() throws {
    let edits = RequestForms.Edits(agent: "codex", account: .value("a"))
    let refused = try sent(RequestForms.answer(try request(action: "switch"), approve: false, edits: edits))
    #expect(refused["approve"] as? Bool == false && refused["account"] == nil && refused["agent"] == nil)
    let start = try sent(RequestForms.answer(try request(action: "start"), approve: true, edits: edits))
    #expect(start["approve"] as? Bool == true && start["account"] == nil && start["agent"] == nil)
    let bare = try sent(RequestForms.answer(try request(action: "switch"), approve: true, edits: RequestForms.Edits()))
    #expect(bare["account"] == nil && bare["model"] == nil && bare["effort"] == nil && bare["compatibility"] == nil)
  }
}

@Suite struct RequestFormSwitchTests {
  private func context(_ accounts: [ControlOutput.Account], quotas: [ControlOutput.AccountQuota] = []) throws
    -> LaunchContext
  {
    LaunchContext(providers: [try provider("claude")], accounts: accounts, quotas: quotas, now: 1_000)
  }

  private func check(_ session: ControlOutput.Session, account: String?, _ context: LaunchContext)
    -> RequestForms.SwitchCheck
  {
    let entries = RequestForms.switchEntries(
      session: session, account: account, context: context, defaultName: "Default")
    return RequestForms.switchCheck(session: session, account: account, entries: entries)
  }

  @Test func anotherLoggedInAccountCanBeChosen() throws {
    let session = try session("s1", ["account_id": "a"])
    let result = check(session, account: "b", try context([try account("a"), try account("b")]))
    #expect(result.field == nil && result.hold == nil && !result.unavailable)
  }

  @Test func theSessionsOwnAccountCannotBeChosen() throws {
    let session = try session("s1", ["account_id": "a"])
    let result = check(session, account: "a", try context([try account("a"), try account("b")]))
    #expect(result.field == .alreadyOn(name: "a") && result.unavailable)
  }

  @Test func anAccountThatNoLongerExistsIsSaidSo() throws {
    let session = try session("s1", ["account_id": "a"])
    let result = check(session, account: "gone", try context([try account("a")]))
    #expect(result.field == .accountGone && result.unavailable)
  }

  @Test func aTurnedOffAccountAskedForIsListedAndRefused() throws {
    let session = try session("s1", ["account_id": "a"])
    let result = check(session, account: "b", try context([try account("a"), try account("b", disabled: true)]))
    #expect(result.field == .account(.disabled(name: "b")) && result.unavailable)
  }

  @Test func aSessionStillStartingCannotBeSwitched() throws {
    let session = try session("s1", status: "starting", ["account_id": "a"])
    let result = check(session, account: "b", try context([try account("a"), try account("b")]))
    #expect(result.sessionStarting && result.unavailable)
  }

  @Test func aRunningSwitchHoldsTheSessionWithoutBlamingTheField() throws {
    let session = try session("s1", ["account_id": "a", "switching_account": true])
    let result = check(session, account: "b", try context([try account("a"), try account("b")]))
    #expect(result.field == nil && result.hold == .switching && result.unavailable)
  }

  @Test func theEditsAreTheAccountAndWhatChangedFromTheSessionsOwnLaunch() {
    var picked = LaunchRules.Overrides()
    picked.model = .value("m2")
    picked.effort = .value("high")
    let start = ControlOutput.Launch(model: "m1", effort: "high", compatibility: [:])
    let edits = RequestForms.switchEdits(account: nil, picked: picked, start: start)
    #expect(edits.account == .null && edits.agent == nil)
    #expect(edits.overrides.model == .value("m2") && edits.overrides.effort.isAbsent)
  }
}

@Suite struct RequestFormHandoffTests {
  @Test func theHoldsFollowTheHandOffMenusOrder() throws {
    let idle = try session("s1")
    #expect(RequestForms.handoffHold(idle, switching: false, ownChanging: false) == nil)
    let locked = try session("s1", ["locked": true])
    #expect(RequestForms.handoffHold(locked, switching: true, ownChanging: false) == .locked)
    let working = try session("s1", status: "working")
    #expect(RequestForms.handoffHold(working, switching: false, ownChanging: false) == .working)
    #expect(RequestForms.handoffHold(idle, switching: true, ownChanging: true) == .switching)
    #expect(RequestForms.handoffHold(idle, switching: false, ownChanging: true) == .ownSharingChange)
    let starting = try session("s1", status: "starting")
    #expect(RequestForms.handoffHold(starting, switching: false, ownChanging: false) == .starting)
  }

  @Test func workLeftInTheBackgroundDoesNotHoldAHandoff() throws {
    let tasks: ProtocolFixtures.Fields = ["background_tasks": [["id": "b", "type": "shell", "description": "x"]]]
    let background = try session("s1", tasks)
    #expect(RequestForms.handoffHold(background, switching: false, ownChanging: false) == nil)
    var limited = tasks
    limited["at_usage_limit"] = true
    let atLimit = try session("s1", status: "waiting_user", limited)
    #expect(RequestForms.handoffHold(atLimit, switching: false, ownChanging: false) == nil)
    let waiting = try session("s1", status: "waiting_user")
    #expect(RequestForms.handoffHold(waiting, switching: false, ownChanging: false) == .working)
    let dormant = try session("s1", status: "dormant")
    #expect(RequestForms.handoffHold(dormant, switching: false, ownChanging: false) == .working)
  }

  @Test func thePicksStartOnWhatTheCallAskedFor() throws {
    let asked = try request(
      action: "handoff", agent: "codex", account: "a",
      ["model": "m", "effort": NSNull(), "compatibility": ["x": true]])
    let picks = RequestForms.handoffPicks(asked)
    #expect(picks.agent == "codex" && picks.accounts["codex"] == .some("a"))
    let overrides = try #require(picks.overrides["codex"])
    #expect(overrides.model == .value("m") && overrides.effort == .null && overrides.compatibility["x"] == .some(true))
    #expect(RequestForms.handoffPicks(try request(action: "handoff")).overrides.isEmpty)
  }

  @Test func theAgentAskedForCanGoAwayBeforeAnythingIsPicked() throws {
    let asked = try request(action: "handoff", agent: "codex", account: "a")
    let both = LaunchContext(
      providers: [try provider("claude"), try provider("codex")], accounts: [try account("a", agent: "codex")], now: 0)
    func gone(_ touched: Bool, _ context: LaunchContext, excluding: String? = "claude") -> Bool {
      RequestForms.handoffPresetGone(
        asked, touched: touched, context: context, defaultName: "Default", excluding: excluding)
    }
    #expect(!gone(false, both))
    #expect(gone(false, both, excluding: "codex"))
    #expect(!gone(true, both, excluding: "codex"))
    let withoutAccount = LaunchContext(providers: [try provider("claude"), try provider("codex")], now: 0)
    #expect(gone(false, withoutAccount))
  }

  @Test func theEditsAreTheAgentAndAccountTheFormEndedOn() throws {
    let context = LaunchContext(providers: [try provider("claude"), try provider("codex")], now: 0)
    let resolved = LaunchChoices.resolve(
      RequestForms.handoffPicks(try request(action: "handoff", agent: "codex")),
      LaunchChoiceInput(
        console: try console(), project: try project(), exclude: "claude", refuseUsedUp: true, context: context,
        defaultName: "Default"))
    let edits = RequestForms.handoffEdits(resolved)
    #expect(edits.agent == "codex" && edits.account == .null)
    #expect(!RequestForms.handoffUnavailable(resolved: resolved, hold: nil, presetGone: false))
    #expect(RequestForms.handoffUnavailable(resolved: resolved, hold: .locked, presetGone: false))
    #expect(RequestForms.handoffUnavailable(resolved: resolved, hold: nil, presetGone: true))
  }
}
