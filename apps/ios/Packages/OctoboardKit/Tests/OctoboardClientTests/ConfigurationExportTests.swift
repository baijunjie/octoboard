import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

@Suite struct ConfigurationExportTests {
  @Test func nothingButTheConsolesIsChosenToBeginWith() {
    let choices = ConfigurationExportChoices()
    #expect(choices.consoles == .all)
    #expect(!choices.includePaths && choices.included.isEmpty && !choices.includeAccounts)
    #expect(!choices.nothing)
    let request = choices.request(consoleProjects: nil)
    #expect(request.consoles == .all)
    #expect(request.console == nil)
    #expect(request.settingsSections == [])
    #expect(request.includeAccounts == false)
    #expect(request.includePaths == false)
  }

  @Test func theConsoleInHandIsChosenWhenThereIsOne() throws {
    let console: ControlOutput.Console = try decoded(F.console(id: "c1", name: "Work"))
    var choices = ConfigurationExportChoices(console: console)
    #expect(choices.consoles == .one)
    #expect(choices.request(consoleProjects: nil).console == "c1")
    // Another scope does not send the console.
    choices.consoles = .all
    #expect(choices.request(consoleProjects: nil).console == nil)
  }

  @Test func exportingNothingIsRefusedAndNoPathIsSentWhereNoConsoleIsExported() {
    var choices = ConfigurationExportChoices()
    choices.consoles = .none
    #expect(choices.nothing)
    #expect(!choices.pathsApply)
    choices.includePaths = true
    #expect(choices.request(consoleProjects: nil).includePaths == nil)
    choices.includeAccounts = true
    #expect(!choices.nothing)
    choices.includeAccounts = false
    choices.included = [.git]
    #expect(!choices.nothing)
    choices.consoles = .all
    #expect(choices.request(consoleProjects: nil).includePaths == true)
  }

  private func projects(_ names: [String]) throws -> [ControlOutput.Project] {
    try names.enumerated().map { try decoded(F.project(id: "p\($0.offset)", console: "c1", name: $0.element)) }
  }

  @Test func everyProjectOfTheConsoleIsChosenUntilLeftOut() throws {
    let console: ControlOutput.Console = try decoded(F.console(id: "c1", name: "Work"))
    var choices = ConfigurationExportChoices(console: console)
    let all = try projects(["api", "web", "docs"])
    #expect(choices.chosenCount(in: all) == 3 && choices.allChosen(in: all))
    #expect(choices.request(consoleProjects: all).projects == ["p0", "p1", "p2"])
    choices.setChosen([all[1]], false)
    #expect(choices.chosenCount(in: all) == 2 && !choices.allChosen(in: all))
    #expect(choices.request(consoleProjects: all).projects == ["p0", "p2"])
    // Select all acts on the projects shown: the ones a filter shows can all be chosen while the console's are not.
    #expect(choices.allChosen(in: [all[0], all[2]]) && !choices.allChosen(in: all))
    // A project added meanwhile is chosen like the rest.
    let more = all + [try decoded(F.project(id: "new", console: "c1", name: "new"))]
    #expect(choices.request(consoleProjects: more).projects == ["p0", "p2", "new"])
    choices.setChosen(all, false)
    #expect(choices.request(consoleProjects: all).projects == [])
    #expect(!choices.nothing)
    choices.setChosen(all, true)
    #expect(choices.excludedProjects.isEmpty)
  }

  @Test func theProjectsAreListedOnlyWhereTheDaemonReadsThemAndOnlyForOneConsole() throws {
    let console: ControlOutput.Console = try decoded(F.console(id: "c1", name: "Work"))
    var choices = ConfigurationExportChoices(console: console)
    let all = try projects(["api"])
    // A daemon that does not read the list is sent none.
    #expect(choices.request(consoleProjects: nil).projects == nil)
    choices.consoles = .all
    #expect(choices.request(consoleProjects: all).projects == nil)
    choices.consoles = .none
    #expect(choices.request(consoleProjects: all).projects == nil)
  }

