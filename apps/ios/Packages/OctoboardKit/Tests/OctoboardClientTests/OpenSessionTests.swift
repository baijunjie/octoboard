import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias Fields = ProtocolFixtures.Fields
private let hour = 60 * 60 * 1000

private func context(
  accounts: [ControlOutput.Account] = [], quotas: [ControlOutput.AccountQuota] = [],
  added: [String]? = nil, availability: [String: ControlOutput.Availability] = [:], auto: Bool = false
) throws -> LaunchContext {
  LaunchContext(
    providers: [try provider("claude"), try provider("codex")], accounts: accounts, addedAgents: added,
    availability: availability, quotas: quotas, autoSelect: auto, now: 1_000)
}

private func input(_ context: LaunchContext, withProject: Bool = true, exclude: String? = nil) throws
  -> LaunchChoiceInput
{
  LaunchChoiceInput(
    workspace: try workspace(), project: withProject ? try project() : nil, exclude: exclude, context: context,
    defaultName: "Default")
}

@Suite struct OpenAccountChoiceTests {
  @Test func accountsFollowTheSavedOrderWithTheDefaultAccountWhereItWasPlaced() throws {
    let accounts = [try account("a"), try account("b"), try account("x", agent: "codex")]
    let ordered = AccountRules.ordered("claude", accounts, ["claude": ["b", nil, "gone", "b"]])
    #expect(ordered.map { $0?.id } == ["b", nil, "a"])
  }

  @Test func theSessionOpensOnTheAccountTheWorkspaceNames() throws {
    let accounts = [try account("a")]
    let workspace = try workspace(["accounts": ["claude": "a"] as Fields])
    #expect(AccountRules.inherited(workspace: workspace, project: nil, agent: "claude", accounts: accounts) == "a")
    let pinned = try project(["accounts": ["claude": ["kind": "default"] as Fields] as Fields])
    #expect(AccountRules.inherited(workspace: workspace, project: pinned, agent: "claude", accounts: accounts) == nil)
  }

  @Test func anAccountNotLoggedInIsPassedOverForTheNextUsableOne() throws {
    let accounts = [try account("a"), try account("b")]
    let readings = [try quota(account: "a", unavailableCode: "quota_not_signed_in")]
    let ctx = try context(accounts: accounts, quotas: readings)
    let groups = ctx.groups(defaultName: "Default")
    // The saved order is the default account first, then the stored ones; the workspace names "a".
    let workspace = try workspace(["accounts": ["claude": "a"] as Fields])
    let choice = AccountRules.agentOpening(
      workspace: workspace, project: nil, agent: "claude", context: ctx, groups: groups)
    #expect(choice == AccountChoice(agent: "claude", account: nil))
  }

  @Test func automaticSelectionPrefersTheSoonestWeeklyReset() throws {
    let accounts = [try account("a"), try account("b")]
    let readings = [
      try quota(account: "a", windows: [window("weekly", used: 10, resetsAt: 1_000 + 48 * hour)]),
      try quota(account: "b", windows: [window("weekly", used: 80, resetsAt: 1_000 + 10 * hour)]),
    ]
    let ctx = try context(accounts: accounts, quotas: readings, auto: true)
    let choice = AccountRules.agentOpening(
      workspace: try workspace(), project: nil, agent: "claude", context: ctx,
      groups: ctx.groups(defaultName: "Default"))
    #expect(choice.account == "b")
  }

  @Test func aRunningSessionWindowWinsAmongWeeklyResetsWithinFiveHours() throws {
    let accounts = [try account("a"), try account("b")]
    let readings = [
      try quota(account: "a", windows: [window("weekly", used: 10, resetsAt: 1_000 + 24 * hour)]),
      try quota(
        account: "b",
        windows: [
          window("weekly", used: 10, resetsAt: 1_000 + 26 * hour), window("session", used: 20, resetsAt: 1_000 + hour),
        ]),
    ]
    let ctx = try context(accounts: accounts, quotas: readings, auto: true)
    let choice = AccountRules.agentOpening(
      workspace: try workspace(), project: nil, agent: "claude", context: ctx,
      groups: ctx.groups(defaultName: "Default"))
    #expect(choice.account == "b")
  }

