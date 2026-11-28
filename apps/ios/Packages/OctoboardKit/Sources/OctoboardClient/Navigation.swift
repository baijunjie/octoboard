import Foundation
import OctoboardProtocol

/// A kind of right-pane panel, in the top bar's order of toggles, which is also their stacking order.
public enum PanelKind: String, CaseIterable, Sendable {
  case report
  case terminal
  case files
  case processes
}

/// What owns the right pane: a project, whose panels every session of it shares, or a console session.
public enum PaneOwner: Hashable, Sendable {
  case project(String)
  case consoleSession(String)

  public enum Kind: Hashable, Sendable {
    case project
    case consoleSession
  }

  public var kind: Kind {
    switch self {
    case .project: .project
    case .consoleSession: .consoleSession
    }
  }

  /// The pane a session has of its own: its project's, or for a console session (or a session of a kind this build
  /// does not know that belongs to no project) its own.
  public static func own(of session: ControlOutput.Session) -> PaneOwner {
    if let project = session.projectId { return .project(project) }
    return .consoleSession(session.id)
  }
}

/// Which panels the owner offers, and which of them a swipe may open.
public struct PanelAvailability: Equatable, Sendable {
  /// The panels the top bar has a toggle for, in their order.
  public var offered: [PanelKind]
  /// Those a swipe may open: Processes is skipped once its list is known to be empty, Terminal while the project has
  /// no shell terminal, so a swipe never starts a shell.
  public var swipeable: [PanelKind]

  public init(offered: [PanelKind], swipeable: [PanelKind]) {
    self.offered = offered
    self.swipeable = swipeable
  }

  public static let none = PanelAvailability(offered: [], swipeable: [])
}

extension DeviceStore {
  /// The panels `owner` offers ("What the right pane shows" in `docs/product/right-pane-panels.md`). A project offers
  /// its selected session's Report panel only while `projectReport` (the session has pages, or listing them failed:
  /// `ReportPresence.offers`). A swipe skips Processes while `processesEmpty` (its list is known to be empty) and a
  /// project's Terminal while the project has no shell terminal, so a swipe never starts a shell.
  public func panels(for owner: PaneOwner?, projectReport: Bool = false, processesEmpty: Bool = false)
    -> PanelAvailability
  {
    let offered: [PanelKind]
    switch owner {
    case nil:
      return .none
    case .project:
      offered = (projectReport ? [.report] : []) + [.terminal, .files, .processes]
    case .consoleSession:
      offered = [.report, .processes]
    }
    return PanelAvailability(
      offered: offered,
      swipeable: offered.filter { panel in
        switch (panel, owner) {
        case (.processes, _): !processesEmpty
        case (.terminal, .project(let project)): hasShellTerminal(project: project)
        default: true
        }
      })
  }

  /// `owner` while its record still exists: a removed project or deleted console session leaves no right pane.
  public func existing(_ owner: PaneOwner?) -> PaneOwner? {
    switch owner {
    case .project(let id) where projects[id] != nil: owner
    case .consoleSession(let id) where sessions[id] != nil: owner
    default: nil
    }
  }
}

/// Which way a finger moved, in the reading direction: toward the trailing edge (right in a left-to-right language)
/// or toward the leading edge.
public enum SwipeDirection: Sendable {
  case towardTrailing
  case towardLeading
}

/// Where the interface of one device stands: the console shown, the session selected in each console, the right
/// pane's owner, what floats over the session view in a narrow window, and the docked layout of a wide one. The rules
/// are those of the desktop window: "What the right pane shows" in `docs/product/window-layout.md`,
/// `docs/product/right-pane-panels.md`, `docs/product/sidebar-drawer.md` and `docs/product/touch-swipes.md`.
public struct NavigationState: Equatable, Sendable {
  /// What floats over the session view in a narrow window: never more than one at a time.
  public enum Overlay: Equatable, Sendable {
    case sidebar
    case panel(PanelKind)
  }

