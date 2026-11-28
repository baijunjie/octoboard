import Foundation
import OctoboardProtocol

/// What the read-only history of an archived session shows ("Loading, empty, unavailable and failed" in
/// `docs/product/session-history.md`).
public enum SessionHistoryState: Equatable, Sendable {
  case loading
  /// The messages of the conversation, without what Octoboard wrote into the session, which is not part of it.
  case messages([ControlOutput.HistoryMessage])
  /// The session has no message to list, Octoboard's own left out.
  case empty
  /// The agent's record of the session could not be found or read; reading again would not change that.
  case unavailable
  /// The request itself failed: the connection dropped or the daemon refused it.
  case failed(RequestError)

  /// The state a `session_history` reply stands for.
  public init(reply event: ControlOutput.Event) {
    guard case .sessionHistory(let history) = event else {
      self = .unavailable
      return
    }
    if history.unavailable == true {
      self = .unavailable
    } else {
      let conversation = history.messages.filter { $0.speaker != .octoboard }
      self = conversation.isEmpty ? .empty : .messages(conversation)
    }
  }

  /// The shared string naming who a message came from; none for a speaker this build does not know (a newer daemon's),
  /// whose text is still shown.
  public static func speakerKey(_ speaker: ControlOutput.HistorySpeaker) -> String? {
    switch speaker {
    case .user: "history.speaker.user"
    case .agent: "history.speaker.agent"
    case .octoboard, .unrecognized: nil
    }
  }

  /// Whether the state is one `Try again` is offered in.
  public var canRetry: Bool {
    if case .failed = self { return true }
    return false
  }
}

extension DeviceClient {
  /// Reads the history of `session` afresh, from the agent's record as it is now; nothing is kept between showings.
  public func readHistory(of session: String) async -> SessionHistoryState {
    do {
      return SessionHistoryState(reply: try await request(SessionActionRequests.readHistory(session)))
    } catch {
      return .failed(error)
    }
  }
}
