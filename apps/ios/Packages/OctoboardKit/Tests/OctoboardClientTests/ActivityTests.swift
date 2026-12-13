import Foundation
import OctoboardProtocol
import Synchronization
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func context(
  providers: [String] = ["claude", "codex"], accounts: [ControlOutput.Account] = [], added: [String]? = nil,
  availability: [String: ControlOutput.Availability] = [:], quotas: [ControlOutput.AccountQuota] = [],
  disabledDefaults: [String] = [], order: [String: [String?]] = [:], defaultNames: [String: String] = [:]
) throws -> LaunchContext {
  LaunchContext(
    providers: try providers.map { try provider($0) }, accounts: accounts, accountOrder: order, addedAgents: added,
    availability: availability, quotas: quotas, disabledDefaults: disabledDefaults, defaultNames: defaultNames)
}

private func reading(
  _ agent: String = "claude", account: String? = nil, fetchedAt: Int = 0, email: String? = nil,
  windows: [F.Fields] = [], unavailable: String? = nil, credits: F.Fields? = nil
) throws -> ControlOutput.AccountQuota {
  try decoded([
    "agent": agent, "account": account.map { $0 as any Sendable } ?? NSNull(), "fetched_at": fetchedAt,
    "plan": NSNull(), "email": email.map { $0 as any Sendable } ?? NSNull(), "windows": windows,
    "unavailable": unavailable.map { ["code": $0, "params": F.Fields(), "message": "x"] as F.Fields } ?? NSNull(),
    "reset_credits": credits ?? NSNull(),
  ])
}

@MainActor
@Suite struct QuotaListingTests {
  @Test func listsEachPickableAgentWithItsAccountsInTheSavedOrder() throws {
    let work = try account("work")
    let home = try account("home")
    let context = try context(accounts: [work, home], order: ["claude": ["home", nil, "work"]])
    let listed = QuotaListing.listed(context, inUse: nil)
    #expect(listed.map(\.agent) == ["claude", "codex"])
    #expect(listed[0].rows.map(\.id) == ["claude:home", "claude:", "claude:work"])
  }

  @Test func anAgentThatIsNotAddedOrIsMissingHasNoTab() throws {
    let added = try context(added: ["codex"])
    #expect(QuotaListing.listed(added, inUse: nil).map(\.agent) == ["codex"])
    let missing = try context(availability: ["claude": .unavailable])
    #expect(QuotaListing.listed(missing, inUse: nil).map(\.agent) == ["codex"])
    let undetermined = try context(availability: ["claude": .notDetermined])
    #expect(QuotaListing.listed(undetermined, inUse: nil).map(\.agent) == ["claude", "codex"])
  }

  @Test func turnedOffAccountsAreLeftOutAndAnAgentWithNoneLeftHasNoTab() throws {
    let off = try account("off", agent: "codex", disabled: true)
    let context = try context(accounts: [off], disabledDefaults: ["codex"])
    let listed = QuotaListing.listed(context, inUse: nil)
    #expect(listed.map(\.agent) == ["claude"])
    #expect(listed[0].rows.map(\.id) == ["claude:"])
  }

  @Test func theAccountOfTheRunningSessionIsListedEvenWhenTurnedOff() throws {
    let off = try account("off", agent: "codex", disabled: true)
    let context = try context(accounts: [off], disabledDefaults: ["codex"])
    let listed = QuotaListing.listed(context, inUse: .init(agent: "codex", account: "off"))
    #expect(listed.map(\.agent) == ["claude", "codex"])
    #expect(listed[1].rows.map(\.id) == ["codex:off"])
    #expect(listed[1].rows[0].disabled)
  }

