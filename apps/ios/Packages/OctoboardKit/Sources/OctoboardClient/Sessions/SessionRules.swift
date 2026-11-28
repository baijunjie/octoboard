import Foundation
import OctoboardProtocol

/// What a session's actions may do, worked out from the session records alone; the desktop window's
/// `sessions/order.ts` and `sessions/sessionStatus.ts` are the reference. A rule the daemon enforces on its own (a
/// refusal the user sees as an error) is only mirrored here where the window mirrors it, to offer or disable a control.
public enum SessionRules {
  /// Whether any of `sessions` is bound to `owner`, in any status.
  public static func hasBoundSessions(_ sessions: some Sequence<ControlOutput.Session>, owner: String) -> Bool {
    sessions.contains { $0.boundTo == owner }
  }

  /// The session `id` can be unbound from: its owner, while both are there and it is not archived.
  public static func unbindableOwner(of id: String, in sessions: [String: ControlOutput.Session])
    -> ControlOutput.Session?
  {
    guard let session = sessions[id], session.status != .archived else { return nil }
    return session.boundTo.flatMap { sessions[$0] }
  }

  /// Whether `session` has never been used, so that it is deleted outright: no conversation on the agent's side, no
  /// session bound to it, and either bound to no owner or opened by the user. One an agent started was dispatched by
  /// its owner, and one still starting is refused by the daemon: both keep Archive.
  public static func isUnused(_ session: ControlOutput.Session, hasBoundSessions: Bool) -> Bool {
    session.status != .starting && !session.hasConversation && !hasBoundSessions
      && (session.boundTo == nil || session.origin == .user)
  }

  /// Whether a session's menu offers Delete in place of Archive: it is archived already, or never used.
  public static func offersDelete(_ session: ControlOutput.Session, hasBoundSessions: Bool) -> Bool {
    session.status == .archived || isUnused(session, hasBoundSessions: hasBoundSessions)
  }

  /// Whether archiving `session` asks the user first, as far as the sessions say: one that is not idle or
  /// interrupted, one with a task left running in the background (a standing one included), and one with an unarchived session bound to it or to a session
  /// bound to it. A bound branch or worktree git refuses to remove, or a process worth asking about, make it ask as
  /// well, which only the daemon can say (`inspect_session_branches`).
  public static func archiveNeedsConfirmation(
    _ sessions: some Sequence<ControlOutput.Session>, session: ControlOutput.Session
  ) -> Bool {
    if session.status != .idle && session.status != .interrupted { return true }
    // Its background tasks end with it, a standing one too.
    if SessionStatuses.hasBackgroundTasks(session) { return true }
    var archivedChildren = Set<String>()
    var unarchivedElsewhere: [String] = []
    for other in sessions {
      guard let owner = other.boundTo, other.status != .archived else {
        if other.boundTo == session.id { archivedChildren.insert(other.id) }
        continue
      }
      if owner == session.id { return true }
      unarchivedElsewhere.append(owner)
    }
    return unarchivedElsewhere.contains { archivedChildren.contains($0) }
  }

  /// The unarchived sessions bound to `owner` or to one bound to it: every one of them ends with `owner` on an archive.
  public static func archivedWith(
    _ sessions: [ControlOutput.Session], owner: String, statuses: SessionStatuses
  ) -> [ControlOutput.Session] {
    let direct = sessions.filter { $0.boundTo == owner }.sorted { statuses.precedes($0, $1, sort: .status) }
    let ids = Set(direct.map(\.id))
    let nested = sessions.filter { $0.boundTo.map(ids.contains) ?? false }
      .sorted { statuses.precedes($0, $1, sort: .status) }
    return (direct + nested).filter { $0.status != .archived }
  }

  /// The archived sessions bound to `owner`, and those bound to an archived one of them: exactly what deleting an
  /// archived owner takes with it. Most recently archived first.
  public static func boundArchived(_ sessions: [ControlOutput.Session], owner: String) -> [ControlOutput.Session] {
    let direct = archived(sessions.filter { $0.boundTo == owner })
    let ids = Set(direct.map(\.id))
    return archived(sessions.filter { $0.boundTo == owner || ($0.boundTo.map(ids.contains) ?? false) })
  }

  /// The archived sessions among `sessions`, most recently ended first.
  public static func archived(_ sessions: [ControlOutput.Session]) -> [ControlOutput.Session] {
    sessions.filter { $0.status == .archived }.sorted {
      ($0.endedAt ?? $0.startedAt, $0.id) > ($1.endedAt ?? $1.startedAt, $1.id)
    }
  }

  /// What an independent project session can be bound to: the console's running console sessions and the project's
  /// running coordinators, each newest first.
  public struct BindOwners: Equatable, Sendable {
    public var console: [ControlOutput.Session]
    public var project: [ControlOutput.Session]
    public var isEmpty: Bool { console.isEmpty && project.isEmpty }
  }

  /// What `session` can be bound to by the rules the daemon keeps, or nil when it cannot be bound at all: a console
  /// session, or a bound or archived one. Running is having a process that is not still starting; a project session
  /// that already has sessions of its own, archived ones included, cannot own another.
  public static func bindableOwners(
    _ sessions: [ControlOutput.Session], session: ControlOutput.Session
  ) -> BindOwners? {
    guard session.kind == .project, session.boundTo == nil, session.status != .archived else { return nil }
    let running = sessions.filter { SessionStatuses.isLive($0.status) && $0.status != .starting }
      .sorted { $0.startedAt > $1.startedAt }
    let owned = hasBoundSessions(sessions, owner: session.id)
    return BindOwners(
      console: running.filter { $0.kind == .console && $0.consoleId == session.consoleId },
      project: owned
        ? []
        : running.filter {
          $0.kind == .project && $0.id != session.id && $0.projectId == session.projectId && $0.role != .worker
        })
  }

  /// Whether the session is at its turn in the way that keeps it from being handed off: working, showing its
  /// background agents, or waiting for the user other than at a usage-limit dialog. Work left running in the background
  /// does not: the handoff lists it for the new session. A session still starting is not counted here. The desktop
  /// window's `sessionStopsAHandoff`, over the daemon's `what_stops_a_handoff`.
  public static func stopsAHandoff(_ session: ControlOutput.Session) -> Bool {
    if session.agentStatus == .waitingUser { return session.atUsageLimit != true }
    return session.agentStatus == .working || session.agentStatus == .dormant
  }
}
