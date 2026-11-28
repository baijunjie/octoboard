import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias Fields = ProtocolFixtures.Fields

@Suite struct HandoffRulesTests {
  @Test func aFailureAfterTheWorkMovedNamesTheReceivingSession() {
    let moved = RequestError.daemon(
      DaemonError(code: "handoff_move_failed", params: ["receiving_session": "s2"], message: "x"))
    #expect(HandoffRules.afterMoveReceiving(moved) == "s2")
    let other = RequestError.daemon(DaemonError(code: "session_working", message: "x"))
    #expect(HandoffRules.afterMoveReceiving(other) == nil)
    #expect(HandoffRules.afterMoveReceiving(.connectionLost) == nil)
  }

  @Test func theReceivingAgentIsNeverTheSessionsOwn() throws {
    let ctx = LaunchContext(providers: [try provider("claude"), try provider("codex")], now: 0)
    let input = LaunchChoiceInput(
      console: try console(), project: try project(), exclude: "claude", refuseUsedUp: true, context: ctx,
      defaultName: "Default")
    let result = LaunchChoices.resolve(LaunchPicks(), input)
    #expect(result.choice.agent == "codex")
    #expect(!result.agentOptions.contains { $0.agent == "claude" })
    let alone = LaunchContext(providers: [try provider("claude")], now: 0)
    let blocked = LaunchChoiceInput(
      console: try console(), project: nil, projectSession: true, exclude: "claude", context: alone,
      defaultName: "Default")
    #expect(LaunchChoices.resolve(LaunchPicks(), blocked).blocked)
  }

  @Test func theRequestCarriesOnlyWhatWasChanged() throws {
    var overrides = LaunchRules.Overrides()
    overrides.model = .value("m")
    let body = SessionRequests.handoff(
      session: "s1", choice: AccountChoice(agent: "codex", account: "a"), overrides: overrides, appearance: .light)
    let data = try JSONEncoder().encode(ControlInput.Request(body: body, id: "r"))
    let sent = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    #expect(sent["type"] as? String == "handoff_session")
    #expect(sent["agent"] as? String == "codex" && sent["model"] as? String == "m")
    #expect(sent["effort"] == nil && sent["compatibility"] == nil)
  }

  @MainActor
  @Test func theMovesCountOwnedSessionsAndNameTheOwner() throws {
    let store = DeviceStore()
    let frame = ProtocolFixtures.snapshot(
      consoles: [ProtocolFixtures.console(id: "c1", name: "Work")],
      sessions: [
        ProtocolFixtures.session(id: "boss", console: "c1", title: "Boss"),
        ProtocolFixtures.session(id: "me", console: "c1", title: "Me", ["bound_to": "boss"]),
        ProtocolFixtures.session(id: "w1", console: "c1", title: "W", ["bound_to": "me"]),
      ])
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(frame.utf8)))
    let moves = HandoffRules.moves(of: try #require(store.sessions["me"]), store: store)
    #expect(moves == HandoffRules.Moves(owned: 1, ownerTitle: "Boss"))
    let item: ControlOutput.SessionBranchItem = try decoded([
      "kind": "branch", "repository": "/r", "branch": "main", "path": NSNull(), "uncommitted": false,
      "tip": "abc", "session": "me", "project": "p1", "state": "ok",
    ])
    #expect(HandoffRules.branchCount([item, item]) == 1)
  }
}

@Suite struct SwitchAccountTests {
  @Test func aBatchSaysWhyASwitchDidNotCompleteInItsOwnTerms() {
    func key(_ code: String) -> String? {
      AccountSwitching.failureReasonKey(.daemon(DaemonError(code: code, message: "x")))
    }
    #expect(key("switch_did_not_come_up") == "dialog.switchAccount.relaunchReason")
    #expect(key("session_did_not_stop") == "dialog.switchAccount.stopReason")
    // Any other refusal, and a dropped connection, is worded as it is elsewhere.
    #expect(key("account_disabled") == nil)
    #expect(AccountSwitching.failureReasonKey(.connectionLost) == nil)
  }

