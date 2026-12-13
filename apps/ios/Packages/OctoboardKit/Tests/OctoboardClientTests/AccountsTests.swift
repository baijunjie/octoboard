import Foundation
import OctoboardProtocol
import OctoboardTransport
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func login(
  _ status: String, account: String? = nil, url: String? = nil, code: String? = nil, openedByAgent: Bool = false
) throws -> ControlOutput.AccountLogin {
  try decoded([
    "agent": "claude", "account": account.map { $0 as any Sendable } ?? NSNull(), "status": status,
    "authorization_url": url.map { $0 as any Sendable } ?? NSNull(),
    "device_code": code.map { $0 as any Sendable } ?? NSNull(), "opened_by_agent": openedByAgent, "failure": NSNull(),
  ])
}

private func cliStatus(
  installed: String?, latest: String?, method: String = "native", update: F.Fields? = nil, latestError: String? = nil
) throws -> ControlOutput.AgentCliStatus {
  try decoded([
    "agent": "claude", "installed_version": installed.map { $0 as any Sendable } ?? NSNull(), "install_method": method,
    "latest_version": latest.map { $0 as any Sendable } ?? NSNull(),
    "latest_error": latestError.map { $0 as any Sendable } ?? NSNull(), "latest_detail": NSNull(), "checked_at": 0,
    "update": update.map { $0 as any Sendable } ?? NSNull(),
  ])
}

@Suite struct AgentListTests {
  @Test func anUndecidedListShowsEveryServedAgent() throws {
    let providers = [try provider("claude"), try provider("codex")]
    #expect(AgentList.listed(added: nil, providers: providers) == ["claude", "codex"])
    #expect(AgentList.listed(added: ["codex"], providers: providers) == ["codex"])
    #expect(AgentList.listed(added: [], providers: providers).isEmpty)
  }

  @Test func anAgentMovesAStepAlongTheListUntilItsEnd() {
    let agents = ["claude", "codex", "grok"]
    #expect(AgentList.moved(agents, "grok", by: -1) == ["claude", "grok", "codex"])
    #expect(AgentList.moved(agents, "claude", by: 1) == ["codex", "claude", "grok"])
    #expect(AgentList.moved(agents, "claude", by: -1) == nil)
    #expect(AgentList.moved(agents, "grok", by: 1) == nil)
    #expect(AgentList.moved(agents, "other", by: 1) == nil)
  }

  @Test func theAddDialogOffersOnlyWhatIsInstalledAndNotAddedYet() throws {
    let providers = [try provider("claude"), try provider("codex"), try provider("grok")]
    let availability: [ControlOutput.AgentAvailability] = [
      try decoded(["agent": "claude", "availability": "available", "default_account_dir": "/h/.claude"]),
      try decoded(["agent": "codex", "availability": "available", "default_account_dir": "/h/.codex"]),
      try decoded(["agent": "grok", "availability": "unavailable", "default_account_dir": NSNull()]),
    ]
    let rows = AgentList.addRows(providers: providers, added: ["claude"], availability: availability)
    #expect(rows.map(\.status) == [.added, .installed, .notInstalled])
    #expect(rows[1].canAdd(added: ["claude"]))
    #expect(!rows[1].canAdd(added: nil))
    #expect(!rows[2].canAdd(added: ["claude"]))
    // Nothing is known of an agent whose installation is not determined yet.
    let pending = AgentList.addRows(providers: providers, added: [], availability: [])
    #expect(pending.allSatisfy { $0.status == .checking && !$0.canAdd(added: []) })
  }

  @Test func noAgentIsUsableWhenNoneIsAddedOrInstalled() throws {
    let providers = [try provider("claude"), try provider("codex")]
    let missing: [ControlOutput.AgentAvailability] = try ["claude", "codex"].map {
      try decoded(["agent": $0, "availability": "unavailable", "default_account_dir": NSNull()])
    }
    let present: [ControlOutput.AgentAvailability] = try ["claude", "codex"].map {
      try decoded(["agent": $0, "availability": "available", "default_account_dir": "/h"])
    }
    #expect(NoAgentState.reason(providers: providers, added: [], availability: present) == .add)
    #expect(NoAgentState.reason(providers: providers, added: nil, availability: missing) == .install)
    #expect(NoAgentState.reason(providers: providers, added: ["claude"], availability: present) == nil)
    // Neither before the providers are served nor while availability is not determined.
    #expect(NoAgentState.reason(providers: [], added: [], availability: []) == nil)
    #expect(NoAgentState.reason(providers: providers, added: nil, availability: []) == nil)
  }
}

