import Foundation
import Observation
import OctoboardProtocol

/// What this app has under way for a device's sessions that the daemon's records do not say yet: the sessions whose
/// resume it asked for and has no answer to (the desktop window's `resumingIds`), and, read from the store, those an
/// account-switch batch of it has not finished with (`DeviceStore.queuedAccountSwitches`, the one record of them, kept
/// by `AccountSwitching.runBatch`). Whatever waits on a resume or a switch asks this as well as the session's record.
@MainActor
@Observable
public final class SessionHolds {
  public private(set) var resuming: Set<String> = []
  @ObservationIgnored private let store: DeviceStore

  private static let registry = PerDevice { SessionHolds(store: $0.store) }

  /// The holds of `client`'s device.
  public static func of(_ client: DeviceClient) -> SessionHolds { registry.of(client) }

  public init(store: DeviceStore) {
    self.store = store
  }

  public func hasQueuedMessages(_ id: String) -> Bool {
    !store.queue(id).isEmpty
  }

  /// Whether an account switch holds `session`: the daemon says one does, or a batch of this app has not finished with
  /// it (`holdsAccountSwitch` in the desktop window).
  public func holdsAccountSwitch(_ session: ControlOutput.Session) -> Bool {
    Self.holdsAccountSwitch(session, in: store)
  }

  public static func holdsAccountSwitch(_ session: ControlOutput.Session, in store: DeviceStore) -> Bool {
    session.switchingAccount == true || store.queuedAccountSwitches.contains(session.id)
  }

  /// Runs `resume`, holding `session` as resuming until it is answered.
  public func resuming<T>(_ session: String, _ resume: () async -> T) async -> T {
    resuming.insert(session)
    defer { resuming.remove(session) }
    return await resume()
  }
}
