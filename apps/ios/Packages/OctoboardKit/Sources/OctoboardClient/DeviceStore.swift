import Foundation
import Observation
import OctoboardProtocol

/// What one device's daemon publishes, kept in step: filled from each `snapshot`, which replaces everything, and kept
/// current by the broadcast deltas, each of which carries a whole record. Views observe the slices they show; each
/// kind of record is a property of its own so that a change to one does not redraw views of another.
@MainActor
@Observable
public final class DeviceStore {
  public private(set) var hasSnapshot = false
  /// How many snapshots have arrived, which what the daemon keeps out of a snapshot (scheduled tasks, report pages) is
  /// listed again after.
  public private(set) var snapshots = 0
  public private(set) var workspaces: [String: ControlOutput.Workspace] = [:]
  public private(set) var projects: [String: ControlOutput.Project] = [:]
  public private(set) var sessions: [String: ControlOutput.Session] = [:]
  public private(set) var shellTerminals: [String: ControlOutput.ShellTerminal] = [:]
  public private(set) var gitStatuses: [String: ControlOutput.GitStatus] = [:]
  public private(set) var providers: [ControlOutput.ProviderInfo] = []
  public private(set) var settings: ControlOutput.Settings?
  public private(set) var homeDir: String?
  public private(set) var hosts: [ControlOutput.Host] = []
  public private(set) var host: ControlOutput.HostInfo?
  public private(set) var trustedDirectories: [String] = []
  public private(set) var agentAvailability: [ControlOutput.AgentAvailability] = []
  public private(set) var accountQuotas: [ControlOutput.AccountQuota] = []
  /// Account logins by agent and account (`AccountLogin.key`): the ones not ended, and the last state of each that
  /// ended while connected.
  public private(set) var accountLogins: [String: ControlOutput.AccountLogin] = [:]
  public private(set) var accountSharing: [String: ControlOutput.AccountSharing] = [:]
  public private(set) var agentCliStatuses: [String: ControlOutput.AgentCliStatus] = [:]
  public private(set) var daemonUpdate: ControlOutput.DaemonUpdateStatus?
  public private(set) var keepAwakeHeld = false
  public private(set) var remoteAccess: ControlOutput.RemoteAccess?
  /// The limits of an attachment upload; nil for a daemon that takes no attachments.
  public private(set) var attachmentLimits: ControlOutput.AttachmentLimits?
  /// The push service the daemon is configured with; nil for one that sends no remote notifications, an older one
  /// included.
  public private(set) var pushService: ControlOutput.PushService?
  /// Each session's composer queue in queue order, kept only for a session with queued messages; nil for a daemon that
  /// predates the queue, which then offers none.
  public private(set) var messageQueues: [String: [ControlOutput.QueuedMessage]]?
  /// Each session's messages on no composer queue that wait on its input box, in the order they are written in, kept
  /// only for a session that has any; nil for a daemon that predates them, whose notice of the wait is shown instead.
  public private(set) var heldMessages: [String: [ControlOutput.HeldMessage]]?
  private var queuedWaits = BoxWaitTimes()
  private var heldWaits = BoxWaitTimes()
  /// The sessions an account-switch batch of this app has not finished with, queued or running: they show and rank as
  /// switching account although the daemon knows nothing of them (`AccountSwitching.runBatch`). Kept across snapshots,
  /// as the batch outlives a reconnection.
  public var queuedAccountSwitches: Set<String> = [] {
    didSet { trackRanks() }
  }
  /// When this app saw each session's rank change last (`SessionStatuses.trackRankEntries`), kept up to date with
  /// `sessions` and `queuedAccountSwitches`; reassigned only when a rank changed, so the views that order sessions
  /// redraw only then.
  public private(set) var rankEntries: RankEntries = [:]
  /// The clock rank entries are stamped with, in milliseconds since 1970; replaced by tests.
  @ObservationIgnored var now: () -> Int = { Int(Date().timeIntervalSince1970 * 1000) }

  public init() {}

  /// The sessions a workspace's or project's deletion takes with it, which the daemon says only through that event; none
  /// for any other event. Read before the event is applied.
  func sessionsTaken(by event: ControlOutput.Event) -> [String] {
    let taken: (ControlOutput.Session) -> Bool
    switch event {
    case .workspaceDeleted(let deleted): taken = { $0.workspaceId == deleted.workspace }
    case .projectDeleted(let deleted): taken = { $0.projectId == deleted.project }
    default: return []
    }
    return sessions.values.filter(taken).map(\.id).sorted()
  }

  /// Drops the sessions `ids`, with their composer queues and rank entries (`withoutSessions` in the desktop window's
  /// store).
  private func removeSessions(_ ids: [String]) {
    for id in ids {
      sessions[id] = nil
      messageQueues?[id] = nil
      heldMessages?[id] = nil
      queuedWaits.take([], of: id, now: 0)
      heldWaits.take([], of: id, now: 0)
    }
    trackRanks()
  }

