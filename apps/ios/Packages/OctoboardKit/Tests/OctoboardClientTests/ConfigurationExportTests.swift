import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

@Suite struct ConfigurationExportTests {
  @Test func nothingButTheWorkspacesIsChosenToBeginWith() {
    let choices = ConfigurationExportChoices()
    #expect(choices.workspaces == .all)
    #expect(!choices.includePaths && choices.included.isEmpty && !choices.includeAccounts)
    #expect(!choices.nothing)
    let request = choices.request(workspaceProjects: nil)
    #expect(request.workspaces == .all)
    #expect(request.workspace == nil)
    #expect(request.settingsSections == [])
    #expect(request.includeAccounts == false)
    #expect(request.includePaths == false)
  }

  @Test func theWorkspaceInHandIsChosenWhenThereIsOne() throws {
    let workspace: ControlOutput.Workspace = try decoded(F.workspace(id: "c1", name: "Work"))
    var choices = ConfigurationExportChoices(workspace: workspace)
    #expect(choices.workspaces == .one)
    #expect(choices.request(workspaceProjects: nil).workspace == "c1")
    // Another scope does not send the workspace.
    choices.workspaces = .all
    #expect(choices.request(workspaceProjects: nil).workspace == nil)
  }

  @Test func exportingNothingIsRefusedAndNoPathIsSentWhereNoWorkspaceIsExported() {
    var choices = ConfigurationExportChoices()
    choices.workspaces = .none
    #expect(choices.nothing)
    #expect(!choices.pathsApply)
    choices.includePaths = true
    #expect(choices.request(workspaceProjects: nil).includePaths == nil)
    choices.includeAccounts = true
    #expect(!choices.nothing)
    choices.includeAccounts = false
    choices.included = [.git]
    #expect(!choices.nothing)
    choices.workspaces = .all
    #expect(choices.request(workspaceProjects: nil).includePaths == true)
  }

  private func projects(_ names: [String]) throws -> [ControlOutput.Project] {
    try names.enumerated().map { try decoded(F.project(id: "p\($0.offset)", workspace: "c1", name: $0.element)) }
  }

  @Test func everyProjectOfTheWorkspaceIsChosenUntilLeftOut() throws {
    let workspace: ControlOutput.Workspace = try decoded(F.workspace(id: "c1", name: "Work"))
    var choices = ConfigurationExportChoices(workspace: workspace)
    let all = try projects(["api", "web", "docs"])
    #expect(choices.chosenCount(in: all) == 3 && choices.allChosen(in: all))
    #expect(choices.request(workspaceProjects: all).projects == ["p0", "p1", "p2"])
    choices.setChosen([all[1]], false)
    #expect(choices.chosenCount(in: all) == 2 && !choices.allChosen(in: all))
    #expect(choices.request(workspaceProjects: all).projects == ["p0", "p2"])
    // Select all acts on the projects shown: the ones a filter shows can all be chosen while the workspace's are not.
    #expect(choices.allChosen(in: [all[0], all[2]]) && !choices.allChosen(in: all))
    // A project added meanwhile is chosen like the rest.
    let more = all + [try decoded(F.project(id: "new", workspace: "c1", name: "new"))]
    #expect(choices.request(workspaceProjects: more).projects == ["p0", "p2", "new"])
    choices.setChosen(all, false)
    #expect(choices.request(workspaceProjects: all).projects == [])
    #expect(!choices.nothing)
    choices.setChosen(all, true)
    #expect(choices.excludedProjects.isEmpty)
  }

  @Test func theProjectsAreListedOnlyWhereTheDaemonReadsThemAndOnlyForOneWorkspace() throws {
    let workspace: ControlOutput.Workspace = try decoded(F.workspace(id: "c1", name: "Work"))
    var choices = ConfigurationExportChoices(workspace: workspace)
    let all = try projects(["api"])
    // A daemon that does not read the list is sent none.
    #expect(choices.request(workspaceProjects: nil).projects == nil)
    choices.workspaces = .all
    #expect(choices.request(workspaceProjects: all).projects == nil)
    choices.workspaces = .none
    #expect(choices.request(workspaceProjects: all).projects == nil)
  }

