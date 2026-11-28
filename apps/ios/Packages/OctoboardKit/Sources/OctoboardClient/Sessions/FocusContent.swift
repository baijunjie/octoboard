import Foundation
import OctoboardProtocol

/// What a focus mode lists ("Focus mode" in `docs/product/focus-mode.md`), derived from the session records.
public enum FocusContent {
  /// The console session above `session`, which it reports to directly or through the bound coordinator that owns it;
  /// nil for an unbound session, one under an unbound project session, or one whose owner is not held. A binding that
  /// leads back on itself ends the walk.
  public static func consoleSessionAbove(
    _ session: ControlOutput.Session, lookup: (String) -> ControlOutput.Session?
  ) -> ControlOutput.Session? {
    var seen = Set<String>()
    var at = session
    while let ownerID = at.boundTo, seen.insert(at.id).inserted {
      guard let owner = lookup(ownerID) else { return nil }
      if owner.kind == .console { return owner }
      at = owner
    }
    return nil
  }

  /// The project sessions of `sessions` that no console session is above: unbound ones, and those bound to such. A team
  /// goes where its owner goes, which for a bound coordinator is its console session's focus mode.
  public static func notUnderConsoleSession(
    _ sessions: [ControlOutput.Session], lookup: (String) -> ControlOutput.Session?
  ) -> [ControlOutput.Session] {
    let byID = Dictionary(sessions.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    return sessions.filter { consoleSessionAbove($0, lookup: { byID[$0] ?? lookup($0) }) == nil }
  }

  /// The live sessions of a project's focus mode: with `includeUnderConsoleSessions` every one, otherwise those with no
  /// console session above them, nested under their owners.
  @MainActor
  public static func projectSessions(
    in store: DeviceStore, project: String, includeUnderConsoleSessions: Bool
  ) -> [NestedSession] {
    let live = store.sessions.values.filter { $0.projectId == project && $0.status != .archived }
    let listed =
      includeUnderConsoleSessions ? live : notUnderConsoleSession(live, lookup: { store.sessions[$0] })
    return store.statuses.liveRows(listed, sort: SessionOrder.standard.sessions)
  }

  /// The project's live sessions that its focus mode leaves to the summary: those with a live console session above
  /// them, grouped by that console session, in the console sessions section's order. Nil when there are none.
  @MainActor
  public static func boundElsewhere(
    in store: DeviceStore, project: String
  ) -> (count: Int, owners: [(owner: ControlOutput.Session, count: Int)])? {
    let statuses = store.statuses
    let projectSessions = store.sessions.values.filter { $0.projectId == project }
    let byID = Dictionary(projectSessions.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    var counts: [String: (owner: ControlOutput.Session, count: Int)] = [:]
    var count = 0
    for session in projectSessions where session.status != .archived {
      guard
        let owner = consoleSessionAbove(session, lookup: { byID[$0] ?? store.sessions[$0] }),
        owner.status != .archived
      else { continue }
      count += 1
      counts[owner.id, default: (owner, 0)].count += 1
    }
    guard count > 0 else { return nil }
    let owners = counts.values.sorted { statuses.precedes($0.owner, $1.owner, sort: SessionOrder.standard.sessions) }
    return (count, owners.map { ($0.owner, $0.count) })
  }

  /// A console session's focus mode: the console's projects with a live session bound to it, each with those sessions
  /// (a coordinator carrying the sessions bound to it, which fall under the same project).
  @MainActor
  public static func consoleSessionGroups(
    in store: DeviceStore, consoleSession: String
  ) -> [(project: ControlOutput.Project, rows: [NestedSession])] {
    guard let owner = store.sessions[consoleSession] else { return [] }
    let statuses = store.statuses
    let bound = Set(store.sessions.values.filter { $0.boundTo == consoleSession }.map(\.id))
    let listed = store.sessions.values.filter { bound.contains($0.id) || ($0.boundTo.map(bound.contains) ?? false) }
    func live(_ project: ControlOutput.Project) -> [ControlOutput.Session] {
      listed.filter { $0.projectId == project.id && $0.status != .archived }
    }
    let projects = store.projects.values.filter { $0.consoleId == owner.consoleId && !live($0).isEmpty }
    let sorted = statuses.sortProjects(projects, sessionsOf: { live($0) }, order: .standard)
    return sorted.map { ($0, statuses.liveRows(live($0), sort: SessionOrder.standard.sessions)) }
  }

  /// The chips of a console session's switch strip: the console's console sessions that are not archived, pinned first
  /// and then oldest started first, each with the top status among itself and the sessions bound to it. The order never
  /// follows the statuses, so a chip stays where it is while what it shows changes.
  @MainActor
  public static func switchStrip(
    in store: DeviceStore, console: String
  ) -> [(session: ControlOutput.Session, status: ShownStatus)] {
    let statuses = store.statuses
    let all = Array(store.sessions.values)
    let consoleSessions = all.filter { $0.consoleId == console && $0.kind == .console && $0.status != .archived }
      .sorted {
        if $0.pinned != $1.pinned { return $0.pinned }
        return ($0.startedAt, $0.id) < ($1.startedAt, $1.id)
      }
    return consoleSessions.map { session in
      let group = [session] + all.filter { $0.boundTo == session.id }
      return (session, statuses.top(group) ?? statuses.shown(session))
    }
  }

  /// The archived sessions of a project's or console session's focus mode, most recently archived first.
  @MainActor
  public static func archived(in store: DeviceStore, focus: NavigationState.Focus) -> [ControlOutput.Session] {
    switch focus {
    case .project(let id):
      store.archivedSessions(in: ArchiveScope(console: store.projects[id]?.consoleId ?? "", project: id))
    case .consoleSession(let id):
      store.archivedSessions(
        in: ArchiveScope(console: store.sessions[id]?.consoleId ?? "", consoleSession: id))
    }
  }
}