  @Test func onlyALiveSessionMakesItsAccountInUse() throws {
    #expect(
      QuotaListing.inUse(try session("s1", status: "working", ["account_id": "work"]))
        == .init(agent: "claude", account: "work"))
    #expect(QuotaListing.inUse(try session("s2", status: "archived", ["account_id": "work"])) == nil)
    #expect(QuotaListing.inUse(nil) == nil)
  }

  @Test func theEmptyStateSaysWhyThereIsNoTab() throws {
    #expect(QuotaListing.emptyState(try context(added: [])) == .addAgent)
    let missing: [String: ControlOutput.Availability] = ["claude": .unavailable, "codex": .unavailable]
    #expect(QuotaListing.emptyState(try context(availability: missing)) == .noAgentAvailable)
    #expect(QuotaListing.emptyState(try context()) == .noEnabledAccount)
  }

  @Test func theDefaultAccountIsNamedByTheUserOrElseTheFallback() throws {
    let context = try context(defaultNames: ["claude": "  Personal  ", "codex": "   "])
    let claude = QuotaRow(agent: "claude", account: nil, disabled: false)
    let codex = QuotaRow(agent: "codex", account: nil, disabled: false)
    #expect(QuotaListing.name(of: claude, context: context, fallback: "Default") == "Personal")
    #expect(QuotaListing.name(of: codex, context: context, fallback: "Default") == "Default")
    let named = QuotaRow(agent: "claude", account: try account("w", name: "Work"), disabled: false)
    #expect(QuotaListing.name(of: named, context: context, fallback: "Default") == "Work")
  }

  @Test func anAccountWithoutAReadingWaitsForItsFirstOneOnlyWhenTheAgentIsAvailable() throws {
    let row = QuotaRow(agent: "claude", account: nil, disabled: false)
    let available = try context(availability: ["claude": .available])
    #expect(QuotaListing.reading(of: row, context: available, sessions: []) == .loading)
    let undetermined = try context(availability: ["claude": .notDetermined])
    #expect(QuotaListing.reading(of: row, context: undetermined, sessions: []) == .none)
  }

  @Test func aTurnedOffAccountIsReadOnlyWhileASessionRunsOnIt() throws {
    let row = QuotaRow(agent: "claude", account: nil, disabled: true)
    let available = try context(availability: ["claude": .available])
    #expect(QuotaListing.reading(of: row, context: available, sessions: []) == .none)
    let live = try session("s1", status: "working")
    #expect(QuotaListing.reading(of: row, context: available, sessions: [live]) == .loading)
    let ended = try session("s2", status: "archived")
    #expect(QuotaListing.reading(of: row, context: available, sessions: [ended]) == .none)
  }

  @Test func aHeldReadingIsTheAccountsOwn() throws {
    let mine = try reading(account: "work", fetchedAt: 5)
    let other = try reading(account: nil, fetchedAt: 9)
    let context = try context(quotas: [other, mine])
    let row = QuotaRow(agent: "claude", account: try account("work"), disabled: false)
    #expect(QuotaListing.reading(of: row, context: context, sessions: []) == .read(mine))
  }
}

@Suite struct QuotaPresentationTests {
  @Test func windowsOfAnUnknownKindAreNotShownAndModelLimitsComeLast() throws {
    let windows: [ControlOutput.QuotaWindow] = try [
      decoded(window("weekly_model", used: 1)), decoded(window("future", used: 1)),
      decoded(window("weekly", used: 2)), decoded(window("session", used: 3)),
    ]
    #expect(QuotaPresentation.ordered(windows).map(\.kind.rawValue) == ["session", "weekly", "weekly_model"])
  }

