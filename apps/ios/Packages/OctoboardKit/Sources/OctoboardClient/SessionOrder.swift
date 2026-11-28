import Foundation
import OctoboardProtocol

/// The order the user chose for sessions and projects ("Choosing the sort" in
/// `docs/product/order-of-projects-and-sessions.md`); the desktop window's `sessions/order.ts` is the reference.
public struct SessionOrder: Equatable, Codable, Sendable {
  public enum Sessions: String, Codable, CaseIterable, Sendable { case status, started }
  public enum ActiveProjects: String, Codable, CaseIterable, Sendable { case status, name, used }
  public enum InactiveProjects: String, Codable, CaseIterable, Sendable { case name, used }

  public var sessions: Sessions
  public var activeProjects: ActiveProjects
  public var inactiveProjects: InactiveProjects

  public init(sessions: Sessions, activeProjects: ActiveProjects, inactiveProjects: InactiveProjects) {
    self.sessions = sessions
    self.activeProjects = activeProjects
    self.inactiveProjects = inactiveProjects
  }

  public static let standard = SessionOrder(sessions: .status, activeProjects: .status, inactiveProjects: .name)
}

/// A session as a list nests it: an owner is followed by the sessions bound to it, which carry `under`.
public struct NestedSession: Identifiable, Equatable, Sendable {
  public var session: ControlOutput.Session
  /// The session this one is bound to, when that owner is listed right above it.
  public var under: String?
  public var id: String { session.id }
}

/// A project as the sidebar lists it: its unarchived sessions in order, and their top status.
public struct ProjectEntry: Identifiable, Equatable, Sendable {
  public var project: ControlOutput.Project
  public var rows: [NestedSession]
  /// The shown status of its most urgent unarchived session, nil when it has none.
  public var top: ShownStatus?
  public var id: String { project.id }
  /// Whether the project has an unarchived session.
  public var isActive: Bool { !rows.isEmpty }
}

/// What the sidebar lists for one console.
public struct ConsoleContent: Equatable, Sendable {
  public var consoleSessions: [NestedSession]
  public var projects: [ProjectEntry]
}

extension SessionStatuses {
  /// Pinned first; then by status unless `sort` is `started`; then newest first.
  public func precedes(_ a: ControlOutput.Session, _ b: ControlOutput.Session, sort: SessionOrder.Sessions) -> Bool {
    if a.pinned != b.pinned { return a.pinned }
    if sort == .status {
      let (rankA, rankB) = (rank(a), rank(b))
      if rankA != rankB { return rankA < rankB }
    }
    return a.startedAt > b.startedAt
  }

  /// The unarchived sessions of `sessions` in the sidebar's order, the ones bound to a listed owner nested under it.
  public func liveRows(_ sessions: [ControlOutput.Session], sort: SessionOrder.Sessions) -> [NestedSession] {
    Self.nest(sessions.filter { $0.status != .archived }.sorted { precedes($0, $1, sort: sort) })
  }

  /// `ordered` with every session bound to another listed one moved right after its owner, keeping the order
  /// otherwise; a session whose owner is not listed, or that a deeper or looping binding leaves unplaced, is listed on
  /// its own at the end rather than dropped.
  static func nest(_ ordered: [ControlOutput.Session]) -> [NestedSession] {
    let listed = Set(ordered.map(\.id))
    func ownerListed(_ session: ControlOutput.Session) -> String? {
      guard let owner = session.boundTo, listed.contains(owner) else { return nil }
      return owner
    }
    var rows: [NestedSession] = []
    for session in ordered where ownerListed(session) == nil {
      rows.append(NestedSession(session: session, under: nil))
      for member in ordered where ownerListed(member) == session.id {
        rows.append(NestedSession(session: member, under: session.id))
      }
    }
    let placed = Set(rows.map(\.id))
    rows += ordered.filter { !placed.contains($0.id) }.map { NestedSession(session: $0, under: nil) }
    return rows
  }

  /// How recently a project was used: its newest unarchived session's start, or for one with none, its newest
  /// archived session's end (or start); -1 for a project with no session at all.
  static func recency(_ sessions: [ControlOutput.Session]) -> Int {
    let live = sessions.filter { $0.status != .archived }
    if !live.isEmpty { return live.map(\.startedAt).max() ?? 0 }
    return sessions.map { $0.endedAt ?? $0.startedAt }.max() ?? -1
  }

  /// The projects with an unarchived session first; within each segment, pinned, then the segment's own choice, then
  /// name. `sessionsOf` gives every session of a project, archived ones included.
  public func sortProjects(
    _ projects: [ControlOutput.Project], sessionsOf: (ControlOutput.Project) -> [ControlOutput.Session],
    order: SessionOrder
  ) -> [ControlOutput.Project] {
    var standing: [String: (rank: Int, recency: Int)] = [:]
    for project in projects {
      let sessions = sessionsOf(project)
      let rank = sessions.filter { $0.status != .archived }.map(rank).min() ?? Self.inactiveRank
      standing[project.id] = (min(rank, Self.inactiveRank), Self.recency(sessions))
    }
    return projects.sorted { a, b in
      let (sa, sb) = (standing[a.id]!, standing[b.id]!)
      let (inactiveA, inactiveB) = (sa.rank == Self.inactiveRank, sb.rank == Self.inactiveRank)
      if inactiveA != inactiveB { return !inactiveA }
      if a.pinned != b.pinned { return a.pinned }
      if inactiveA {
        if order.inactiveProjects == .used, sa.recency != sb.recency { return sa.recency > sb.recency }
      } else {
        switch order.activeProjects {
        case .status where sa.rank != sb.rank: return sa.rank < sb.rank
        case .used where sa.recency != sb.recency: return sa.recency > sb.recency
        default: break
        }
      }
      return a.isNamedBefore(b)
    }
  }
}

extension DeviceStore {
  /// The status derivations over every session of the device.
  public var statuses: SessionStatuses {
    SessionStatuses(sessions: sessions.values, queuedSwitches: queuedAccountSwitches)
  }

  /// Whether a console lists `session` among its console sessions: a console session, or one of a kind this build
  /// does not know that belongs to no project.
  public static func listedAmongConsoleSessions(_ session: ControlOutput.Session) -> Bool {
    switch session.kind {
    case .console: true
    case .project: false
    case .unrecognized: session.projectId == nil
    }
  }

  /// What the sidebar lists for `console`, in `order`.
  public func content(console: String, order: SessionOrder = .standard) -> ConsoleContent {
    let statuses = statuses
    let ofConsole = sessions.values.filter { $0.consoleId == console }
    let consoleSessions = statuses.liveRows(ofConsole.filter(Self.listedAmongConsoleSessions), sort: order.sessions)
    let byProject = Dictionary(grouping: ofConsole.filter { $0.projectId != nil }, by: { $0.projectId! })
    let projects = statuses.sortProjects(
      projects.values.filter { $0.consoleId == console }, sessionsOf: { byProject[$0.id] ?? [] }, order: order)
    return ConsoleContent(
      consoleSessions: consoleSessions,
      projects: projects.map { project in
        let sessions = byProject[project.id] ?? []
        return ProjectEntry(
          project: project, rows: statuses.liveRows(sessions, sort: order.sessions), top: statuses.top(sessions))
      })
  }

  /// The badge of `console`: the top summary status among all its sessions.
  public func badge(console: String) -> ShownStatus? {
    statuses.badge(sessions.values.filter { $0.consoleId == console })
  }
}
