import Foundation
import OctoboardProtocol

/// A kind of right-pane panel, in the top bar's order of toggles.
public enum PanelKind: String, Sendable {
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
  /// A swipe can open an empty panel, but must never start a shell.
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
  /// `ReportPresence.offers`). Loading an empty process list leaves the swipe order intact.
  public func panels(for owner: PaneOwner?, projectReport: Bool = false) -> PanelAvailability {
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

/// Selection and panel state belong to the device and survive window resizing.
public struct NavigationState: Equatable, Sendable {
  private var hasPreparedWorkspace = false
  public var consoleID: String?
  /// The session last selected in each console.
  public var selectedSessions: [String: String] = [:]
  /// A session explicitly opened in the workspace, independent of the list's remembered selection.
  public var detailSession: String?
  /// A panel opened from the list can have a workspace of its own.
  public var panelWorkspace: Bool { detailSession == nil && panel != nil }
  public var showsWorkspace: Bool { detailSession != nil || archive != nil || panelWorkspace }

  public mutating func closeWorkspace() {
    detailSession = nil
    archive = nil
    panel = nil
  }

  public var owner: PaneOwner?
  public var panel: PanelKind?
  /// The panel last shown per kind of owner, used when swiping from the session.
  public var lastShown: [PaneOwner.Kind: PanelKind] = [:]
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

  /// Whose full archive the archive view shows over the session view (`docs/product/archive-view.md`).
  public enum ArchiveTarget: Hashable, Sendable {
    case project(String)
    case console(String)
  }

  /// The archive view open over the session view; nil when none is.
  public var archive: ArchiveTarget?

  public init() {}

  /// The session selected in the console shown.
  public var selectedSession: String? {
    consoleID.flatMap { selectedSessions[$0] }
  }

  /// Restores the workspace once its device has a snapshot. If the saved selection is gone, the first live row
  /// across the sidebar's consoles supplies a session. A console deliberately left without a selection stays that way.
  @MainActor
  public mutating func prepareWorkspace(
    in store: DeviceStore, remembering remembered: String?, order: SessionOrder
  ) {
    guard store.hasSnapshot else { return }
    if let detailSession {
      if let session = store.sessions[detailSession], session.consoleId == consoleID,
        store.consoles[session.consoleId] != nil,
        session.projectId.map({ store.projects[$0]?.consoleId == session.consoleId }) ?? true
      {
        return
      }
      closeWorkspace()
    }
    if panelWorkspace && store.existing(owner) == nil { closeWorkspace() }
    if showsWorkspace { return }
    let wasPrepared = hasPreparedWorkspace
    hasPreparedWorkspace = true
    if let session = store.workspaceSession(selectedSession), session.consoleId == consoleID {
      if store.existing(owner) == nil { owner = .own(of: session) }
      return
    }
    if wasPrepared, let consoleID, store.consoles[consoleID] != nil {
      showConsole(consoleID, sessions: [:])
      return
    }
    if let session = store.workspaceSession(remembered) {
      select(session)
      return
    }
    for console in store.orderedConsoles {
      let content = store.content(console: console.id, order: order)
      let first = content.consoleSessions.first ?? content.projects.lazy.compactMap { $0.rows.first }.first
      if let first {
        select(first.session)
        return
      }
    }
    if let console = store.orderedConsoles.first {
      showConsole(console.id, sessions: [:])
    } else {
      consoleID = nil
      owner = nil
    }
  }

  /// Remembers `session` as its console's selected row, gives the right pane its owner and clears the panel and
  /// archive. Opening a detail is a separate action.
  public mutating func select(_ session: ControlOutput.Session) {
    consoleID = session.consoleId
    selectedSessions[session.consoleId] = session.id
    owner = .own(of: session)
    panel = nil
    archive = nil
  }

  /// Makes `console` the one shown: the right pane goes to the own owner of the session last selected there, and to
  /// nothing when none is.
  public mutating func showConsole(_ console: String, sessions: [String: ControlOutput.Session]) {
    if consoleID != console { closeWorkspace() }
    consoleID = console
    if let id = selectedSessions[console], let session = sessions[id] {
      owner = .own(of: session)
    } else {
      selectedSessions[console] = nil
      owner = nil
    }
    panel = nil
    archive = nil
  }

  public mutating func togglePanel(_ kind: PanelKind) {
    if panel == kind {
      panel = nil
      noteReport(kind, open: false)
    } else {
      open(kind)
      noteReport(kind, open: true)
    }
  }

  /// Remembers whether the user left the selected project session's Report panel open, where `panel` is it.
  private mutating func noteReport(_ panel: PanelKind, open: Bool) {
    guard panel == .report, case .project = owner, let session = selectedSession else { return }
    if open { closedReports.remove(session) } else { closedReports.insert(session) }
  }

  /// Newly published pages may use a vacant third column, without interrupting another panel.
  public mutating func reportArrived(for session: String) {
    guard case .project = owner, detailSession == session, panel == nil, !closedReports.contains(session)
    else { return }
    open(.report)
  }

  public mutating func reportWent() {
    if case .project = owner, panel == .report { panel = nil }
  }

  mutating func open(_ kind: PanelKind) {
    panel = kind
    if let owner { lastShown[owner.kind] = kind }
  }

  /// A forward swipe cycles through offered panels without starting a shell.
  public mutating func advancePanel(in panels: PanelAvailability) {
    guard let owner, !panels.swipeable.isEmpty else { return }
    if let panel {
      let order = panels.offered
      let split = order.firstIndex(of: panel).map { $0 + 1 } ?? order.startIndex
      let next =
        order[split...].first(where: panels.swipeable.contains)
        ?? order[..<split].first(where: panels.swipeable.contains)
      if let next, next != panel {
        open(next)
      }
    } else if let last = lastShown[owner.kind], panels.swipeable.contains(last) {
      open(last)
    } else if let first = panels.offered.first(where: { panels.swipeable.contains($0) }) {
      open(first)
    }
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

extension DeviceStore {
  /// A live session that still has its place in this device's workspace.
  public func workspaceSession(_ id: String?) -> ControlOutput.Session? {
    guard let id, let session = sessions[id], session.status != .archived, consoles[session.consoleId] != nil,
      session.projectId.map({ projects[$0]?.consoleId == session.consoleId }) ?? true
    else { return nil }
    return session
  }
}

extension NavigationState {
  /// Opens a session's detail and makes it the current selection in its console.
  public mutating func selectSession(_ session: ControlOutput.Session) {
    select(session)
    detailSession = session.id
  }

  public mutating func openArchive(_ target: ArchiveTarget) {
    archive = target
    panel = nil
  }

  public mutating func closeArchive() {
    archive = nil
  }
}
