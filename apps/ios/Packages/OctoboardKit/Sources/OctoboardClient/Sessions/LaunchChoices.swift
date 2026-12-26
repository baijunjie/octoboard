import Foundation
import OctoboardProtocol

/// What a dialog that starts a session of some agent asks for: a port of the desktop UI's `useLaunchChoice`. The agent
/// and its account open on what a new session of the project (or, without one, the workspace) would use and the user can
/// change them; the model, effort and compatibility switches follow the project or workspace until changed.
public struct LaunchPicks: Equatable, Sendable {
  public private(set) var agent: String?
  public private(set) var accounts: [String: String?] = [:]
  public var overrides: [String: LaunchRules.Overrides] = [:]

  public init() {}

  public mutating func pickAgent(_ agent: String) { self.agent = agent }

  /// Picks `agent` with the account `other` holds picked for it, with none picked where `other` is nil or holds none.
  public mutating func pickAgent(_ agent: String, accountFrom other: LaunchPicks?) {
    self.agent = agent
    accounts[agent] = other?.accounts[agent]
  }

  /// Whether an account of `agent` is picked, rather than left to what a session would open on.
  public func namesAccount(_ agent: String) -> Bool { accounts[agent] != nil }

  /// Picks an account, which picks its agent too.
  public mutating func pick(_ choice: AccountChoice) {
    agent = choice.agent
    accounts[choice.agent] = .some(choice.account)
  }
}

/// What a launch choice is resolved from.
public struct LaunchChoiceInput: Sendable {
  public var workspace: ControlOutput.Workspace
  public var project: ControlOutput.Project?
  /// A session that is of a project even though `project` is nil (a handoff of a project session).
  public var projectSession: Bool
  /// An agent left out of the choice altogether (a handoff never goes to the session's own agent).
  public var exclude: String?
  /// An agent and account the dialog settles itself, standing in for the pickers' while it may be picked.
  public var forced: AccountChoice?
  /// Whether an account last read as not logged in may be picked (a session the user opens, which the daemon opens on
  /// such an account and tells of the reading, `account_sign_in_unconfirmed`): the choice then warns
  /// (`LaunchChoice.signInWarning`) in place of refusing.
  public var allowSignedOut: Bool
  public var context: LaunchContext
  /// The default account's name in the current language.
  public var defaultName: String

  public init(
    workspace: ControlOutput.Workspace, project: ControlOutput.Project?, projectSession: Bool? = nil,
    exclude: String? = nil,
    forced: AccountChoice? = nil, allowSignedOut: Bool = false, context: LaunchContext,
    defaultName: String
  ) {
    self.workspace = workspace
    self.project = project
    self.projectSession = projectSession ?? (project != nil)
    self.exclude = exclude
    self.forced = forced
    self.allowSignedOut = allowSignedOut
    self.context = context
    self.defaultName = defaultName
  }
}

/// Why the chosen account cannot run a session, which the dialog refuses its submit with.
public enum AccountProblem: Equatable, Sendable {
  case disabled(name: String)
  /// Not logged in: the agent and account (nil for the default one) say how to log it in where its provider has no
  /// login flow.
  case signedOut(name: String, agent: String, account: String?)
  case changingSharing(name: String)
}

/// An agent in the picker; one listed only because the control holds it carries why it cannot be picked.
public struct AgentOption: Equatable, Identifiable, Sendable {
  public enum Badge: Sendable { case notInstalled, notAdded }
  public var agent: String
  public var badge: Badge?
  public var id: String { agent }
}

/// The settled choice of a dialog.
public struct LaunchChoice: Sendable {
  public var choice: AccountChoice
  /// No agent that may be picked.
  public var blocked: Bool
  public var problem: AccountProblem?
  /// With `allowSignedOut`, the name of the chosen account when it was last read as not logged in and nothing else
  /// keeps it from running a session: the session opens all the same, and the field warns of it.
  public var signInWarning: String?
  public var agentOptions: [AgentOption]
  /// The chosen agent's accounts the account picker offers.
  public var accountEntries: [ChoiceEntry]
  /// Only what the user changed, for the request.
  public var overrides: LaunchRules.Overrides
  /// What a session of the choice takes when it chooses nothing.
  public var inherited: ControlOutput.Launch
  /// The inherited launch with the user's changes applied.
  public var effective: ControlOutput.Launch
  public var display: ControlOutput.ModelDisplay?
}

public enum LaunchChoices {
  /// The agent a new session of the project (or, without one, the workspace) resolves to, whether or not it may be
  /// picked: the project's default, else the workspace's project session default; a hub session's: the workspace's
  /// default.
  public static func targetAgent(
    workspace: ControlOutput.Workspace, project: ControlOutput.Project?, projectSession: Bool
  ) -> String {
    project?.defaultAgent
      ?? (projectSession ? (workspace.projectSessionAgent ?? workspace.defaultAgent) : workspace.defaultAgent)
  }

