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
private let consolePanels = PanelAvailability(offered: [.report, .processes], swipeable: [.report, .processes])

@Suite struct NavigationTests {
  private func withProjectSession() throws -> NavigationState {
    var state = NavigationState()
    state.select(try session(F.session(id: "s1", console: "c1", project: "p1", title: "")))
    return state
  }

  @Test func selectingASessionGivesTheRightPaneToItsOwnOwnerAndClosesTheOverlay() throws {
    var state = NavigationState()
    state.overlay = .sidebar
    state.select(try session(F.session(id: "s1", console: "c1", project: "p1", title: "")))
    #expect(state.owner == .project("p1"))
    #expect(state.overlay == nil)
    #expect(state.selectedSession == "s1")
    state.select(try session(F.session(id: "cs", console: "c2", title: "")))
    #expect(state.owner == .consoleSession("cs"))
    #expect(state.consoleID == "c2")
  }

  @Test func switchingConsoleShowsTheSessionLastSelectedThere() throws {
    var state = try withProjectSession()
    let other = try session(F.session(id: "s2", console: "c2", title: ""))
    state.select(other)
    state.showConsole("c1", sessions: ["s2": other])
    // s1 is not among the sessions any more: no session is shown there, and no right pane.
    #expect(state.selectedSession == nil)
    #expect(state.owner == nil)
    state.showConsole("c2", sessions: ["s2": other])
    #expect(state.owner == .consoleSession("s2"))
  }

  @Test func aSwipeTowardTheTrailingEdgeClosesThePanelElseOpensTheSidebar() throws {
    var state = try withProjectSession()
    state.overlay = .panel(.files)
    state.swipe(.towardTrailing, panels: projectPanels, hasConsole: true)
    #expect(state.overlay == nil)
    state.swipe(.towardTrailing, panels: projectPanels, hasConsole: true)
    #expect(state.overlay == .sidebar)
    // With the sidebar already open, nothing more happens.
    state.swipe(.towardTrailing, panels: projectPanels, hasConsole: true)
    #expect(state.overlay == .sidebar)

    var empty = NavigationState()
    empty.swipe(.towardTrailing, panels: .none, hasConsole: false)
    #expect(empty.overlay == nil)
  }

  @Test func aSwipeTowardTheLeadingEdgeClosesTheSidebarElseOpensAndCyclesPanels() throws {
    var state = try withProjectSession()
    state.overlay = .sidebar
    state.swipe(.towardLeading, panels: projectPanels, hasConsole: true)
    #expect(state.overlay == nil)
    // No panel shown yet: the first a swipe can open, Terminal being skipped without a shell.
    state.swipe(.towardLeading, panels: projectPanels, hasConsole: true)
    #expect(state.overlay == .panel(.files))
    state.swipe(.towardLeading, panels: projectPanels, hasConsole: true)
    #expect(state.overlay == .panel(.processes))
    // Wraps round to the first, skipping Terminal again.
    state.swipe(.towardLeading, panels: projectPanels, hasConsole: true)
    #expect(state.overlay == .panel(.files))
  }

  @Test func aSwipeOpensThePanelLastShownForTheOwnersKind() throws {
    var state = try withProjectSession()
    state.toggleFloatingPanel(.processes)
    state.toggleFloatingPanel(.processes)
    #expect(state.overlay == nil)
    state.swipe(.towardLeading, panels: projectPanels, hasConsole: true)
    #expect(state.overlay == .panel(.processes))

    // The last shown panel the swipe cannot open falls back to the first it can.
    state.overlay = nil
    state.lastShown[.project] = .terminal
    state.swipe(.towardLeading, panels: projectPanels, hasConsole: true)
    #expect(state.overlay == .panel(.files))
  }

  @Test func aSwipeWithASinglePanelItCanOpenDoesNothingMore() throws {
    var state = try withProjectSession()
    let only = PanelAvailability(offered: [.terminal, .files, .processes], swipeable: [.files])
    state.swipe(.towardLeading, panels: only, hasConsole: true)
    state.swipe(.towardLeading, panels: only, hasConsole: true)
    #expect(state.overlay == .panel(.files))

    var noOwner = NavigationState()
    noOwner.swipe(.towardLeading, panels: projectPanels, hasConsole: true)
    #expect(noOwner.overlay == nil)
  }