  @Test func withEveryAccountUsedUpTheOneThatResetsFirstIsChosen() throws {
    let accounts = [try account("a")]
    let readings = [
      try quota(account: nil, windows: [window("session", used: 100, resetsAt: 1_000 + 5 * hour)]),
      try quota(account: "a", windows: [window("session", used: 100, resetsAt: 1_000 + hour)]),
    ]
    let ctx = try context(accounts: accounts, quotas: readings, auto: true)
    let choice = AccountRules.agentOpening(
      workspace: try workspace(), project: nil, agent: "claude", context: ctx,
      groups: ctx.groups(defaultName: "Default"))
    #expect(choice.account == "a")
  }

  @Test(arguments: [false, true])
  func aNewSessionStaysOnItsAgentWithNoUsableAccountOfIt(auto: Bool) throws {
    let readings = [
      try quota(account: nil, windows: [window("session", used: 100, resetsAt: 1_000 + hour)]),
      try quota("codex", account: nil, windows: [window("session", used: 10, resetsAt: 1_000 + hour)]),
    ]
    let ctx = try context(quotas: readings, auto: auto)
    let result = LaunchChoices.resolve(LaunchPicks(), try input(ctx))
    #expect(result.choice == AccountChoice(agent: "claude", account: nil))
  }

  @Test func aModelWeeklyLimitNeverUsesAnAccountUp() throws {
    let readings = try quota(account: nil, windows: [window("weekly_model", used: 100, resetsAt: 1_000 + hour)])
    #expect(QuotaRules.exhaustedWindow(readings, now: 1_000) == nil)
  }

  @Test func aWindowWhoseResetHasPassedIsNotUsedUp() throws {
    let readings = try quota(account: nil, windows: [window("session", used: 100, resetsAt: 500)])
    #expect(QuotaRules.exhaustedWindow(readings, now: 1_000) == nil)
  }
}

@Suite struct OpenLaunchChoiceTests {
  @Test func theDialogOpensOnTheWorkspacesDefaultAgentAndItsDefaultAccount() throws {
    let result = LaunchChoices.resolve(LaunchPicks(), try input(try context()))
    #expect(result.choice == AccountChoice(agent: "claude", account: nil))
    #expect(!result.blocked)
    #expect(result.agentOptions.map(\.agent) == ["claude", "codex"])
  }

  @Test func anAgentThatIsNotAddedIsNotOffered() throws {
    let result = LaunchChoices.resolve(LaunchPicks(), try input(try context(added: ["codex"])))
    #expect(result.choice.agent == "codex")
    #expect(result.agentOptions.map(\.agent) == ["codex"])
  }

  @Test func withNoAgentAddedAndInstalledTheChoiceIsBlocked() throws {
    let ctx = try context(availability: ["claude": .unavailable, "codex": .unavailable])
    let result = LaunchChoices.resolve(LaunchPicks(), try input(ctx))
    #expect(result.blocked)
    #expect(AgentRules.noAgent(ctx) == .install)
    #expect(AgentRules.noAgent(try context(added: [], availability: ["claude": .unavailable])) == .add)
    #expect(AgentRules.noAgent(try context()) == nil)
  }

  @Test func theUsersPickStaysWhileItCanBePicked() throws {
    var picks = LaunchPicks()
    picks.pickAgent("codex")
    #expect(LaunchChoices.resolve(picks, try input(try context())).choice.agent == "codex")
    #expect(LaunchChoices.resolve(picks, try input(try context(added: ["claude"]))).choice.agent == "claude")
  }

  @Test func aPickedAccountIsRememberedPerAgent() throws {
    let accounts = [try account("a"), try account("b", agent: "codex")]
    var picks = LaunchPicks()
    picks.pick(AccountChoice(agent: "claude", account: "a"))
    picks.pickAgent("codex")
    picks.pick(AccountChoice(agent: "codex", account: "b"))
    picks.pickAgent("claude")
    #expect(LaunchChoices.resolve(picks, try input(try context(accounts: accounts))).choice.account == "a")
  }