  public static func resolve(_ picks: LaunchPicks, _ input: LaunchChoiceInput) -> LaunchChoice {
    let context = input.context
    let allGroups = context.groups(defaultName: input.defaultName).filter { $0.agent != input.exclude }
    let groups = allGroups.map { group -> ChoiceGroup in
      var group = group
      group.selectable = group.selectable && group.entries.contains { !$0.disabled }
      return group
    }
    let picked: AccountChoice? = picks.agent.map { agent in
      if let id = picks.accounts[agent],
        let entry = groups.first(where: { $0.agent == agent })?.entries.first(where: { $0.account == id })
      {
        return entry.choice
      }
      return AccountRules.agentOpening(
        workspace: input.workspace, project: input.project, agent: agent, context: context, groups: groups)
    }
    let selectable = AgentRules.pickable(context).filter { agent in
      groups.contains { $0.agent == agent && $0.selectable }
    }
    let wanted = targetAgent(workspace: input.workspace, project: input.project, projectSession: input.projectSession)
    // A value is kept for the refusal when no agent can be chosen, without returning the excluded agent.
    let initialAgent =
      selectable.contains(wanted)
      ? wanted
      : selectable.first
        ?? AgentRules.inListingOrder(context.addedAgents, AgentRules.served(context.providers))
        .first { $0 != input.exclude } ?? wanted
    let initial = AccountRules.agentOpening(
      workspace: input.workspace, project: input.project, agent: initialAgent, context: context, groups: groups)
    let forcedSelectable = input.forced.flatMap { AccountRules.find(allGroups, $0) }?.selectable ?? false
    let choice =
      input.forced.flatMap { forcedSelectable ? $0 : nil }
      ?? AccountRules.current(picked, initial: initial, groups: groups)
    // A fixed conversation can still name a turned-off account; keep it so the refusal names it.
    let entries = (groups.first { $0.agent == choice.agent }?.entries ?? []).filter {
      !$0.disabled || $0.choice == choice
    }
    let overrides = picks.overrides[choice.agent] ?? LaunchRules.Overrides()
    let display = context.providers.first { $0.id == choice.agent }?.modelDisplay
    let inherited = LaunchRules.inherited(
      workspace: input.workspace, project: input.project, agent: choice.agent, display: display,
      projectSession: input.projectSession)
    let chosen = AccountRules.find(groups, choice)?.entry
    var problem: AccountProblem?
    if let chosen {
      if chosen.disabled {
        problem = .disabled(name: chosen.name)
      } else if chosen.signedOut && !input.allowSignedOut {
        problem = .signedOut(name: chosen.name, agent: choice.agent, account: chosen.account)
      } else if chosen.changingSharing {
        problem = .changingSharing(name: chosen.name)
      }
    }
    let signInWarning =
      input.allowSignedOut && chosen.map { $0.signedOut && !$0.disabled && !$0.changingSharing } == true
      ? chosen?.name : nil
    let held = choice.agent
    let pickable = AgentRules.pickable(context)
    let listed =
      pickable
      + AgentRules.inListingOrder(context.addedAgents, AgentRules.served(context.providers)).filter {
        !pickable.contains($0) && $0 == held
      }
    let agentOptions = listed.filter { agent in
      agent != input.exclude && groups.contains { $0.agent == agent && $0.entries.contains { !$0.disabled } }
    }.map { agent in
      AgentOption(
        agent: agent,
        badge: AgentRules.isPickable(context, agent)
          ? nil : (AgentRules.isUnavailable(context, agent) ? .notInstalled : .notAdded))
    }
    return LaunchChoice(
      choice: choice, blocked: selectable.isEmpty, problem: problem, signInWarning: signInWarning,
      agentOptions: agentOptions,
      accountEntries: entries,
      overrides: overrides, inherited: inherited, effective: LaunchRules.applying(inherited, overrides),
      display: display)
  }
}

extension LaunchPicks {
  /// Sets or clears one launch field of `agent`; clearing to the agent's own default is `.null`.
  public mutating func setModel(_ value: String?, agent: String) {
    overrides[agent, default: LaunchRules.Overrides()].model = value.map { .value($0) } ?? .null
  }

  public mutating func setEffort(_ value: String?, agent: String) {
    overrides[agent, default: LaunchRules.Overrides()].effort = value.map { .value($0) } ?? .null
  }

  public mutating func setSwitch(_ setting: String, _ value: Bool?, agent: String) {
    overrides[agent, default: LaunchRules.Overrides()].compatibility[setting] = .some(value)
  }
}

/// The hub sessions a new project session may report to.
public enum OwnerChoices {
  /// The workspace's hub sessions that are neither archived nor still starting (a launch that may yet fail and remove
  /// the session), the most recently started first.
  public static func offered(
    _ sessions: [String: ControlOutput.Session], workspace: String
  ) -> [ControlOutput.Session] {
    sessions.values.filter {
      $0.workspaceId == workspace && $0.kind == .hub && $0.status != .archived && $0.status != .starting
    }.sorted { ($0.startedAt, $1.id) > ($1.startedAt, $0.id) }
  }
}