  @Test func openingThePanelOrTheSidebarClosesTheOther() throws {
    var state = try withProjectSession()
    state.toggleSidebarOverlay()
    state.toggleFloatingPanel(.files)
    #expect(state.overlay == .panel(.files))
    state.toggleSidebarOverlay()
    #expect(state.overlay == .sidebar)
  }

  @Test func narrowingFloatsThePanelLastOnScreenWhileItIsOpen() throws {
    var state = try withProjectSession()
    state.togglePanel(.processes, panels: projectPanels, docks: { _ in true })
    #expect(state.openPanels(projectPanels) == [.files, .processes])
    state.becameNarrow(panels: projectPanels)
    #expect(state.overlay == .panel(.processes))
    state.becameWide()
    #expect(state.overlay == nil)
    // The stacks are left as they were.
    #expect(state.openPanels(projectPanels) == [.files, .processes])
  }

  @Test func aFloatingGroupIsRevealedBeforeAToggleClosesItsCard() throws {
    var state = try withProjectSession()
    state.togglePanel(.files, panels: projectPanels, docks: { _ in false })
    #expect(state.floatingGroupRevealed)
    #expect(state.openPanels(projectPanels) == [.files])
    state.togglePanel(.files, panels: projectPanels, docks: { _ in false })
    #expect(state.openPanels(projectPanels).isEmpty)
    #expect(!state.floatingGroupRevealed)
    state.togglePanel(.files, panels: projectPanels, docks: { _ in false })
    state.floatingGroupRevealed = false
    state.togglePanel(.files, panels: projectPanels, docks: { _ in false })
    #expect(state.floatingGroupRevealed)
    #expect(state.openPanels(projectPanels) == [.files])
    #expect(consolePanels.offered.first == .report)
  }

  @Test func aToggleThatAddsACardTheDockCannotHoldRevealsTheFloatingGroup() throws {
    var state = try withProjectSession()
    // A wide window whose dock holds two cards and no more ("Docking capacity" in docs/product/pane-docking.md).
    let layout = PaneLayout(narrow: false, width: 1100, sidebarDocked: true)
    state.togglePanel(.terminal, panels: projectPanels, docks: layout.docks(cards:))
    #expect(state.openPanels(projectPanels) == [.terminal, .files])
    #expect(!state.floatingGroupRevealed)
    state.togglePanel(.processes, panels: projectPanels, docks: layout.docks(cards:))
    #expect(state.openPanels(projectPanels) == [.terminal, .files, .processes])
    #expect(state.floatingGroupRevealed)
    #expect(state.isOnScreen(.processes, panels: projectPanels, docked: layout.docks(cards: 3)))
  }

  @Test func aPushedPageOpensTheReportInAWideWindowUnlessTheUserClosedIt() throws {
    var state = try withProjectSession()
    let wide = PaneLayout(narrow: false)
    let withReport = PanelAvailability(offered: [.report] + projectPanels.offered, swipeable: projectPanels.swipeable)
    state.reportArrived(for: "s1", layout: wide)
    #expect(state.openPanels(withReport) == [.report, .files])
    // Closed by the user: a later page brings the toggle back, not the panel.
    state.togglePanel(.report, panels: withReport, docks: { _ in true })
    #expect(state.closedReports == ["s1"])
    state.reportArrived(for: "s1", layout: wide)
    #expect(state.openPanels(withReport) == [.files])
    // Opened again by the user, it is remembered as open.
    state.togglePanel(.report, panels: withReport, docks: { _ in true })
    #expect(state.closedReports.isEmpty)
    // Another session's page, and a narrow window, open nothing.
    var other = try withProjectSession()
    other.reportArrived(for: "s2", layout: wide)
    other.reportArrived(for: "s1", layout: PaneLayout(narrow: true))
    #expect(other.openPanels(withReport) == [.files])
    #expect(other.overlay == nil)
  }

