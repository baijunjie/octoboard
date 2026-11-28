import Foundation
import OctoboardProtocol

/// What an agent's CLI version row says and allows, ported from `cliVersion.ts` and `AgentCliVersionSetting.tsx`.
public enum CliVersion {
  /// Whether the install method names a command that updates the CLI: one the daemon cannot tell, or a method this
  /// build does not know, offers none.
  public static func updatesByMethod(_ method: ControlOutput.CliInstallMethod) -> Bool {
    switch method {
    case .native, .npm, .homebrew: true
    default: false
    }
  }

  private static func parts(_ version: String) -> [Int]? {
    guard let found = version.firstMatch(of: /(\d+)\.(\d+)\.(\d+)/), let major = Int(found.1),
      let minor = Int(found.2), let patch = Int(found.3)
    else { return nil }
    return [major, minor, patch]
  }

  /// Whether `latest` is a newer version than `installed`, number by number; nil where either has no
  /// `major.minor.patch` to compare, so nothing is said about it rather than guessed.
  public static func isNewer(_ latest: String, than installed: String) -> Bool? {
    guard let newer = parts(latest), let held = parts(installed) else { return nil }
    for at in 0..<3 where newer[at] != held[at] { return newer[at] > held[at] }
    return false
  }

  /// Whether an update of the CLI is waiting: a newer version than the installed one is known, and the install method
  /// names a command that updates it.
  public static func hasUpdate(_ status: ControlOutput.AgentCliStatus?) -> Bool {
    guard let status, let installed = status.installedVersion, let latest = status.latestVersion else { return false }
    return updatesByMethod(status.installMethod) && isNewer(latest, than: installed) == true
  }

  /// The sentence the row opens with.
  public enum Sentence: Equatable, Sendable {
    case checking
    case updating
    case unreadable
    case available(version: String, latest: String)
    case upToDate(version: String)
    case installed(version: String)
  }

  /// An update this device asked for: `from` is the start time of the update the record held then (nil for none), so
  /// the update it asked for is the one the record shows once that has changed.
  public struct Asked: Equatable, Sendable {
    public var from: Int?

    public init(from: Int?) { self.from = from }
  }

  /// Whether an update runs now: the daemon says so, or this device asked and the record has not moved on yet.
  public static func isRunning(_ status: ControlOutput.AgentCliStatus?, asked: Asked?) -> Bool {
    if status?.update?.state == .running { return true }
    guard let asked else { return false }
    return status?.update?.startedAt == asked.from
  }

  public static func sentence(_ status: ControlOutput.AgentCliStatus?, running: Bool) -> Sentence {
    guard let status else { return .checking }
    if running { return .updating }
    guard let installed = status.installedVersion else { return .unreadable }
    guard let latest = status.latestVersion, let newer = isNewer(latest, than: installed) else {
      return .installed(version: installed)
    }
    return newer ? .available(version: installed, latest: latest) : .upToDate(version: installed)
  }

  /// Whether the Update button is offered.
  public static func canUpdate(_ status: ControlOutput.AgentCliStatus?, running: Bool) -> Bool {
    guard let status else { return running }
    guard running == false else { return true }
    guard updatesByMethod(status.installMethod), let installed = status.installedVersion else { return false }
    let newer = status.latestVersion.flatMap { isNewer($0, than: installed) }
    return newer != false
  }

  /// The problems the row marks: a lookup of the latest version that failed, and an update that failed while the CLI is
  /// not known to be up to date.
  public struct Problem: Equatable, Sendable {
    public var code: String
    public var detail: String?

    public init(code: String, detail: String?) {
      self.code = code
      self.detail = detail
    }
  }

  public static func problems(_ status: ControlOutput.AgentCliStatus?) -> [Problem] {
    guard let status else { return [] }
    var result: [Problem] = []
    if status.latestVersion == nil, let code = status.latestError {
      result.append(Problem(code: code, detail: status.latestDetail))
    }
    if let update = status.update, update.state == .failed {
      let newer = status.installedVersion.flatMap { installed in
        status.latestVersion.flatMap { isNewer($0, than: installed) }
      }
      if newer != false {
        result.append(Problem(code: update.error ?? "agent_cli_update_failed", detail: update.detail))
      }
    }
    return result
  }
}