  public var consoleID: String?
  /// The session last selected in each console.
  public var selectedSessions: [String: String] = [:]
  public var owner: PaneOwner?
  public var overlay: Overlay?
  /// The panel last on screen per kind of owner.
  public var lastShown: [PaneOwner.Kind: PanelKind] = [:]
  /// The open panels of the wide layout, per kind of owner, in stacking order.
  public var stacks: [PaneOwner.Kind: [PanelKind]] = [.project: [.files], .consoleSession: [.report]]
  /// Whether the user wants the sidebar docked in a wide window.
  public var sidebarDocked = true
  /// Whether the right group, when it has to float in a wide window, is revealed.
  public var floatingGroupRevealed = false
  /// The project sessions whose Report panel the user closed: a page pushed later brings its toggle back but does not
  /// open the panel ("What is remembered" in `docs/product/right-pane-panels.md`).
  public var closedReports: Set<String> = []
  /// Projects the user folded or unfolded, with whether the project was active then: the choice lasts until the
  /// project gains its first unarchived session or loses its last.
  public var folds: [String: Fold] = [:]

  public struct Fold: Equatable, Sendable {
    public var collapsed: Bool
    public var whileActive: Bool
  }

  /// What the sidebar gives itself over to instead of the whole console ("Focus mode" in `docs/product/focus-mode.md`).
  public enum Focus: Hashable, Sendable {
    case project(String)
    case consoleSession(String)
  }

  /// Whose full archive the archive view shows over the session view (`docs/product/archive-view.md`).
  public enum ArchiveTarget: Hashable, Sendable {
    case project(String)
    case consoleSession(String)
    case console(String)
  }

  /// The focus mode the sidebar is in, per console; none shows the whole console.
  public var focus: [String: Focus] = [:]
  /// The archive view open over the session view; nil when none is.
  public var archive: ArchiveTarget?

  public init() {}

  /// The focus mode of the console shown.
  public var currentFocus: Focus? {
    get { consoleID.flatMap { focus[$0] } }
    set { if let consoleID { focus[consoleID] = newValue } }
  }

  /// The session selected in the console shown.
  public var selectedSession: String? {
    consoleID.flatMap { selectedSessions[$0] }
  }

  /// Selects `session`: it becomes its console's selected session, the right pane goes to its own owner, and a
  /// narrow window shows its view with nothing over it; an open archive view gives way.
  public mutating func select(_ session: ControlOutput.Session) {
    consoleID = session.consoleId
    selectedSessions[session.consoleId] = session.id
    owner = .own(of: session)
    overlay = nil
    archive = nil
  }

  /// Makes `console` the one shown: the right pane goes to the own owner of the session last selected there, and to
  /// nothing when none is.
  public mutating func showConsole(_ console: String, sessions: [String: ControlOutput.Session]) {
    consoleID = console
    if let id = selectedSessions[console], let session = sessions[id] {
      owner = .own(of: session)
    } else {
      selectedSessions[console] = nil
      owner = nil
    }
    if case .panel = overlay { overlay = nil }
    archive = nil
  }

  // MARK: Narrow

  /// The sidebar button of a narrow window: opens the sidebar over the session view (closing a floating panel), or
  /// closes it.
  public mutating func toggleSidebarOverlay() {
    if overlay == .sidebar {
      overlay = nil
    } else {
      overlay = .sidebar
    }
  }

  /// A panel toggle of a narrow window: floats `panel` in place of whatever floats (the sidebar included), or closes it
  /// while it is the one floating.
  public mutating func toggleFloatingPanel(_ panel: PanelKind) {
    if overlay == .panel(panel) {
      overlay = nil
      noteReport(panel, open: false)
    } else {
      float(panel)
      noteReport(panel, open: true)
    }
  }

  /// Remembers whether the user left the selected project session's Report panel open, where `panel` is it.
  private mutating func noteReport(_ panel: PanelKind, open: Bool) {
    guard panel == .report, case .project = owner, let session = selectedSession else { return }
    if open { closedReports.remove(session) } else { closedReports.insert(session) }
  }

  /// A page was pushed to `session`, which had none: in a wide window its Report panel opens in its project's stack,
  /// unless the user closed it for that session. A narrow window floats nothing by itself: only the toggle comes.
  public mutating func reportArrived(for session: String, layout: PaneLayout) {
    guard !layout.narrow, case .project = owner, selectedSession == session, !closedReports.contains(session)
    else { return }
    var stack = stacks[.project] ?? []
    guard !stack.contains(.report) else { return }
    stack.append(.report)
    stack.sort(by: PanelKind.stackingOrder)
    stacks[.project] = stack
  }

