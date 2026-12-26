import Foundation
import OctoboardProtocol

/// Where the items of a running import stand, as the daemon's `configuration_import_progress` events say
/// ("Progress while an import runs" in `docs/product/configuration-export-and-import.md`). Only the items the daemon
/// announced are in it: one it leaves out (a project with no resolution) never is.
public struct ImportProgress: Equatable, Sendable {
  public enum State: Equatable, Sendable {
    case waiting, creating, cloning, done, notAttempted
    case failed(ControlOutput.ImportFailure)
  }

  /// The daemon's token for an item: its place in the document.
  public enum Key: Hashable, Sendable {
    case workspace(Int)
    case project(workspace: Int, project: Int)
    case account(agent: String, account: Int)
    case connector(Int)
    case cloneDir, agentSettings, settings
  }

  public private(set) var states: [Key: State] = [:]

  public init() {}

  /// A token for one import: the request names its progress events by it, and events of another client's import
  /// (broadcast to every client) never carry it.
  public static func newID() -> String { UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased() }

  /// The key an item goes by; nil for a kind this build does not know.
  public static func key(_ item: ControlOutput.ImportItem) -> Key? {
    switch item {
    case .workspace(let workspace): .workspace(workspace.workspace)
    case .project(let project): .project(workspace: project.workspace, project: project.project)
    case .account(let account): .account(agent: account.agent, account: account.account)
    case .cloneDir: .cloneDir
    case .agentSettings: .agentSettings
    case .settings: .settings
    case .connector(let connector): .connector(connector.connector)
    case .unrecognized: nil
    }
  }

  /// Applies `event`; an item of a kind this build does not know, or a state it does not know, is not listed.
  public mutating func apply(_ event: ControlOutput.Event.ConfigurationImportProgress) {
    guard let key = Self.key(event.item) else { return }
    let state: State
    switch event.body {
    case .waiting: state = .waiting
    case .creating: state = .creating
    case .cloning: state = .cloning
    case .done: state = .done
    case .failed(let failed): state = .failed(failed.error)
    case .notAttempted: state = .notAttempted
    case .unrecognized: return
    }
    states[key] = state
  }

  /// Whether an item has reached its end, so nothing more will be reported of it.
  static func isSettled(_ state: State) -> Bool {
    switch state {
    case .done, .failed, .notAttempted: true
    default: false
    }
  }

  /// How many items have settled, out of how many were announced.
  public var count: (settled: Int, total: Int) {
    (states.values.filter(Self.isSettled).count, states.count)
  }
}

extension ControlOutput.ImportFailure {
  /// The failure as a daemon failure, worded as one.
  public var daemonError: DaemonError { DaemonError(code: code, params: params, message: message) }
}
