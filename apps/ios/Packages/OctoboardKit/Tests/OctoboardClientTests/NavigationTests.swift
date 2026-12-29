import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func session(_ fields: ProtocolFixtures.Fields) throws -> ControlOutput.Session {
  try JSONDecoder().decode(ControlOutput.Session.self, from: Data(F.frame(fields).utf8))
}

private let projectPanels = PanelAvailability(
  offered: [.terminal, .files, .processes], swipeable: [.files, .processes])
@Suite struct NavigationTests {
  private func withProjectSession() throws -> NavigationState {
    var state = NavigationState()
    state.select(try session(F.session(id: "s1", workspace: "c1", project: "p1", title: "")))
    return state
  }

  @Test func selectingASessionGivesTheRightPaneToItsOwnOwnerAndClosesThePanel() throws {
    var state = NavigationState()
    state.panel = .terminal
    state.select(try session(F.session(id: "s1", workspace: "c1", project: "p1", title: "")))
    #expect(state.owner == .project("p1"))
    #expect(state.panel == nil)
    #expect(state.selectedSession == "s1")
    state.select(try session(F.session(id: "cs", workspace: "c2", title: "")))
    #expect(state.owner == .hubSession("cs"))
    #expect(state.workspaceID == "c2")
  }

  @Test func switchingWorkspaceShowsTheSessionLastSelectedThere() throws {
    var state = try withProjectSession()
    let other = try session(F.session(id: "s2", workspace: "c2", title: ""))
    state.select(other)
    state.showWorkspace("c1", sessions: ["s2": other])
    // s1 is not among the sessions any more: no session is shown there, and no right pane.
    #expect(state.selectedSession == nil)
    #expect(state.owner == nil)
    state.showWorkspace("c2", sessions: ["s2": other])
    #expect(state.owner == .hubSession("s2"))
  }

  @Test func aSwipeTowardTheLeadingEdgeOpensAndCyclesPanels() throws {
    var state = try withProjectSession()
    // No panel shown yet: the first a swipe can open, Terminal being skipped without a shell.
    state.advancePanel(in: projectPanels)
    #expect(state.panel == .files)
    state.advancePanel(in: projectPanels)
    #expect(state.panel == .processes)
    // Wraps round to the first, skipping Terminal again.
    state.advancePanel(in: projectPanels)
    #expect(state.panel == .files)
  }

  @Test func aSwipeOpensThePanelLastShownForTheOwnersKind() throws {
    var state = try withProjectSession()
    state.togglePanel(.processes)
    state.togglePanel(.processes)
    #expect(state.panel == nil)
    state.advancePanel(in: projectPanels)
    #expect(state.panel == .processes)

    // The last shown panel the swipe cannot open falls back to the first it can.
    state.panel = nil
    state.lastShown[.project] = .terminal
    state.advancePanel(in: projectPanels)
    #expect(state.panel == .files)
  }

  @Test func aSwipeWithASinglePanelItCanOpenDoesNothingMore() throws {
    var state = try withProjectSession()
    let only = PanelAvailability(offered: [.terminal, .files, .processes], swipeable: [.files])
    state.advancePanel(in: only)
    state.advancePanel(in: only)
    #expect(state.panel == .files)

    var noOwner = NavigationState()
    noOwner.advancePanel(in: projectPanels)
    #expect(noOwner.panel == nil)
  }

  @MainActor
  @Test func aSwipeUsesTheCurrentOrderAfterManualSelectionAndAvailabilityChanges() throws {
    var state = try withProjectSession()
    state.togglePanel(.terminal)
    state.advancePanel(in: projectPanels)
    #expect(state.panel == .files)
    state.togglePanel(.processes)
    let withReport = DeviceStore().panels(for: .project("p1"), projectReport: true)
    state.advancePanel(in: withReport)
    #expect(state.panel == .report)
    state.advancePanel(in: projectPanels)
    #expect(state.panel == .files)
    state.advancePanel(in: .none)
    #expect(state.panel == .files)
  }

  @Test func aToggleReplacesTheOnlyPanelAndTappingAgainClosesIt() throws {
    var state = try withProjectSession()
    #expect(state.panel == nil)
    state.togglePanel(.files)
    state.togglePanel(.terminal)
    #expect(state.panel == .terminal)
    state.togglePanel(.terminal)
    #expect(state.panel == nil)
  }

  @Test func addingToTheComposerClosesAPanelCoveringItsSession() throws {
    var state = try withProjectSession()
    state.detailSession = "s1"
    state.togglePanel(.files)

    let revealed = state.revealComposer(for: "s1", panelCoversSession: true)
    #expect(revealed)
    #expect(state.panel == nil)
    #expect(state.detailSession == "s1")
  }

  @Test func addingToTheComposerKeepsAPanelBesideItsSession() throws {
    var state = try withProjectSession()
    state.detailSession = "s1"
    state.togglePanel(.files)
    let showing = state

    let revealed = state.revealComposer(for: "s1", panelCoversSession: false)
    #expect(revealed)
    #expect(state == showing)
  }

