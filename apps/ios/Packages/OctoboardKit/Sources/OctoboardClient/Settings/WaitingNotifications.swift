import Foundation
import OctoboardProtocol

/// Where a waiting session is, for the line naming it: its project's name, or the console whose console session it is
/// (the desktop window's `sessionLocationPhrase`).
public enum SessionLocation: Equatable, Sendable {
  case name(String)
  /// A project the store does not hold.
  case unknownProject
  case consoleSession(console: String)
  /// A console session whose console the store does not hold.
  case ownConsoleSession

  /// Where `session` is (the desktop window's `sessionLocationPhrase`): its project's name, or the console whose
  /// console session it is.
  public static func of(
    _ session: ControlOutput.Session, consoles: [String: ControlOutput.Console],
    projects: [String: ControlOutput.Project]
  ) -> SessionLocation {
    if let projectID = session.projectId {
      return projects[projectID].map { .name($0.name) } ?? .unknownProject
    }
    return consoles[session.consoleId].map { .consoleSession(console: $0.name) } ?? .ownConsoleSession
  }
}

/// A session that started waiting for the user, on one device ("The raised hand" in
/// `docs/product/session-statuses.md`).
public struct WaitingNotice: Equatable, Sendable {
  public var deviceID: String
  public var deviceName: String
  public var sessionID: String
  public var title: String
  /// Nil when the session is titled after its project, which would name it twice.
  public var location: SessionLocation?
  /// The language the device's daemon holds, which the notice is worded in.
  public var language: String?
}

/// The rule of the raised hand's notification and badge, ported from the desktop window's `useWaitingNotifications`
/// and `sessions/waiting.ts`.
public enum WaitingRule {
  /// The sessions whose stored status is waiting for the user: the notification follows the stored status alone,
  /// whatever is shown.
  public static func waitingIDs(_ sessions: [String: ControlOutput.Session]) -> Set<String> {
    Set(sessions.values.lazy.filter { $0.status == .waitingUser }.map(\.id))
  }

  /// The sessions of `current` that were not waiting in `previous`: each notifies once as it enters the state, and
  /// one answered and waiting again notifies again. With no `previous` (no snapshot seen yet) nothing is new, so the
  /// sessions already waiting when the app connects notify nobody.
  public static func newlyWaiting(previous: Set<String>?, current: Set<String>) -> Set<String> {
    guard let previous else { return [] }
    return current.subtracting(previous)
  }

  /// How many sessions show waiting for the user: the badge. One whose process cannot be reached shows
  /// *reconnecting* instead and is left out until it is reached again.
  public static func shownCount(_ sessions: [String: ControlOutput.Session]) -> Int {
    sessions.values.reduce(0) { count, session in
      count + (session.status == .waitingUser && session.holderLink != .pending ? 1 : 0)
    }
  }

  /// Where `session` is, or nil when its title is its project's name.
  public static func location(
    _ session: ControlOutput.Session, consoles: [String: ControlOutput.Console],
    projects: [String: ControlOutput.Project]
  ) -> SessionLocation? {
    let location = SessionLocation.of(session, consoles: consoles, projects: projects)
    if case .name(let name) = location, name == session.title { return nil }
    return location
  }
}

/// The badge the app wants against the badge the system shows: the system takes a badge only once the app may notify,
/// so the count wanted while it may not is held, and set as soon as it may (the user allowing notifications, at the
/// first notice's prompt or later in the system's Settings).
public struct HeldBadge: Equatable, Sendable {
  private var wanted: Int?
  private var shown: Int?

  public init() {}

  /// Wants `count` on the badge; returns the count to set now, nil when the badge may not be set or already shows it.
  public mutating func want(_ count: Int, allowed: Bool) -> Int? {
    wanted = count
    return allowed ? due() : nil
  }

  /// The permission is known again; returns the count held to set now that the badge may be set, if any.
  public mutating func permission(allowed: Bool) -> Int? {
    allowed ? due() : nil
  }

  private mutating func due() -> Int? {
    guard let wanted, wanted != shown else { return nil }
    shown = wanted
    return wanted
  }
}

/// What shows the notices: the system's notification center in the app, a recorder in tests.
@MainActor
public protocol WaitingNotificationSink: AnyObject {
  func notify(_ notice: WaitingNotice)
  /// The app's badge: how many sessions show waiting, across every connected device.
  func setBadge(_ count: Int)
}

/// Follows every connected device's sessions and raises a notice for each session that starts waiting for the user,
/// while that device's daemon has its `notify_session_waiting` switch on (read as the session starts waiting), and
/// keeps the badge at the count across devices, which does not depend on the switch. A device's first snapshot sets
/// its baseline; a later one (after a reconnect) is compared with what was waiting before the drop, so a wait already
/// notified does not notify again.
@MainActor
public final class WaitingWatcher {
  private let sink: any WaitingNotificationSink
  private var observers: [String: (client: DeviceClient, token: UUID)] = [:]
  private var waiting: [String: Set<String>] = [:]
  private var counts: [String: Int] = [:]
  private var badge: Int?

  public init(sink: any WaitingNotificationSink) {
    self.sink = sink
  }

  /// Follows exactly `clients`: starts on the new ones and stops on the ones gone.
  public func follow(_ clients: [DeviceClient]) {
    let ids = Set(clients.map(\.id))
    for (id, entry) in observers where !ids.contains(id) {
      entry.client.removeObserver(entry.token)
      observers[id] = nil
      waiting[id] = nil
      counts[id] = nil
    }
    for client in clients where observers[client.id] == nil {
      let token = client.addObserver { [weak self, weak client] event in
        guard let self, let client else { return }
        switch event {
        case .snapshot, .sessionUpserted, .sessionOpened, .sessionDeleted, .consoleDeleted, .projectDeleted:
          self.update(client)
        default: break
        }
      }
      observers[client.id] = (client, token)
      if client.store.hasSnapshot { update(client) }
    }
    publishBadge()
  }

  private func update(_ client: DeviceClient) {
    let store = client.store
    let current = WaitingRule.waitingIDs(store.sessions)
    let newly = WaitingRule.newlyWaiting(previous: waiting[client.id], current: current)
    waiting[client.id] = current
    counts[client.id] = WaitingRule.shownCount(store.sessions)
    // Off only where the daemon says so: one that sends no switch notified every window.
    let notifies = store.settings.notifiesSessionWaiting
    for id in newly.sorted() where notifies {
      guard let session = store.sessions[id] else { continue }
      sink.notify(
        WaitingNotice(
          deviceID: client.id, deviceName: client.name, sessionID: id, title: sessionDisplayTitle(session),
          location: WaitingRule.location(session, consoles: store.consoles, projects: store.projects),
          language: store.settings?.interfaceLanguage ?? nil))
    }
    publishBadge()
  }

  private func publishBadge() {
    let total = counts.values.reduce(0, +)
    guard total != badge else { return }
    badge = total
    sink.setBadge(total)
  }
}
