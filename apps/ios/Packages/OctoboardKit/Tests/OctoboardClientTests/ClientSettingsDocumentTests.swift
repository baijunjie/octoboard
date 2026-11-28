import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private func object(_ fields: [String: JSONValue]) -> JSONValue { .object(fields) }

@Suite struct ClientSettingsDocumentTests {
  private var held: ClientSettings {
    var settings = ClientSettings()
    settings.theme = .dark
    settings.markdownStyle = .github
    settings.terminalFontSize = 18
    settings.sessionOrder = SessionOrder(sessions: .started, activeProjects: .name, inactiveProjects: .used)
    settings.appLock = true
    return settings
  }

  @Test func theSortingTravelsUnderGeneralAndTheLookUnderAppearanceWithTheDesktopsFieldNames() {
    let general = ClientSettingsDocument.fields(held, sections: [.general])
    #expect(Set(general.keys) == ["session_order"])
    #expect(
      general["session_order"]
        == object([
          "sessions": .string("started"), "active_projects": .string("name"), "inactive_projects": .string("used"),
        ]))
    let appearance = ClientSettingsDocument.fields(held, sections: [.appearance])
    #expect(Set(appearance.keys) == ["appearance", "markdown_style", "terminal_font_size"])
    #expect(appearance["appearance"] == .string("dark"))
    #expect(appearance["markdown_style"] == .string("github"))
    #expect(appearance["terminal_font_size"] == .number(18))
  }

  @Test func nothingIsAddedForASectionNotChosenAndTheAppLockNeverTravels() {
    #expect(ClientSettingsDocument.fields(held, sections: [.git, .cleanup, .agentBehavior]).isEmpty)
    let all = ClientSettingsDocument.fields(held, sections: ConfigurationSections.all)
    #expect(all.keys.allSatisfy { !$0.lowercased().contains("lock") })
    #expect(all.count == 4)
  }

  @Test func theValuesAreReadFromTheFieldsTheDocumentCarries() {
    let settings = object([
      "appearance": .string("light"), "markdown_style": .string("latex"), "terminal_font_size": .number(12),
      "session_order": object(["sessions": .string("status"), "active_projects": .string("used")]),
    ])
    let values = ClientSettingsDocument.values(in: settings)
    #expect(values.theme == .light)
    #expect(values.markdownStyle == .latex)
    #expect(values.terminalFontSize == 12)
    #expect(values.sessions == .status)
    #expect(values.activeProjects == .used)
    #expect(values.inactiveProjects == nil)
    #expect(values.hasSorting)
  }

  @Test func aValueThisBuildDoesNotKnowIsIgnoredAndTheOthersStay() {
    let settings = object([
      "appearance": .string("sepia"), "markdown_style": .string("github"), "terminal_font_size": .string("big"),
      "session_order": object(["sessions": .string("colour"), "inactive_projects": .string("used")]),
    ])
    let values = ClientSettingsDocument.values(in: settings)
    #expect(values.theme == nil)
    #expect(values.markdownStyle == .github)
    #expect(values.terminalFontSize == nil)
    #expect(values.sessions == nil)
    #expect(values.inactiveProjects == .used)
    #expect(ClientSettingsDocument.values(in: nil) == ClientSettingsDocument.Values())
    #expect(ClientSettingsDocument.values(in: .string("x")) == ClientSettingsDocument.Values())
  }

  @Test func theFontSizeIsRoundedAndHeldToTheRangeAndWhatIsNoSizeIsLeftOut() {
    func size(_ value: Double) -> Int? {
      ClientSettingsDocument.values(in: object(["terminal_font_size": .number(value)])).terminalFontSize
    }
    #expect(size(14.6) == 15)
    #expect(size(2) == 10)
    #expect(size(99) == 24)
    #expect(size(0) == 10)
    #expect(size(-3) == nil)
    #expect(size(.infinity) == nil)
    #expect(size(5_000_000_000) == nil)
  }

  @Test func theValuesTheDaemonSaysItAppliedAreTheOnesToApply() throws {
    let applied: ControlOutput.DocumentSettings = try JSONDecoder().decode(
      ControlOutput.DocumentSettings.self,
      from: Data(
        #"{"appearance":"dark","markdown_style":"newsprint","terminal_font_size":30,"session_order":{"sessions":"started"},"run_in_background":true}"#
          .utf8))
    let values = ClientSettingsDocument.values(applied: applied)
    #expect(values.theme == .dark)
    #expect(values.markdownStyle == .newsprint)
    #expect(values.terminalFontSize == 24)
    #expect(values.sessions == .started)
    #expect(values.activeProjects == nil)
    #expect(ClientSettingsDocument.values(applied: nil) == ClientSettingsDocument.Values())
  }

  @Test func theTerminalScrollSpeedHasNoCounterpartHereSoItIsNeitherWrittenNorRead() throws {
    #expect(ClientSettingsDocument.fields(held, sections: ConfigurationSections.all)["terminal_scroll_speed"] == nil)
    let file = object(["terminal_scroll_speed": .number(3), "terminal_font_size": .number(12)])
    var expected = ClientSettingsDocument.Values()
    expected.terminalFontSize = 12
    #expect(ClientSettingsDocument.values(in: file) == expected)
    let applied: ControlOutput.DocumentSettings = try JSONDecoder().decode(
      ControlOutput.DocumentSettings.self, from: Data(#"{"terminal_scroll_speed":3}"#.utf8))
    #expect(ClientSettingsDocument.values(applied: applied) == ClientSettingsDocument.Values())
  }

  @Test func applyingLeavesWhatTheDocumentDidNotCarryAsItIs() {
    var settings = held
    var values = ClientSettingsDocument.Values()
    values.theme = .light
    values.activeProjects = .status
    ClientSettingsDocument.apply(values, to: &settings)
    #expect(settings.theme == .light)
    #expect(settings.markdownStyle == .github)
    #expect(settings.terminalFontSize == 18)
    #expect(settings.sessionOrder == SessionOrder(sessions: .started, activeProjects: .status, inactiveProjects: .used))
    #expect(settings.appLock)
  }
}