  @Test func aUsedUpAccountKeepsNeitherASessionNorAHandoffFromSubmitting() throws {
    let readings = [try quota(account: nil, windows: [window("session", used: 100, resetsAt: 1_000 + hour)])]
    let ctx = try context(quotas: readings)
    let opened = LaunchChoices.resolve(LaunchPicks(), try input(ctx))
    #expect(opened.problem == nil)
    #expect(opened.accountEntries.first { $0.account == nil }?.exhaustedBy != nil)
    #expect(LaunchChoices.resolve(LaunchPicks(), try input(ctx, exclude: "codex")).problem == nil)
  }

  @Test func aTurnedOffAccountIsHeldOnlyWhenTheChoiceEndsOnIt() throws {
    let accounts = [try account("a", disabled: true), try account("b")]
    let result = LaunchChoices.resolve(LaunchPicks(), try input(try context(accounts: accounts)))
    #expect(!result.accountEntries.contains { $0.account == "a" })
  }

  @Test func changedValuesAreTheOnlyOnesSent() throws {
    var picks = LaunchPicks()
    picks.setModel("opus", agent: "claude")
    picks.setEffort(nil, agent: "claude")
    let result = LaunchChoices.resolve(picks, try input(try context()))
    #expect(result.overrides.model == .value("opus"))
    #expect(result.overrides.effort == .null)
    #expect(result.effective.model == "opus")
    let untouched = LaunchChoices.resolve(LaunchPicks(), try input(try context()))
    #expect(untouched.overrides.isEmpty)
  }

  @Test func theProjectsLaunchSettingsAreWhatAnUnsetPickerInherits() throws {
    let own = try project([
      "launch": [
        "claude": ["model": "sonnet", "effort": NSNull(), "compatibility": ["x": true] as Fields] as Fields
      ] as Fields
    ])
    let parent = try workspace([
      "project_session_launch": [
        "claude": ["model": "haiku", "effort": "low", "compatibility": Fields()] as Fields
      ] as Fields
    ])
    let inherited = LaunchRules.inherited(
      workspace: parent, project: own, agent: "claude", display: nil, projectSession: true)
    #expect(inherited.model == "sonnet")
    #expect(inherited.effort == "low")
    #expect(inherited.compatibility == ["x": true])
  }

  @Test func aRetiredModelSpellingReadsAsUnset() throws {
    let display = try ControlOutput.ModelDisplay(familyVersion: false, aliases: [], retired: ["best"])
    #expect(LaunchRules.shownModel(display, "best") == nil)
    #expect(LaunchRules.shownModel(display, "opus") == "opus")
  }

  @Test func effortLevelsFollowTheChosenModel() throws {
    let models: [ControlOutput.AgentModel] = [
      ControlOutput.AgentModel(id: "a", name: "A", efforts: ["low", "high"]),
      ControlOutput.AgentModel(id: "b", name: "B", efforts: []),
      ControlOutput.AgentModel(id: "c", name: "C", efforts: ["high", "max"]),
    ]
    #expect(LaunchRules.effortLevels(models, model: "a").levels == ["low", "high"])
    #expect(LaunchRules.effortLevels(models, model: "b").none)
    #expect(LaunchRules.effortLevels(models, model: nil).levels == ["low", "high", "max"])
    let options = LaunchRules.options([], current: "legacy", listed: true)
    #expect(options.map(\.value) == ["legacy"] && options[0].unlisted)
  }
}

@Suite struct OpenSessionRequestTests {
  private func json(_ body: ControlInput.RequestBody) throws -> [String: Any] {
    let data = try JSONEncoder().encode(ControlInput.Request(body: body, id: "r1"))
    return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
  }

  @Test func theDefaultAccountIsSentAsAnExplicitNull() throws {
    let body = SessionRequests.openSession(
      workspace: "c1", project: "p1", owner: "s9", resumeAgentSessionID: nil,
      choice: AccountChoice(agent: "claude", account: nil), title: "  ", defaultTitle: "api session",
      overrides: LaunchRules.Overrides(), appearance: .dark)
    let sent = try json(body)
    #expect(sent["type"] as? String == "open_session")
    #expect(sent["account"] is NSNull)
    #expect(sent["title"] as? String == "api session")
    #expect(sent["bound_to"] as? String == "s9")
    #expect(sent["model"] == nil)
    #expect(sent["terminal_appearance"] as? String == "dark")
  }

