import Foundation
import OctoboardProtocol

/// Which way the app shows the terminal's colours, sent as `terminal_appearance`.
public typealias TerminalAppearance = ControlInput.TerminalAppearance

extension DeviceStore {
  /// What the account rules read of this device's state, judged at `now` (milliseconds since the epoch).
  public func launchContext(now: Int) -> LaunchContext {
    LaunchContext(
      providers: providers, accounts: settings?.accounts ?? [], accountOrder: settings?.accountOrder ?? [:],
      addedAgents: settings?.addedAgents,
      availability: Dictionary(
        agentAvailability.map { ($0.agent, $0.availability) }, uniquingKeysWith: { _, last in last }),
      quotas: accountQuotas, sharing: accountSharing, disabledDefaults: settings?.disabledDefaultAccounts ?? [],
      defaultNames: settings?.defaultAccountNames ?? [:], autoSelect: settings?.autoSelectAccount ?? false, now: now)
  }
}

public extension ControlOutput.Session {
  var namePrefix: String { defaultTitle != nil && defaultTitle != title ? title : "" }

  func titleForPrefix(_ prefix: String) -> String {
    let text = prefix.trimmingCharacters(in: .whitespacesAndNewlines)
    return text.isEmpty ? (defaultTitle ?? title) : text
  }

  var titleParts: [String] {
    let suffix = defaultTitle ?? title
    var parts = namePrefix.isEmpty ? [] : [namePrefix]
    if let task = terminalTitle?.trimmingCharacters(in: .whitespacesAndNewlines), !task.isEmpty,
      task != title.trimmingCharacters(in: .whitespacesAndNewlines),
      task != suffix.trimmingCharacters(in: .whitespacesAndNewlines)
    {
      parts.append(task)
    }
    if !suffix.isEmpty { parts.append(suffix) }
    return parts
  }
}

/// Session choices use the same separator as the daemon's display title.
public func sessionDisplayTitle(_ session: ControlOutput.Session) -> String {
  session.titleParts.joined(separator: "｜")
}

/// The requests the session dialogs send, built from what the forms settled.
public enum SessionRequests {
  private static func account(_ id: String?) -> Tristate<String> { id.map { .value($0) } ?? .null }

  private static func compatibility(_ overrides: LaunchRules.Overrides) -> [String: Bool?]? {
    overrides.compatibility.isEmpty ? nil : overrides.compatibility
  }

  /// `open_session` for what the session dialog settled. `title` is the typed name; left blank it is `defaultTitle`,
  /// the parent's name followed by the session label in the UI's language, which the daemon does not word itself.
  public static func openSession(
    workspace: String, project: String?, owner: String?, resumeAgentSessionID: String?, choice: AccountChoice,
    title: String, defaultTitle: String, overrides: LaunchRules.Overrides, appearance: TerminalAppearance
  ) -> ControlInput.RequestBody {
    let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
    return .openSession(
      ControlInput.RequestBody.OpenSession(
        workspaceId: workspace, projectId: project, agent: choice.agent, account: account(choice.account),
        model: overrides.model, effort: overrides.effort, compatibility: compatibility(overrides),
        title: trimmed.isEmpty ? defaultTitle : trimmed, defaultTitle: defaultTitle,
        boundTo: project == nil ? nil : owner,
        resumeAgentSessionId: resumeAgentSessionID, terminalAppearance: appearance))
  }

  /// `handoff_session` to a new session of `choice`'s agent.
  public static func handoff(
    session: String, choice: AccountChoice, overrides: LaunchRules.Overrides, appearance: TerminalAppearance
  ) -> ControlInput.RequestBody {
    .handoffSession(
      ControlInput.RequestBody.HandoffSession(
        session: session, agent: choice.agent, account: account(choice.account), model: overrides.model,
        effort: overrides.effort, compatibility: compatibility(overrides), terminalAppearance: appearance))
  }

  /// `set_session_model` with only the values the user changed, and with `reapply` for a process whose records show it
  /// running with other values than it is launched with.
  public static func setModel(
    session: String, edits: LaunchRules.Overrides, reapply: Bool = false, appearance: TerminalAppearance
  ) -> ControlInput.RequestBody {
    .setSessionModel(
      ControlInput.RequestBody.SetSessionModel(
        session: session, model: edits.model, effort: edits.effort, compatibility: compatibility(edits),
        reapply: reapply ? true : nil, terminalAppearance: appearance))
  }

  /// `switch_session_account` to `account` (`nil`, the default account).
  public static func switchAccount(
    session: String, account: String?, appearance: TerminalAppearance
  ) -> ControlInput.RequestBody {
    .switchSessionAccount(
      ControlInput.RequestBody.SwitchSessionAccount(session: session, account: account, terminalAppearance: appearance))
  }

  /// `locate_conversation_to_resume` for `id` in `project`.
  public static func locateConversation(project: String, id: String) -> ControlInput.RequestBody {
    .locateConversationToResume(
      ControlInput.RequestBody.LocateConversationToResume(project: project, agentSessionId: id))
  }

  /// `list_agent_models` for the agent and account.
  public static func listModels(agent: String, account: String?) -> ControlInput.RequestBody {
    .listAgentModels(ControlInput.RequestBody.ListAgentModels(agent: agent, account: account))
  }

  /// `resume_session`, which resumes an archived or interrupted session the way its Resume action does.
  public static func resume(session: String, appearance: TerminalAppearance) -> ControlInput.RequestBody {
    .resumeSession(ControlInput.RequestBody.ResumeSession(session: session, terminalAppearance: appearance))
  }

  /// `rename_session`.
  public static func rename(session: String, title: String) -> ControlInput.RequestBody {
    .renameSession(ControlInput.RequestBody.RenameSession(session: session, title: title))
  }

  /// `inspect_session_branches` for one session, which finds the branches it is responsible for.
  public static func inspectBranches(session: String) -> ControlInput.RequestBody {
    .inspectSessionBranches(ControlInput.RequestBody.InspectSessionBranches(sessions: [session]))
  }
}