  @Test func aReportFloatingInANarrowWindowGoesWithItsLastPage() throws {
    var state = try withProjectSession()
    state.toggleFloatingPanel(.report)
    #expect(state.overlay == .panel(.report))
    state.reportWent()
    #expect(state.overlay == nil)
    state.toggleFloatingPanel(.files)
    state.reportWent()
    #expect(state.overlay == .panel(.files))
  }

  @Test func dockingFollowsTheDesktopWindowsCapacity() {
    #expect(Docking.isNarrow(width: 768))
    #expect(!Docking.isNarrow(width: 769))
    #expect(!Docking.rightGroupDocks(width: 900, sidebarDocked: true, cards: 1))
    #expect(Docking.rightGroupDocks(width: 984, sidebarDocked: true, cards: 2))
    #expect(!Docking.rightGroupDocks(width: 1200, sidebarDocked: true, cards: 3))
    #expect(Docking.rightGroupDocks(width: 900, sidebarDocked: false, cards: 2))
    #expect(!Docking.rightGroupDocks(width: 900, sidebarDocked: false, cards: 3))
    #expect(Docking.rightGroupDocks(width: 994, sidebarDocked: false, cards: 4))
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
      ControlOutput.Project.self, from: Data(F.frame(F.project(id: "p", console: "c", name: "p")).utf8))
    let active = ProjectEntry(
      project: project, rows: [NestedSession(session: try session(F.session(id: "s", console: "c", title: "")))],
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

/// What the right pane's owner offers, from what is known of a session's pages and a Processes list (a project with no
/// shell terminal, so its Terminal panel is never swiped to).
@MainActor
@Suite struct PanelAvailabilityTests {
  @Test func aProjectOffersItsSelectedSessionsReportOnlyWhileItHasPages() {
    let store = DeviceStore()
    #expect(store.panels(for: .project("p1")).offered == [.terminal, .files, .processes])
    let withReport = store.panels(for: .project("p1"), projectReport: true)
    #expect(withReport.offered == [.report, .terminal, .files, .processes])
    #expect(withReport.swipeable == [.report, .files, .processes])
    #expect(store.panels(for: .consoleSession("k")).offered == [.report, .processes])
  }

  @Test func aSwipeSkipsProcessesOnceItsListIsKnownToBeEmpty() {
    let store = DeviceStore()
    let console = store.panels(for: .consoleSession("k"), processesEmpty: true)
    #expect(console.offered == [.report, .processes])
    #expect(console.swipeable == [.report])
    #expect(store.panels(for: .project("p1"), processesEmpty: true).swipeable == [.files])
    #expect(ProcessList.isKnownEmpty(loaded: true, filtered: false, trees: [], removed: []))
    // Not known while unread, or while the list shown is one session's.
    #expect(!ProcessList.isKnownEmpty(loaded: false, filtered: false, trees: [], removed: []))
    #expect(!ProcessList.isKnownEmpty(loaded: true, filtered: true, trees: [], removed: []))
  }
}

@Suite struct TopBarLayoutTests {
  /// Measured on an iPhone 17 Pro's 402-point bar: the sidebar button and the view switch end at 133 points, the three
  /// panel toggles start at 214, leaving 81 points between them, which the title has to fit in.
  @Test func theTitleFitsTheGapBetweenTheEnds() {
    let title = TopBarLayout.titleWidth(barWidth: 402, leading: 2, trailing: 3)
    #expect(title <= 81)
    // Room for the glyph and a few letters.
    #expect(title > TopBarLayout.minimumTitle + 24)
  }

  @Test func aWiderBarOrFewerButtonsLeaveTheTitleMore() {
    let phone = TopBarLayout.titleWidth(barWidth: 402, leading: 2, trailing: 3)
    #expect(TopBarLayout.titleWidth(barWidth: 744, leading: 2, trailing: 3) > phone)
    #expect(TopBarLayout.titleWidth(barWidth: 402, leading: 1, trailing: 3) > phone)
    #expect(TopBarLayout.titleWidth(barWidth: 402, leading: 2, trailing: 4) < phone)
  }

  @Test func aCrowdedBarStillKeepsTheStatusGlyph() {
    #expect(TopBarLayout.titleWidth(barWidth: 320, leading: 2, trailing: 5) == TopBarLayout.minimumTitle)
  }
}
