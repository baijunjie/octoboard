import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func settingsProject(_ fields: F.Fields = [:]) throws -> ControlOutput.Project {
  try JSONDecoder().decode(
    ControlOutput.Project.self, from: Data(F.frame(F.project(id: "p1", workspace: "c1", name: "api", fields)).utf8))
}

private func update(_ body: ControlInput.RequestBody?) -> ControlInput.RequestBody.UpdateProject? {
  if case .updateProject(let update)? = body { return update }
  Issue.record("no update")
  return nil
}

@Suite struct ProjectDialogSettingsTests {
  private let versions: F.Fields = [
    "name": 1, "accounts.claude": 2, "launch.claude.model": 3, "launch.claude.effort": 4,
    "launch.claude.compatibility.fable": 5, "git_workflow.development": 6, "git_workflow.delivery": 7,
  ]

  @Test func theFormReadsWhatTheProjectHoldsForEachAgent() throws {
    let stored = try settingsProject([
      "accounts": ["claude": ["kind": "account", "id": "work"] as F.Fields, "codex": ["kind": "default"] as F.Fields]
        as F.Fields,
      "launch": [
        "claude": ["model": "opus", "effort": "high", "compatibility": ["fable": true] as F.Fields] as F.Fields
      ],
      "git_workflow": ["development": "branch", "delivery": NSNull()] as F.Fields,
    ])
    let draft = ProjectDraft(editing: stored)
    #expect(ProjectAccounts.account(draft.accounts, "claude") == .account(.init(id: "work")))
    #expect(ProjectAccounts.account(draft.accounts, "codex") == .default)
    #expect(ProjectAccounts.account(draft.accounts, "grok") == .inherit)
    #expect(AgentLaunches.launch(draft.launch, "claude").model == "opus")
    #expect(AgentLaunches.launch(draft.launch, "grok") == LaunchRules.none)
    #expect(draft.gitWorkflow.development == .branch)
  }

  @Test func theUpdateCarriesOnlyTheChangedAgentFieldsWithTheirVersions() throws {
    let stored = try settingsProject(["versions": versions])
    let read = ProjectDraft(editing: stored)
    var draft = read
    draft.accounts["claude"] = .account(.init(id: "work"))
    AgentLaunches.setModel(&draft.launch, agent: "claude", "opus")
    AgentLaunches.setSwitch(&draft.launch, agent: "claude", setting: "fable", true)
    draft.gitWorkflow.development = .branch
    guard
      let sent = update(ProjectForm.updateRequest(draft, read: read, project: "p1", versions: stored.versions))
    else { return }
    #expect(sent.accounts?["claude"] == .some(.account(.init(id: "work"))))
    #expect(sent.launch?["claude"]?.model == .value("opus"))
    #expect(sent.launch?["claude"]?.effort.isAbsent == true)
    #expect(sent.launch?["claude"]?.compatibility == ["fable": true])
    #expect(sent.gitWorkflow?.development == .value(.branch))
    #expect(sent.gitWorkflow?.delivery.isAbsent == true)
    #expect(
      sent.baseVersions == [
        "accounts.claude": 2, "launch.claude.model": 3, "launch.claude.compatibility.fable": 5,
        "git_workflow.development": 6,
      ])
  }

  @Test func goingBackToUnsetIsAnExplicitNull() throws {
    let stored = try settingsProject([
      "accounts": ["claude": ["kind": "default"]],
      "launch": ["claude": ["model": "opus", "compatibility": ["fable": true] as F.Fields] as F.Fields],
      "git_workflow": ["delivery": "merge"], "versions": versions,
    ])
    let read = ProjectDraft(editing: stored)
    var draft = read
    draft.accounts["claude"] = .inherit
    AgentLaunches.setModel(&draft.launch, agent: "claude", nil)
    AgentLaunches.setSwitch(&draft.launch, agent: "claude", setting: "fable", nil)
    draft.gitWorkflow.delivery = nil
    guard
      let sent = update(ProjectForm.updateRequest(draft, read: read, project: "p1", versions: stored.versions))
    else { return }
    // An agent whose account goes back to inheriting is present with a null value, not left out.
    #expect(sent.accounts?.keys.contains("claude") == true)
    #expect(sent.accounts?["claude"] == .some(nil))
    if case .null? = sent.launch?["claude"]?.model {} else { Issue.record("model should be null") }
    #expect(sent.launch?["claude"]?.compatibility?.keys.contains("fable") == true)
    #expect(sent.launch?["claude"]?.compatibility?["fable"] == .some(nil))
    if case .null? = sent.gitWorkflow?.delivery {} else { Issue.record("delivery should be null") }
  }

  @Test func theAddRequestSendsOnlyWhatIsSet() {
    var draft = ProjectDraft(directory: "/a")
    draft.agent = .agent("claude")
    guard case .addProject(let bare) = ProjectForm.addRequest(draft, workspace: "c1") else { return }
    #expect(bare.accounts == nil)
    #expect(bare.launch == nil)
    if case .absent = bare.gitWorkflow {} else { Issue.record("no workflow expected") }
    draft.accounts["claude"] = .default
    draft.accounts["codex"] = .inherit
    AgentLaunches.setEffort(&draft.launch, agent: "claude", "high")
    draft.gitWorkflow.revertGate = true
    guard case .addProject(let add) = ProjectForm.addRequest(draft, workspace: "c1") else { return }
    #expect(add.accounts?.count == 1)
    #expect(add.accounts?["claude"] == .some(.default))
    #expect(add.launch?["claude"]?.effort == .value("high"))
    #expect(add.launch?["claude"]?.model.isAbsent == true)
    guard case .value(let workflow) = add.gitWorkflow else {
      Issue.record("workflow expected")
      return
    }
    #expect(workflow.revertGate == .value(true))
    #expect(workflow.development.isAbsent)
  }

  @Test func detectFromFilesSendsNoAccountOrLaunchButKeepsTheGitWorkflow() {
    var draft = ProjectDraft(source: .parent, directory: "~/code")
    draft.changeSource(.parent)
    draft.accounts["claude"] = .default
    AgentLaunches.setModel(&draft.launch, agent: "claude", "opus")
    draft.gitWorkflow.development = .worktree
    guard case .addProject(let add) = ProjectForm.addRequest(draft, workspace: "c1") else { return }
    #expect(add.accounts == nil)
    #expect(add.launch == nil)
    if case .value = add.gitWorkflow {} else { Issue.record("workflow expected") }
  }

  @Test func gitWorkflowItemsKnowTheirPaths() {
    #expect(GitWorkflowItem.allCases.map(\.path).contains("git_workflow.squash_before_delivery"))
    var override = ControlOutput.GitWorkflowOverride()
    override.set(.revertGate, .flag(true))
    #expect(override.value(.revertGate) == .flag(true))
    #expect(override.value(.development) == .development(nil))
  }
}