  @MainActor @Test func theConsolesProjectsAreListedByNameOnlyWhereTheDaemonReadsThem() throws {
    let console: ControlOutput.Console = try decoded(F.console(id: "c1", name: "Work"))
    let projects = [
      F.project(id: "p1", console: "c1", name: "item 10"), F.project(id: "p2", console: "c1", name: "Item 2"),
      F.project(id: "p3", console: "c2", name: "Other"),
    ]
    func store(offered: Bool) throws -> DeviceStore {
      let frame = F.snapshot(consoles: [F.console(id: "c1", name: "Work")], projects: projects)
      var fields = try #require(JSONSerialization.jsonObject(with: Data(frame.utf8)) as? [String: Any])
      var host = try #require(fields["host"] as? [String: Any])
      host["export_projects"] = offered
      fields["host"] = host
      let store = DeviceStore()
      store.apply(
        try JSONDecoder().decode(ControlOutput.Event.self, from: JSONSerialization.data(withJSONObject: fields)))
      return store
    }
    var choices = ConfigurationExportChoices(console: console)
    #expect(try choices.consoleProjects(in: store(offered: true))?.map(\.id) == ["p2", "p1"])
    #expect(try choices.consoleProjects(in: store(offered: false)) == nil)
    choices.consoles = .all
    #expect(try choices.consoleProjects(in: store(offered: true)) == nil)
  }

  @Test func theSectionsAreInSettingsOrderAndNeverIncludeShortcuts() {
    var choices = ConfigurationExportChoices()
    choices.included = [.cleanup, .general, .git, .appearance, .agentBehavior]
    #expect(choices.sections == [.general, .appearance, .agentBehavior, .git, .cleanup])
    #expect(!ConfigurationExportChoices.sections.contains(.keyboardShortcuts))
  }

  @Test func theFileNameIsTheApplicationsOrTheConsolesWithWhatAFileNameCannotHoldTakenOut() {
    #expect(ConfigurationExportChoices.fileName(console: nil) == "octoboard-configuration.json")
    #expect(ConfigurationExportChoices.fileName(console: "Work") == "octoboard-Work.json")
    #expect(ConfigurationExportChoices.fileName(console: "a/b:c*d") == "octoboard-a b c d.json")
    #expect(ConfigurationExportChoices.fileName(console: "  x   y\t") == "octoboard-x y.json")
    #expect(ConfigurationExportChoices.fileName(console: "/:*?") == "octoboard-configuration.json")
    #expect(ConfigurationExportChoices.fileName(console: "") == "octoboard-configuration.json")
  }

  private func document(settings: Bool) throws -> ControlOutput.ConfigurationDocument {
    var fields: F.Fields = ["format": "octoboard-configuration", "version": 4, "consoles": [F.Fields]()]
    if settings { fields["settings"] = ["interface_language": "en", "resume_sessions_on_start": true] as F.Fields }
    return try decoded(fields)
  }

  private func json(_ data: Data) throws -> JSONValue { try JSONDecoder().decode(JSONValue.self, from: data) }

  @Test func theFileHoldsWhatTheDaemonSentWithTheSettingsThisAppHoldsOfTheChosenSectionsAdded() throws {
    var held = ClientSettings()
    held.theme = .dark
    held.terminalFontSize = 20
    let data = try ConfigurationExportChoices.file(try document(settings: true), held: held, sections: [.appearance])
    let file = try json(data)
    #expect(file.member("format") == .string("octoboard-configuration"))
    let settings = try #require(file.member("settings"))
    #expect(settings.member("interface_language") == .string("en"))
    #expect(settings.member("resume_sessions_on_start") == .bool(true))
    #expect(settings.member("appearance") == .string("dark"))
    #expect(settings.member("terminal_font_size") == .number(20))
    #expect(settings.member("session_order") == nil)
    #expect(String(decoding: data, as: UTF8.self).hasSuffix("}\n"))
  }

  @Test func aDocumentWithNoSettingsGetsNoneAdded() throws {
    let data = try ConfigurationExportChoices.file(
      try document(settings: false), held: ClientSettings(), sections: ConfigurationSections.all)
    let settings = try json(data).member("settings")
    #expect(settings == nil || settings == .null)
  }
}
