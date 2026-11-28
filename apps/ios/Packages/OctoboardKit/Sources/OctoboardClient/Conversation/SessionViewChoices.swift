import Foundation
import Observation

/// How a session is shown: in the message view, the app's own list of its messages, or in the conversation view, its
/// agent's terminal.
public enum SessionViewMode: String, CaseIterable, Sendable {
  case messages, terminal

  /// The mode a stored value names, reading the value earlier builds wrote for the message view (`conversation`) as
  /// it; nil for a value this build does not know.
  public init?(stored value: String) {
    self.init(rawValue: value == "conversation" ? Self.messages.rawValue : value)
  }

  /// The view a session is shown in: the conversation view wherever the feed is not offered, else the session's own choice,
  /// else the client-held default.
  public static func shown(choice: SessionViewMode?, default: SessionViewMode, feedOffered: Bool) -> SessionViewMode {
    feedOffered ? (choice ?? `default`) : .terminal
  }
}

/// The view each session was last switched to, kept on this device across launches; a session with none follows the
/// client-held default (`ClientSettings.sessionView`). Sessions are told apart by their device and id, since two
/// daemons may hold sessions of the same id. The stored form is one JSON object of the choices, oldest first.
@MainActor
@Observable
public final class SessionViewChoices {
  public static let storageKey = "sessionViewChoices"
  /// The most sessions remembered; past it the earliest chosen are forgotten, which gives them the default again.
  public static let maxSessions = 500

  /// The choices of the app, kept in its standard defaults.
  public static let shared = SessionViewChoices()

  @ObservationIgnored private let storage: any ClientSettingsStorage
  /// `[device/session, mode]` pairs, oldest first.
  private var choices: [[String]]

  public init(storage: any ClientSettingsStorage = UserDefaultsStorage()) {
    self.storage = storage
    choices =
      storage.data(forKey: Self.storageKey)
      .flatMap { try? JSONDecoder().decode([[String]].self, from: $0) }?
      .filter { $0.count == 2 } ?? []
  }

  static func key(device: String, session: String) -> String { "\(device)/\(session)" }

  /// The view `session` of `device` was last switched to; nil when it never was (or holds a value a newer build
  /// wrote).
  public func choice(device: String, session: String) -> SessionViewMode? {
    let key = Self.key(device: device, session: session)
    return choices.last { $0[0] == key }.flatMap { SessionViewMode(stored: $0[1]) }
  }

  /// Remembers the view `session` of `device` was switched to.
  public func choose(_ mode: SessionViewMode, device: String, session: String) {
    let key = Self.key(device: device, session: session)
    choices.removeAll { $0[0] == key }
    choices.append([key, mode.rawValue])
    if choices.count > Self.maxSessions { choices.removeFirst(choices.count - Self.maxSessions) }
    storage.set(try? JSONEncoder().encode(choices), forKey: Self.storageKey)
  }
}