@Suite struct AccountPickersTests {
  @Test func aTurnedOffAccountIsOfferedOnlyWhileAFormHoldsIt() {
    func entry(_ id: String?, off: Bool) -> ChoiceEntry {
      ChoiceEntry(
        agent: "claude", account: id, name: id ?? "Default", quota: nil, exhaustedBy: nil, changingSharing: false,
        signedOut: false, disabled: off)
    }
    let entries = [entry(nil, off: false), entry("a", off: true), entry("b", off: true)]
    let offered = AccountPickers.offers(entries, key: AccountPickers.projectKey, kept: ["account:b"])
    #expect(offered.map(\.key) == ["default", "account:b"])
    #expect(offered.last?.off == true)
  }

  @Test func aProjectAccountIsKeyedSoNoStateIsTakenForAnother() {
    #expect(AccountPickers.projectKey(.inherit) == "")
    #expect(AccountPickers.projectKey(.default) == "default")
    #expect(AccountPickers.projectKey(.account(.init(id: "x"))) == "account:x")
    #expect(AccountPickers.projectAccount(key: "account:x") == .account(.init(id: "x")))
    #expect(AccountPickers.projectAccount(key: "default") == .default)
    #expect(AccountPickers.projectAccount(key: "") == .inherit)
  }

  @Test func theDefaultAccountEndsTheChainAndInheritingTakesTheWorkspaces() {
    #expect(AccountPickers.resolved(.default, workspaceAccount: "c") == nil)
    #expect(AccountPickers.resolved(.account(.init(id: "p")), workspaceAccount: "c") == "p")
    #expect(AccountPickers.resolved(.inherit, workspaceAccount: "c") == "c")
  }

  @Test func anAccountThatIsNoLongerStoredCountsAsInheriting() throws {
    let stored = try JSONDecoder().decode(
      ControlOutput.Account.self,
      from: Data(
        F.frame([
          "id": "a", "agent": "claude", "name": "A", "config_dir": "/a", "share_default_config": false,
          "share_default_config_incomplete": false, "disabled": false, "versions": F.Fields(),
        ]).utf8))
    #expect(
      AccountPickers.settled(.account(.init(id: "a")), agent: "claude", accounts: [stored]) == .account(.init(id: "a")))
    #expect(AccountPickers.settled(.account(.init(id: "a")), agent: "codex", accounts: [stored]) == .inherit)
    #expect(AccountPickers.settled(.default, agent: "claude", accounts: []) == .default)
  }
}