@Suite struct AccountRulesTests {
  @Test func accountsMoveWithTheDefaultAccountAmongThem() {
    let order: [String?] = ["a", nil, "b"]
    #expect(AccountRequests.moved(order, nil, by: 1) == ["a", "b", nil])
    #expect(AccountRequests.moved(order, "b", by: -1) == ["a", "b", nil])
    #expect(AccountRequests.moved(order, "a", by: -1) == nil)
    #expect(AccountRequests.moved(order, "b", by: 1) == nil)
  }

  @Test func theUsersOrderListsAccountsThenWhatWasAddedSince() throws {
    let settings: ControlOutput.Settings = try decodedSettings(
      accounts: [try account("a"), try account("b"), try account("c")],
      order: ["claude": ["b", NSNull()] as [any Sendable]])
    let ordered = AccountRecords.ordered(settings, agent: "claude").map { $0?.id }
    #expect(ordered == ["b", nil, "a", "c"])
  }

  @Test func theDefaultAccountIsTurnedOffByItsAgentAndAnAccountByItsRecord() throws {
    let settings = try decodedSettings(
      accounts: [try account("a", disabled: true), try account("b")], disabledDefaults: ["claude"])
    #expect(AccountRecords.isDisabled(settings, agent: "claude", account: nil))
    #expect(!AccountRecords.isDisabled(settings, agent: "codex", account: nil))
    #expect(AccountRecords.isDisabled(settings, agent: "claude", account: "a"))
    #expect(!AccountRecords.isDisabled(settings, agent: "claude", account: "b"))
  }

  @Test func theDefaultAccountIsShownUnderTheNameTheUserGaveIt() throws {
    let settings = try decodedSettings(names: ["claude": "  Main  ", "codex": "   "])
    #expect(AccountRecords.defaultName(settings, agent: "claude", fallback: "Default") == "Main")
    #expect(AccountRecords.defaultName(settings, agent: "codex", fallback: "Default") == "Default")
    #expect(AccountRecords.isRenamed(settings, agent: "claude"))
    #expect(!AccountRecords.isRenamed(settings, agent: "codex"))
  }

