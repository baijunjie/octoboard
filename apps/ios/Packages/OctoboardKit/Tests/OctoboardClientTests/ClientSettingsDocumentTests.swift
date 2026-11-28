import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

@Suite struct ClientSettingsDocumentTests {
  @Test func onlySortingTravelsUnderGeneral() {
    var settings = ClientSettings()
    settings.language = "ja"
    settings.theme = .dark
    settings.markdownStyle = .github
    settings.accent = .purple
    settings.conversationFontSize = 19
    settings.appLock = true
    settings.sessionOrder = SessionOrder(sessions: .started, activeProjects: .name, inactiveProjects: .used)
    let fields = ClientSettingsDocument.fields(settings, sections: ConfigurationSections.all)
    #expect(
      fields == [
        "session_order": .object([
          "sessions": .string("started"), "active_projects": .string("name"), "inactive_projects": .string("used"),
        ])
      ])
    #expect(ClientSettingsDocument.fields(settings, sections: [.appearance]).isEmpty)
  }

  @Test func aDocumentCanChangeSortingWhileAppearanceStaysLocal() throws {
    let applied = try JSONDecoder().decode(
      ControlOutput.DocumentSettings.self,
      from: Data(
        #"{"appearance":"dark","markdown_style":"newsprint","terminal_font_size":20,"session_order":{"sessions":"started"}}"#
          .utf8))
    var settings = ClientSettings()
    settings.accent = .orange
    settings.conversationFontSize = 17
    ClientSettingsDocument.apply(ClientSettingsDocument.values(applied: applied), to: &settings)
    #expect(settings.sessionOrder.sessions == .started)
    #expect(settings.theme == .system)
    #expect(settings.markdownStyle == .tailwind)
    #expect(settings.terminalFontSize == 15)
    #expect(settings.accent == .orange)
    #expect(settings.conversationFontSize == 17)
  }
}