  @Test func aHubSessionIsNeverBoundAndATypedNameIsTrimmed() throws {
    var overrides = LaunchRules.Overrides()
    overrides.model = .value("opus")
    overrides.effort = .null
    let sent = try json(
      SessionRequests.openSession(
        workspace: "c1", project: nil, owner: "s9", resumeAgentSessionID: nil,
        choice: AccountChoice(agent: "codex", account: "a"), title: " Plan ", defaultTitle: "Work session",
        overrides: overrides, appearance: .light))
    #expect(sent["bound_to"] == nil && sent["project_id"] == nil)
    #expect(sent["title"] as? String == "Plan")
    #expect(sent["account"] as? String == "a")
    #expect(sent["model"] as? String == "opus")
    #expect(sent["effort"] is NSNull)
  }

  @Test func aResumedConversationCarriesItsAgentSessionID() throws {
    let sent = try json(
      SessionRequests.openSession(
        workspace: "c1", project: "p1", owner: nil, resumeAgentSessionID: ResumeConversation.exampleID,
        choice: AccountChoice(agent: "claude", account: nil), title: "", defaultTitle: "t",
        overrides: LaunchRules.Overrides(), appearance: .light))
    #expect(sent["resume_agent_session_id"] as? String == ResumeConversation.exampleID)
  }
}

@MainActor
@Suite struct OpenResumeConversationTests {
  @Test func theIDMustBeAConversationIDAsTheAgentsWriteIt() {
    #expect(ResumeConversation.idProblem("") == .required)
    #expect(ResumeConversation.idProblem("abc") == .invalid)
    #expect(ResumeConversation.idProblem(ResumeConversation.exampleID) == nil)
    #expect(ResumeConversation.idProblem(ResumeConversation.exampleID.uppercased()) == nil)
  }

  private func store(sessions: [ProtocolFixtures.Fields]) throws -> DeviceStore {
    let store = DeviceStore()
    let frame = ProtocolFixtures.snapshot(
      workspaces: [ProtocolFixtures.workspace(id: "c1", name: "Work")],
      projects: [ProtocolFixtures.project(id: "p1", workspace: "c1", name: "api")], sessions: sessions,
      providers: [ProtocolFixtures.provider(id: "claude", label: "Claude")])
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(frame.utf8)))
    return store
  }

  @Test func aHolderIsClassifiedByItsStateNow() throws {
    let store = try store(sessions: [
      ProtocolFixtures.session(id: "s1", workspace: "c1", project: "p1", title: "A", status: "archived"),
      ProtocolFixtures.session(id: "s2", workspace: "c1", project: "p1", title: "B", status: "interrupted"),
      ProtocolFixtures.session(id: "s3", workspace: "c1", project: "p1", title: "C", status: "working"),
    ])
    func target(_ id: String) -> ResumeConversation.Target? {
      ResumeConversation.resolve(.liveSession(.init(session: id)), store: store, groups: []).target
    }
    guard case .archived? = target("s1"), case .interrupted? = target("s2"), case .running(_, false)? = target("s3")
    else {
      Issue.record("Wrong classification")
      return
    }
    #expect(
      ResumeConversation.resolve(.liveSession(.init(session: "gone")), store: store, groups: []).missingSession
        == "gone")
  }

  @Test func aRecordOpensOnItsOwnAgentAndAccountWhileTheyAreOffered() throws {
    let store = try store(sessions: [])
    let ctx = try context()
    let groups = ctx.groups(defaultName: "Default")
    let found = ResumeConversation.resolve(.record(.init(agent: "claude", account: nil)), store: store, groups: groups)
    #expect(found.target == .record(agent: "claude", account: nil, accountName: "Default"))
    let gone = ResumeConversation.resolve(.record(.init(agent: "grok", account: nil)), store: store, groups: groups)
    #expect(gone.target == nil && gone.problem == .unavailable)
    #expect(ResumeConversation.resolve(.notFound, store: store, groups: groups).notFound)
  }

  @Test func aConversationHeldOutsideTheProjectNamesItsHolder() throws {
    let store = try store(sessions: [
      ProtocolFixtures.session(id: "s9", workspace: "c1", title: "Plan", status: "working")
    ])
    let found = ResumeConversation.resolve(.outsideProject(.init(session: "s9")), store: store, groups: [])
    #expect(found.problem == .heldInWorkspace(session: "Plan", workspace: "Work"))
  }
}