  @Test func aReadingSaysWhetherTheAccountIsLoggedIn() throws {
    #expect(AccountRecords.loginState(try quota(account: nil, email: "dev@example.com")) == .loggedIn)
    #expect(AccountRecords.loginState(try quota(account: nil, windows: [window("session", used: 1)])) == .loggedIn)
    // A reading that holds nothing is how a sign-in that cannot be told is served, or holds only a window of a kind a
    // newer daemon sends.
    #expect(AccountRecords.loginState(try quota(account: nil)) == nil)
    #expect(AccountRecords.loginState(try quota(account: nil, windows: [window("future", used: 1)])) == nil)
    #expect(AccountRecords.loginState(try quota(account: nil, unavailableCode: "quota_not_signed_in")) == .notLoggedIn)
    #expect(
      AccountRecords.loginState(try quota(account: nil, unavailableCode: "quota_config_dir_missing")) == .notLoggedIn)
    // A failed reading with nothing read before says nothing; with windows read before, it is logged in.
    #expect(AccountRecords.loginState(try quota(account: nil, unavailableCode: "quota_timed_out")) == nil)
    #expect(
      AccountRecords.loginState(
        try quota(account: nil, windows: [window("session", used: 10)], unavailableCode: "quota_timed_out"))
        == .loggedIn)
    #expect(AccountRecords.loginState(nil) == nil)
    // An email counts only with no failure, and a window of a model's own kind is a known one.
    #expect(
      AccountRecords.loginState(try quota(account: nil, email: "dev@example.com", unavailableCode: "quota_timed_out"))
        == nil)
    #expect(AccountRecords.loginState(try quota(account: nil, email: "")) == nil)
    #expect(
      AccountRecords.loginState(try quota(account: nil, windows: [window("session_model", used: 1)])) == .loggedIn)
    #expect(
      AccountRecords.loginState(
        try quota(account: nil, email: "dev@example.com", unavailableCode: "quota_not_signed_in"))
        == .notLoggedIn)
  }

  @Test func aNewNameCollidesWithAnotherAccountTheDefaultOrTheReservedWord() throws {
    let accounts = [try account("a", name: "Work"), try account("b", name: "Home")]
    func collision(_ typed: String, defaultName: String? = "Default", editing: String? = nil) -> AccountForm.Collision?
    {
      AccountForm.collision(typed, agent: "claude", accounts: accounts, defaultName: defaultName, editing: editing)
    }
    #expect(collision("  work ") == .account("Work"))
    #expect(collision("Other") == nil)
    #expect(collision("default") == .defaultAccount("Default"))
    #expect(collision("Main", defaultName: "Main") == .defaultAccount("Main"))
    #expect(collision("DEFAULT", defaultName: "Main") == .reserved("DEFAULT"))
    // An account does not collide with itself, nor the default account's own name with itself.
    #expect(collision("Work", editing: "a") == nil)
    #expect(collision("Default", defaultName: nil) == nil)
    #expect(collision("home", defaultName: nil) == .account("Home"))
    // Names are not compared across agents.
    #expect(AccountForm.collision("Work", agent: "codex", accounts: accounts, defaultName: "Default") == nil)
  }

  @Test func aNewDirectoryIsNumberedPastTheOnesTaken() {
    let unix = HostPaths(home: "/home/dev", windows: false)
    #expect(AccountForm.nextConfigDir(base: "~/.claude", occupied: [], paths: unix) == "~/.claude-1")
    #expect(
      AccountForm.nextConfigDir(base: "~/.claude", occupied: ["/home/dev/.claude-1/", "~/.claude-2"], paths: unix)
        == "~/.claude-3")
    // Windows spells one place several ways.
    let windows = HostPaths(home: "C:\\Users\\Dev", windows: true)
    #expect(
      AccountForm.nextConfigDir(base: "~/.claude", occupied: ["c:/users/dev/.CLAUDE-1"], paths: windows)
        == "~/.claude-2")
  }

  @Test func aDirectoryIsAbsoluteOrStartsWithTheHome() {
    let unix = HostPaths(home: "/home/dev", windows: false)
    #expect(AccountForm.isAbsoluteOrHome("/srv/x", paths: unix))
    #expect(AccountForm.isAbsoluteOrHome(" ~/x ", paths: unix))
    #expect(!AccountForm.isAbsoluteOrHome("x/y", paths: unix))
    #expect(!AccountForm.isAbsoluteOrHome("", paths: unix))
  }

  @Test func anEditSendsOnlyWhatTheUserChangedBasedOnWhatTheFormRead() throws {
    let read = AccountForm.Draft(name: "Work", configDir: "/a")
    let versions = ["name": 3, "config_dir": 5]
    #expect(AccountForm.update(account: "a", draft: read, read: read, versions: versions) == nil)
    let renamed = AccountForm.Draft(name: "Job", configDir: "/a")
    guard
      case .updateAccount(let update)? = AccountForm.update(
        account: "a", draft: renamed, read: read, versions: versions)
    else { Issue.record("no update"); return }
    #expect(update.name == "Job")
    #expect(update.configDir == nil)
    #expect(update.baseVersions == ["name": 3])
    let both = AccountForm.Draft(name: "Job", configDir: "/b")
    guard case .updateAccount(let two)? = AccountForm.update(account: "a", draft: both, read: read, versions: versions)
    else { Issue.record("no update"); return }
    #expect(two.baseVersions == ["name": 3, "config_dir": 5])
  }

  @Test func aFieldChangedElsewhereShowsItsCurrentValueInTheForm() throws {
    var draft = AccountForm.Draft(name: "My edit", configDir: "/a")
    var read = AccountForm.Draft(name: "Work", configDir: "/a")
    var versions = ["name": 1, "config_dir": 1]
    let stored: ControlOutput.Account = try decoded([
      "id": "a", "agent": "claude", "name": "Elsewhere", "config_dir": "/a", "share_default_config": false,
      "share_default_config_incomplete": false, "disabled": false, "versions": ["name": 2, "config_dir": 2],
    ])
    let replaced = AccountForm.follow(&draft, read: &read, versions: &versions, stored: stored)
    #expect(replaced == ["name"])
    #expect(draft.name == "Elsewhere" && read.name == "Elsewhere")
    #expect(versions == ["name": 2, "config_dir": 2])
  }

  @Test func theRequestsCarryWhatTheyAreBuiltFrom() {
    #expect(AccountRequests.tagsPath("claude") == "agent_tags.claude")
    #expect(AccountRequests.tags(agent: "claude", ["a", "b"]).agentTags == ["claude": ["a", "b"]])
    #expect(
      AccountRequests.startLogin(agent: "claude", account: nil)
        == .startAccountLogin(.init(agent: "claude", account: .null)))
    #expect(
      AccountRequests.cancelLogin(agent: "claude", account: "a")
        == .cancelAccountLogin(.init(agent: "claude", account: .value("a"))))
    #expect(
      AccountRequests.setDisabled(agent: "claude", account: nil, true)
        == .setAccountDisabled(.init(agent: "claude", account: nil, disabled: true)))
    #expect(
      AccountRequests.delete(account: "a", trashDirectory: true)
        == .deleteAccount(.init(account: "a", trashDirectory: true)))
    #expect(
      AccountRequests.reorderAccounts(agent: "claude", ["a", nil])
        == .reorderAccounts(.init(agent: "claude", accounts: ["a", nil])))
    #expect(
      AccountRequests.readMcp(agent: "claude", account: nil, refresh: false)
        == .readAccountMcpInventory(.init(agent: "claude", account: .null, refresh: nil)))
    #expect(
      AccountRequests.readMcp(agent: "claude", account: "a", refresh: true)
        == .readAccountMcpInventory(.init(agent: "claude", account: .value("a"), refresh: true)))
    #expect(
      AccountRequests.mcpServerDefinition(agent: "claude", account: nil, server: "docs")
        == .readAccountMcpServer(.init(agent: "claude", account: .null, server: "docs")))
    #expect(
      AccountRequests.mcpServerDefinition(agent: "claude", account: "a", server: "docs")
        == .readAccountMcpServer(.init(agent: "claude", account: .value("a"), server: "docs")))
  }

  @Test func theTagsOnOfferAreTheDistinctOnesAcrossTheAgents() {
    #expect(TagVocabulary.offered([["UI", "review"], ["ui", "Docs"]]) == ["Docs", "review", "UI"])
  }
}

