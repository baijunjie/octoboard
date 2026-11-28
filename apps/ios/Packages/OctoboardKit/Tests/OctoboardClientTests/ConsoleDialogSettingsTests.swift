import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func settingsConsole(_ fields: F.Fields = [:]) throws -> ControlOutput.Console {
  try JSONDecoder().decode(
    ControlOutput.Console.self, from: Data(F.frame(F.console(id: "c1", name: "Work", fields)).utf8))
}

@Suite struct ConsoleDialogSettingsTests {
  private let versions: F.Fields = [
    "accounts.claude": 1, "launch.claude.model": 2, "launch.claude.effort": 3,
    "project_session_launch.claude.model": 4, "project_session_launch.claude.compatibility.fable": 5,
  ]

  @Test func theFormReadsAccountsAndBothLaunchPairs() throws {
    let stored = try settingsConsole([
      "accounts": ["claude": "work", "codex": NSNull()] as F.Fields,
      "launch": ["claude": ["model": "opus", "compatibility": F.Fields()] as F.Fields],
      "project_session_launch": [
        "claude": ["effort": "low", "compatibility": ["fable": false] as F.Fields] as F.Fields
      ],
    ])
    let draft = ConsoleDraft(editing: stored)
    #expect(draft.accounts == ["claude": "work"])
    #expect(AgentLaunches.launch(draft.launch, "claude").model == "opus")
    #expect(AgentLaunches.launch(draft.projectLaunch, "claude").compatibility == ["fable": false])
  }

  @Test func theUpdateNamesEachChangedFieldUnderItsOwnVersion() throws {
    let stored = try settingsConsole(["versions": versions])
    let read = ConsoleDraft(editing: stored)
    var draft = read
    draft.accounts["claude"] = "work"
    AgentLaunches.setEffort(&draft.launch, agent: "claude", "high")
    AgentLaunches.setSwitch(&draft.projectLaunch, agent: "claude", setting: "fable", true)
    guard
      case .updateConsole(let update)? = ConsoleForm.updateRequest(
        draft, read: read, console: "c1", versions: stored.versions)
    else {
      Issue.record("no update")
      return
    }
    #expect(update.accounts?["claude"] == .some("work"))
    #expect(update.launch?["claude"]?.effort == .value("high"))
    #expect(update.launch?["claude"]?.model.isAbsent == true)
    #expect(update.projectSessionLaunch?["claude"]?.compatibility == ["fable": true])
    #expect(
      update.baseVersions == [
        "accounts.claude": 1, "launch.claude.effort": 3, "project_session_launch.claude.compatibility.fable": 5,
      ])
  }

  @Test func backToTheDefaultAccountIsAnExplicitNull() throws {
    let stored = try settingsConsole(["accounts": ["claude": "work"], "versions": versions])
    let read = ConsoleDraft(editing: stored)
    var draft = read
    draft.accounts.removeValue(forKey: "claude")
    guard
      case .updateConsole(let update)? = ConsoleForm.updateRequest(
        draft, read: read, console: "c1", versions: stored.versions)
    else {
      Issue.record("no update")
      return
    }
    #expect(update.accounts?.keys.contains("claude") == true)
    #expect(update.accounts?["claude"] == .some(nil))
  }

  @Test func theCreateRequestCarriesWhatIsSet() {
    var draft = ConsoleDraft(name: "Work", defaultAgent: "claude")
    guard case .createConsole(let bare) = ConsoleForm.createRequest(draft) else { return }
    #expect(bare.accounts == nil)
    #expect(bare.launch == nil)
    #expect(bare.projectSessionLaunch == nil)
    draft.accounts["claude"] = "work"
    AgentLaunches.setModel(&draft.launch, agent: "claude", "opus")
    AgentLaunches.setModel(&draft.projectLaunch, agent: "codex", "gpt")
    guard case .createConsole(let create) = ConsoleForm.createRequest(draft) else { return }
    #expect(create.accounts?["claude"] == .some("work"))
    #expect(create.launch?["claude"]?.model == .value("opus"))
    #expect(create.projectSessionLaunch?["codex"]?.model == .value("gpt"))
  }
}

@Suite struct ConsoleDialogAgentListTests {
  @Test func anAgentThatCannotBePickedIsListedOnlyWhileTheConsoleHoldsAValueForIt() throws {
    let served = try ["claude", "codex", "grok"].map {
      try JSONDecoder().decode(
        ControlOutput.ProviderInfo.self, from: Data(F.frame(F.provider(id: $0, label: $0)).utf8))
    }
    let listed = DialogAgents.configurable(providers: served, added: ["codex", "claude"], availability: []) {
      $0 == "grok"
    }
    #expect(listed == ["codex", "claude", "grok"])
    let without = DialogAgents.configurable(providers: served, added: ["codex"], availability: []) { _ in false }
    #expect(without == ["codex"])
    #expect(DialogAgents.badge(added: ["codex"], availability: [], agent: "claude") == .notAdded)
    #expect(DialogAgents.badge(added: ["codex"], availability: [], agent: "codex") == nil)
  }
}