  @Test func aModelsOwnWindowsShareOneRankAndKeepTheDaemonsOrder() throws {
    let windows: [ControlOutput.QuotaWindow] = try [
      decoded(window("monthly_model", used: 1)), decoded(window("weekly", used: 2)),
      decoded(window("session_model", used: 3)), decoded(window("weekly_model", used: 4)),
      decoded(window("session", used: 5)),
    ]
    #expect(
      QuotaPresentation.ordered(windows).map(\.kind.rawValue)
        == ["session", "weekly", "monthly_model", "session_model", "weekly_model"])
  }

  @Test func theSessionAndWeeklyWindowsShareAPairAndTheRestKeepTheirOwnMeter() throws {
    let windows: [ControlOutput.QuotaWindow] = try [
      decoded(window("weekly_model", used: 1)), decoded(window("weekly", used: 2)), decoded(window("session", used: 3)),
    ]
    let items = QuotaPresentation.meters(windows)
    #expect(items.count == 2)
    guard case .pair(let session, let weekly) = items[0], case .single(let model) = items[1] else {
      Issue.record("Unexpected meters \(items)")
      return
    }
    #expect(session.kind == .session && weekly.kind == .weekly && model.kind == .weeklyModel)
  }

  @Test func aWeeklyWindowWithoutAShortOneKeepsItsOwnMeter() throws {
    let windows: [ControlOutput.QuotaWindow] = try [decoded(window("weekly", used: 2))]
    #expect(QuotaPresentation.layers(windows) == nil)
    #expect(QuotaPresentation.meters(windows).count == 1)
  }

  @Test func remainingIsClampedAndFullOnceTheResetHasPassed() throws {
    let now = 1_000_000
    let used: ControlOutput.QuotaWindow = try decoded(window("session", used: 82.4, resetsAt: now + 1))
    #expect(QuotaPresentation.remainingPercent(used, now: now) == 18)
    let over: ControlOutput.QuotaWindow = try decoded(window("session", used: 130))
    #expect(QuotaPresentation.remainingPercent(over, now: now) == 0)
    let negative: ControlOutput.QuotaWindow = try decoded(window("session", used: -4))
    #expect(QuotaPresentation.remainingPercent(negative, now: now) == 100)
    let past: ControlOutput.QuotaWindow = try decoded(window("session", used: 100, resetsAt: now))
    #expect(QuotaPresentation.remainingPercent(past, now: now) == 100)
  }

  @Test func windowsAreNamedByTheProvidersOwnWords() throws {
    let session: ControlOutput.QuotaWindow = try decoded(window("session", used: 1))
    let weekly: ControlOutput.QuotaWindow = try decoded(window("weekly", used: 1))
    let model: ControlOutput.QuotaWindow = try decoded(window("weekly_model", used: 1))
    let naming = ControlOutput.QuotaWindowNaming(kinds: [], sessionWindow: .session, weeklyAllModels: true)
    let windows = [session, weekly, model]
    #expect(QuotaPresentation.label(session, naming: naming, windows: windows) == .key("quota.window.session"))
    #expect(QuotaPresentation.label(session, naming: nil, windows: windows) == .key("quota.window.fiveHour"))
    #expect(QuotaPresentation.label(weekly, naming: naming, windows: windows) == .key("quota.window.weeklyAll"))
    #expect(QuotaPresentation.label(weekly, naming: naming, windows: [weekly]) == .key("quota.window.weekly"))
    #expect(QuotaPresentation.label(model, naming: naming, windows: windows) == .key("quota.window.weekly"))
    let named: ControlOutput.QuotaWindow = try decoded(
      [
        "kind": "weekly_model", "label": "Sonnet", "used_percent": 1.0, "resets_at": NSNull(),
        "window_minutes": NSNull(),
      ])
    #expect(
      QuotaPresentation.label(named, naming: naming, windows: windows)
        == .model(key: "quota.window.weeklyModel", model: "Sonnet"))
    let credits: ControlOutput.QuotaWindow = try decoded(window("credit_period", used: 1, minutes: 30 * 24 * 60))
    #expect(QuotaPresentation.label(credits, naming: nil, windows: [credits]) == .key("quota.window.monthly"))
  }

  @Test func aModelsOwnShortAndMonthlyWindowsAreNamedAfterTheModelAndTheProvidersShortWindow() throws {
    func own(_ kind: String, _ label: String?) throws -> ControlOutput.QuotaWindow {
      try decoded(window(kind, used: 1, label: label))
    }
    let session = ControlOutput.QuotaWindowNaming(kinds: [], sessionWindow: .session, weeklyAllModels: false)
    let fiveHour = ControlOutput.QuotaWindowNaming(kinds: [], sessionWindow: .fiveHour, weeklyAllModels: false)
    let short = try own("session_model", "Gemini Models")
    #expect(
      QuotaPresentation.label(short, naming: session, windows: [short])
        == .model(key: "quota.window.sessionModel", model: "Gemini Models"))
    #expect(
      QuotaPresentation.label(short, naming: fiveHour, windows: [short])
        == .model(key: "quota.window.fiveHourModel", model: "Gemini Models"))
    #expect(
      QuotaWording.phrase(short, naming: session, windows: [short])
        == .model(key: "quota.windowPhrase.sessionModel", model: "Gemini Models"))
    #expect(
      QuotaWording.phrase(short, naming: nil, windows: [short])
        == .model(key: "quota.windowPhrase.fiveHourModel", model: "Gemini Models"))
    let monthly = try own("monthly_model", "OpenCode Go")
    #expect(
      QuotaPresentation.label(monthly, naming: nil, windows: [monthly])
        == .model(key: "quota.window.monthlyModel", model: "OpenCode Go"))
    #expect(
      QuotaWording.phrase(monthly, naming: nil, windows: [monthly])
        == .model(key: "quota.windowPhrase.monthlyModel", model: "OpenCode Go"))
    let weekly = try own("weekly_model", "Sonnet")
    #expect(
      QuotaWording.phrase(weekly, naming: nil, windows: [weekly])
        == .model(key: "quota.windowPhrase.weeklyModel", model: "Sonnet"))
    // With no model named, each reads as the plain window, an empty name included.
    let emptyShort = try own("session_model", "")
    #expect(QuotaPresentation.label(emptyShort, naming: fiveHour, windows: []) == .key("quota.window.fiveHour"))
    #expect(QuotaWording.phrase(emptyShort, naming: session, windows: []) == .key("quota.windowPhrase.session"))
    let emptyMonthly = try own("monthly_model", "")
    #expect(QuotaPresentation.label(emptyMonthly, naming: nil, windows: []) == .key("quota.window.monthly"))
    let unnamedShort = try own("session_model", nil)
    #expect(QuotaPresentation.label(unnamedShort, naming: session, windows: []) == .key("quota.window.session"))
    #expect(QuotaWording.phrase(unnamedShort, naming: nil, windows: []) == .key("quota.windowPhrase.fiveHour"))
    let unnamedMonthly = try own("monthly_model", nil)
    #expect(QuotaPresentation.label(unnamedMonthly, naming: nil, windows: []) == .key("quota.window.monthly"))
    #expect(QuotaWording.phrase(unnamedMonthly, naming: nil, windows: []) == .key("quota.windowPhrase.monthly"))
  }

  @Test func aFailedReadIsFailedWithNoWindowsAndStaleWithOldOnesAndNotLoggedInIsNeither() throws {
    let failed = try reading(unavailable: "quota_timed_out")
    #expect(QuotaPresentation.failure(failed) == .failed)
    let stale = try reading(windows: [window("session", used: 10)], unavailable: "quota_timed_out")
    #expect(QuotaPresentation.failure(stale) == .stale)
    let signedOut = try reading(unavailable: "quota_not_signed_in")
    #expect(QuotaPresentation.failure(signedOut) == nil)
    #expect(QuotaPresentation.failure(try reading(windows: [window("session", used: 10)])) == nil)
  }

  @Test func theLoginStateFollowsTheReading() throws {
    #expect(QuotaPresentation.loginState(.loading) == nil)
    #expect(QuotaPresentation.loginState(.read(try reading(unavailable: "quota_not_signed_in"))) == .notLoggedIn)
    #expect(QuotaPresentation.loginState(.read(try reading(windows: [window("session", used: 1)]))) == .loggedIn)
    #expect(QuotaPresentation.loginState(.read(try reading(email: "dev@example.com"))) == .loggedIn)
    // A reading that holds nothing is how a sign-in that cannot be told is served.
    #expect(QuotaPresentation.loginState(.read(try reading())) == nil)
    #expect(QuotaPresentation.loginState(.read(try reading(unavailable: "quota_timed_out"))) == nil)
    #expect(
      QuotaPresentation.loginState(
        .read(try reading(windows: [window("session", used: 1)], unavailable: "quota_timed_out"))) == .loggedIn)
  }

  @Test func aPlanIsShownInDisplayCase() {
    #expect(QuotaPresentation.planLabel("max") == "Max")
    #expect(QuotaPresentation.planLabel("self_serve_business") == "Self Serve Business")
    #expect(QuotaPresentation.planLabel("SuperGrok") == "SuperGrok")
  }

  @Test func aRedeemNamesTheFirstCreditNotYetExpiredElseTheFirstListed() throws {
    func credits(_ expiries: [Int?]) throws -> ControlOutput.ResetCredits {
      try decoded([
        "available_count": expiries.count,
        "credits": expiries.enumerated().map { index, expiry -> F.Fields in
          [
            "id": "c\(index)", "title": NSNull(), "description": NSNull(), "granted_at": NSNull(),
            "expires_at": expiry.map { $0 as any Sendable } ?? NSNull(),
          ]
        },
      ])
    }
    #expect(QuotaPresentation.nextResetCredit(try credits([50, 200, nil]), now: 100)?.id == "c1")
    #expect(QuotaPresentation.nextResetCredit(try credits([50, 60]), now: 100)?.id == "c0")
    #expect(QuotaPresentation.nextResetCredit(try credits([nil]), now: 100)?.id == "c0")
    let countOnly: ControlOutput.ResetCredits = try decoded(["available_count": 2, "credits": NSNull()])
    #expect(QuotaPresentation.nextResetCredit(countOnly, now: 100) == nil)
  }
}