  private func context(_ accounts: [ControlOutput.Account], quotas: [ControlOutput.AccountQuota] = []) throws
    -> LaunchContext
  {
    LaunchContext(providers: [try provider("claude")], accounts: accounts, quotas: quotas, now: 1_000)
  }

  @Test func theEntriesAreTheSessionsOwnAgentsAccountsWithTheCurrentOneMarked() throws {
    let accounts = [try account("a"), try account("b", disabled: true), try account("x", agent: "codex")]
    let current = try session("s1", ["account_id": "a"])
    let entries = AccountSwitching.entries(session: current, context: try context(accounts), defaultName: "Default")
    #expect(entries.map(\.account) == [nil, "a"])
    #expect(entries.first { $0.current }?.account == "a")
  }

  @Test func anEntryIsBlockedByLoginSwitchingOrASharingChange() throws {
    let readings = [try quota(account: "a", unavailableCode: "quota_not_signed_in")]
    let entries = AccountSwitching.entries(
      session: try session("s1", ["account_id": "b"]),
      context: try context([try account("a"), try account("b")], quotas: readings), defaultName: "Default")
    let signedOut = try #require(entries.first { $0.account == "a" })
    #expect(AccountSwitching.block(signedOut, switching: false, ownChanging: false) == .signedOut)
    let current = try #require(entries.first { $0.current })
    #expect(AccountSwitching.block(current, switching: true, ownChanging: true) == nil)
    let plain = try #require(entries.first { $0.account == nil })
    #expect(AccountSwitching.block(plain, switching: true, ownChanging: false) == .switching)
  }

  @Test func theRefusalOrderIsTurnedOffThenNotLoggedInThenUsedUp() throws {
    let used = [try quota(account: "a", windows: [window("session", used: 100)])]
    let entries = AccountSwitching.entries(
      session: try session("s1"), context: try context([try account("a")], quotas: used), defaultName: "Default")
    let entry = try #require(entries.first { $0.account == "a" })
    guard case .usedUp? = AccountSwitching.refusal(entry) else {
      Issue.record("Expected used up")
      return
    }
    var off = entry
    off.disabled = true
    #expect(AccountSwitching.refusal(off) == .disabled)
  }

  @Test func theTargetsAreTheSessionWithItsDescendantsOrEveryOneOfItsAgentInTheConsole() throws {
    let all = try [
      session("root"), session("child", ["bound_to": "root"]), session("grand", ["bound_to": "child"]),
      session("other"), session("archived", status: "archived"), session("moved", ["account_id": "a"]),
      session("holding", ["switching_account": true, "bound_to": "root"]),
      session("codex", ["agent": "codex"]),
    ]
    let sessions = Dictionary(uniqueKeysWithValues: all.map { ($0.id, $0) })
    let root = try #require(sessions["root"])
    #expect(
      AccountSwitching.targets(session: root, account: "a", scope: .session, sessions: sessions).map(\.id)
        == ["root", "child", "grand"])
    #expect(
      Set(AccountSwitching.targets(session: root, account: "a", scope: .console, sessions: sessions).map(\.id))
        == ["root", "child", "grand", "other"])
  }

  @Test func aBatchHoldsEverySessionUntilItsOwnTurnIsOver() async {
    let held = HeldSessions()
    let outcome = await AccountSwitching.runBatch(
      ids: ["a", "b", "c"], title: { $0 }, skip: { $0 == "c" },
      held: { id, isHeld in await held.note(id, isHeld) },
      switchOne: { id throws(RequestError) in
        #expect(await held.current.contains(id))
        if id == "b" { throw .daemon(DaemonError(code: "session_busy", message: "busy")) }
      })
    // Every session of the batch shows as switching from the start, those waiting their turn included.
    #expect(await held.peak == 3)
    #expect(outcome.switched == 1)
    #expect(await held.current.isEmpty)
    #expect(await held.released == ["a", "b", "c"])
  }

  @Test func aBatchSkipsFinishedSessionsAndKeepsGoingAfterAFailure() async {
    let outcome = await AccountSwitching.runBatch(
      ids: ["a", "b", "c", "b", "d"], title: { "title \($0)" }, skip: { $0 == "c" },
      switchOne: { id throws(RequestError) in
        if id == "b" { throw .daemon(DaemonError(code: "session_busy", message: "busy")) }
      })
    #expect(outcome.switched == 2)
    #expect(outcome.failures.map(\.session) == ["b"])
    #expect(outcome.failures.first?.title == "title b")
  }
}

