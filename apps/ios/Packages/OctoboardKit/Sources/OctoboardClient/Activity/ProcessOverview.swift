import Foundation
import Observation
import OctoboardProtocol

// The running processes counted per project and console session (`docs/product/processes-on-the-rail.md`): a port of
// the desktop UI's `shell/RailProcessesEntry.tsx`, `process/ProcessCounts.tsx`, `process/useAllProcesses.ts` and
// `process/processPolling.ts`.

/// One row of the overview: a project or a console session with running trees, and where its Processes panel is.
public struct ProcessRow: Identifiable, Equatable, Sendable {
  /// The project or console session whose Processes panel the row leads to.
  public var owner: PaneOwner
  /// The project's name, or the console session's displayed name.
  public var title: String
  /// The name of the owner's console.
  public var console: String?
  /// How many process trees run there, at least one.
  public var trees: Int
  /// The resident memory of every process in those trees, summed.
  public var memoryBytes: Int

  public var id: String {
    switch owner {
    case .project(let id): "project:\(id)"
    case .consoleSession(let id): "session:\(id)"
    }
  }
}

/// The overview's rows in their two groups, and the count the button shows.
public struct ProcessOverview: Equatable, Sendable {
  public var consoleSessions: [ProcessRow]
  public var projects: [ProcessRow]

  public var rows: [ProcessRow] { consoleSessions + projects }
  /// The sum of the rows, so the button's count is always the sum of the list's.
  public var total: Int { rows.reduce(0) { $0 + $1.trees } }
  /// The memory of every row, summed, as the overview's total.
  public var totalMemory: Int { rows.reduce(0) { $0 + $1.memoryBytes } }
  public var isEmpty: Bool { rows.isEmpty }

  /// The rows `counts` name, in the daemon's order within each group. A project or console session the app does not
  /// know is left out, count included.
  @MainActor
  public init(counts: [ControlOutput.ProcessCount], store: DeviceStore) {
    var sessions: [ProcessRow] = []
    var projects: [ProcessRow] = []
    for entry in counts where entry.trees > 0 {
      if let id = entry.projectId {
        guard let project = store.projects[id] else { continue }
        projects.append(
          ProcessRow(
            owner: .project(id), title: project.name, console: store.consoles[project.consoleId]?.name,
            trees: entry.trees, memoryBytes: entry.memoryBytes))
      } else if let id = entry.sessionId {
        guard let session = store.sessions[id] else { continue }
        sessions.append(
          ProcessRow(
            owner: .consoleSession(id), title: sessionDisplayTitle(session),
            console: store.consoles[session.consoleId]?.name, trees: entry.trees, memoryBytes: entry.memoryBytes))
      }
    }
    consoleSessions = sessions
    self.projects = projects
  }

  public init(consoleSessions: [ProcessRow] = [], projects: [ProcessRow] = []) {
    self.consoleSessions = consoleSessions
    self.projects = projects
  }
}

extension NavigationState {
  /// The jump of a row: makes the owner's console the current one, gives the right pane to the owner and opens its
  /// Processes panel, as Open panel does from a project's menu, selecting and starting no session. False, changing
  /// nothing, when the project or console session no longer exists.
  @MainActor
  @discardableResult
  public mutating func openProcesses(of owner: PaneOwner, store: DeviceStore, layout: PaneLayout) -> Bool {
    switch owner {
    case .project(let id):
      guard let project = store.projects[id] else { return false }
      showConsole(project.consoleId, sessions: store.sessions)
      openPanel(.processes, for: id, layout: layout)
    case .consoleSession(let id):
      guard let session = store.sessions[id] else { return false }
      showConsole(session.consoleId, sessions: store.sessions)
      self.owner = .consoleSession(id)
      open(.processes, in: .consoleSession, layout: layout)
    }
    return true
  }
}

/// The counts the daemon holds, read afresh every 15 seconds and every 3 seconds while the overview is open. A reading
/// that fails keeps the last counts and is `error` until the next succeeds.
@MainActor
@Observable
public final class ProcessCountsModel {
  public static let background: Duration = .seconds(15)
  public static let live: Duration = .seconds(3)

  /// nil until the first answer.
  public private(set) var counts: [ControlOutput.ProcessCount]?
  public private(set) var error: DaemonError?
  public init(counts: [ControlOutput.ProcessCount]? = nil) {
    self.counts = counts
  }

  /// Reads once. Nothing changes when the device is not connected.
  public func refresh(_ client: DeviceClient) async {
    guard client.isConnected else { return }
    do {
      if case .allProcessesListed(let listed) = try await client.request(.listAllProcesses) {
        counts = listed.counts
        error = nil
      }
    } catch RequestError.daemon(let failure) {
      error = failure
    } catch {
      // A request the connection dropped is not retried: the next reading asks again.
    }
  }

  /// Reads every `pace` until cancelled: `live` while the overview is open, `background` while only the count is shown.
  public func run(_ client: DeviceClient, pace: Duration) async {
    while !Task.isCancelled {
      await refresh(client)
      try? await Task.sleep(for: pace)
    }
  }
}