@Suite struct LoginPresentationTests {
  @Test func aFlowThatNeedsABrowserOpensItsPageOnThePhoneOnce() throws {
    let step = LoginPresentation.step(try login("waiting", url: "https://auth.example/x"))
    #expect(LoginPresentation.pageToOpen(step, startedHere: true) == URL(string: "https://auth.example/x"))
    // A login another client started is left to that client.
    #expect(LoginPresentation.pageToOpen(step, startedHere: false) == nil)
    #expect(LoginPresentation.pageToReopen(step) == URL(string: "https://auth.example/x"))
  }

  @Test func aFlowTheAgentOpensOnTheHostIsOnlyOfferedAgainBesideItsCode() throws {
    let step = LoginPresentation.step(
      try login("waiting", url: "https://auth.example/d", code: "AB-12", openedByAgent: true))
    #expect(LoginPresentation.pageToOpen(step, startedHere: true) == nil)
    #expect(LoginPresentation.pageToReopen(step) == URL(string: "https://auth.example/d"))
    guard case .waiting(let code, _, let openedByHost) = step else { Issue.record("not waiting"); return }
    #expect(code == "AB-12" && openedByHost)
  }

  @Test func aLoginWithNoPageYetOffersNothingToOpen() throws {
    let step = LoginPresentation.step(try login("waiting"))
    #expect(LoginPresentation.pageToOpen(step, startedHere: true) == nil)
    #expect(LoginPresentation.pageToReopen(step) == nil)
    #expect(LoginPresentation.step(nil) == .starting)
  }

  @Test func theScreenClosesOnlyForAnEndNothingMoreCanBeSaidOf() throws {
    #expect(LoginPresentation.closesScreen(LoginPresentation.step(try login("succeeded"))))
    #expect(LoginPresentation.closesScreen(LoginPresentation.step(try login("cancelled"))))
    #expect(LoginPresentation.closesScreen(LoginPresentation.step(try login("from_the_future"))))
    #expect(!LoginPresentation.closesScreen(LoginPresentation.step(try login("failed"))))
    #expect(!LoginPresentation.closesScreen(LoginPresentation.step(try login("timed_out"))))
    #expect(!LoginPresentation.closesScreen(LoginPresentation.step(try login("waiting"))))
    let starting = try login("starting")
    let waiting = try login("waiting")
    let failed = try login("failed")
    #expect(AccountRecords.isActive(starting) && AccountRecords.isActive(waiting))
    #expect(!AccountRecords.isActive(failed) && !AccountRecords.isActive(nil))
  }
}

@Suite struct CliVersionTests {
  @Test func versionsAreComparedNumberByNumber() {
    #expect(CliVersion.isNewer("2.1.10", than: "2.1.9") == true)
    #expect(CliVersion.isNewer("rust-v0.5.1", than: "0.5.1") == false)
    #expect(CliVersion.isNewer("1.0.0", than: "2.0.0") == false)
    #expect(CliVersion.isNewer("latest", than: "1.0.0") == nil)
  }

  @Test func anUpdateIsWaitingWhenANewerVersionIsKnownAndTheMethodUpdatesIt() throws {
    #expect(CliVersion.hasUpdate(try cliStatus(installed: "1.0.0", latest: "1.0.1")))
    #expect(!CliVersion.hasUpdate(try cliStatus(installed: "1.0.1", latest: "1.0.1")))
    #expect(!CliVersion.hasUpdate(try cliStatus(installed: "1.0.0", latest: "1.0.1", method: "unknown")))
    #expect(!CliVersion.hasUpdate(try cliStatus(installed: nil, latest: "1.0.1")))
    #expect(!CliVersion.hasUpdate(nil))
  }

