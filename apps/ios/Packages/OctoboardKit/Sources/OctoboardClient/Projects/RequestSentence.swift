import Foundation
import OctoboardProtocol

/// The sentence a session request's dialog says, ported from the UI's `SessionRequestSentence`: which session asks,
/// and where it is, what an approval would do, and the branches (transferred or claimed) and owners it would carry
/// along. It carries no text an agent wrote: the confirmation is the one place the user's approval is enforced, so it
/// says only what Octoboard knows. Names the store does not know stand in as their ids.
public enum RequestSentence {
  /// How the sentence looks things up: `text` words a shared message key with its arguments, `app` an app-only one,
  /// `isolate` keeps a value (a session's title, a project, workspace, agent or account name, a conversation id, a
  /// branch) in its own direction where the sentence names it, and `list` joins items into one phrase in the language's
  /// list form (`ListWording`).
  public struct Words: Sendable {
    public var shared: @Sendable (String, [any CVarArg]) -> String
    public var app: @Sendable (String, [any CVarArg]) -> String
    public var isolate: @Sendable (String) -> String
    public var list: @Sendable ([String]) -> String

    public init(
      shared: @escaping @Sendable (String, [any CVarArg]) -> String,
      app: @escaping @Sendable (String, [any CVarArg]) -> String,
      isolate: @escaping @Sendable (String) -> String = { $0 },
      list: @escaping @Sendable ([String]) -> String = { $0.joined(separator: ", ") }
    ) {
      self.shared = shared
      self.app = app
      self.isolate = isolate
      self.list = list
    }
  }

  /// The shared messages of the dialog's title and confirm button for what an approval does.
  public static func titleKey(_ action: ControlOutput.SessionRequestAction) -> String {
    switch action {
    case .reopen: "dialog.sessionRequest.reopen.title"
    case .resume: "dialog.sessionRequest.resume.title"
    case .resumeRecord: "dialog.sessionRequest.record.title"
    case .claimBranches: "dialog.sessionRequest.claim.title"
    case .switch: "dialog.sessionRequest.switch.title"
    case .handoff: "dialog.sessionRequest.handoff.title"
    default: "dialog.sessionRequest.title"
    }
  }

  public static func confirmKey(_ action: ControlOutput.SessionRequestAction) -> String {
    switch action {
    case .reopen: "dialog.sessionRequest.reopen.confirm"
    case .resume: "dialog.sessionRequest.resume.confirm"
    case .resumeRecord: "dialog.sessionRequest.record.confirm"
    case .claimBranches: "dialog.sessionRequest.claim.confirm"
    case .switch: "dialog.sessionRequest.switch.confirm"
    case .handoff: "dialog.sessionRequest.handoff.confirm"
    default: "dialog.sessionRequest.confirm"
    }
  }

  /// A session as the sentence names it: its title, else the agent's current task, else its id.
  static func title(_ session: ControlOutput.Session?, id: String) -> String {
    guard let session else { return id }
    if !session.title.isEmpty { return session.title }
    return session.terminalTitle.flatMap { $0.isEmpty ? nil : $0 } ?? id
  }

  /// The account that holds a conversation or runs a session, by name: the agent's default account for nil, a stored
  /// account by its name, else by its id.
  @MainActor
  static func accountName(_ id: String?, agent: String, store: DeviceStore, _ words: Words) -> String {
    guard let id else {
      let renamed = store.settings?.defaultAccountNames[agent]?.trimmingCharacters(in: .whitespacesAndNewlines)
      if let renamed, !renamed.isEmpty { return renamed }
      return words.shared("settings.accounts.defaultName", [])
    }
    return store.settings?.accounts.first { $0.id == id }?.name ?? id
  }