  /// The selected project session's Report panel is no longer offered (its last page was deleted): a Report panel
  /// floating over the session view goes with it. A docked one leaves the stack's open panels by itself, being no
  /// longer offered.
  public mutating func reportWent() {
    if case .project = owner, overlay == .panel(.report) { overlay = nil }
  }

  private mutating func float(_ panel: PanelKind) {
    overlay = .panel(panel)
    if let owner { lastShown[owner.kind] = panel }
  }

  /// A swipe in a narrow window, by the precedence of `docs/product/touch-swipes.md`. `hasConsole` is false where
  /// there is no sidebar to open.
  public mutating func swipe(_ direction: SwipeDirection, panels: PanelAvailability, hasConsole: Bool) {
    switch direction {
    case .towardTrailing:
      if case .panel = overlay {
        overlay = nil
      } else if overlay == nil, hasConsole {
        overlay = .sidebar
      }
    case .towardLeading:
      if overlay == .sidebar {
        overlay = nil
        return
      }
      guard let owner, !panels.swipeable.isEmpty else { return }
      if case .panel(let floating) = overlay {
        let order = panels.offered
        let start = order.firstIndex(of: floating) ?? -1
        let rotated = (1...order.count).map { order[(start + $0 + order.count) % order.count] }
        if let next = rotated.first(where: { panels.swipeable.contains($0) }), next != floating {
          float(next)
        }
      } else if let last = lastShown[owner.kind], panels.swipeable.contains(last) {
        float(last)
      } else if let first = panels.offered.first(where: { panels.swipeable.contains($0) }) {
        float(first)
      }
    }
  }

  /// The window became narrow: floats the panel last on screen while it is still open in the stack, else the first
  /// open panel in stacking order, else nothing; nothing while the sidebar is open.
  public mutating func becameNarrow(panels: PanelAvailability) {
    guard overlay == nil, let owner else { return }
    let open = (stacks[owner.kind] ?? []).filter(panels.offered.contains)
    if let last = lastShown[owner.kind], open.contains(last) {
      overlay = .panel(last)
    } else if let first = open.first {
      overlay = .panel(first)
    }
  }

  /// The window became wide: nothing floats over the session view any more; the stacks show as they were.
  public mutating func becameWide() {
    overlay = nil
  }

  // MARK: Wide

  /// The open panels of the wide layout for the current owner, among those it offers.
  public func openPanels(_ panels: PanelAvailability) -> [PanelKind] {
    guard let owner else { return [] }
    return (stacks[owner.kind] ?? []).filter(panels.offered.contains)
  }

  /// Whether `panel` is on screen in the wide layout: open, and docked or in a revealed floating group.
  public func isOnScreen(_ panel: PanelKind, panels: PanelAvailability, docked: Bool) -> Bool {
    openPanels(panels).contains(panel) && (docked || floatingGroupRevealed)
  }

  /// A panel toggle of a wide window. `docks` says whether a right group of so many open cards docks: a panel added
  /// to a group that then floats reveals it, as opening a panel shows the dock or reveals the floating group
  /// (`docs/product/pane-docking.md`).
  public mutating func togglePanel(_ panel: PanelKind, panels: PanelAvailability, docks: (Int) -> Bool) {
    guard let owner else { return }
    var stack = stacks[owner.kind] ?? []
    let shown = { (stack: [PanelKind]) in stack.filter(panels.offered.contains).count }
    let docked = docks(shown(stack))
    let open = stack.contains(panel)
    if open && (docked || floatingGroupRevealed) {
      stack.removeAll { $0 == panel }
      if shown(stack) == 0 { floatingGroupRevealed = false }
      noteReport(panel, open: false)
    } else if open {
      floatingGroupRevealed = true
    } else {
      stack.append(panel)
      stack.sort(by: PanelKind.stackingOrder)
      floatingGroupRevealed = !docks(shown(stack))
      lastShown[owner.kind] = panel
      noteReport(panel, open: true)
    }
    stacks[owner.kind] = stack
  }