  @Test func theRowSaysWhereTheVersionStands() throws {
    #expect(CliVersion.sentence(nil, running: false) == .checking)
    #expect(CliVersion.sentence(try cliStatus(installed: "1.0.0", latest: nil), running: true) == .updating)
    #expect(CliVersion.sentence(try cliStatus(installed: nil, latest: "1.0.0"), running: false) == .unreadable)
    #expect(
      CliVersion.sentence(try cliStatus(installed: "1.0.0", latest: "1.1.0"), running: false)
        == .available(version: "1.0.0", latest: "1.1.0"))
    #expect(
      CliVersion.sentence(try cliStatus(installed: "1.1.0", latest: "1.1.0"), running: false)
        == .upToDate(version: "1.1.0"))
    #expect(
      CliVersion.sentence(try cliStatus(installed: "1.1.0", latest: nil), running: false)
        == .installed(version: "1.1.0"))
  }

  @Test func updateIsOfferedUnlessTheMethodCannotOrTheCliIsCurrent() throws {
    #expect(CliVersion.canUpdate(try cliStatus(installed: "1.0.0", latest: "1.1.0"), running: false))
    #expect(CliVersion.canUpdate(try cliStatus(installed: "1.0.0", latest: nil), running: false))
    #expect(!CliVersion.canUpdate(try cliStatus(installed: "1.1.0", latest: "1.1.0"), running: false))
    #expect(
      !CliVersion.canUpdate(try cliStatus(installed: "1.0.0", latest: "1.1.0", method: "unknown"), running: false))
    #expect(CliVersion.canUpdate(try cliStatus(installed: "1.1.0", latest: "1.1.0"), running: true))
  }

  @Test func anUpdateThisDeviceAskedForRunsUntilTheRecordMovesOn() throws {
    let before = try cliStatus(installed: "1.0.0", latest: "1.1.0")
    let asked = CliVersion.Asked(from: nil)
    #expect(CliVersion.isRunning(before, asked: asked))
    let started = try cliStatus(
      installed: "1.0.0", latest: "1.1.0",
      update: ["state": "running", "started_at": 10, "finished_at": NSNull(), "error": NSNull(), "detail": NSNull()])
    #expect(CliVersion.isRunning(started, asked: nil))
    let ended = try cliStatus(
      installed: "1.1.0", latest: "1.1.0",
      update: ["state": "succeeded", "started_at": 10, "finished_at": 20, "error": NSNull(), "detail": NSNull()])
    #expect(!CliVersion.isRunning(ended, asked: asked))
    #expect(CliVersion.isRunning(ended, asked: CliVersion.Asked(from: 10)))
  }

  @Test func theRowMarksALookupThatFailedAndAnUpdateThatFailedWhileNotCurrent() throws {
    let failed: F.Fields = [
      "state": "failed", "started_at": 1, "finished_at": 2, "error": "agent_cli_update_failed",
      "detail": "npm exited 1",
    ]
    let status = try cliStatus(installed: "1.0.0", latest: nil, update: failed, latestError: "agent_cli_latest_failed")
    #expect(
      CliVersion.problems(status) == [
        .init(code: "agent_cli_latest_failed", detail: nil),
        .init(code: "agent_cli_update_failed", detail: "npm exited 1"),
      ])
    // Once the CLI is current, the failure of an old update is no longer the row's business.
    #expect(CliVersion.problems(try cliStatus(installed: "1.1.0", latest: "1.1.0", update: failed)).isEmpty)
  }
}