@MainActor
@Suite struct OwnerChoicesTests {
  private func sessions(_ rows: [ProtocolFixtures.Fields]) throws -> [String: ControlOutput.Session] {
    let store = DeviceStore()
    let frame = ProtocolFixtures.snapshot(
      workspaces: [
        ProtocolFixtures.workspace(id: "c1", name: "Work"), ProtocolFixtures.workspace(id: "c2", name: "Other"),
      ], projects: [ProtocolFixtures.project(id: "p1", workspace: "c1", name: "api")], sessions: rows)
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(frame.utf8)))
    return store.sessions
  }

  @Test func aProjectSessionMayReportToTheWorkspacesLiveHubSessionsMostRecentFirst() throws {
    let all = try sessions([
      ProtocolFixtures.session(id: "old", workspace: "c1", title: "Old", startedAt: 10),
      ProtocolFixtures.session(id: "new", workspace: "c1", title: "New", status: "working", startedAt: 30),
      ProtocolFixtures.session(id: "mid", workspace: "c1", title: "Mid", status: "waiting_user", startedAt: 20),
      // Not offered: archived, still starting, of another workspace, or a project's session.
      ProtocolFixtures.session(id: "gone", workspace: "c1", title: "Gone", status: "archived", startedAt: 40),
      ProtocolFixtures.session(id: "booting", workspace: "c1", title: "Booting", status: "starting", startedAt: 50),
      ProtocolFixtures.session(id: "elsewhere", workspace: "c2", title: "Elsewhere", startedAt: 60),
      ProtocolFixtures.session(id: "project", workspace: "c1", project: "p1", title: "Project", startedAt: 70),
    ])
    #expect(OwnerChoices.offered(all, workspace: "c1").map(\.id) == ["new", "mid", "old"])
    #expect(OwnerChoices.offered(all, workspace: "c2").map(\.id) == ["elsewhere"])
    #expect(OwnerChoices.offered(all, workspace: "none").isEmpty)
  }
}

@Suite struct SignedOutLaunchTests {
  private func input(allowSignedOut: Bool) throws -> LaunchChoiceInput {
    let ctx = LaunchContext(
      providers: [try provider("claude")], accounts: [try account("a")],
      quotas: [
        try quota(account: nil, unavailableCode: "quota_not_signed_in"),
        try quota(account: "a", unavailableCode: "quota_not_signed_in"),
      ], now: 1_000)
    return LaunchChoiceInput(
      workspace: try workspace(["accounts": ["claude": "a"] as Fields]), project: nil, allowSignedOut: allowSignedOut,
      context: ctx, defaultName: "Default")
  }

  @Test func aSessionTheUserOpensMayUseAnAccountReadAsSignedOutWithAWarning() throws {
    var picks = LaunchPicks()
    picks.pick(AccountChoice(agent: "claude", account: "a"))
    let allowed = LaunchChoices.resolve(picks, try input(allowSignedOut: true))
    #expect(allowed.choice == AccountChoice(agent: "claude", account: "a"))
    #expect(allowed.problem == nil)
    #expect(allowed.signInWarning == "a")
    let refused = LaunchChoices.resolve(picks, try input(allowSignedOut: false))
    #expect(refused.problem == .signedOut(name: "a", agent: "claude", account: "a"))
    #expect(refused.signInWarning == nil)
  }

  @Test func aTurnedOffAccountIsStillRefusedAndNotWarnedOf() throws {
    let ctx = LaunchContext(
      providers: [try provider("claude")], accounts: [try account("a", disabled: true)],
      quotas: [try quota(account: "a", unavailableCode: "quota_not_signed_in")], now: 1_000)
    let input = LaunchChoiceInput(
      workspace: try workspace(), project: nil, forced: AccountChoice(agent: "claude", account: "a"),
      allowSignedOut: true, context: ctx, defaultName: "Default")
    let resolved = LaunchChoices.resolve(LaunchPicks(), input)
    #expect(resolved.signInWarning == nil)
  }
}