  @Test func addingToTheComposerOfAPreviousSessionLeavesTheCurrentSessionAndPanelAlone() throws {
    var state = try withProjectSession()
    let other = try session(F.session(id: "s2", workspace: "c1", project: "p1", title: ""))
    state.select(other)
    state.detailSession = other.id
    state.togglePanel(.files)
    let showing = state

    let revealed = state.revealComposer(for: "s1", panelCoversSession: true)
    #expect(!revealed)
    #expect(state == showing)
  }

  @Test func aPushedPageUsesOnlyAnEmptyColumnUnlessTheReportWasClosed() throws {
    var state = try withProjectSession()
    state.detailSession = "s1"
    state.togglePanel(.files)
    state.reportArrived(for: "s1")
    #expect(state.panel == .files)
    state.togglePanel(.files)
    state.reportArrived(for: "s2")
    #expect(state.panel == nil)
    state.reportArrived(for: "s1")
    #expect(state.panel == .report)
    state.togglePanel(.report)
    state.reportArrived(for: "s1")
    #expect(state.panel == nil)
    state.togglePanel(.report)
    #expect(state.closedReports.isEmpty)
  }

  @Test func aPushedPageLeavesThePanelTheUserOpenedAsItIs() throws {
    for panel in [PanelKind.report, .terminal, .files, .processes] {
      var state = try withProjectSession()
      state.detailSession = "s1"
      state.togglePanel(panel)
      let opened = state
      state.reportArrived(for: "s1")
      #expect(state == opened)
    }
  }

  @Test func aReportGoesWithItsLastPage() throws {
    var state = try withProjectSession()
    state.togglePanel(.report)
    #expect(state.panel == .report)
    state.reportWent()
    #expect(state.panel == nil)
    state.togglePanel(.files)
    state.reportWent()
    #expect(state.panel == .files)
  }

  @Test func aTouchIsASwipeOnlyOnceItGoesFarEnoughSideways() {
    var tracker = SwipeTracker()
    #expect(tracker.move(dx: 30, dy: 5) == .undecided)
    #expect(tracker.move(dx: 60, dy: 10) == .swiped(right: true))
    #expect(tracker.move(dx: 0, dy: 100) == .swiped(right: true))

    var steep = SwipeTracker()
    #expect(steep.move(dx: 60, dy: 31) == .undecided)
    #expect(steep.move(dx: -80, dy: 30) == .swiped(right: false))

    var scroll = SwipeTracker()
    #expect(scroll.move(dx: 4, dy: 13) == .cancelled)
    #expect(scroll.move(dx: 100, dy: 13) == .cancelled)

    var twoFingers = SwipeTracker()
    #expect(twoFingers.move(dx: 60, dy: 0, touches: 2) == .cancelled)

    #expect(SwipeTracker.direction(right: true, rightToLeft: false) == .towardTrailing)
    #expect(SwipeTracker.direction(right: true, rightToLeft: true) == .towardLeading)
  }

  @Test func aProjectFoldsByDefaultOnlyWhileInactiveAndAChoiceLastsUntilThatChanges() throws {
    let project = try JSONDecoder().decode(
      ControlOutput.Project.self, from: Data(F.frame(F.project(id: "p", workspace: "c", name: "p")).utf8))
    let active = ProjectEntry(
      project: project, rows: [NestedSession(session: try session(F.session(id: "s", workspace: "c", title: "")))],
      top: .idle)
    let inactive = ProjectEntry(project: project, rows: [], top: nil)
    var state = NavigationState()
    #expect(!state.isCollapsed(active))
    #expect(state.isCollapsed(inactive))
    state.setCollapsed(true, active)
    #expect(state.isCollapsed(active))
    #expect(state.isCollapsed(inactive))
    state.setCollapsed(false, inactive)
    #expect(!state.isCollapsed(inactive))
    #expect(!state.isCollapsed(active))
  }
}

/// The panels offered by each owner, using a project without a shell terminal.
@MainActor
@Suite struct PanelAvailabilityTests {
  @Test func aProjectOffersItsSelectedSessionsReportOnlyWhileItHasPages() {
    let store = DeviceStore()
    #expect(store.panels(for: .project("p1")).offered == [.terminal, .files, .processes])
    let withReport = store.panels(for: .project("p1"), projectReport: true)
    #expect(withReport.offered == [.report, .terminal, .files, .processes])
    #expect(withReport.swipeable == [.report, .files, .processes])
  }

  @Test func aWorkspaceAlwaysCyclesBetweenReportAndProcesses() {
    let store = DeviceStore()
    let workspace = store.panels(for: .hubSession("k"))
    #expect(workspace.offered == [.report, .processes])
    #expect(workspace.swipeable == workspace.offered)
    #expect(store.panels(for: nil) == .none)
  }
}
