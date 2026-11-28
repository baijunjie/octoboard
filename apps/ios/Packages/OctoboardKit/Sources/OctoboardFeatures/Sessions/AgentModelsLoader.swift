import Observation
import OctoboardClient
import OctoboardProtocol

/// The models an agent offers under an account, asked of the daemon (`list_agent_models`) while a launch section is
/// open and again when the agent or account changes. The last answer for each agent and account is kept, so switching
/// back shows it at once instead of locking the pickers for a round trip.
@MainActor
@Observable
final class AgentModelsLoader {
  struct Answer: Equatable {
    var models: [ControlOutput.AgentModel]
    var defaultModel: String?
    var defaultSource: ControlOutput.DefaultModelSource?
    var unavailable: ControlOutput.ModelsUnavailable?
  }

  enum State: Equatable {
    case idle
    case loading
    case ready(Answer)
    case failed(RequestError)
  }

  private(set) var state: State = .idle
  @ObservationIgnored private var answered: [String: Answer] = [:]

  var answer: Answer? {
    if case .ready(let answer) = state { return answer }
    return nil
  }

  var isLoading: Bool { state == .loading }

  /// Whether the list is known: answered, not unavailable, and not empty (which the daemon treats as no list).
  var isListed: Bool {
    guard let answer else { return false }
    return answer.unavailable == nil && !answer.models.isEmpty
  }

  /// Asks for `agent` under `account`; a caller cancels the task when either changes, which drops a late reply.
  func load(client: DeviceClient, agent: String, account: String?) async {
    let key = "\(agent):\(account ?? "")"
    state = answered[key].map { .ready($0) } ?? .loading
    do {
      let reply = try await client.request(SessionRequests.listModels(agent: agent, account: account))
      guard !Task.isCancelled else { return }
      guard case .agentModels(let models) = reply else {
        state = answered[key].map { .ready($0) } ?? .failed(.connectionLost)
        return
      }
      let answer = Answer(
        models: models.models, defaultModel: models.defaultModel, defaultSource: models.defaultModelSource,
        unavailable: models.unavailable)
      answered[key] = answer
      state = .ready(answer)
    } catch {
      guard !Task.isCancelled else { return }
      state = answered[key].map { .ready($0) } ?? .failed(error)
    }
  }
}