  // MARK: Folding

  /// Whether `project` is folded: by default when it has no unarchived session.
  public func isCollapsed(_ project: ProjectEntry) -> Bool {
    if let fold = folds[project.id], fold.whileActive == project.isActive { return fold.collapsed }
    return !project.isActive
  }

  public mutating func setCollapsed(_ collapsed: Bool, _ project: ProjectEntry) {
    folds[project.id] = Fold(collapsed: collapsed, whileActive: project.isActive)
  }
}

/// Whether each side of a wide window can dock ("Docking capacity" in `docs/product/pane-docking.md`). The widths are
/// the desktop window's, in points.
public enum Docking {
  /// The widest window that still takes the sliding layout.
  public static let narrowLimit: Double = 768

  /// Whether a window of `width` points uses the sliding layout.
  public static func isNarrow(width: Double) -> Bool { width <= narrowLimit }

  /// Whether a right group of `cards` open cards docks beside the session view.
  public static func rightGroupDocks(width: Double, sidebarDocked: Bool, cards: Int) -> Bool {
    guard width > narrowLimit, cards > 0 else { return false }
    if sidebarDocked { return width >= (cards <= 2 ? 984 : 1254) }
    return cards <= 2 || width >= 994
  }
}

/// The top bar's layout: its title sits between the buttons at either end, centred where it can be and moved off the
/// centre where it cannot, so it has the gap the two ends leave. The bar drops a title wider than that gap, status glyph
/// and all, so the title is given that width and truncates instead.
public enum TopBarLayout {
  /// The width of a bar button.
  public static let buttonWidth: Double = 44
  /// The space between two buttons at one end.
  public static let buttonSpacing: Double = 16
  /// What an end takes beside its buttons: the bar's margin and the edge of the group its buttons sit in.
  public static let endInset: Double = 25
  /// The space kept between the title and either end.
  public static let titleGap: Double = 6
  /// The least width a title is given: its status glyph, which stays when no letter fits.
  public static let minimumTitle: Double = 16

  /// The width the end with `buttons` buttons takes from the bar's edge.
  public static func endWidth(buttons: Int) -> Double {
    guard buttons > 0 else { return endInset }
    return endInset + Double(buttons) * buttonWidth + Double(buttons - 1) * buttonSpacing
  }

  /// The widest the title may be in a bar of `width` with `leading` and `trailing` buttons.
  public static func titleWidth(barWidth width: Double, leading: Int, trailing: Int) -> Double {
    max(minimumTitle, width - endWidth(buttons: leading) - endWidth(buttons: trailing) - 2 * titleGap)
  }
}

/// Follows one touch and decides whether it is a sideways swipe ("What counts as a swipe" in
/// `docs/product/touch-swipes.md`): it counts once the finger has moved 56 points sideways while having moved at least
/// twice as far sideways as up or down; a move of more than 12 points up or down that is further than sideways makes
/// the rest of the touch a scroll; a second finger cancels it; one swipe per touch.
public struct SwipeTracker: Sendable {
  public enum Outcome: Equatable, Sendable {
    case undecided
    case cancelled
    /// The finger moved to the right (`true`) or left, physically; the caller maps it to the reading direction.
    case swiped(right: Bool)
  }

  public static let distance: Double = 56
  public static let scrollSlop: Double = 12

  public private(set) var outcome: Outcome = .undecided

  public init() {}

  /// Takes the touch's movement so far and how many fingers are down, and returns the outcome, which once decided does
  /// not change.
  public mutating func move(dx: Double, dy: Double, touches: Int = 1) -> Outcome {
    guard outcome == .undecided else { return outcome }
    if touches > 1 {
      outcome = .cancelled
    } else if abs(dy) > Self.scrollSlop && abs(dy) > abs(dx) {
      outcome = .cancelled
    } else if abs(dx) >= Self.distance && abs(dx) >= 2 * abs(dy) {
      outcome = .swiped(right: dx > 0)
    }
    return outcome
  }

  /// The physical direction mapped onto the reading direction.
  public static func direction(right: Bool, rightToLeft: Bool) -> SwipeDirection {
    right != rightToLeft ? .towardTrailing : .towardLeading
  }
}
