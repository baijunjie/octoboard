import Foundation
import OctoboardProtocol

/// The archive a view or a deletion covers: a console's own archive of console sessions, or the archive of one of its
/// projects or console sessions (`ArchiveScope` in the desktop window; `deleteArchivedSessions` takes the same three).
public struct ArchiveScope: Equatable, Sendable {
  public var console: String
  public var project: String?
  public var consoleSession: String?

  public init(console: String, project: String? = nil, consoleSession: String? = nil) {
    self.console = console
    self.project = project
    self.consoleSession = consoleSession
  }
}

extension DeviceStore {
  /// The scope the archive view for `target` covers, or nil once what it is for no longer exists.
  public func archiveScope(for target: NavigationState.ArchiveTarget) -> ArchiveScope? {
    switch target {
    case .project(let id):
      projects[id].map { ArchiveScope(console: $0.consoleId, project: id) }
    case .consoleSession(let id):
      sessions[id].flatMap { $0.kind == .console ? ArchiveScope(console: $0.consoleId, consoleSession: id) : nil }
    case .console(let id):
      consoles[id] != nil ? ArchiveScope(console: id) : nil
    }
  }

  /// Every archived session in `scope`, most recently archived first: a project's own; those under a console session
  /// (bound to it, or to an archived session bound to it); a console's archived console sessions.
  public func archivedSessions(in scope: ArchiveScope) -> [ControlOutput.Session] {
    let all = Array(sessions.values)
    if let owner = scope.consoleSession { return SessionRules.boundArchived(all, owner: owner) }
    if let project = scope.project {
      return SessionRules.archived(all.filter { $0.projectId == project })
    }
    return SessionRules.archived(all.filter { $0.consoleId == scope.console && Self.listedAmongConsoleSessions($0) })
  }

  /// The ids a deletion of `scope`'s archive covers: its archived sessions, and for a console's archive the archived
  /// sessions under those console sessions, which are deleted with them.
  public func deletedWithArchive(of scope: ArchiveScope) -> [ControlOutput.Session] {
    let direct = archivedSessions(in: scope)
    guard scope.project == nil, scope.consoleSession == nil else { return direct }
    let all = Array(sessions.values)
    var seen = Set(direct.map(\.id))
    var result = direct
    for owner in direct {
      for session in SessionRules.boundArchived(all, owner: owner.id) where seen.insert(session.id).inserted {
        result.append(session)
      }
    }
    return result
  }
}

/// How an archive lists its sessions: most recently archived first, a session bound to an archived project session
/// listed inset under it ("The archive view" in `docs/product/archive-view.md`).
public enum ArchiveRows {
  /// The rows of the archive view for `archived` (already most recently archived first).
  public static func rows(_ archived: [ControlOutput.Session]) -> [NestedSession] {
    SessionStatuses.nest(archived)
  }

  /// The most recent `limit` sessions an archive preview lists: those the archive lists as rows of their own, so one
  /// under an archived owner is left to the full archive.
  public static func preview(_ archived: [ControlOutput.Session], limit: Int = 10) -> [ControlOutput.Session] {
    let ids = Set(archived.map(\.id))
    return Array(archived.filter { $0.boundTo.map { !ids.contains($0) } ?? true }.prefix(limit))
  }

  /// Rows are shown 30 at a time, 30 more each time the end comes into view.
  public static let pageSize = 30

  /// The title key of the archive view's heading by whose archive it is.
  public static func headingKey(_ target: NavigationState.ArchiveTarget) -> String {
    switch target {
    case .project: "archive.heading.project"
    case .consoleSession: "archive.heading.boundSessions"
    case .console: "archive.heading.consoleSessions"
    }
  }
}

/// What archiving a session from a control asks before it goes ahead.
public enum SessionArchiving {
  /// Whether the archive asks at once, without the inspection: a session this app is still resuming, one an account
  /// switch holds (the daemon's, or one a batch of this app has queued), or one the sessions alone say cannot be
  /// archived silently.
  @MainActor
  public static func asksFirst(
    sessions: some Sequence<ControlOutput.Session>, session: ControlOutput.Session, holds: SessionHolds
  ) -> Bool {
    holds.resuming.contains(session.id) || holds.holdsAccountSwitch(session)
      || SessionRules.archiveNeedsConfirmation(sessions, session: session)
  }

  /// Whether an inspection found something the archive's confirmation must offer: a branch or worktree git refuses to
  /// remove, a locked worktree, or a process worth asking about. A failed inspection offers nothing.
  public static func needsConfirmation(_ inspection: ControlOutput.Event.SessionBranchesInspected) -> Bool {
    let cleanup = BranchCleanup(items: inspection.items)
    return cleanup.offered || !(inspection.processes ?? []).isEmpty
  }
}