  /// Drops the shell terminals of projects and workspaces no longer held (`withoutRemovedOwnerTerminals` in the desktop
  /// window's store). A workspace's terminal names no project.
  private func pruneShellTerminals() {
    func held(_ terminal: ControlOutput.ShellTerminal) -> Bool {
      guard let project = terminal.projectId else { return terminal.workspaceId.map { workspaces[$0] != nil } ?? true }
      return projects[project] != nil
    }
    if !shellTerminals.values.allSatisfy(held) {
      shellTerminals = shellTerminals.filter { held($0.value) }
    }
  }

  private func trackRanks() {
    let statuses = SessionStatuses(sessions: sessions.values, queuedSwitches: queuedAccountSwitches)
    let next = statuses.trackRankEntries(rankEntries, sessions.values, now: now())
    if next != rankEntries { rankEntries = next }
  }

  /// Whether the daemon keeps a composer queue: one that predates it sends no `message_queues` and refuses its
  /// requests, and the app then offers neither the queue nor its send modes.
  public var queueOffered: Bool { messageQueues != nil }

  /// The queued messages of `session` in queue order; none with nothing queued.
  public func queue(_ session: String) -> [ControlOutput.QueuedMessage] {
    messageQueues?[session] ?? []
  }

  /// `session`'s messages that wait on its input box, in the order they are written in.
  public func waitingMessages(_ session: String) -> [WaitingMessage] {
    WaitingMessage.list(queue: queue(session), held: heldMessages?[session] ?? [])
  }

  /// When the message `id` of `session`, which waits on its input box, is written at the latest; nil where the daemon
  /// names no time.
  public func sendsBy(_ id: String, in session: String) -> Date? {
    (queuedWaits.time(of: id, in: session) ?? heldWaits.time(of: id, in: session))
      .map { Date(timeIntervalSince1970: Double($0) / 1000) }
  }

  /// Applies one event the daemon sent. Returns whether the event changed what the store holds a record of; events of
  /// other kinds (replies, notices, events of later milestones) are left to their own handlers.
  @discardableResult
  public func apply(_ event: ControlOutput.Event) -> Bool {
    switch event {
    case .snapshot(let snapshot):
      replace(with: snapshot)
      snapshots += 1
    case .workspaceUpserted(let event):
      workspaces[event.workspace.id] = event.workspace
    case .workspaceDeleted(let event):
      // The daemon's database takes the workspace's projects and sessions with it and says so only through this event.
      let taken = sessionsTaken(by: .workspaceDeleted(event))
      workspaces[event.workspace] = nil
      projects = projects.filter { $0.value.workspaceId != event.workspace }
      gitStatuses = gitStatuses.filter { projects[$0.key] != nil }
      pruneShellTerminals()
      removeSessions(taken)
    case .projectUpserted(let event):
      projects[event.project.id] = event.project
    case .projectDeleted(let event):
      // The same cascade as a deleted workspace's, one level down.
      let taken = sessionsTaken(by: .projectDeleted(event))
      projects[event.project] = nil
      gitStatuses[event.project] = nil
      pruneShellTerminals()
      removeSessions(taken)
    case .sessionUpserted(let event):
      sessions[event.session.id] = event.session
      trackRanks()
    case .sessionOpened(let event):
      sessions[event.session.id] = event.session
      trackRanks()
    case .sessionDeleted(let event):
      // By id, so a queue goes even when the session's record is not held.
      removeSessions([event.session])
    case .sessionMessageQueue(let event):
      var queues = messageQueues ?? [:]
      queues[event.session] = event.messages.isEmpty ? nil : event.messages
      messageQueues = queues
      queuedWaits.take(event.messages.map { ($0.id, $0.wait) }, of: event.session, now: now())
    case .sessionHeldMessages(let event):
      var held = heldMessages ?? [:]
      held[event.session] = event.messages.isEmpty ? nil : event.messages
      heldMessages = held
      heldWaits.take(event.messages.map { ($0.id, $0.wait) }, of: event.session, now: now())
    case .shellTerminalUpserted(let event):
      shellTerminals[event.shellTerminal.id] = event.shellTerminal
    case .shellTerminalCreated(let event):
      // The reply to a create seeds the record; one the daemon's broadcast already brought stands, as it may be newer.
      if shellTerminals[event.shellTerminal.id] == nil { shellTerminals[event.shellTerminal.id] = event.shellTerminal }
    case .shellTerminalDeleted(let event):
      shellTerminals[event.shellTerminal] = nil
    case .projectGitStatus(let event):
      gitStatuses[event.status.project] = event.status
    case .settingsUpdated(let event):
      settings = event.settings
    case .trustedDirectoriesUpdated(let event):
      trustedDirectories = event.trustedDirectories
    case .agentAvailabilityUpdated(let event):
      agentAvailability = event.agentAvailability
    case .accountQuotasUpdated(let event):
      accountQuotas = event.accountQuotas
    case .accountLoginUpdated(let event):
      accountLogins[Self.key(event.login)] = event.login
    case .accountSharing(let event):
      if let record = Self.convert(event, to: ControlOutput.AccountSharing.self) {
        accountSharing[record.account] = record
      }
    case .agentCliStatusUpdated(let event):
      agentCliStatuses[event.status.agent] = event.status
    case .daemonUpdateStatusUpdated(let event):
      daemonUpdate = event.status
    case .keepAwakeHeldUpdated(let event):
      keepAwakeHeld = event.keepAwakeHeld
    case .remoteAccessUpdated(let event):
      remoteAccess = event.remoteAccess
    default:
      return false
    }
    return true
  }

