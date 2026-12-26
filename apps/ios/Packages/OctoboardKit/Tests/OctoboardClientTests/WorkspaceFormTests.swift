import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func formWorkspace(_ fields: F.Fields = [:]) throws -> ControlOutput.Workspace {
  try JSONDecoder().decode(
    ControlOutput.Workspace.self, from: Data(F.frame(F.workspace(id: "c1", name: "Work", fields)).utf8))
}

@Suite struct WorkspaceFormTests {
  @Test func aNameIsRequired() {
    #expect(WorkspaceForm.nameMissing(WorkspaceDraft(name: "")))
    #expect(!WorkspaceForm.nameMissing(WorkspaceDraft(name: "Work")))
  }

  @Test func theCreateRequestLeavesOutAnAgentAvatarAndInstructionsAtTheirDefaults() {
    var draft = WorkspaceDraft(name: "Work", defaultAgent: "claude")
    guard case .createWorkspace(let create) = WorkspaceForm.createRequest(draft) else {
      Issue.record("not create")
      return
    }
    #expect(create.name == "Work")
    #expect(create.defaultAgent == "claude")
    #expect(create.projectSessionAgent == nil)
    #expect(create.icon == nil)
    #expect(create.hubSessionPrompt == nil)
    draft.projectAgent = .agent("codex")
    draft.icon = "data:image/png;base64,AA=="
    draft.instructions = "  be brief \n"
    guard case .createWorkspace(let full) = WorkspaceForm.createRequest(draft) else {
      Issue.record("not create")
      return
    }
    #expect(full.projectSessionAgent == "codex")
    #expect(full.icon == "data:image/png;base64,AA==")
    #expect(full.hubSessionPrompt == "be brief")
  }

  @Test func theUpdateRequestCarriesOnlyWhatChangedWithItsVersions() throws {
    let stored = try formWorkspace([
      "icon": "data:image/png;base64,AA==", "hub_session_prompt": "old", "project_session_agent": "codex",
      "versions": ["name": 1, "icon": 2, "hub_session_prompt": 3, "project_session_agent": 4, "default_agent": 5],
    ])
    let read = WorkspaceDraft(editing: stored)
    #expect(WorkspaceForm.updateRequest(read, read: read, workspace: "c1", versions: stored.versions) == nil)
    var draft = read
    draft.icon = nil
    draft.instructions = ""
    draft.projectAgent = .sameAsHubSessions
    draft.name = "Home"
    guard
      case .updateWorkspace(let update)? = WorkspaceForm.updateRequest(
        draft, read: read, workspace: "c1", versions: stored.versions)
    else {
      Issue.record("no update")
      return
    }
    #expect(update.name == "Home")
    if case .null = update.icon {} else { Issue.record("the avatar is cleared with null") }
    if case .null = update.hubSessionPrompt {} else { Issue.record("the instructions are cleared with null") }
    if case .null = update.projectSessionAgent {} else { Issue.record("the project agent is cleared with null") }
    #expect(update.defaultAgent == nil)
    #expect(
      update.baseVersions == ["name": 1, "icon": 2, "hub_session_prompt": 3, "project_session_agent": 4])
  }

  @Test func theDeletionIsConfirmedByTypingTheWord() {
    #expect(WorkspaceForm.confirmsDeletion(typed: " DELETE ", word: "DELETE"))
    #expect(!WorkspaceForm.confirmsDeletion(typed: "delete", word: "DELETE"))
  }

  @Test func theAvatarIsAPngDataUrl() {
    #expect(WorkspaceForm.avatarURL(png: Data()) == nil)
    #expect(WorkspaceForm.avatarURL(png: Data([1, 2, 3])) == "data:image/png;base64,AQID")
  }
}

@Suite struct WorkspaceDialogAgentsTests {
  private func providers() throws -> [ControlOutput.ProviderInfo] {
    try ["claude", "codex", "grok"].map {
      try JSONDecoder().decode(
        ControlOutput.ProviderInfo.self, from: Data(F.frame(F.provider(id: $0, label: $0.capitalized)).utf8))
    }
  }

  private func availability(_ states: [String: String]) throws -> [ControlOutput.AgentAvailability] {
    try states.sorted { $0.key < $1.key }.map {
      try JSONDecoder().decode(
        ControlOutput.AgentAvailability.self,
        from: Data(F.frame(["agent": $0.key, "availability": $0.value, "default_account_dir": NSNull()]).utf8))
    }
  }

  @Test func onlyAddedAgentsThatAreNotMissingMayBePicked() throws {
    let served = try providers()
    let unavailable = try availability(["grok": "unavailable"])
    #expect(DialogAgents.pickable(providers: served, added: nil, availability: unavailable) == ["claude", "codex"])
    #expect(DialogAgents.pickable(providers: served, added: ["codex"], availability: []) == ["codex"])
    #expect(
      DialogAgents.pickable(providers: served, added: ["codex", "claude"], availability: []) == ["codex", "claude"])
  }

  @Test func aHeldAgentThatCannotBePickedStaysListedMarked() throws {
    let served = try providers()
    let choices = DialogAgents.choices(providers: served, added: ["claude"], availability: [], held: "grok")
    #expect(choices.map(\.id) == ["claude", "grok"])
    #expect(choices.map(\.unavailable) == [false, true])
  }

  @Test func aDefaultThatCannotBePickedFallsToTheFirstThatCan() throws {
    let served = try providers()
    #expect(
      DialogAgents.selectable(providers: served, added: ["codex"], availability: [], wanted: "claude") == "codex")
    #expect(
      DialogAgents.selectable(providers: served, added: nil, availability: [], wanted: "grok") == "grok")
  }
}
