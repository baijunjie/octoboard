import Foundation
import OctoboardProtocol

/// The daemon's own update as the Updates section shows it ("The Version row" in `docs/product/update-settings.md`),
/// derived from the status the daemon holds (`snapshot.daemon_update`, `daemon_update_status_updated`) and from what
/// this client has asked of it, as the desktop window's `createDaemonUpdateStore` derives it. What a newer daemon sends
/// that this build does not know acts on nothing: a status of a phase it does not know offers no update, download or
/// restart, a last check of an outcome it does not know is a time alone.
public struct DaemonUpdateState: Equatable, Sendable {
  public enum Phase: Equatable, Sendable { case idle, checking, downloading, installed }
  public enum Outcome: Equatable, Sendable { case upToDate, available, failed }
  /// A check the user asked of the daemon: pending until it has ended, or until the daemon said it started none (it
  /// looks again at most every 30 seconds), then unchanged for a moment, so the button can say it was heard.
  public enum CheckAsked: Equatable, Sendable { case pending, unchanged }

  public struct Available: Equatable, Sendable {
    public var version: String
    public var holderFloor: String?
  }
  public struct Progress: Equatable, Sendable {
    public var downloaded: Int
    public var total: Int?

    /// The share downloaded, 0 to 1, when the archive's size is known.
    public var fraction: Double? {
      guard let total, total > 0 else { return nil }
      return min(1, Double(downloaded) / Double(total))
    }
  }
  public struct Installed: Equatable, Sendable {
    public var version: String?
    public var holderFloor: String?
  }
  public struct LastCheck: Equatable, Sendable {
    public var outcome: Outcome?
    public var at: Int
  }
  public struct Manual: Equatable, Sendable {
    public var path: String
    public var command: String
  }

  /// The version the daemon runs, from its greeting.
  public var currentVersion: String?
  public var phase: Phase
  public var available: Available?
  public var progress: Progress?
  public var installed: Installed?
  public var lastCheck: LastCheck?
  /// Set while the update found cannot be installed from here, the daemon's executable being a file it cannot replace.
  public var manual: Manual?
  /// Whether an update of an agent's CLI runs, which holds the restart into an installed update back: the daemon would
  /// refuse it.
  public var restartBlocked: Bool
  public var checkAsked: CheckAsked?
  public var restarting: Bool

  /// The state `status` comes to. `installing` is an install this client asked for that the status does not show yet,
  /// shown as begun so that the press is seen to have taken and a second one finds the download under way.
  public init(
    status: ControlOutput.DaemonUpdateStatus, version: String?, agentUpdateRunning: Bool, installing: Bool = false,
    checkAsked: CheckAsked? = nil, restarting: Bool = false
  ) {
    let known: Phase? =
      switch status.phase {
      case .idle: .idle
      case .checking: .checking
      case .downloading: .downloading
      case .installed: .installed
      case .unrecognized: nil
      }
    // What the status offers to act on is read only from one of a phase this build knows.
    let offered = known == nil ? nil : status
    let showsInstalling = installing && known == .idle
    currentVersion = version
    phase = showsInstalling ? .downloading : known ?? .idle
    available = offered?.available.map { Available(version: $0.version, holderFloor: $0.holderFloor) }
    progress = offered?.progress.map { Progress(downloaded: $0.downloaded, total: $0.total) }
    if progress == nil && showsInstalling { progress = Progress(downloaded: 0) }
    installed = offered?.installed.map { Installed(version: $0.version, holderFloor: $0.holderFloor) }
    lastCheck = status.lastCheck.map { LastCheck(outcome: Self.outcome($0.outcome), at: $0.at) }
    manual = offered?.manual.map { Manual(path: $0.path, command: $0.command) }
    restartBlocked = known == .installed && agentUpdateRunning
    self.checkAsked = checkAsked
    self.restarting = restarting
  }

  private static func outcome(_ outcome: ControlOutput.DaemonUpdateCheckOutcome) -> Outcome? {
    switch outcome {
    case .upToDate: .upToDate
    case .available: .available
    case .failed: .failed
    case .unrecognized: nil
    }
  }

  /// What the Version row says, the first that applies of what the user most needs to know (a restart waiting, a
  /// download under way, a check running, a newer version, then how the last check ended).
  public enum Line: Equatable, Sendable {
    /// An update installed, taking effect after the restart, its version where it is known; `blocked` while an agent's
    /// update holds the restart back.
    case installed(version: String?, blocked: Bool)
    case downloading(available: String)
    case checking
    /// A newer version the daemon cannot install itself, and the file it cannot replace.
    case manual(available: String, path: String)
    case available(available: String, version: String)
    case upToDate(version: String)
    case idle(version: String)
  }

  public var line: Line {
    let version = currentVersion ?? ""
    switch phase {
    case .installed: return .installed(version: installed?.version, blocked: restartBlocked)
    case .downloading: return .downloading(available: available?.version ?? "")
    case .checking: return .checking
    case .idle: break
    }
    if let available, let manual { return .manual(available: available.version, path: manual.path) }
    if let available { return .available(available: available.version, version: version) }
    if lastCheck?.outcome == .upToDate { return .upToDate(version: version) }
    return .idle(version: version)
  }

  /// The shared key and the arguments of the sentence for `line`.
  public var lineKey: (key: String, arguments: [String]) {
    switch line {
    case .installed(let version, let blocked):
      let key =
        blocked
        ? (version != nil
          ? "settings.updates.version.installedAgentUpdate" : "settings.updates.version.installedAgentUpdateUnknown")
        : (version != nil ? "settings.updates.version.installed" : "settings.updates.version.installedUnknown")
      return (key, version.map { [$0] } ?? [])
    case .downloading(let available): return ("settings.updates.version.downloading", [available])
    case .checking: return ("settings.updates.version.checking", [])
    case .manual(let available, let path): return ("settings.updates.version.manual", [available, path])
    case .available(let available, let version): return ("settings.updates.version.available", [available, version])
    case .upToDate(let version): return ("settings.updates.version.upToDate", [version])
    case .idle(let version): return ("settings.updates.version.idle", [version])
    }
  }

  /// Whether the last check did not finish while no newer version is known and nothing is under way: the row then
  /// carries a warning mark, and the sentence stays the version running.
  public var checkFailed: Bool {
    phase == .idle && available == nil && lastCheck?.outcome == .failed
  }

  /// When the last check ended, to show under the sentence: not while a check runs nor while the warning mark shows.
  public var shownLastCheck: LastCheck? {
    phase != .checking && !checkFailed ? lastCheck : nil
  }

  /// The version the release-notes link is about: the one installed or offered once there is one, else the running
  /// one. None for an installed update of no known version, rather than pointing at the running version.
  public var notesVersion: String? {
    let version = phase == .installed ? installed?.version : available?.version ?? currentVersion
    return version?.isEmpty == false ? version : nil
  }

  /// The one button that moves the update on.
  public enum Action: Equatable, Sendable { case restart, install, check }

  public var action: Action {
    if phase == .installed { return .restart }
    if available != nil && manual == nil { return .install }
    return .check
  }

  /// Whether the action's button shows it is waiting.
  public var actionPending: Bool {
    switch action {
    case .restart: restarting
    case .install: phase != .idle
    case .check: phase == .checking || checkAsked != nil
    }
  }

  /// The GitHub release page of `version`; releases are tagged `desktop-v<version>`.
  public static func releaseURL(_ version: String, repository: String) -> URL? {
    URL(string: "\(repository)/releases/tag/desktop-v\(version)")
  }
}
