import Foundation
import OctoboardProtocol

/// What a workspace's default agent for project sessions holds: the hub sessions' agent (the workspace sets none), or
/// one.
public enum ProjectSessionAgentChoice: Equatable, Sendable {
  case sameAsHubSessions
  case agent(String)

  public var agentID: String? {
    if case .agent(let id) = self { return id }
    return nil
  }
}

/// The fields of the workspace dialog: name, avatar, the two default agents, each agent's account and launch settings
/// for hub sessions and for project sessions, and the hub session instructions.
public struct WorkspaceDraft: Equatable, Sendable {
  public var name: String
  /// The avatar as a `data:image/` URL; nil for the default glyph.
  public var icon: String?
  public var defaultAgent: String
  public var projectAgent: ProjectSessionAgentChoice
  public var instructions: String
  /// Each agent's account id; an agent left out uses its default account.
  public var accounts: [String: String]
  /// Each agent's model, effort and switches for the workspace's hub sessions.
  public var launch: AgentLaunches.Map
  /// The same for the workspace's project sessions whose project and own choice leave them unset.
  public var projectLaunch: AgentLaunches.Map

  public init(
    name: String = "", icon: String? = nil, defaultAgent: String = "",
    projectAgent: ProjectSessionAgentChoice = .sameAsHubSessions, instructions: String = "",
    accounts: [String: String] = [:], launch: AgentLaunches.Map = [:], projectLaunch: AgentLaunches.Map = [:]
  ) {
    self.name = name
    self.icon = icon
    self.defaultAgent = defaultAgent
    self.projectAgent = projectAgent
    self.instructions = instructions
    self.accounts = accounts
    self.launch = launch
    self.projectLaunch = projectLaunch
  }

  public init(editing workspace: ControlOutput.Workspace) {
    name = workspace.name
    icon = workspace.icon
    defaultAgent = workspace.defaultAgent
    projectAgent = workspace.projectSessionAgent.map { .agent($0) } ?? .sameAsHubSessions
    instructions = workspace.hubSessionPrompt ?? ""
    accounts = workspace.accounts.compactMapValues { $0 }
    launch = workspace.launch
    projectLaunch = workspace.projectSessionLaunch
  }
}

/// The workspace dialog's validation and requests, ported from the UI's `WorkspaceDialog`.
public enum WorkspaceForm {
  /// Whether the name is missing (the only field with a rule of its own).
  public static func nameMissing(_ draft: WorkspaceDraft) -> Bool {
    draft.name.isEmpty
  }

  /// The `create_workspace` request: an agent, avatar or instructions left at their defaults are left out.
  public static func createRequest(_ draft: WorkspaceDraft) -> ControlInput.RequestBody {
    let instructions = draft.instructions.trimmingCharacters(in: .whitespacesAndNewlines)
    let launch = AgentLaunches.creation(draft.launch)
    let projectLaunch = AgentLaunches.creation(draft.projectLaunch)
    return .createWorkspace(
      .init(
        name: draft.name, defaultAgent: draft.defaultAgent, projectSessionAgent: draft.projectAgent.agentID,
        accounts: draft.accounts.isEmpty ? nil : draft.accounts.mapValues { Optional($0) },
        launch: launch.isEmpty ? nil : launch, projectSessionLaunch: projectLaunch.isEmpty ? nil : projectLaunch,
        icon: draft.icon, hubSessionPrompt: instructions.isEmpty ? nil : instructions))
  }