@Suite struct ResetCreditFlowTests {
  @Test func anOutcomeThatFoundNothingEndsTheQuestionAndAnUnknownOneClaimsNothing() {
    #expect(ResetCreditFlow.next(after: .reset) == .wait)
    #expect(ResetCreditFlow.next(after: .alreadyRedeemed) == .wait)
    #expect(ResetCreditFlow.next(after: .nothingToReset) == .notice(key: "quota.resetCredits.nothingToReset"))
    #expect(ResetCreditFlow.next(after: .noCredit) == .notice(key: "quota.resetCredits.noCredit"))
    #expect(ResetCreditFlow.next(after: .unrecognized("later")) == .close)
  }

  @Test func theMetersFollowANewerReadingOrAFreshFailureOnly() throws {
    let old = try reading(fetchedAt: 10, windows: [window("session", used: 100)])
    let waiting = ResetCreditFlow.Stage.waiting(frozen: old, baseline: old)
    #expect(ResetCreditFlow.stage(waiting, reading: old) == waiting)
    #expect(ResetCreditFlow.stage(waiting, reading: nil) == waiting)
    let fresh = try reading(fetchedAt: 11, windows: [window("session", used: 0)])
    #expect(ResetCreditFlow.stage(waiting, reading: fresh) == .done(updated: true, frozen: old))
    let failed = try reading(fetchedAt: 10, windows: [window("session", used: 100)], unavailable: "quota_timed_out")
    #expect(ResetCreditFlow.stage(waiting, reading: failed) == .done(updated: false, frozen: old))
  }

