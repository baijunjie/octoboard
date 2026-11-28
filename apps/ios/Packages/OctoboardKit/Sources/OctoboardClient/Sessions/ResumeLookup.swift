import Foundation
import Observation
import OctoboardProtocol

/// The Resume tab's lookup of where a conversation is held (`locate_conversation`), a port of the desktop UI's
/// `useResumeTarget`: asked once the typed Session ID has rested (`ResumeConversation.locateDelay`), only the latest
/// ID's answer counting; asked once more when the answer names a session this device's store does not hold yet; and
/// asked again after a refusal that says the answer held may be stale.
@MainActor
@Observable
public final class ResumeLookup {
  public enum State: Equatable, Sendable {
    case idle
    case pending
    case found(ControlOutput.ConversationLocation)
    case failed(RequestError)
  }

  public private(set) var state = State.idle
  /// Counts the refusals after which the daemon is asked again.
  private var reasked = 0
  /// The session an answer named that the store did not hold, which is asked about once more.
  private var checkedMissing: String?

  @ObservationIgnored private let sleep: @Sendable (Duration) async -> Void

  public init(sleep: @escaping @Sendable (Duration) async -> Void = { try? await Task.sleep(for: $0) }) {
    self.sleep = sleep
  }

  /// What a lookup asks with: a view runs `locate` again whenever it changes, cancelling the one before.
  public func key(asking: Bool, project: String?, id: String) -> String {
    "\(asking)|\(project ?? "")|\(id)|\(reasked)|\(checkedMissing ?? "")"
  }

  /// Asks where the conversation `id` of `project` is held, once the ID has rested; nothing while not `asking` or
  /// while the ID is not one. `sessions` is the device's sessions as the store holds them when the answer comes.
  public func locate(
    asking: Bool, project: String?, id: String, sessions: @MainActor () -> [String: ControlOutput.Session],
    request: (ControlInput.RequestBody) async throws(RequestError) -> ControlOutput.Event
  ) async {
    guard asking, let project, ResumeConversation.idProblem(id) == nil else {
      state = .idle
      return
    }
    state = .pending
    await sleep(ResumeConversation.locateDelay)
    guard !Task.isCancelled else { return }
    do {
      let reply = try await request(SessionRequests.locateConversation(project: project, id: id))
      guard !Task.isCancelled else { return }
      guard case .conversationLocated(let located) = reply else {
        state = .failed(.connectionLost)
        return
      }
      state = .found(located.location)
      let named: String? =
        switch located.location {
        case .archivedSession(let held): held.session
        case .liveSession(let held): held.session
        default: nil
        }
      // A session the store does not hold yet (its record not in, or gone) is asked about once more.
      if let named, sessions()[named] == nil, checkedMissing != named { checkedMissing = named }
    } catch {
      guard !Task.isCancelled else { return }
      state = .failed(error)
    }
  }

  /// The daemon refused opening the conversation with `code`: a refusal about the conversation to resume, other than
  /// its not being found, means the answer held may be stale (the conversation was taken into a session, say), so the
  /// daemon is asked again.
  public func refused(_ code: String) {
    if ResumeConversation.refusals.contains(code), code != "conversation_to_resume_not_found" { reasked += 1 }
  }
}
