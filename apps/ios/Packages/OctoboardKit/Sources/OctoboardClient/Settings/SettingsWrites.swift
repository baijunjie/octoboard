import Foundation
import OctoboardProtocol

/// The rules of a checked settings write, as the desktop window's `createSettingsWriter` holds them: each write names
/// the version of every path it changes as the store holds it, so another client's change to one of them is refused as
/// a conflict and the control, which shows the store's value, shows that change; and a press on a control whose last
/// write the store has not yet caught up with is dropped, so that two quick presses do not race each other.
@MainActor
public final class SettingsWriteGuard {
  /// The version of each path when this client last wrote it, until the store has moved past it. A path the store
  /// holds no version of is not checked, so it has none to wait for.
  private var written: [String: Int] = [:]

  public init() {}

  /// Whether a write of `paths` would be dropped now, given the versions the store holds.
  public func wouldDrop(_ paths: [String], versions: [String: Int]) -> Bool {
    written = written.filter { versions[$0.key] == $0.value }
    return paths.contains { written[$0] != nil }
  }

  /// Records a write of `paths` about to be sent, and returns the base versions it names; nil when it is dropped.
  public func begin(_ paths: [String], versions: [String: Int]) -> [String: Int]? {
    if wouldDrop(paths, versions: versions) { return nil }
    var base: [String: Int] = [:]
    for path in paths {
      if let version = versions[path] {
        written[path] = version
        base[path] = version
      }
    }
    return base
  }

  /// Forgets a write that failed, so the control can be pressed again at once.
  public func failed(_ paths: [String]) {
    for path in paths { written[path] = nil }
  }
}

extension DeviceClient {
  /// Sends `changes` to the daemon as a checked write of `paths` (see `SettingsWriteGuard`). A refusal is shown
  /// through the error center as a setting that could not be saved, titled `failureTitle`, with the remedy `recovery`
  /// names for it.
  public func writeSettings(
    _ changes: ControlInput.RequestBody.UpdateSettings, paths: [String], failureTitle: String,
    recovery: @escaping @Sendable (DaemonError) -> String? = { _ in nil }
  ) {
    let versions = store.settings?.versions ?? [:]
    guard let base = settingsWrites.begin(paths, versions: versions) else { return }
    var request = changes
    request.baseVersions = base.isEmpty ? nil : base
    Task {
      if !(await performAndWait(.updateSettings(request), failureTitle: failureTitle, recovery: recovery)) {
        settingsWrites.failed(paths)
      }
    }
  }
}