  /// The `update_workspace` request carrying only what changed from `read`, based on the `versions` read of those
  /// fields. Clearing the avatar, the project session agent or the instructions is an explicit `null`. Nil when
  /// nothing changed.
  public static func updateRequest(
    _ draft: WorkspaceDraft, read: WorkspaceDraft, workspace: String, versions: [String: Int]
  ) -> ControlInput.RequestBody? {
    var update = ControlInput.RequestBody.UpdateWorkspace(workspace: workspace)
    var changed: [String] = []
    if draft.name != read.name {
      update.name = draft.name
      changed.append("name")
    }
    if draft.defaultAgent != read.defaultAgent {
      update.defaultAgent = draft.defaultAgent
      changed.append("default_agent")
    }
    if draft.projectAgent != read.projectAgent {
      update.projectSessionAgent = draft.projectAgent.agentID.map { .value($0) } ?? .null
      changed.append("project_session_agent")
    }
    if draft.icon != read.icon {
      update.icon = draft.icon.map { .value($0) } ?? .null
      changed.append("icon")
    }
    let instructions = draft.instructions.trimmingCharacters(in: .whitespacesAndNewlines)
    if instructions != read.instructions {
      update.hubSessionPrompt = instructions.isEmpty ? .null : .value(instructions)
      changed.append("hub_session_prompt")
    }
    var accounts: [String: String?] = [:]
    for agent in Set(draft.accounts.keys).union(read.accounts.keys).sorted()
    where draft.accounts[agent] != read.accounts[agent] {
      // Back to the default account is an explicit `null`.
      accounts.updateValue(draft.accounts[agent], forKey: agent)
      changed.append("accounts.\(agent)")
    }
    if !accounts.isEmpty { update.accounts = accounts }
    let launch = AgentLaunches.changes(current: draft.launch, initial: read.launch)
    if !launch.isEmpty {
      update.launch = launch
      changed += AgentLaunches.paths(prefix: "launch", changes: launch)
    }
    let projectLaunch = AgentLaunches.changes(current: draft.projectLaunch, initial: read.projectLaunch)
    if !projectLaunch.isEmpty {
      update.projectSessionLaunch = projectLaunch
      changed += AgentLaunches.paths(prefix: "project_session_launch", changes: projectLaunch)
    }
    guard !changed.isEmpty else { return nil }
    update.baseVersions = ConcurrentEdit.baseVersions(versions, for: changed)
    return .updateWorkspace(update)
  }

  /// `draft` after the stored workspace moved on elsewhere, as `ProjectForm.follow` does for a project. Returns the paths
  /// of the fields the user had edited that were replaced.
  public static func follow(
    _ draft: inout WorkspaceDraft, read: inout WorkspaceDraft, versions: inout [String: Int],
    stored workspace: ControlOutput.Workspace
  ) -> [String] {
    let stored = WorkspaceDraft(editing: workspace)
    var follow = EditFollow(versions: versions, current: workspace.versions)
    func take<Value: Equatable>(
      _ path: String, _ get: (WorkspaceDraft) -> Value, _ set: (inout WorkspaceDraft, Value) -> Void
    ) {
      var own = get(draft)
      var seen = get(read)
      follow.take(path, &own, &seen, get(stored))
      set(&draft, own)
      set(&read, seen)
    }
    take("name", { $0.name }, { $0.name = $1 })
    take("default_agent", { $0.defaultAgent }, { $0.defaultAgent = $1 })
    take("project_session_agent", { $0.projectAgent }, { $0.projectAgent = $1 })
    take("icon", { $0.icon }, { $0.icon = $1 })
    take("hub_session_prompt", { $0.instructions }, { $0.instructions = $1 })
    var agents = Set(draft.accounts.keys).union(read.accounts.keys).union(stored.accounts.keys)
    for path in workspace.versions.keys {
      let parsed = FieldPath(path)
      if parsed.field == "accounts", let agent = parsed.member { agents.insert(agent) }
    }
    for agent in agents.sorted() {
      take("accounts.\(agent)", { $0.accounts[agent] }, { $0.accounts[agent] = $1 })
    }
    for (prefix, maps, access) in [
      ("launch", [draft.launch, read.launch, stored.launch], \WorkspaceDraft.launch),
      (
        "project_session_launch", [draft.projectLaunch, read.projectLaunch, stored.projectLaunch],
        \WorkspaceDraft.projectLaunch
      ),
    ] {
      for path in AgentLaunches.paths(prefix: prefix, maps: maps, versions: workspace.versions) {
        let parsed = FieldPath(path)
        let (agent, key, setting) = (parsed.member ?? "", parsed.key ?? "", parsed.setting)
        take(
          path, { AgentLaunches.value($0[keyPath: access], agent: agent, key: key, setting: setting) },
          { AgentLaunches.set(&$0[keyPath: access], agent: agent, key: key, setting: setting, $1) })
      }
    }
    follow.rebaseRest()
    versions = follow.versions
    return follow.edited
  }

  /// The word a deletion is typed to confirm is the UI's `dialog.typeToConfirm.delete`, taken from the catalog by the
  /// view; whether what was typed matches ignores surrounding space only.
  public static func confirmsDeletion(typed: String, word: String) -> Bool {
    typed.trimmingCharacters(in: .whitespacesAndNewlines) == word
  }

  /// `data` (an encoded PNG of the avatar's square) as the `data:` URL the daemon stores; nil when it is empty.
  public static func avatarURL(png data: Data) -> String? {
    data.isEmpty ? nil : "data:image/png;base64," + data.base64EncodedString()
  }

  /// The side, in pixels, of the square an avatar is stored at, as the desktop UI does.
  public static let avatarSide = 128
}
