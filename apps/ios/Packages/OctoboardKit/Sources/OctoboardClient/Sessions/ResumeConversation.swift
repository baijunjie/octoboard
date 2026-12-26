import Foundation
import OctoboardProtocol

/// The Resume conversation tab's rules: a port of the desktop UI's `useResumeTarget` and the conversation ID check (see
/// `docs/product/resuming-a-conversation-by-its-session-id.md`).
public enum ResumeConversation {
  /// An example of the session ID a conversation to resume is asked for by, in the form the agents show it.
  public static let exampleID = "123e4567-e89b-12d3-a456-426614174000"

  /// How long the typed Session ID rests before the daemon is asked where its conversation is.
  public static let locateDelay: Duration = .milliseconds(300)

  /// The daemon's refusals that are about the conversation to resume; the field they concern is the Session ID.
  public static let refusals: Set<String> = [
    "conversation_to_resume_not_found", "conversation_in_session", "conversation_outside_project", "resume_id_invalid",
  ]

  public enum IDProblem: Equatable, Sendable { case required, invalid }

  /// What is wrong with the ID itself: empty, or not a conversation ID as the agents write it.
  public static func idProblem(_ id: String) -> IDProblem? {
    if id.isEmpty { return .required }
    let pattern = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"
    return id.range(of: pattern, options: [.regularExpression, .caseInsensitive]) == nil ? .invalid : nil
  }

  /// What the tab found for the ID. A session of the project is classified by its state now: an archived or interrupted
  /// one is resumed, any other is gone to. An agent's own record opens a new session on the agent and account that hold
  /// it.
  public enum Target: Equatable, Sendable {
    case archived(ControlOutput.Session)
    case interrupted(ControlOutput.Session)
    /// `unknownStatus` is set for a status this build does not know, which no sentence words as running.
    case running(ControlOutput.Session, unknownStatus: Bool)
    case record(agent: String, account: String?, accountName: String)
  }

  /// What else the answer says is wrong with the conversation, shown under the ID field.
  public enum Problem: Equatable, Sendable {
    case heldInProject(session: String, project: String)
    case heldInWorkspace(session: String, workspace: String)
    /// A session outside the project holds it, which the store cannot name.
    case outsideProject
    /// The agent or account that holds the record is no longer offered.
    case unavailable
    case lookupFailed(RequestError)
  }

  public struct Resolution: Equatable, Sendable {
    public var target: Target?
    /// No account has a record of the ID: a warning under the ID field, and the session opens on the agent and account
    /// picked below, whose own resume says whether it has the conversation.
    public var notFound = false
    public var problem: Problem?
    /// A session the answer named that the store does not have (yet): the lookup counts as still going, and is asked
    /// again once for it.
    public var missingSession: String?

    public init() {}
  }

  /// The answer for `location`, judged against what the store holds now.
  @MainActor
  public static func resolve(
    _ location: ControlOutput.ConversationLocation, store: DeviceStore, groups: [ChoiceGroup]
  ) -> Resolution {
    var resolution = Resolution()
    switch location {
    case .archivedSession(let found): resolution = resolveHolder(found.session, store: store)
    case .liveSession(let found): resolution = resolveHolder(found.session, store: store)
    case .outsideProject(let found):
      if let session = store.sessions[found.session] {
        if let projectID = session.projectId {
          resolution.problem =
            store.projects[projectID].map { .heldInProject(session: sessionDisplayTitle(session), project: $0.name) }
            ?? .outsideProject
        } else {
          resolution.problem =
            store.workspaces[session.workspaceId].map {
              .heldInWorkspace(session: sessionDisplayTitle(session), workspace: $0.name)
            }
            ?? .outsideProject
        }
      } else {
        resolution.problem = .outsideProject
      }
    case .record(let record):
      let choice = AccountChoice(agent: record.agent, account: record.account)
      if let found = AccountRules.find(groups, choice), found.selectable {
        resolution.target = .record(agent: record.agent, account: record.account, accountName: found.entry.name)
      } else {
        resolution.problem = .unavailable
      }
    case .notFound: resolution.notFound = true
    case .unrecognized: break
    }
    return resolution
  }

  @MainActor
  private static func resolveHolder(_ id: String, store: DeviceStore) -> Resolution {
    var resolution = Resolution()
    guard let holder = store.sessions[id] else {
      resolution.missingSession = id
      return resolution
    }
    switch holder.status {
    case .archived: resolution.target = .archived(holder)
    case .interrupted: resolution.target = .interrupted(holder)
    case .unrecognized: resolution.target = .running(holder, unknownStatus: true)
    default: resolution.target = .running(holder, unknownStatus: false)
    }
    return resolution
  }
}