  @Test func aFailureThatWasAlreadyThereIsNotTheNextReading() throws {
    let failed = try reading(fetchedAt: 10, unavailable: "quota_timed_out")
    let waiting = ResetCreditFlow.Stage.waiting(frozen: failed, baseline: failed)
    #expect(ResetCreditFlow.stage(waiting, reading: failed) == waiting)
  }

  @Test func askingAndDoneStagesIgnoreReadings() throws {
    let reading = try reading(fetchedAt: 99)
    #expect(ResetCreditFlow.stage(.ask, reading: reading) == .ask)
    #expect(ResetCreditFlow.timedOut(.ask) == .ask)
  }

  @Test func theWaitEndsWithTheOldMeters() throws {
    let old = try reading(fetchedAt: 10)
    #expect(
      ResetCreditFlow.timedOut(.waiting(frozen: old, baseline: old)) == .done(updated: false, frozen: old))
  }

  @Test func theRequestNamesTheAgentAndTheAccountOrNullForTheDefault() {
    #expect(
      ResetCreditFlow.request(agent: "codex", account: nil)
        == .useResetCredit(.init(agent: "codex", account: .null)))
    #expect(
      ResetCreditFlow.request(agent: "codex", account: "a1")
        == .useResetCredit(.init(agent: "codex", account: .value("a1"))))
  }
}

@MainActor
@Suite struct ProcessOverviewTests {
  private func store() throws -> DeviceStore {
    let store = DeviceStore()
    let snapshot = F.snapshot(
      consoles: [F.console(id: "c1", name: "Work", createdAt: 1), F.console(id: "c2", name: "Home", createdAt: 2)],
      projects: [
        F.project(id: "p1", console: "c1", name: "api"), F.project(id: "p2", console: "c2", name: "notes"),
      ],
      sessions: [
        F.session(id: "s1", console: "c1", project: "p1", title: "Fix login"),
        F.session(id: "k1", console: "c1", title: "Plan the week"),
        F.session(id: "k2", console: "c2", title: "", ["terminal_title": "zsh"]),
      ])
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
    return store
  }

  private func counts(_ entries: [F.Fields]) throws -> [ControlOutput.ProcessCount] {
    try entries.map { try decoded($0) }
  }

  @Test func rowsGroupConsoleSessionsAndProjectsKeepingTheDaemonsOrderWithinEach() throws {
    let overview = ProcessOverview(
      counts: try counts([
        ["project_id": "p2", "trees": 2, "memory_bytes": 0], ["session_id": "k2", "trees": 1, "memory_bytes": 0],
        ["project_id": "p1", "trees": 3, "memory_bytes": 0],
        ["session_id": "k1", "trees": 4, "memory_bytes": 0],
      ]), store: try store())
    #expect(overview.consoleSessions.map(\.id) == ["session:k2", "session:k1"])
    #expect(overview.projects.map(\.id) == ["project:p2", "project:p1"])
    #expect(overview.rows.map(\.id) == ["session:k2", "session:k1", "project:p2", "project:p1"])
  }

  @Test func eachRowNamesItsOwnerAndItsConsole() throws {
    let overview = ProcessOverview(
      counts: try counts([
        ["project_id": "p1", "trees": 3, "memory_bytes": 0], ["session_id": "k2", "trees": 1, "memory_bytes": 0],
      ]), store: try store())
    #expect(overview.projects.first?.title == "api")
    #expect(overview.projects.first?.console == "Work")
    #expect(overview.consoleSessions.first?.title == "zsh")
    #expect(overview.consoleSessions.first?.console == "Home")
  }

  @Test func theTotalIsTheSumOfTheRowsAndAnUnknownOwnerCountsForNothing() throws {
    let overview = ProcessOverview(
      counts: try counts([
        ["project_id": "p1", "trees": 3, "memory_bytes": 412_000_000],
        ["project_id": "gone", "trees": 5, "memory_bytes": 9_000_000],
        ["session_id": "k1", "trees": 2, "memory_bytes": 58_000_000],
        ["session_id": "ghost", "trees": 7, "memory_bytes": 7_000_000],
      ]), store: try store())
    #expect(overview.total == 5)
    #expect(overview.rows.map(\.memoryBytes) == [58_000_000, 412_000_000])
    #expect(overview.totalMemory == 470_000_000)
    #expect(overview.rows.count == 2)
    #expect(!overview.isEmpty)
  }

