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

/// A session's rank (`SessionStatuses.rank`) as this app last saw it, and when it entered that rank here.
public struct RankEntry: Equatable, Sendable {
  public var rank: Int
  /// When this app saw the session enter `rank`, in milliseconds since 1970; 0 for a session first seen with this rank,
  /// which has no observed change.
  public var since: Int

  public init(rank: Int, since: Int) {
    self.rank = rank
    self.since = since
  }
}

/// When this app saw each session's rank change last, by session id (`RankEntries` in the desktop's
/// `sessions/order.ts`). Client state the daemon knows nothing of: the rank includes what the app derives (delegated
/// work, a queued account switch), so only the app can tell when a session entered it.
public typealias RankEntries = [String: RankEntry]

extension SessionStatuses {
  /// `previous` brought up to date with `sessions` as of `now` (`trackRankEntries` in the desktop window): a session
  /// whose rank differs from the one held enters the new rank at `now`, one seen for the first time is held with no
  /// observed change, and one gone is dropped. An observed entry is also placed after every entry time known for any
  /// session, the daemon's included, since `now` is this device's clock and `status_changed_at` the daemon's, which may
  /// be ahead; several sessions changing rank in one step (a snapshot after a reconnect) are placed in the order of the
  /// daemon's stamps, then by id.
  public func trackRankEntries<S: Sequence>(_ previous: RankEntries, _ sessions: S, now: Int) -> RankEntries
  where S.Element == ControlOutput.Session {
    var next: RankEntries = [:]
    var moved: [(session: ControlOutput.Session, rank: Int)] = []
    var latest = 0
    for session in sessions {
      let rank = rank(session)
      latest = max(latest, Self.enteredRank(session, previous))
      if let held = previous[session.id] {
        if held.rank == rank { next[session.id] = held } else { moved.append((session, rank)) }
      } else {
        next[session.id] = RankEntry(rank: rank, since: 0)
      }
    }
    moved.sort {
      ($0.session.statusEnteredAt, $0.session.id) < ($1.session.statusEnteredAt, $1.session.id)
    }
    for (session, rank) in moved {
      let since = max(now, latest + 1)
      latest = since
      next[session.id] = RankEntry(rank: rank, since: since)
    }
    return next
  }

  /// When `session` entered the rank it is in: the later of the daemon's `status_changed_at` (0 from a daemon that
  /// predates it) and the change of rank this app observed, which also covers a rank only the app derives.
  static func enteredRank(_ session: ControlOutput.Session, _ entries: RankEntries) -> Int {
    max(session.statusEnteredAt, entries[session.id]?.since ?? 0)
  }

  /// Pinned first; then, unless `sort` is `started`, by status (`byStatus`); then newest started first, then by id
  /// (`compareSessions` in the desktop window).
  public func precedes(_ a: ControlOutput.Session, _ b: ControlOutput.Session, sort: SessionOrder.Sessions) -> Bool {
    if a.pinned != b.pinned { return a.pinned }
    return (sort == .status ? byStatus(a, b) : Self.byStart(a, b)) == .orderedAscending
  }

  /// The order by status alone, pins aside: the rank, then the earliest entry into it, so a session that has just
  /// reached a status goes to the end of its group; then `byStart`.
  func byStatus(_ a: ControlOutput.Session, _ b: ControlOutput.Session) -> ComparisonResult {
    let (rankA, rankB) = (rank(a), rank(b))
    if rankA != rankB { return rankA < rankB ? .orderedAscending : .orderedDescending }
    let (entryA, entryB) = (Self.enteredRank(a, entries), Self.enteredRank(b, entries))
    if entryA != entryB { return entryA < entryB ? .orderedAscending : .orderedDescending }
    return Self.byStart(a, b)
  }

  /// Newest started first, then by id.
  static func byStart(_ a: ControlOutput.Session, _ b: ControlOutput.Session) -> ComparisonResult {
    if a.startedAt != b.startedAt { return a.startedAt > b.startedAt ? .orderedAscending : .orderedDescending }
    return a.id < b.id ? .orderedAscending : a.id > b.id ? .orderedDescending : .orderedSame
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
    SessionStatuses(sessions: sessions.values, queuedSwitches: queuedAccountSwitches, entries: rankEntries)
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

  /// The badge of `console`'s avatar, over all its sessions, its console sessions included.
  public func badge(console: String) -> ConsoleBadge? {
    statuses.badge(sessions.values.filter { $0.consoleId == console })
  }
}
