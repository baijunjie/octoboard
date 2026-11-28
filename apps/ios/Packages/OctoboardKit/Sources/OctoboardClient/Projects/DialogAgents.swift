import Foundation
import OctoboardProtocol

/// The agents a dialog offers where an agent is chosen, from what the daemon serves: the providers in its registry
/// order, narrowed to the agents the user added and that are not known to be missing (ported from the UI's
/// `agents/agents.ts`). The app holds no agent knowledge of its own.
public enum DialogAgents {
  public struct Choice: Identifiable, Equatable, Sendable {
    public var id: String
    /// Set for an agent listed only for what a control holds: it is missing or not added, so it cannot be picked.
    public var unavailable: Bool
  }

  /// Whether availability was determined and found `agent` missing; never while it has not been determined.
  static func isUnavailable(_ availability: [ControlOutput.AgentAvailability], _ agent: String) -> Bool {
    availability.first { $0.agent == agent }?.availability == .unavailable
  }

  /// Whether `agent` is among the added agents (every agent while the daemon has not decided the list).
  static func isAdded(_ added: [String]?, _ agent: String) -> Bool {
    added?.contains(agent) ?? true
  }

  /// The agents that may be picked, in the order they were added, then those of the registry not added.
  public static func pickable(
    providers: [ControlOutput.ProviderInfo], added: [String]?, availability: [ControlOutput.AgentAvailability]
  ) -> [String] {
    listed(providers: providers, added: added)
      .filter { isAdded(added, $0) && !isUnavailable(availability, $0) }
  }

  /// Every served agent: the added ones in their order, then the others in the registry's.
  static func listed(providers: [ControlOutput.ProviderInfo], added: [String]?) -> [String] {
    let served = providers.map(\.id)
    guard let added else { return served }
    let first = added.filter(served.contains)
    return first + served.filter { !first.contains($0) }
  }

  /// The choices of a picker that currently holds `held`: the agents that may be picked, then `held` itself when it
  /// cannot be, so what the control holds stays on screen rather than silently turning into another value.
  public static func choices(
    providers: [ControlOutput.ProviderInfo], added: [String]?, availability: [ControlOutput.AgentAvailability],
    held: String? = nil
  ) -> [Choice] {
    let pickable = pickable(providers: providers, added: added, availability: availability)
    var result = pickable.map { Choice(id: $0, unavailable: false) }
    if let held, !pickable.contains(held), providers.contains(where: { $0.id == held }) {
      result.append(Choice(id: held, unavailable: true))
    }
    return result
  }

  /// `wanted` when it may be picked, else the first agent that may, so a control that opens on a default never opens
  /// on an agent that is not added or known to be missing.
  public static func selectable(
    providers: [ControlOutput.ProviderInfo], added: [String]?, availability: [ControlOutput.AgentAvailability],
    wanted: String
  ) -> String {
    let pickable = pickable(providers: providers, added: added, availability: availability)
    return pickable.contains(wanted) ? wanted : (pickable.first ?? wanted)
  }

  /// Why an agent listed only for what a control holds cannot be picked: shown as a badge after its name.
  public enum Badge: Sendable { case notInstalled, notAdded }

  /// The badge of `agent` where a dialog lists it; nil for one that may be picked.
  public static func badge(added: [String]?, availability: [ControlOutput.AgentAvailability], agent: String) -> Badge? {
    if isUnavailable(availability, agent) { return .notInstalled }
    return isAdded(added, agent) ? nil : .notAdded
  }

  /// The agents a dialog lists where an agent is configured: those that may be picked, then any other that `keeps`
  /// names (what a control holds stays on screen rather than silently disappearing), the added ones first.
  public static func configurable(
    providers: [ControlOutput.ProviderInfo], added: [String]?, availability: [ControlOutput.AgentAvailability],
    keeps: (String) -> Bool
  ) -> [String] {
    let pickable = pickable(providers: providers, added: added, availability: availability)
    return pickable + listed(providers: providers, added: added).filter { !pickable.contains($0) && keeps($0) }
  }
}
