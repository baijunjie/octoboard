import Foundation
import OctoboardProtocol

// What the app reads where the daemon has said nothing yet: today the defaults of the settings it has not received (the
// daemon's settings are nil until the first snapshot). This is also the one place a default goes for a field that a
// daemon released in this generation may leave out (`docs/conventions/protocol-and-contracts.md`): the bindings make
// each such field optional (`apps/ios/protocol-baseline/`, the first release, and its `later/` snapshots), and the app
// reads it only through the extensions here, one place per type, as the desktop reads the absent field in
// `packages/ui/`. The first release of generation 7 (0.2.0-beta.2) and the releases after it leave out a session's
// `status_changed_at`, so its default is here; the next field a later release adds and requires comes here likewise.
// Where an absent field also says that the daemon lacks a feature, whose requests it would take while dropping the
// fields it does not know, the feature is offered only through an `offers…` accessor here, which `DeviceStore` names.

/// The notification switches of the daemon's settings, which are nil until the first snapshot, read as the daemon has
/// them by default: every window notified of a waiting session and of a failed run, and of no other run.
extension Optional where Wrapped == ControlOutput.Settings {
  public var notifiesSessionWaiting: Bool { self?.notifySessionWaiting ?? true }
  public var notifiesScheduledTaskFailed: Bool { self?.notifyScheduledTaskFailed ?? true }
  public var notifiesScheduledTaskConditionNotMet: Bool { self?.notifyScheduledTaskConditionNotMet ?? false }
  public var notifiesScheduledTaskStarted: Bool { self?.notifyScheduledTaskStarted ?? false }
}

/// When the session entered its status, by the daemon's clock, read as 0 from a daemon that does not send it (every
/// release up to 0.2.1): such sessions tie on it, and the order falls to what the client itself saw, as the desktop's
/// `status_changed_at ?? 0` does.
extension ControlOutput.Session {
  public var statusEnteredAt: Int { statusChangedAt ?? 0 }
}