@Suite struct AccountRemovalTests {
  @Test func theDirectoryIsRefusedForTheReasonTheInspectionNames() throws {
    func outcome(_ fields: F.Fields) throws -> ControlOutput.AccountTrashOutcome { try decoded(fields) }
    #expect(AccountRemoval.refusal(try outcome(["status": "ok"])) == nil)
    #expect(AccountRemoval.refusal(try outcome(["status": "missing"])) == nil)
    #expect(AccountRemoval.refusal(try outcome(["status": "undecided"])) == nil)
    #expect(AccountRemoval.refusal(try outcome(["status": "protected"])) == .protected)
    #expect(
      AccountRemoval.refusal(try outcome(["status": "shared", "kind": "account", "name": "Work", "agent": "claude"]))
        == .sharedAccount(agent: "claude", name: "Work"))
    #expect(
      AccountRemoval.refusal(try outcome(["status": "shared", "kind": "project", "name": "api"]))
        == .sharedProject(name: "api"))
    #expect(
      AccountRemoval.refusal(try outcome(["status": "shared", "kind": "default_account", "agent": "codex"]))
        == .sharedDefaultAccount(agent: "codex"))
    #expect(AccountRemoval.refusal(try outcome(["status": "shared", "kind": "from_the_future"])) == .sharedOther)
    #expect(AccountRemoval.refusal(try outcome(["status": "unlookable", "cause": "unreadable"])) == .unreadable)
    #expect(AccountRemoval.refusal(try outcome(["status": "unlookable", "cause": "other_unlooked"])) == .otherUnlooked)
    #expect(AccountRemoval.refusal(try outcome(["status": "unlookable"])) == .unlookable)
    #expect(AccountRemoval.refusal(nil) == nil)
  }

  @Test func theInspectionIsAskedAgainOnlyAfterARefusalTheDirectoryDecides() {
    #expect(AccountRemoval.asksAgain(DaemonError(code: "account_directory_shared", message: "")))
    #expect(
      AccountRemoval.asksAgain(
        DaemonError(code: "account_directory_trash_failed", params: ["cause": "other"], message: "")))
    #expect(
      !AccountRemoval.asksAgain(
        DaemonError(code: "account_directory_trash_failed", params: ["cause": "signing_in"], message: "")))
    #expect(!AccountRemoval.asksAgain(DaemonError(code: "account_has_running_sessions", message: "")))
  }

  @Test @MainActor func theSessionsThatRunOnTheDirectoryBlockTheRemoval() throws {
    let target = try account("a")
    let store = DeviceStore()
    store.replace(
      with: try decoded(
        F.merged(
          try rawSnapshot(),
          [
            "sessions": [
              F.session(
                id: "s1", console: "c1", project: nil, title: "by id", status: "working", startedAt: 2,
                ["account_id": "a"]),
              F.session(
                id: "s2", console: "c1", project: nil, title: "by dir", status: "idle", startedAt: 1,
                ["config_dir": "/home/dev/.a"]),
              F.session(
                id: "s3", console: "c1", project: nil, title: "archived", status: "archived", startedAt: 3,
                ["account_id": "a"]),
              F.session(
                id: "s4", console: "c1", project: nil, title: "other agent", status: "idle", startedAt: 4,
                ["account_id": "a", "agent": "codex"]),
              F.session(
                id: "s5", console: "c1", project: nil, title: "other account", status: "idle", startedAt: 5,
                ["account_id": "b"]),
            ]
          ])))
    #expect(AccountRemoval.running(of: target, in: store).map(\.id) == ["s2", "s1"])
  }

  @Test func theHostSpeaksItsOwnWordForTheTrash() throws {
    let windows: ControlOutput.HostInfo = try decoded([
      "os": "windows", "path_style": "windows", "file_links": true, "trash": "recycle_bin", "settings": "settings",
      "keep_awake": false, "application": true, "export_projects": true,
    ])
    #expect(AccountRemoval.hostWord(windows) == "recycleBin")
    #expect(AccountRemoval.hostWord(nil) == "trash")
  }
}

@Suite struct AccountSharingStateTests {
  private func state(
    shared: Bool = false, incomplete: Bool = false, record: F.Fields? = nil, hostCanLink: Bool = true,
    busy: Bool = false
  ) throws -> AccountSharingState {
    let account: ControlOutput.Account = try decoded([
      "id": "a", "agent": "claude", "name": "a", "config_dir": "/a", "share_default_config": shared,
      "share_default_config_incomplete": incomplete, "disabled": false, "versions": F.Fields(),
    ])
    let sharing: ControlOutput.AccountSharing? = try record.map { try decoded(F.merged(["account": "a"], $0)) }
    return AccountSharingState(account: account, record: sharing, hostCanLink: hostCanLink, busy: busy)
  }

  @Test func theSwitchIsFreeUnlessSomethingHoldsIt() throws {
    #expect(try !state().isLocked)
    #expect(try state(busy: true).isLocked)
    #expect(try state(record: ["in_use": ["sessions": 2, "signing_in": false] as F.Fields]).isLocked)
    #expect(try state(record: ["in_use": ["sessions": 0, "signing_in": true] as F.Fields]).isLocked)
    // Nothing is held while no session works and no sign-in runs.
    #expect(try !state(record: ["in_use": ["sessions": 0, "signing_in": false] as F.Fields]).isLocked)
    #expect(
      try state(record: [
        "progress": ["share": true, "phase": "changing", "done": 1, "total": 4, "item": "x"] as F.Fields
      ]).isLocked)
  }

  @Test func aHostThatCannotLinkOnlyRefusesTurningSharingOn() throws {
    #expect(try state(hostCanLink: false).isLocked)
    #expect(try !state(shared: true, hostCanLink: false).isLocked)
  }

  @Test func aChangeThatDidNotFinishShowsThePositionItHadBefore() throws {
    #expect(try state(shared: true, incomplete: true).shown == false)
    #expect(try state(shared: false, incomplete: true).shown == true)
    // Once asked again, the recorded choice shows.
    #expect(try state(shared: true, incomplete: true, busy: true).shown == true)
    // A moved default directory cannot be mended by asking again.
    let moved = try state(
      shared: true, incomplete: true,
      record: ["failure": ["share": true, "cause": "default_moved", "items": [F.Fields](), "detail": "x"] as F.Fields])
    #expect(moved.defaultMoved && moved.shown == true)
    #expect(try state(shared: true).isUnfinished == false)
  }
}

