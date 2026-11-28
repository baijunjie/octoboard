import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func session(_ fields: F.Fields) throws -> ControlOutput.Session {
  try JSONDecoder().decode(ControlOutput.Session.self, from: Data(F.frame(fields).utf8))
}

@Suite struct OpenPanelTests {
  private func viewing(_ project: String) throws -> NavigationState {
    var state = NavigationState()
    state.select(try session(F.session(id: "s1", console: "c1", project: project, title: "")))
    return state
  }

  @Test func theSubmenuHoldsTerminalFilesProcessesAndNotTheReport() {
    #expect(NavigationState().panelsToOffer(for: "p1") == [.terminal, .files, .processes])
  }

  @Test func opensThePanelForTheProjectWithoutSelectingASession() throws {
    var state = try viewing("p1")
    state.panel = .terminal
    state.openPanel(.files, for: "p2")
    #expect(state.owner == .project("p2"))
    #expect(state.panel == .files)
    #expect(state.selectedSession == "s1")
    #expect(state.lastShown[.project] == .files)
  }

  @Test func onlyTheCurrentProjectsVisiblePanelIsOmitted() throws {
    var state = try viewing("p1")
    state.openPanel(.files, for: "p1")
    #expect(state.panelsToOffer(for: "p1") == [.terminal, .processes])
    #expect(state.panelsToOffer(for: "p2") == [.terminal, .files, .processes])
    state.openPanel(.processes, for: "p1")
    #expect(state.panelsToOffer(for: "p1") == [.terminal, .files])
    #expect(state.panelWorkspace)
    state.closeWorkspace()
    #expect(!state.showsWorkspace)
  }
}
