import Foundation
import OctoboardProtocol

/// Why no agent can be used to open a session, as the session area's empty state says it: ported from
/// `noAgentState` in the UI's `agents/agents.ts`.
public enum NoAgentState: Equatable, Sendable {
  /// An agent that is not known to be missing is waiting to be added.
  case add
  /// Every served agent is known to be missing.
  case install

  /// Never set because availability has not yet been determined, which must not be read as "not installed", nor before
  /// the daemon has served its providers, when no agent is known at all.
  public static func reason(
    providers: [ControlOutput.ProviderInfo], added: [String]?, availability: [ControlOutput.AgentAvailability]
  ) -> NoAgentState? {
    guard !providers.isEmpty,
      DialogAgents.pickable(providers: providers, added: added, availability: availability).isEmpty
    else { return nil }
    return providers.contains { !AgentList.isUnavailable(availability, $0.id) } ? .add : .install
  }
}