@MainActor
@Suite struct ErrorRemedyTests {
  @Test func theRemediesTheDesktopGivesAControlOfferOne() {
    for recovery in ["account", "accountDisabled", "accountNotSignedIn", "resetCreditLogin", "addedAgents"] {
      #expect(ErrorRemedy.of(recovery: recovery) == .manageAccounts, "\(recovery)")
    }
    #expect(ErrorRemedy.of(recovery: "agentNotAdded") == .addAgent)
    #expect(ErrorRemedy.of(recovery: "installGit") == .downloadGit)
    #expect(ErrorRemedy.of(recovery: "installGitNoRetry") == .downloadGit)
    #expect(ErrorRemedy.of(recovery: "changeModelSetting") == .changeModel)
    #expect(ErrorRemedy.of(recovery: "modelChange") == .changeModel)
    for recovery in ["refresh", "none", ""] {
      #expect(ErrorRemedy.of(recovery: recovery) == nil, "\(recovery)")
    }
    // As the desktop's kinds: Settings and Change model are done on a device, Download Git is a link out.
    #expect(ErrorRemedy.addAgent == .device(.settings(SettingsRequest(addAgent: true))))
    #expect(ErrorRemedy.manageAccounts == .device(.settings(SettingsRequest(addAgent: false))))
    #expect(ErrorRemedy.changeModel == .device(.sessionModel))
    #expect(ErrorRemedy.downloadGit == .link(.downloadGit))
    #expect(LinkRemedy.downloadGit.url == GitRetry.downloadURL)
  }

  @Test func pressingTheButtonOpensThatDevicesSettings() {
    let devices = ConnectedDevices()
    let link = ScriptedLink(deviceID: "laptop") { connection in connection.deliver(F.snapshot()) }
    let other = ScriptedLink(deviceID: "server") { connection in connection.deliver(F.snapshot()) }
    let client = devices.add(id: "laptop", name: "Laptop", link: link)
    devices.add(id: "server", name: "Server", link: other)
    devices.selectedID = "server"
    devices.errors.recoveryOf = { $0.error.code == "agent_not_added" ? "agentNotAdded" : nil }
    client.report(DaemonError(code: "agent_not_added", message: "x"), title: nil)
    #expect(devices.errors.currentRemedy == .addAgent)
    devices.errors.performCurrentRemedy()
    #expect(client.settingsRequest == SettingsRequest(addAgent: true))
    #expect(devices.selectedID == "laptop")
  }

  @Test func aFailureWithNoRemedyOrNoDeviceOffersNone() {
    let errors = ErrorCenter()
    errors.recoveryOf = { $0.error.code == "unknown_account" ? "account" : "refresh" }
    errors.present(PresentedError(device: "d", title: nil, error: DaemonError(code: "unknown_account", message: "")))
    #expect(errors.currentRemedy == nil)
    errors.dismissCurrent()
    errors.present(
      PresentedError(device: "d", title: nil, error: DaemonError(code: "write_conflict", message: ""), deviceID: "d"))
    #expect(errors.currentRemedy == nil)
  }

  @Test func downloadGitIsALinkThatNeedsNoDevice() {
    let errors = ErrorCenter()
    errors.recoveryOf = { _ in "installGit" }
    var done: [DeviceRemedy] = []
    errors.onRemedy = { _, remedy in done.append(remedy) }
    let error = DaemonError(code: "binary_not_found", params: ["binary": "git"], message: "x")
    errors.present(PresentedError(device: "d", title: nil, error: error))
    #expect(errors.currentRemedy == .downloadGit)
    // The interface opens the page; nothing is done on a device.
    errors.performCurrentRemedy()
    #expect(done.isEmpty)
  }

