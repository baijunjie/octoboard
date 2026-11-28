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
    #expect(NavigationState.projectMenuPanels == [.terminal, .files, .processes])
  }

  @Test func narrowFloatsThePanelForTheProjectWithoutSelectingASession() throws {
    var state = try viewing("p1")
    state.overlay = .sidebar
    state.openPanel(.files, for: "p2", layout: PaneLayout(narrow: true))
    #expect(state.owner == .project("p2"))
    #expect(state.overlay == .panel(.files))
    #expect(state.selectedSession == "s1")
    #expect(state.lastShown[.project] == .files)
  }

  @Test func narrowDoesNotTouchTheStack() throws {
    var state = try viewing("p1")
    let before = state.stacks
    state.openPanel(.processes, for: "p1", layout: PaneLayout(narrow: true))
    #expect(state.stacks == before)
  }

  @Test func wideAddsThePanelToTheStackInStackingOrder() throws {
    var state = try viewing("p1")
    state.openPanel(.terminal, for: "p1", layout: PaneLayout(narrow: false))
    #expect(state.stacks[.project] == [.terminal, .files])
    state.openPanel(.processes, for: "p1", layout: PaneLayout(narrow: false))
    #expect(state.stacks[.project] == [.terminal, .files, .processes])
    #expect(state.owner == .project("p1"))
    #expect(!state.floatingGroupRevealed)
  }

  @Test func wideRevealsAGroupThatFloatsAndKeepsAnOpenPanelOnce() throws {
    var state = try viewing("p1")
    state.openPanel(.files, for: "p2", layout: PaneLayout(narrow: false, docked: false))
    #expect(state.stacks[.project] == [.files])
    #expect(state.floatingGroupRevealed)
    #expect(state.owner == .project("p2"))
  }

  @Test func wideRevealsTheGroupWhenTheAddedPanelMakesItFloat() throws {
    // Two cards dock beside a docked sidebar from 984 points, three only from 1254.
    let layout = PaneLayout(narrow: false, width: 1100, sidebarDocked: true)
    var state = try viewing("p1")
    state.openPanel(.terminal, for: "p1", layout: layout)
    #expect(state.stacks[.project] == [.terminal, .files])
    #expect(!state.floatingGroupRevealed)
    state.openPanel(.processes, for: "p1", layout: layout)
    #expect(state.stacks[.project] == [.terminal, .files, .processes])
    #expect(state.floatingGroupRevealed)
  }

  @Test func wideClosesNothingFloatingAndSelectsNoSession() throws {
    var state = try viewing("p1")
    state.overlay = .sidebar
    state.openPanel(.files, for: "p1", layout: PaneLayout(narrow: false))
    #expect(state.overlay == nil)
    #expect(state.selectedSession == "s1")
  }

  @Test func anEntryIsLeftOutWhileItsPanelOfThatProjectIsOnScreen() throws {
    let narrow = PaneLayout(narrow: true)
    var state = try viewing("p1")
    #expect(state.panelsToOffer(for: "p1", layout: narrow) == [.terminal, .files, .processes])
    state.openPanel(.files, for: "p1", layout: PaneLayout(narrow: true))
    #expect(state.panelsToOffer(for: "p1", layout: narrow) == [.terminal, .processes])
    #expect(state.panelsToOffer(for: "p2", layout: narrow) == [.terminal, .files, .processes])
  }

  @Test func inAWideWindowAFloatingGroupCountsOnlyWhileRevealed() throws {
    var state = try viewing("p1")
    let floating = PaneLayout(narrow: false, docked: false)
    #expect(state.panelsToOffer(for: "p1", layout: floating) == [.terminal, .files, .processes])
    state.floatingGroupRevealed = false
    #expect(state.isOnScreen(.files, of: "p1", layout: PaneLayout(narrow: false, docked: true)))
    #expect(!state.isOnScreen(.files, of: "p1", layout: floating))
    state.floatingGroupRevealed = true
    #expect(state.panelsToOffer(for: "p1", layout: floating) == [.terminal, .processes])
  }

  @Test func withEveryEntryLeftOutTheSubmenuIsEmpty() throws {
    var state = try viewing("p1")
    for panel in NavigationState.projectMenuPanels {
      state.openPanel(panel, for: "p1", layout: PaneLayout(narrow: false))
    }
    #expect(state.panelsToOffer(for: "p1", layout: PaneLayout(narrow: false)).isEmpty)
  }
}