  @Test func noCountsOrOnlyUnknownOwnersIsEmpty() throws {
    let store = try store()
    #expect(ProcessOverview(counts: [], store: store).isEmpty)
    #expect(
      ProcessOverview(counts: try counts([["project_id": "gone", "trees": 1, "memory_bytes": 0]]), store: store).total
        == 0)
  }
}

@MainActor
@Suite struct ProcessJumpTests {
  private func navigating() throws -> (NavigationState, DeviceStore) {
    let store = DeviceStore()
    let snapshot = F.snapshot(
      consoles: [F.console(id: "c1", name: "Work", createdAt: 1), F.console(id: "c2", name: "Home", createdAt: 2)],
      projects: [F.project(id: "p1", console: "c1", name: "api"), F.project(id: "p2", console: "c2", name: "notes")],
      sessions: [
        F.session(id: "s1", console: "c1", project: "p1", title: "Fix login"),
        F.session(id: "k2", console: "c2", title: "Plan"),
      ])
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
    var state = NavigationState()
    state.select(store.sessions["s1"]!)
    return (state, store)
  }

  @Test func aProjectRowMakesItsConsoleCurrentAndFloatsItsProcessesPanelInANarrowWindow() throws {
    let (initial, store) = try navigating()
    var state = initial
    state.overlay = .sidebar
    let opened = state.openProcesses(of: .project("p2"), store: store, layout: PaneLayout(narrow: true))
    #expect(opened)
    #expect(state.consoleID == "c2")
    #expect(state.owner == .project("p2"))
    #expect(state.overlay == .panel(.processes))
    #expect(state.selectedSession == nil)
  }

  @Test func aConsoleSessionRowGivesTheRightPaneToTheSessionAndFloatsItsPanel() throws {
    let (initial, store) = try navigating()
    var state = initial
    let opened = state.openProcesses(of: .consoleSession("k2"), store: store, layout: PaneLayout(narrow: true))
    #expect(opened)
    #expect(state.consoleID == "c2")
    #expect(state.owner == .consoleSession("k2"))
    #expect(state.overlay == .panel(.processes))
    #expect(state.lastShown[.consoleSession] == .processes)
    #expect(state.selectedSession == nil)
  }

  @Test func aWideWindowAddsTheProcessesPanelToTheOwnersStackInStackingOrder() throws {
    let (initial, store) = try navigating()
    var state = initial
    let opened = state.openProcesses(of: .consoleSession("k2"), store: store, layout: PaneLayout(narrow: false))
    #expect(opened)
    #expect(state.stacks[.consoleSession] == [.report, .processes])
    #expect(state.overlay == nil)
    #expect(!state.floatingGroupRevealed)
    let floating = state.openProcesses(
      of: .project("p1"), store: store, layout: PaneLayout(narrow: false, docked: false))
    #expect(floating)
    #expect(state.stacks[.project] == [.files, .processes])
    #expect(state.floatingGroupRevealed)
    #expect(state.owner == .project("p1"))
  }

  @Test func aRowWhoseOwnerIsGoneOpensNothing() throws {
    let (initial, store) = try navigating()
    var state = initial
    let before = state
    let gone = state.openProcesses(of: .project("gone"), store: store, layout: PaneLayout(narrow: true))
    #expect(!gone)
    let ghost = state.openProcesses(of: .consoleSession("ghost"), store: store, layout: PaneLayout(narrow: false))
    #expect(!ghost)
    #expect(state == before)
  }
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct ProcessCountsModelTests {
  private func link(_ counts: @escaping @Sendable () -> String) -> ScriptedLink {
    ScriptedLink(deviceID: "d") { connection in
      connection.deliver(F.snapshot(consoles: [F.console(id: "c1", name: "Work")]))
      connection.setOnSend { request, connection in
        switch request.body {
        case .ping: connection.deliver(F.ack(id: nil))
        case .listAllProcesses:
          let reply = counts()
          connection.deliver(reply.replacingOccurrences(of: "\"ID\"", with: "\"\(request.id ?? "")\""))
        default: break
        }
      }
    }
  }

  private func connected(_ link: ScriptedLink) async -> DeviceClient {
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter())
    client.start()
    await eventually { client.state == .connected }
    return client
  }