  @Test func downloadGitLeavesTheDevicesSettingsAlone() {
    let devices = ConnectedDevices()
    let client = devices.add(id: "laptop", name: "Laptop", link: ScriptedLink(deviceID: "laptop") { _ in })
    devices.errors.recoveryOf = { _ in "installGit" }
    client.report(DaemonError(code: "binary_not_found", params: ["binary": "git"], message: "x"), title: nil)
    #expect(devices.errors.currentRemedy == .downloadGit)
    devices.errors.performCurrentRemedy()
    #expect(client.settingsRequest == nil)
    #expect(client.modelChangeRequest == nil)
  }

  @Test func changeModelIsOfferedForASessionTheDeviceHoldsWithAKnownStatus() async {
    let snapshot = F.snapshot(
      consoles: [F.console(id: "c1", name: "Main")],
      sessions: [
        F.session(id: "s1", console: "c1", title: "Known"),
        F.session(id: "s2", console: "c1", title: "Newer", status: "a_status_from_a_newer_daemon"),
      ])
    let devices = ConnectedDevices()
    let client = devices.add(
      id: "d", name: "Mac", link: ScriptedLink(deviceID: "d") { $0.deliver(snapshot) }, heartbeat: .idle)
    await eventually { client.store.hasSnapshot }
    devices.errors.recoveryOf = { _ in "modelChange" }
    let failure = DaemonError(code: "model_change_did_not_come_up", message: "x")

    // With no session there is nothing to change the model of.
    client.report(failure, title: nil)
    #expect(devices.errors.currentRemedy == nil)
    devices.errors.dismissCurrent()
    // A session whose status this build does not know, and one the device no longer holds, offer none either.
    client.report(failure, title: nil, session: "s2")
    #expect(devices.errors.currentRemedy == nil)
    devices.errors.dismissCurrent()
    client.report(failure, title: nil, session: "gone")
    #expect(devices.errors.currentRemedy == nil)
    devices.errors.dismissCurrent()

    client.report(failure, title: nil, session: "s1")
    #expect(devices.errors.currentRemedy == .changeModel)
    devices.errors.performCurrentRemedy()
    #expect(client.modelChangeRequest == "s1")
    #expect(client.settingsRequest == nil)
  }
}

@Suite struct ProviderSettingsTests {
  private func descriptor(_ kind: F.Fields) throws -> ControlOutput.SettingDescriptor {
    try decoded(["id": "s", "kind": kind, "exported": true, "shown_to_agents": false, "compatibility_with": NSNull()])
  }

  @Test func aSwitchShowsTheUsersChoiceElseItsDefault() throws {
    let on = try descriptor(["type": "switch", "default": "on"])
    let off = try descriptor(["type": "switch", "default": "off"])
    #expect(ProviderSettings.switchValue(on, stored: nil))
    #expect(!ProviderSettings.switchValue(off, stored: nil))
    #expect(!ProviderSettings.switchValue(on, stored: .bool(false)))
    #expect(ProviderSettings.switchValue(off, stored: .bool(true)))
  }

  @Test func aChoiceFollowsEachAccountWhileUnset() {
    #expect(ProviderSettings.choiceValue(nil) == nil)
    #expect(ProviderSettings.choiceValue(.string("auto")) == "auto")
    #expect(ProviderSettings.choiceValue(.bool(true)) == nil)
  }

  @Test func aSettingNoMessageWordsIsReadFromItsId() {
    #expect(ProviderSettings.words("read_only") == "Read only")
    #expect(
      ProviderSettings.messageKey(agent: "claude", setting: "approval_mode", "choice.x")
        == "provider.claude.setting.approval_mode.choice.x")
  }

  @Test func aProviderMessageShowsOnlyAsTheTableHoldsItWithNoArgumentToFill() {
    #expect(ProviderSettings.needsNoArguments("Trusting lets this project's rules take effect."))
    #expect(!ProviderSettings.needsNoArguments("Trusting lets %1$@ load this project's configuration."))
  }
}

private func rawSnapshot() throws -> F.Fields {
  let data = Data(F.snapshot(consoles: [F.console(id: "c1", name: "Work")]).utf8)
  return try #require(try JSONSerialization.jsonObject(with: data) as? F.Fields)
}

/// Settings as the daemon sends them, with the fields a test sets written over the smallest the schema accepts.
private func decodedSettings(
  accounts: [ControlOutput.Account] = [], order: F.Fields = [:], disabledDefaults: [String] = [],
  names: [String: String] = [:]
) throws -> ControlOutput.Settings {
  let base = try #require(rawSnapshot()["settings"] as? F.Fields)
  let encoded: [any Sendable] = try accounts.map {
    try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode($0)) as? F.Fields)
  }
  return try decoded(
    F.merged(
      base,
      [
        "accounts": encoded, "account_order": order, "disabled_default_accounts": disabledDefaults,
        "default_account_names": names,
      ]))
}