  @MainActor
  public static func text(
    _ request: ControlOutput.Event.SessionRequest, store: DeviceStore, _ words: Words
  ) -> String {
    let agent = words.isolate(store.provider(request.agent)?.label ?? request.agent)
    let workspace = words.isolate(store.workspaces[request.workspace]?.name ?? request.workspace)
    let project = request.project.map { words.isolate(store.projects[$0]?.name ?? $0) }
    let requesting = store.sessions[request.session]
    let session = words.isolate(title(requesting, id: request.session))
    let requester = requesterPhrase(request, requesting: requesting, session: session, store: store, words)
    switch request.action {
    case .resumeRecord:
      let account = words.isolate(accountName(request.account, agent: request.agent, store: store, words))
      return words.shared(
        "dialog.sessionRequest.question.record",
        [requester, words.isolate(request.conversation ?? ""), agent, account, project ?? "", workspace])
    case .claimBranches:
      let question = words.shared("dialog.sessionRequest.question.claim", [requester, project ?? ""])
      let branches = words.list(request.branches.map { words.isolate(WirePath.displayed($0)) })
      return words.shared(
        "dialog.sessionRequest.withBranches",
        [question, words.shared("dialog.sessionRequest.claim.branches", [branches, request.branches.count])])
    case .switch, .handoff:
      let target = request.target ?? ""
      let named = words.isolate(title(store.sessions[target], id: target))
      let account = words.isolate(accountName(request.account, agent: request.agent, store: store, words))
      let key =
        request.action == .switch
        ? "dialog.sessionRequest.question.switchAndContinueLaunch" : "dialog.sessionRequest.question.handoffLaunch"
      return words.shared(key, [requester, named, agent, account])
    case .reopen, .resume:
      let target = request.target ?? ""
      let stored = store.sessions[target]
      let named = words.isolate(title(stored, id: target))
      let account =
        stored.map { words.isolate(accountName($0.accountId, agent: $0.agent, store: store, words)) } ?? "—"
      let reports =
        request.owner.map {
          words.shared("dialog.sessionRequest.reportsTo.owner", [words.isolate(title(store.sessions[$0], id: $0))])
        } ?? words.shared("dialog.sessionRequest.reportsTo.user", [])
      let key =
        request.action == .reopen ? "dialog.sessionRequest.question.reopen" : "dialog.sessionRequest.question.resume"
      let question = words.shared(
        key, [requester, named, agent, account, project ?? "", workspace, reports])
      guard !request.reopenedOwners.isEmpty else { return question }
      let owners = words.list(request.reopenedOwners.map { words.isolate(title(store.sessions[$0], id: $0)) })
      return words.shared(
        "dialog.sessionRequest.withOwners",
        [question, words.shared("dialog.sessionRequest.reopenedOwners", [owners, request.reopenedOwners.count])])
    default:
      let question =
        request.kind == .hub
        ? words.shared("dialog.sessionRequest.question.hub", [requester, agent, workspace])
        : words.shared("dialog.sessionRequest.question.project", [requester, agent, project ?? "", workspace])
      guard !request.branches.isEmpty else { return question }
      let branches = words.list(request.branches.map { words.isolate(WirePath.displayed($0)) })
      return words.shared(
        "dialog.sessionRequest.withBranches",
        [question, words.shared("dialog.sessionRequest.branches", [branches, request.branches.count])])
    }
  }

  /// Who asks: named by its project and workspace only where they are not the ones the new session would be in, which
  /// the sentence names anyway.
  @MainActor
  static func requesterPhrase(
    _ request: ControlOutput.Event.SessionRequest, requesting: ControlOutput.Session?, session: String,
    store: DeviceStore, _ words: Words
  ) -> String {
    guard let requesting, requesting.projectId == nil || requesting.projectId != request.project else {
      return words.shared("dialog.sessionRequest.requester.session", [session])
    }
    let elsewhere = requesting.workspaceId != request.workspace
    let workspace = words.isolate(store.workspaces[requesting.workspaceId]?.name ?? requesting.workspaceId)
    if let id = requesting.projectId {
      let project = words.isolate(store.projects[id]?.name ?? id)
      return elsewhere
        ? words.shared("dialog.sessionRequest.requester.projectElsewhere", [session, project, workspace])
        : words.shared("dialog.sessionRequest.requester.project", [session, project])
    }
    return elsewhere
      ? words.shared("dialog.sessionRequest.requester.hubElsewhere", [session, workspace])
      : words.shared("dialog.sessionRequest.requester.hub", [session])
  }
}