@Suite struct SessionModelTests {
  private func launch(model: String?, effort: String?, compatibility: [String: Bool] = [:]) -> ControlOutput.Launch {
    ControlOutput.Launch(model: model, effort: effort, compatibility: compatibility)
  }

  @Test func aValueThatNowEqualsTheSessionsOwnIsNotSent() {
    var picked = LaunchRules.Overrides()
    picked.model = .value("opus")
    picked.effort = .value("high")
    let edits = LaunchRules.changed(from: launch(model: "opus", effort: "low"), picked: picked)
    #expect(edits.model.isAbsent)
    #expect(edits.effort == .value("high"))
  }

  @Test func clearingASetValueChoosesTheAgentsDefaultAndClearingAnUnsetOneIsNoEdit() {
    var picked = LaunchRules.Overrides()
    picked.model = .null
    picked.effort = .null
    let edits = LaunchRules.changed(from: launch(model: "opus", effort: nil), picked: picked)
    #expect(edits.model == .null)
    #expect(edits.effort.isAbsent)
  }

  @Test func aSwitchSetBackToTheSessionsValueIsNoEditAndOneClearedIsSentAsNull() {
    var picked = LaunchRules.Overrides()
    let cleared: Bool? = nil
    picked.compatibility["a"] = .some(true)
    picked.compatibility["b"] = .some(cleared)
    let edits = LaunchRules.changed(
      from: launch(model: nil, effort: nil, compatibility: ["a": true, "b": false]), picked: picked)
    #expect(edits.compatibility.count == 1)
    #expect(edits.compatibility.keys.contains("b"))
    #expect((edits.compatibility["b"] ?? true) == nil)
  }

  @Test func theRequestOmitsWhatIsNotChanged() throws {
    var edits = LaunchRules.Overrides()
    edits.effort = .value("high")
    let body = SessionRequests.setModel(session: "s1", edits: edits, appearance: .dark)
    let data = try JSONEncoder().encode(ControlInput.Request(body: body, id: "r"))
    let sent = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    #expect(sent["type"] as? String == "set_session_model" && sent["effort"] as? String == "high")
    #expect(sent["model"] == nil)
  }

  @Test func theRequestAsksToReapplyOnlyWhenToldTo() throws {
    var edits = LaunchRules.Overrides()
    edits.model = .value("sonnet")
    func sent(_ reapply: Bool?) throws -> [String: Any] {
      let body =
        reapply.map { SessionRequests.setModel(session: "s1", edits: edits, reapply: $0, appearance: .dark) }
        ?? SessionRequests.setModel(session: "s1", edits: edits, appearance: .dark)
      let data = try JSONEncoder().encode(ControlInput.Request(body: body, id: "r"))
      return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }
    #expect(try sent(true)["reapply"] as? Bool == true)
    #expect(try sent(false)["reapply"] == nil)
    #expect(try sent(nil)["reapply"] == nil)
    #expect(try sent(true)["model"] as? String == "sonnet")
  }

  @Test func aSwitchDefaultsToItsDeclaredValueUntilStored() throws {
    let descriptor: ControlOutput.SettingDescriptor = try decoded([
      "id": "x", "kind": ["type": "switch", "default": "on"] as Fields, "exported": false, "shown_to_agents": false,
      "compatibility_with": "codex",
    ])
    #expect(LaunchRules.switchValue(descriptor, stored: nil))
    #expect(!LaunchRules.switchValue(descriptor, stored: .bool(false)))
  }
}

/// The sessions a batch holds, as the store's `queuedAccountSwitches` would.
private actor HeldSessions {
  private(set) var current: Set<String> = []
  private(set) var released: Set<String> = []
  /// The most sessions held at once.
  private(set) var peak = 0

  func note(_ id: String, _ held: Bool) {
    if held {
      current.insert(id)
      peak = max(peak, current.count)
    } else {
      current.remove(id)
      released.insert(id)
    }
  }
}
