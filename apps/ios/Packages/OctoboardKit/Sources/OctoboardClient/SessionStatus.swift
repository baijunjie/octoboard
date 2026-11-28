import Foundation
import OctoboardProtocol

/// What a status glyph and label stand for, worked out from the same record fields the desktop window reads (its
/// `sessions/sessionStatus.ts` is the reference; "Session statuses" in `docs/product/session-statuses.md` the rules):
/// the wire statuses, `unknown` for a status of a newer daemon, the kinds derived from an `idle` session, and the two a
/// session shows over its own status.
public enum ShownStatus: String, CaseIterable, Sendable {
  case starting
  case working
  case waitingUser
  case dormant
  case paused
  case background
  case delegated
  case done
  case idle
  case interrupted
  case archived
  case unknown
  case switching
  case reconnecting

  /// The statuses that can supply a console's badge and the summaries, in their priority order.
  public static let summary: [ShownStatus] = [.waitingUser, .paused, .done, .idle]
}

/// The status derivations over one set of sessions: the one place the shown status, the rank in the status order and
/// the top status of a group come from.
public struct SessionStatuses: Sendable {
  /// The ids of the sessions with delegated work in progress (`delegatingSessionIds` in the desktop window).
  public let delegating: Set<String>
  /// The sessions an account-switch batch of this app has not finished with, queued or running, which the daemon
  /// knows nothing of (`queuedAccountSwitches` in the desktop window).
  public let queuedSwitches: Set<String>

  public init<S: Sequence>(sessions: S, queuedSwitches: Set<String> = [])
  where S.Element == ControlOutput.Session {
    self.queuedSwitches = queuedSwitches
    var byID: [String: ControlOutput.Session] = [:]
    var active: [ControlOutput.Session] = []
    for session in sessions {
      byID[session.id] = session
      switch session.status {
      case .starting, .working, .waitingUser, .dormant: active.append(session)
      default: if Self.runsInBackground(session) { active.append(session) }
      }
    }
    var delegating = Set<String>()
    for session in active {
      var seen: Set<String> = [session.id]
      var owner = session.boundTo
      while let id = owner, !seen.contains(id) {
        seen.insert(id)
        delegating.insert(id)
        owner = byID[id]?.boundTo
      }
    }
    self.delegating = delegating
  }

  /// Whether an idle session lists any background task, a standing one (`BackgroundTask.standing`) included: what an
  /// operation that ends the agent's process interrupts, whether or not anyone waits on it.
  public static func hasBackgroundTasks(_ session: ControlOutput.Session) -> Bool {
    session.status == .idle && !(session.backgroundTasks ?? []).isEmpty
  }

  /// Whether an idle session has work left running in the background: a task that does not merely stand
  /// (`BackgroundTask.standing`, a service listening on a port or a passive watcher, which runs on with nobody
  /// waiting on its end).
  public static func runsInBackground(_ session: ControlOutput.Session) -> Bool {
    session.status == .idle && (session.backgroundTasks ?? []).contains { $0.standing != true }
  }

  /// Whether `status` is one with a running process or one about to be.
  public static func isLive(_ status: ControlOutput.SessionStatus) -> Bool {
    switch status {
    case .starting, .working, .waitingUser, .dormant, .idle: true
    default: false
    }
  }

  /// Whether `session` shows the composer: one with a running process or one about to be, and one with no process
  /// (interrupted) where the daemon keeps a composer queue, whose messages wait for it to be resumed and whose Send
  /// now resumes it; never an archived session, nor one of a status this build does not know.
  public static func offersComposer(_ session: ControlOutput.Session, queueOffered: Bool) -> Bool {
    isLive(session.status) || (session.status == .interrupted && queueOffered)
  }

  /// The status kind a session has of its own, before the two shown over it.
  public func kind(_ session: ControlOutput.Session) -> ShownStatus {
    switch session.status {
    case .starting: return .starting
    case .working: return .working
    case .waitingUser: return .waitingUser
    case .dormant: return .dormant
    case .interrupted: return .interrupted
    case .archived: return .archived
    case .unrecognized: return .unknown
    case .idle:
      if session.paused == true { return .paused }
      if Self.runsInBackground(session) { return .background }
      if delegating.contains(session.id) { return .delegated }
      return session.hasConversation ? .done : .idle
    }
  }

  /// Whether the daemon cannot reach the process of a live session (`holdsPendingLink`): it keeps its stored status.
  public static func holdsPendingLink(_ session: ControlOutput.Session) -> Bool {
    session.holderLink == .pending && isLive(session.status)
  }

  /// Whether an account switch holds `session` and it shows so (`showsSwitching`): the daemon says one does, or a
  /// batch of this app has not finished with it; an archived session is past any switch.
  public func showsSwitching(_ session: ControlOutput.Session) -> Bool {
    (session.switchingAccount == true || queuedSwitches.contains(session.id)) && session.status != .archived
  }

  /// What a session shows: reconnecting over everything, then switching account, then its own kind.
  public func shown(_ session: ControlOutput.Session) -> ShownStatus {
    if Self.holdsPendingLink(session) { return .reconnecting }
    if showsSwitching(session) { return .switching }
    return kind(session)
  }

  /// A session's place in the status order (`rankOf` in the desktop's `sessions/order.ts`): one starting, or switching
  /// account while its process can be reached, takes the loading rank; one reconnecting ranks by its stored status.
  public func rank(_ session: ControlOutput.Session) -> Int {
    let kind = kind(session)
    if kind == .starting || (showsSwitching(session) && !Self.holdsPendingLink(session)) { return Self.loadingRank }
    return Self.rank[kind] ?? Self.rank[.unknown]!
  }

  /// The status order (`STATUS_RANK` in the desktop's `sessions/order.ts`), without the loading rank.
  static let rank: [ShownStatus: Int] = [
    .waitingUser: 0, .dormant: 1, .paused: 2, .done: 3, .idle: 4, .delegated: 5, .background: 6, .working: 7,
    .unknown: 9, .interrupted: 10, .archived: 11,
  ]

  /// The rank starting up and switching account share.
  public static let loadingRank = 8

  /// The rank of a project with no unarchived session, which ends the list.
  public static let inactiveRank = 11

  /// The shown status of the most urgent unarchived session of `sessions`, ties going to the newest; nil when none is
  /// left. What a collapsed project's marker shows.
  public func top<S: Sequence>(_ sessions: S) -> ShownStatus? where S.Element == ControlOutput.Session {
    var selected: ControlOutput.Session?
    var selectedRank = Int.max
    for session in sessions where session.status != .archived {
      let rank = rank(session)
      if selected == nil || rank < selectedRank || (rank == selectedRank && session.startedAt > selected!.startedAt) {
        selected = session
        selectedRank = rank
      }
    }
    return selected.map(shown)
  }

  /// The badge of a console: the top status among its sessions whose shown status is one of the summary statuses;
  /// nil when none is.
  public func badge<S: Sequence>(_ sessions: S) -> ShownStatus? where S.Element == ControlOutput.Session {
    top(sessions.filter { ShownStatus.summary.contains(shown($0)) })
  }
}