  @Test func aReadingKeepsTheCounts() async throws {
    let client = await connected(
      link {
        F.frame([
          "type": "all_processes_listed", "id": "ID",
          "counts": [["project_id": "p1", "trees": 2, "memory_bytes": 0] as F.Fields],
        ])
      })
    let model = ProcessCountsModel()
    #expect(model.counts == nil)
    await model.refresh(client)
    #expect(model.counts?.map(\.trees) == [2])
    #expect(model.error == nil)
    client.stop()
  }

  @Test func aFailedReadingKeepsTheLastCountsAndTheNextOneClearsTheError() async throws {
    let failing = Mutex(false)
    let client = await connected(
      link {
        failing.withLock { $0 }
          ? F.error(id: "ID", code: "process_count_timed_out", message: "slow")
          : F.frame([
            "type": "all_processes_listed", "id": "ID",
            "counts": [["project_id": "p1", "trees": 2, "memory_bytes": 0] as F.Fields],
          ])
      })
    let model = ProcessCountsModel()
    await model.refresh(client)
    failing.withLock { $0 = true }
    await model.refresh(client)
    #expect(model.counts?.map(\.trees) == [2])
    #expect(model.error?.code == "process_count_timed_out")
    failing.withLock { $0 = false }
    await model.refresh(client)
    #expect(model.error == nil)
    client.stop()
  }

  @Test func nothingIsAskedWhileNotConnected() async {
    let client = DeviceClient(id: "d", name: "Mac", link: link { "" }, errors: ErrorCenter())
    let model = ProcessCountsModel()
    await model.refresh(client)
    #expect(model.counts == nil && model.error == nil)
  }
}

@Suite struct PlanQuotaTests {
  private func naming(_ creditPeriod: String?) throws -> ControlOutput.QuotaWindowNaming {
    try servedProvider("p", kinds: ["credit_period"], creditPeriod: creditPeriod).quotaWindows
  }

  private func credits(minutes: Int?) throws -> ControlOutput.QuotaWindow {
    try decoded(window("credit_period", used: 10, minutes: minutes))
  }

  @Test func aCreditPoolThatTheProviderCallsItsPlanIsNamedSo() throws {
    let window = try credits(minutes: 30 * 24 * 60)
    #expect(QuotaPresentation.label(window, naming: try naming("plan"), windows: [window]) == .key("quota.window.plan"))
    #expect(
      QuotaWording.phrase(window, naming: try naming("plan"), windows: [window]) == .key("quota.windowPhrase.plan"))
    // A native name this build does not know falls back to the period's length.
    #expect(
      QuotaPresentation.label(window, naming: try naming("cycle"), windows: [window])
        == QuotaPresentation.label(window, naming: try naming(nil), windows: [window]))
    let unknown = try credits(minutes: nil)
    #expect(
      QuotaPresentation.label(unknown, naming: try naming(nil), windows: [unknown]) == .key("quota.window.credits"))
    #expect(
      QuotaWording.phrase(unknown, naming: try naming(nil), windows: [unknown]) == .key("quota.windowPhrase.credits"))
  }

  @Test func onlyAProviderThatDeclaresAQuotaWindowHasAPlanQuota() throws {
    let providers = [try servedProvider("metered"), try servedProvider("free", kinds: [])]
    #expect(QuotaListing.hasPlanQuota(providers, agent: "metered"))
    #expect(!QuotaListing.hasPlanQuota(providers, agent: "free"))
    // A provider the daemon does not serve has none to withhold.
    #expect(QuotaListing.hasPlanQuota(providers, agent: "gone"))
  }

  private func context(
    _ providers: [ControlOutput.ProviderInfo], added: [String]? = nil,
    availability: [String: ControlOutput.Availability] = [:], quotas: [ControlOutput.AccountQuota] = []
  ) -> LaunchContext {
    LaunchContext(providers: providers, addedAgents: added, availability: availability, quotas: quotas)
  }

  @Test func anAgentWithoutAPlanQuotaHasNoTabAndIsNeverWaitedOn() throws {
    let providers = [try servedProvider("metered"), try servedProvider("free", kinds: [])]
    let available: [String: ControlOutput.Availability] = ["metered": .available, "free": .available]
    let ctx = context(providers, availability: available)
    #expect(QuotaListing.listed(ctx, inUse: nil).map(\.agent) == ["metered"])
    let row = QuotaRow(agent: "free", account: nil, disabled: false)
    #expect(QuotaListing.reading(of: row, context: ctx, sessions: []) == .none)
  }

  @Test func anAgentWithoutAPlanQuotaReadsOnlyItsSignIn() throws {
    let providers = [try servedProvider("free", kinds: [])]
    let row = QuotaRow(agent: "free", account: nil, disabled: false)
    let signedOut = try quota("free", account: nil, unavailableCode: "quota_not_signed_in")
    #expect(
      QuotaListing.reading(of: row, context: context(providers, quotas: [signedOut]), sessions: []) == .read(signedOut))
    var withEmail = try quota("free", account: nil)
    withEmail.email = "dev@example.com"
    #expect(
      QuotaListing.reading(of: row, context: context(providers, quotas: [withEmail]), sessions: []) == .read(withEmail))
    // A reading that says neither, or that failed for another reason, knows nothing of the sign-in.
    let silent = try quota("free", account: nil)
    #expect(QuotaListing.reading(of: row, context: context(providers, quotas: [silent]), sessions: []) == .none)
    let failed = try quota("free", account: nil, unavailableCode: "quota_shell_environment")
    #expect(QuotaListing.reading(of: row, context: context(providers, quotas: [failed]), sessions: []) == .none)
  }

  @Test func addedAgentsThatAllReportNoUsageSaySo() throws {
    let providers = [try servedProvider("metered"), try servedProvider("free", kinds: [])]
    #expect(
      QuotaListing.emptyState(context(providers, added: ["free"], availability: ["free": .available])) == .noReporting)
    // With an added agent that has a quota, the states say what is missing for it.
    let missing = context(
      providers, added: ["free", "metered"], availability: ["free": .available, "metered": .unavailable])
    #expect(QuotaListing.emptyState(missing) == .noAgentAvailable)
    // No added agent installed is not a matter of reporting: an agent with a quota is still to be added.
    #expect(
      QuotaListing.emptyState(context(providers, added: ["free"], availability: ["free": .unavailable]))
        == .addAgent)
  }
}

