import Foundation
import OctoboardProtocol
import OctoboardTransport

// What the app reads where the daemon has said nothing yet: today the defaults of the settings it has not received (the
// daemon's settings are nil until the first snapshot). This is also the one place a default goes for a field that a
// daemon released in this generation may leave out (`docs/conventions/protocol-and-contracts.md`): the bindings make
// each such field optional (`apps/ios/protocol-baseline/`, the first release, and its `later/` snapshots), and the app
// reads it only through the extensions here, one place per type, as the desktop reads the absent field in
// `packages/ui/`. The first release of generation 7 (0.2.0-beta.2) and the releases after it leave out a session's
// `status_changed_at`, so its default is here; the next field a later release adds and requires comes here likewise.
// Where an absent field also says that the daemon lacks a feature, whose requests it would take while dropping the
// fields it does not know, the feature is offered only through an `offers…` accessor here, which `DeviceStore` names.
// A feature that only the daemon's version (from `hello`) tells, because a daemon without it refuses its requests, is
// offered through an `offers…` accessor on `DaemonVersion` here, which `DeviceClient` names.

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

/// What a released daemon of the generation offers by its version, where nothing it sends says so.
extension DaemonVersion {
  /// Whether the daemon looks at what a source holds before importing it (`inspect_extension_source` and
  /// `import_extension_skills`), which it does from 0.2.1. An older one imports a folder or a zip archive in one step
  /// with `import_extension`, and refuses a repository there. A version the app cannot read is taken as older, whose
  /// one-step import every daemon of the generation takes.
  public var offersSourceInspection: Bool {
    guard let found = daemonVersion.wholeMatch(of: /(\d+)\.(\d+)\.(\d+)(-[^+]+)?(\+.*)?/),
      let major = Int(found.1), let minor = Int(found.2), let patch = Int(found.3)
    else { return false }
    let held = [major, minor, patch]
    let first = [0, 2, 1]
    // A pre-release of 0.2.1 comes before it.
    if held == first { return found.4 == nil }
    return held.lexicographicallyPrecedes(first) == false
  }
}
