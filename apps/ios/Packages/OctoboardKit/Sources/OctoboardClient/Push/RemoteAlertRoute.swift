import Foundation

/// A notification the user tapped, on its way to what it was about: a remote alert, or a local one of a device the app
/// is not connected to, as when the tap launched it. It waits until the app is unlocked and the device it came from has
/// a fresh snapshot; what a remote alert is about, only that device is asked. A connection that fails keeps it, so a
/// retry still gets there.
@MainActor
public final class RemoteAlertRoute {
  public enum Step: Equatable, Sendable {
    /// Nothing to do now.
    case wait
    /// The device has to be connected first.
    case connect(device: String)
    case session(device: String, String)
    case task(device: String, String)
    /// What the alert was about is gone, or its daemon no longer knows the alert.
    case missing(device: String)
  }

  /// What the tapped notification leads to.
  public enum Target: Equatable, Sendable {
    /// What the daemon says the alert is about.
    case remoteAlert(RemoteAlert)
    case session(String)
    case task(String)
  }

  private struct Pending: Equatable {
    var target: Target
    var device: String
    var askedToConnect = false
  }

  private let host: (any RemoteNotificationHost)?
  private var pending: Pending?
  private var resolving = false
  /// The alerts tapped lately, so that one delivered twice opens once.
  private var tapped: [String] = []

  private let accepts: (RemoteAlert, String) -> Bool

  public init(host: (any RemoteNotificationHost)?, accepts: @escaping (RemoteAlert, String) -> Bool = { _, _ in true })
  {
    self.host = host
    self.accepts = accepts
  }

  /// The tapped notification still on its way, with its device.
  public var target: (Target, device: String)? { pending.map { ($0.target, $0.device) } }

  /// The user tapped `alert`, which `device` enrolled for; false for one already followed.
  @discardableResult
  public func open(_ alert: RemoteAlert, on device: String) -> Bool {
    let key = alert.binding + ":" + alert.occurrence
    guard host != nil, !tapped.contains(key) else { return false }
    tapped = tapped.suffix(63) + [key]
    pending = Pending(target: .remoteAlert(alert), device: device)
    return true
  }

  /// The user tapped a local notification of `device` about `session`.
  public func open(session: String, on device: String) {
    pending = Pending(target: .session(session), device: device)
  }

  /// The user tapped a local notification of `device` about a run of `task`.
  public func open(task: String, on device: String) {
    pending = Pending(target: .task(task), device: device)
  }

  /// Gives the target up: the user went elsewhere, or the device was disconnected or removed.
  public func abandon() { pending = nil }

  /// Gives the target up unless it is on `device`.
  public func abandon(unlessOn device: String) {
    if pending?.device != device { pending = nil }
  }

  public func abandon(on device: String) {
    if pending?.device == device { pending = nil }
  }

  /// What to do next, given whether the app is unlocked and the client of the target's device.
  public func advance(unlocked: () -> Bool, client find: (String) -> DeviceClient?) async -> Step {
    guard !resolving else { return .wait }
    while unlocked(), let target = pending {
      guard let client = find(target.device), client.isConnected, let connection = client.snapshotConnection else {
        guard !target.askedToConnect else { return .wait }
        pending?.askedToConnect = true
        return .connect(device: target.device)
      }
      let alert: RemoteAlert
      switch target.target {
      case .remoteAlert(let tapped): alert = tapped
      case .session(let id):
        pending = nil
        return .session(device: target.device, id)
      case .task(let id):
        pending = nil
        return .task(device: target.device, id)
      }
      guard let host, host.capability(of: client) != nil else {
        pending = nil
        return .missing(device: target.device)
      }
      resolving = true
      let answer = try? await host.resolve(client, alert: alert)
      resolving = false
      // Given up, or replaced by another notification, while the daemon was asked.
      guard pending?.target == target.target, unlocked() else { continue }
      guard accepts(alert, target.device) else {
        pending = nil
        return .wait
      }
      guard let answer else {
        // The connection was lost, or was stale after a suspension. The next snapshot asks again.
        guard client.snapshotConnection != connection, client.snapshotConnection != nil else { return .wait }
        continue
      }
      pending = nil
      switch answer {
      case .session(let id) where client.store.visibleSession(id) != nil:
        return .session(device: target.device, id)
      // The tasks are listed only after the snapshot; until then the daemon's word stands.
      case .task(let id) where client.scheduledTasks.tasks == nil || client.scheduledTasks.task(id) != nil:
        return .task(device: target.device, id)
      default: return .missing(device: target.device)
      }
    }
    return .wait
  }

  /// The session a `waiting` alert is about, for deciding whether to show it; nil when the daemon does not say so
  /// within `limit`.
  public func session(
    of alert: RemoteAlert, on client: DeviceClient, limit: @escaping @Sendable () async -> Void
  ) async -> String? {
    guard let host, alert.kind == .waiting, client.isConnected, host.capability(of: client) != nil else { return nil }
    let (answers, answer) = AsyncStream.makeStream(of: String?.self)
    let asking = Task {
      if case .session(let id)? = try? await host.resolve(client, alert: alert) {
        answer.yield(id)
      } else {
        answer.yield(nil)
      }
    }
    let waiting = Task {
      await limit()
      answer.yield(nil)
    }
    defer {
      asking.cancel()
      waiting.cancel()
    }
    for await first in answers { return first }
    return nil
  }
}