/// The window an `account_quota_exhausted` refusal names, read from its structured params as the desktop's
/// `refusedQuotaWindow` reads them.
@Suite struct RefusedQuotaWindowTests {
  private func providers() throws -> [ControlOutput.ProviderInfo] {
    try JSONDecoder().decode(
      [ControlOutput.ProviderInfo].self,
      from: JSONSerialization.data(withJSONObject: [ProtocolFixtures.provider(id: "claude", label: "Claude Code")]))
  }

  @Test func theWindowIsNamedAsItsProviderNamesItAmongTheWindowsItWasRefusedWith() throws {
    let params = [
      "agent": "Claude Code", "window_kind": "weekly", "window_minutes": "10080", "model_weekly": "true",
      "window": "weekly", "resets_at": "5000",
    ]
    let refused = try #require(QuotaWording.refusedWindow(params, providers: try providers()))
    #expect(refused.window.kind == .weekly && refused.window.windowMinutes == 10_080)
    #expect(refused.windows.map(\.kind) == [.weekly, .weeklyModel])
    #expect(refused.naming.sessionWindow == .session)
    let session = try #require(
      QuotaWording.refusedWindow(
        ["agent": "Claude Code", "window_kind": "session"], providers: try providers()))
    #expect(
      QuotaWording.phrase(session.window, naming: session.naming, windows: session.windows)
        == .key("quota.windowPhrase.session"))
  }

  @Test func aWeeklyWindowBesideAModelsOwnIsTheLimitForAllModelsWhereTheAgentSaysSo() throws {
    var fields = ProtocolFixtures.provider(id: "claude", label: "Claude Code")
    let windows: ProtocolFixtures.Fields = [
      "kinds": ["session", "weekly"], "session_window": "session", "weekly_all_models": true,
    ]
    fields["quota_windows"] = windows
    let served = try JSONDecoder().decode(
      [ControlOutput.ProviderInfo].self, from: JSONSerialization.data(withJSONObject: [fields]))
    func phrase(_ params: [String: String]) throws -> QuotaWording.Phrase? {
      let refused = try #require(QuotaWording.refusedWindow(params, providers: served))
      return QuotaWording.phrase(refused.window, naming: refused.naming, windows: refused.windows)
    }
    #expect(
      try phrase(["agent": "Claude Code", "window_kind": "weekly", "model_weekly": "true"])
        == .key("quota.windowPhrase.weeklyAll"))
    #expect(try phrase(["agent": "Claude Code", "window_kind": "weekly"]) == .key("quota.windowPhrase.weekly"))
  }

  @Test func aRefusalWithoutItsStructuredParamsOrOfAnAgentNotServedNamesNoWindow() throws {
    let served = try providers()
    #expect(QuotaWording.refusedWindow(["agent": "Claude Code", "window": "5h"], providers: served) == nil)
    #expect(QuotaWording.refusedWindow(["agent": "Other", "window_kind": "session"], providers: served) == nil)
    #expect(
      QuotaWording.refusedWindow(["agent": "Claude Code", "window_kind": "weekly_model"], providers: served) == nil)
  }
}
