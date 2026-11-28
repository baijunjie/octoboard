import Foundation
import OctoboardProtocol

/// The navigation rules of focus mode and the archive view ("Leaving focus mode, and what is remembered" and "What
/// belongs to what" in `docs/product/focus-mode.md`, "It closes" in `docs/product/archive-view.md`).
extension NavigationState {
  /// `focus` while what it names exists and belongs to `console`; an archived console session counts as gone, since it
  /// has no row any more.
  public static func resolve(
    _ focus: Focus?, console: String?, projects: [String: ControlOutput.Project],
    sessions: [String: ControlOutput.Session]
  ) -> Focus? {
    switch focus {
    case .project(let id)?:
      projects[id].flatMap { $0.consoleId == console ? .project(id) : nil }
    case .consoleSession(let id)?:
      sessions[id].flatMap {
        $0.kind == .console && $0.consoleId == console && $0.status != .archived ? .consoleSession(id) : nil
      }
    case nil:
      nil
    }
  }

  /// The focus mode of the console shown, ignoring one on something the console does not have.
  public func shownFocus(
    projects: [String: ControlOutput.Project], sessions: [String: ControlOutput.Session]
  ) -> Focus? {
    Self.resolve(currentFocus, console: consoleID, projects: projects, sessions: sessions)
  }

  /// The context the selected session's Focus mode item enters: a console session its own; a project session under a
  /// console session that console session's; any other its project's. Nil for an archived console session, or where the
  /// context is missing or belongs to another console.
  public static func focusTarget(
    for session: ControlOutput.Session, projects: [String: ControlOutput.Project],
    sessions: [String: ControlOutput.Session]
  ) -> Focus? {
    if session.kind == .console && session.status == .archived { return nil }
    let owner =
      session.kind == .console ? session : FocusContent.consoleSessionAbove(session, lookup: { sessions[$0] })
    let candidate: Focus? =
      owner.map { .consoleSession($0.id) } ?? session.projectId.map { .project($0) }
    return resolve(candidate, console: session.consoleId, projects: projects, sessions: sessions)
  }

  /// Whether `session` belongs to `focus`: every session of a project belongs to its focus mode; a console session's
  /// holds itself, its live team, and the archived sessions its archive reaches (bound to it, or to an archived session
  /// bound to it), so an archived session of a coordinator that is still live belongs to its project alone.
  public static func belongs(
    _ session: ControlOutput.Session, to focus: Focus, sessions: [String: ControlOutput.Session]
  ) -> Bool {
    switch focus {
    case .project(let id):
      return session.projectId == id
    case .consoleSession(let id):
      if session.id == id { return true }
      if session.status != .archived {
        return FocusContent.consoleSessionAbove(session, lookup: { sessions[$0] })?.id == id
      }
      if session.boundTo == id { return true }
      guard let owner = session.boundTo.flatMap({ sessions[$0] }) else { return false }
      return owner.status == .archived && owner.boundTo == id
    }
  }

  /// Enters `focus` in the console shown.
  public mutating func enterFocus(_ focus: Focus) {
    currentFocus = focus
  }

  /// Leaves the focus mode of the console shown.
  public mutating func leaveFocus() {
    currentFocus = nil
  }

  /// Selects `session` from anywhere (the sidebar, a focus mode's card, the archive view). The sidebar follows it: the
  /// focus mode is left when the session does not belong to what is in focus, unless `enterFocus` asks for the focus
  /// mode of this console session itself; the archive view gives way.
  public mutating func selectSession(
    _ session: ControlOutput.Session, sessions: [String: ControlOutput.Session], enterFocus: Bool = false
  ) {
    let previous = focus[session.consoleId]
    select(session)
    if enterFocus {
      focus[session.consoleId] = .consoleSession(session.id)
    } else if let previous, !Self.belongs(session, to: previous, sessions: sessions) {
      focus[session.consoleId] = nil
    }
  }

  /// Opens the archive view for `target` over the session view. A sidebar floating over it, which the view would sit
  /// behind, closes.
  public mutating func openArchive(_ target: ArchiveTarget) {
    archive = target
    if overlay == .sidebar { overlay = nil }
  }

  public mutating func closeArchive() {
    archive = nil
  }
}