  @MainActor @Test func theWorkspacesProjectsAreListedByNameOnlyWhereTheDaemonReadsThem() throws {
    let workspace: ControlOutput.Workspace = try decoded(F.workspace(id: "c1", name: "Work"))
    let projects = [
      F.project(id: "p1", workspace: "c1", name: "item 10"), F.project(id: "p2", workspace: "c1", name: "Item 2"),
      F.project(id: "p3", workspace: "c2", name: "Other"),
    ]
    func store(offered: Bool) throws -> DeviceStore {
      let frame = F.snapshot(workspaces: [F.workspace(id: "c1", name: "Work")], projects: projects)
      var fields = try #require(JSONSerialization.jsonObject(with: Data(frame.utf8)) as? [String: Any])
      var host = try #require(fields["host"] as? [String: Any])
      host["export_projects"] = offered
      fields["host"] = host
      let store = DeviceStore()
      store.apply(
        try JSONDecoder().decode(ControlOutput.Event.self, from: JSONSerialization.data(withJSONObject: fields)))
      return store
    }
    var choices = ConfigurationExportChoices(workspace: workspace)
    #expect(try choices.workspaceProjects(in: store(offered: true))?.map(\.id) == ["p2", "p1"])
    #expect(try choices.workspaceProjects(in: store(offered: false)) == nil)
    choices.workspaces = .all
    #expect(try choices.workspaceProjects(in: store(offered: true)) == nil)
  }

  @Test func theSectionsAreInSettingsOrderAndNeverIncludeShortcuts() {
    var choices = ConfigurationExportChoices()
    choices.included = [.cleanup, .general, .git, .appearance, .agentBehavior]
    #expect(choices.sections == [.general, .agentBehavior, .git, .cleanup])
    #expect(!ConfigurationExportChoices.sections.contains(.keyboardShortcuts))
  }

  @Test func theFileNameIsTheApplicationsOrTheWorkspacesWithWhatAFileNameCannotHoldTakenOut() {
    #expect(ConfigurationExportChoices.fileName(workspace: nil) == "octoboard-configuration.json")
    #expect(ConfigurationExportChoices.fileName(workspace: "Work") == "octoboard-Work.json")
    #expect(ConfigurationExportChoices.fileName(workspace: "a/b:c*d") == "octoboard-a b c d.json")
    #expect(ConfigurationExportChoices.fileName(workspace: "  x   y\t") == "octoboard-x y.json")
    #expect(ConfigurationExportChoices.fileName(workspace: "/:*?") == "octoboard-configuration.json")
    #expect(ConfigurationExportChoices.fileName(workspace: "") == "octoboard-configuration.json")
  }

  private func document(settings: Bool) throws -> ControlOutput.ConfigurationDocument {
    var fields: F.Fields = ["format": "octoboard-configuration", "version": 6, "workspaces": [F.Fields]()]
    if settings { fields["settings"] = ["interface_language": "en", "resume_sessions_on_start": true] as F.Fields }
    return try decoded(fields)
  }

  private func json(_ data: Data) throws -> JSONValue { try JSONDecoder().decode(JSONValue.self, from: data) }

  @Test func theFileHoldsWhatTheDaemonSentWithTheSettingsThisAppHoldsOfTheChosenSectionsAdded() throws {
    var held = ClientSettings()
    held.theme = .dark
    held.terminalFontSize = 20
    let data = try ConfigurationExportChoices.file(try document(settings: true), held: held, sections: [.general])
    let file = try json(data)
    #expect(file.member("format") == .string("octoboard-configuration"))
    let settings = try #require(file.member("settings"))
    #expect(settings.member("interface_language") == .string("en"))
    #expect(settings.member("resume_sessions_on_start") == .bool(true))
    #expect(settings.member("appearance") == nil)
    #expect(settings.member("terminal_font_size") == nil)
    #expect(settings.member("session_order") != nil)
    #expect(String(decoding: data, as: UTF8.self).hasSuffix("}\n"))
  }

  @Test func aDocumentWithNoSettingsGetsNoneAdded() throws {
    let data = try ConfigurationExportChoices.file(
      try document(settings: false), held: ClientSettings(), sections: ConfigurationSections.all)
    let settings = try json(data).member("settings")
    #expect(settings == nil || settings == .null)
  }
}