  /// Replaces the whole state with `snapshot`: the first one on a connection, or a later one sent to a client that fell
  /// too far behind the broadcasts.
  public func replace(with snapshot: ControlOutput.Event.Snapshot) {
    workspaces = Dictionary(snapshot.workspaces.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
    projects = Dictionary(snapshot.projects.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
    sessions = Dictionary(snapshot.sessions.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
    trackRanks()
    shellTerminals = Dictionary(snapshot.shellTerminals.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
    gitStatuses = Dictionary(snapshot.gitStatuses.map { ($0.project, $0) }, uniquingKeysWith: { _, last in last })
    providers = snapshot.providers
    settings = snapshot.settings
    homeDir = snapshot.homeDir
    hosts = snapshot.hosts
    host = snapshot.host
    trustedDirectories = snapshot.trustedDirectories
    agentAvailability = snapshot.agentAvailability
    accountQuotas = snapshot.accountQuotas
    accountLogins = Dictionary(snapshot.accountLogins.map { (Self.key($0), $0) }, uniquingKeysWith: { _, last in last })
    accountSharing = Dictionary(snapshot.accountSharing.map { ($0.account, $0) }, uniquingKeysWith: { _, last in last })
    agentCliStatuses = Dictionary(
      snapshot.agentCliStatuses.map { ($0.agent, $0) }, uniquingKeysWith: { _, last in last })
    daemonUpdate = snapshot.daemonUpdate
    keepAwakeHeld = snapshot.keepAwakeHeld
    remoteAccess = snapshot.remoteAccess
    attachmentLimits = snapshot.attachments
    pushService = snapshot.pushService
    messageQueues = snapshot.messageQueues.map { queues in
      Dictionary(
        queues.filter { !$0.messages.isEmpty }.map { ($0.session, $0.messages) }, uniquingKeysWith: { _, last in last })
    }
    heldMessages = snapshot.heldMessages.map { held in
      Dictionary(
        held.filter { !$0.messages.isEmpty }.map { ($0.session, $0.messages) }, uniquingKeysWith: { _, last in last })
    }
    takeWaits(at: now())
    hasSnapshot = true
  }

  /// Takes the waits of every session as the snapshot at `now` tells of them, a time kept for a message standing.
  private func takeWaits(at now: Int) {
    queuedWaits.keep(sessions: messageQueues?.keys.map { $0 } ?? [])
    heldWaits.keep(sessions: heldMessages?.keys.map { $0 } ?? [])
    for (session, messages) in messageQueues ?? [:] {
      queuedWaits.take(messages.map { ($0.id, $0.wait) }, of: session, now: now)
    }
    for (session, messages) in heldMessages ?? [:] {
      heldWaits.take(messages.map { ($0.id, $0.wait) }, of: session, now: now)
    }
  }

  /// The key of an account login: its agent and account (the default account when none).
  public static func key(_ login: ControlOutput.AccountLogin) -> String {
    "\(login.agent)/\(login.account ?? "")"
  }

  /// `value` read as `type`, for an event that carries a record's fields under another name.
  static func convert<T: Encodable, U: Decodable>(_ value: T, to type: U.Type) -> U? {
    guard let data = try? JSONEncoder().encode(value) else { return nil }
    return try? JSONDecoder().decode(type, from: data)
  }

  /// The provider the daemon serves for `agent`, which names an agent the app has no presentation of its own for.
  public func provider(_ agent: String) -> ControlOutput.ProviderInfo? {
    providers.first { $0.id == agent }
  }

  /// The workspaces in the order they were created, as the workspace switcher lists them.
  public var orderedWorkspaces: [ControlOutput.Workspace] {
    workspaces.values.sorted { ($0.createdAt, $0.id) < ($1.createdAt, $1.id) }
  }

  /// Whether `project` has a shell terminal, which a swipe needs before it opens the Terminal panel.
  public func hasShellTerminal(project: String) -> Bool {
    shellTerminals.values.contains { $0.projectId == project }
  }
}
