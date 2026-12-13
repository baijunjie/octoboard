import Foundation
import Observation
import OctoboardProtocol

/// The prompts the daemon addresses to the user that no record carries: folder trust prompts, session requests and
/// requests to resume a conversation. They are replayed after each `snapshot`, so a snapshot clears what this holds
/// and the replay fills it again. The rules follow the UI's `store/reducer.ts` and `store/sessionRequests.ts`.
@MainActor
@Observable
public final class PromptStore {
  public typealias TrustPrompt = ControlOutput.Event.TrustPrompt
  public typealias SessionRequest = ControlOutput.Event.SessionRequest

  /// Folder trust prompts of sessions waiting at their agent's confirmation, in the order they arrived.
  public private(set) var trustPrompts: [TrustPrompt] = []
  /// Session requests waiting for an answer, in the order they were made, whatever order the broadcast and the repeat
  /// after a snapshot arrive in.
  public private(set) var sessionRequests: [SessionRequest] = []

  /// The projects the user has already given the trust permission, so a prompt for one needs no answer.
  @ObservationIgnored private var trustedProjects: Set<String> = []

  public init() {}

  /// The prompt to show now: trust prompts come first, then the requests.
  public var current: Prompt? {
    if let prompt = trustPrompts.first { return .trust(prompt) }
    if let request = sessionRequests.first { return .request(request) }
    return nil
  }

  /// A prompt on screen.
  public enum Prompt: Identifiable, Equatable, Sendable {
    case trust(TrustPrompt)
    case request(SessionRequest)

    public var id: String {
      switch self {
      case .trust(let prompt): "trust:\(prompt.session)"
      case .request(let request): "request:\(request.requestId)"
      }
    }
  }

  /// Takes every event the device's daemon sends, in order.
  public func apply(_ event: ControlOutput.Event) {
    switch event {
    case .snapshot(let snapshot):
      trustPrompts = []
      sessionRequests = []
      trustedProjects = Set(snapshot.projects.filter(\.trustConsent).map(\.id))
    case .projectUpserted(let upserted):
      // A project that now has the permission has nothing left to ask: the daemon presses its waiting confirmations.
      if upserted.project.trustConsent {
        trustedProjects.insert(upserted.project.id)
        trustPrompts.removeAll { $0.project == upserted.project.id }
      } else {
        trustedProjects.remove(upserted.project.id)
      }
    case .projectDeleted(let deleted):
      trustedProjects.remove(deleted.project)
    case .sessionUpserted(let upserted):
      if upserted.session.status != .waitingUser { dismissTrustPrompt(session: upserted.session.id) }
    case .sessionDeleted(let deleted):
      dismissTrustPrompt(session: deleted.session)
      sessionRequests.removeAll { $0.session == deleted.session }
    case .trustPrompt(let prompt):
      guard !trustPrompts.contains(where: { $0.session == prompt.session }), !trustedProjects.contains(prompt.project)
      else { return }
      trustPrompts.append(prompt)
    case .sessionNotice(let notice):
      // Octoboard could not press the confirmation: it is left for the person to answer in the terminal.
      if notice.code == PromptFailures.trustAnswerFailed { dismissTrustPrompt(session: notice.session) }
    case .sessionRequest(let request):
      guard !sessionRequests.contains(where: { $0.requestId == request.requestId }), Self.isOffered(request) else {
        return
      }
      sessionRequests.append(request)
      sessionRequests.sort { $0.requestedAt < $1.requestedAt }
    case .sessionRequestClosed(let closed):
      sessionRequests.removeAll { $0.requestId == closed.requestId }
    default:
      break
    }
  }

  /// Takes the trust prompt of `session` away: answered or put off here. Answered once by the daemon, so it is dropped
  /// whether or not the request worked.
  public func dismissTrustPrompt(session: String) {
    trustPrompts.removeAll { $0.session == session }
  }

