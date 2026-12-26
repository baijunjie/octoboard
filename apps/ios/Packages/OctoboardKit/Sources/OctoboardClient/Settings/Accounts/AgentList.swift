import Foundation
import OctoboardProtocol

/// The agents Settings lists and what its dialogs ask of them, ported from the UI's `agents/agents.ts`,
/// `settings/accounts/useAgentList.ts`, `AddAgentDialog.tsx` and `agentUsage.ts`. Which agents exist is the daemon's
/// (`providers`); nothing here names one.
public enum AgentList {
  /// The agents Settings lists: the added ones in their order, or every served agent while the daemon has not decided
  /// the list (`added_agents` is null), which must not be read as "none added".
  public static func listed(added: [String]?, providers: [ControlOutput.ProviderInfo]) -> [String] {
    added ?? providers.map(\.id)
  }

  /// The order `agents` take when `agent` moves `step` places; nil when it would not move (it is at that end already).
  public static func moved(_ agents: [String], _ agent: String, by step: Int) -> [String]? {
    guard let from = agents.firstIndex(of: agent) else { return nil }
    let to = from + step
    guard to >= 0, to < agents.count, to != from else { return nil }
    var next = agents.filter { $0 != agent }
    next.insert(agent, at: to)
    return next
  }

  /// Whether the agent's availability was determined and found it missing; never while it has not been determined.
  public static func isUnavailable(_ availability: [ControlOutput.AgentAvailability], _ agent: String) -> Bool {
    availability.first { $0.agent == agent }?.availability == .unavailable
  }

  /// Why a row of the Add agent dialog offers what it offers.
  public enum AddStatus: Equatable, Sendable {
    case added, installed, notInstalled, checking
  }

  public struct AddRow: Identifiable, Equatable, Sendable {
    public var id: String
    public var status: AddStatus
    /// Where the provider says its CLI is installed from, when it says.
    public var installURL: URL?

    /// Whether the dialog offers its Add button as usable: an installed agent, once the daemon has decided the list.
    public func canAdd(added: [String]?) -> Bool { status == .installed && added != nil }
  }

  /// Every served agent with whether it is installed, to add the installed ones that are not added yet. One whose
  /// installation is not yet determined is `checking`.
  public static func addRows(
    providers: [ControlOutput.ProviderInfo], added: [String]?, availability: [ControlOutput.AgentAvailability]
  ) -> [AddRow] {
    providers.map { provider in
      let state = availability.first { $0.agent == provider.id }?.availability
      let status: AddStatus =
        added?.contains(provider.id) == true
        ? .added : state == .available ? .installed : state == .unavailable ? .notInstalled : .checking
      let url = provider.installUrl.isEmpty ? nil : URL(string: provider.installUrl)
      return AddRow(id: provider.id, status: status, installURL: url)
    }
  }

  /// What still uses an agent: the workspaces that have it as a default, the projects that have it as theirs, and the
  /// sessions of it that are not archived, each by name in the order the records are held.
  public struct Usage: Equatable, Sendable {
    public var workspaces: [String]
    public var projects: [String]
    public var sessions: [String]

    public var isEmpty: Bool { workspaces.isEmpty && projects.isEmpty && sessions.isEmpty }
  }

  @MainActor
  public static func usage(of agent: String, in store: DeviceStore) -> Usage {
    Usage(
      workspaces: store.orderedWorkspaces.filter { $0.defaultAgent == agent || $0.projectSessionAgent == agent }
        .map(\.name),
      projects: store.projects.values.sorted { ($0.name, $0.id) < ($1.name, $1.id) }
        .filter { $0.defaultAgent == agent }.map(\.name),
      sessions: store.sessions.values.sorted { ($0.startedAt, $0.id) < ($1.startedAt, $1.id) }
        .filter { $0.agent == agent && $0.status != .archived }.map(sessionDisplayTitle))
  }
}