  /// Whether `request` carries what its action needs and has an action and a session kind this build knows: the dialog
  /// is the one place an approval is enforced, so a request it cannot describe is not offered at all and the daemon's
  /// own timeout ends the call.
  public static func isOffered(_ request: SessionRequest) -> Bool {
    switch request.kind {
    case .console, .project: break
    case .unrecognized: return false
    }
    switch request.action {
    case .start, .claimBranches: return true
    case .reopen, .resume, .switch, .handoff: return request.target != nil
    case .resumeRecord: return request.conversation != nil
    case .createScheduledTask, .updateScheduledTask, .setScheduledTaskEnabled, .deleteScheduledTask,
      .runScheduledTask:
      return TaskRequests.isComplete(request)
    case .addExtensionMarketplace, .removeExtensionMarketplace, .installMarketplacePlugin, .importExtension,
      .installExtensionUpdate, .setExtensionAutoUpdate, .setExtensionEnabled, .deleteExtension, .setExtensionRules,
      .createConnector, .updateConnector:
      return ExtensionRequests.isComplete(request)
    // TODO(docs/plans/20261213-ios-app-level-with-0.2.1/06-connectors-status-and-plugin-servers.md): offer the
    // request to change a plugin's MCP server.
    case .updatePluginServer, .unrecognized:
      return false
    }
  }
}

/// The requests a prompt's answer sends and how each refusal is handled, ported from the UI's `TrustPromptDialog` and
/// `SessionRequestDialog`.
public enum PromptFailures {
  public static let trustAnswerFailed = "trust_answer_failed"
  public static let trustNotCarriedOver = "trust_not_carried_over"
  public static let trustNotWaiting = "trust_not_waiting"
  public static let sessionRequestAnswered = "session_request_answered"
  public static let sessionRequestNotWaiting = "session_request_not_waiting"

  /// The refusals of the folder before anything was pressed: it is too broad, the project's path is not absolute, the
  /// home directory is unknown, or the folder could not be checked in time. Nothing was answered, so the error stays in
  /// the dialog and the user picks again.
  public static let trustRefused: Set<String> = [
    "trust_directory_too_broad", "trust_path_not_absolute", "trust_home_unknown", "trust_directory_unreachable",
  ]

  public static func confirmTrust(
    _ prompt: ControlOutput.Event.TrustPrompt, trustParentDir: Bool
  ) -> ControlInput.RequestBody {
    .confirmTrust(.init(session: prompt.session, remember: true, trustParentDir: trustParentDir))
  }

  /// What the trust dialog does with a refusal of its answer.
  public enum Trust: Equatable, Sendable {
    /// Nothing was answered: the error stays in the dialog.
    case keepOpen
    /// Another client answered it already: nothing to tell for a plain go-ahead, but a folder the user asked to trust
    /// was not trusted, which is told.
    case alreadyAnswered
    /// The answer went through and only carrying the trust entry over failed: shown with the code's own title.
    case answeredButNotCarried
    /// Any other failure: shown as a notification titled for the dialog.
    case failed
  }

  public static func trust(_ error: DaemonError) -> Trust {
    if trustRefused.contains(error.code) { return .keepOpen }
    if error.code == trustNotWaiting { return .alreadyAnswered }
    if error.code == trustNotCarriedOver { return .answeredButNotCarried }
    return .failed
  }

  /// `answer_session_request` for `request`, approving or refusing.
  public static func answer(_ request: ControlOutput.Event.SessionRequest, approve: Bool) -> ControlInput.RequestBody {
    .answerSessionRequest(.init(requestId: request.requestId, approve: approve))
  }

  /// Whether a refusal of an answer to a session request is no news: answered already, here or from another client,
  /// or, for a refusal, the session no longer waiting.
  public static func isSilent(_ error: DaemonError, approve: Bool) -> Bool {
    error.code == sessionRequestAnswered || (!approve && error.code == sessionRequestNotWaiting)
  }

  /// The session an answer's refusal is about: for a reopen or resume, the one the error names, else the target, since
  /// the error comes from the target's resume; the requesting session for everything else.
  public static func failureSubject(_ request: ControlOutput.Event.SessionRequest, error: DaemonError) -> String {
    switch request.action {
    case .reopen, .resume:
      if error.code == sessionRequestNotWaiting { return request.session }
      return error.params["session"] ?? request.target ?? request.session
    default:
      return request.session
    }
  }
}
