import Foundation
import OctoboardProtocol

/// What a project's default agent field holds: the workspace's (the project sets none), "Detect from files" (only a
/// parent directory offers it: each repository found is detected on its own), or one agent.
public enum ProjectAgentChoice: Equatable, Sendable {
  case sameAsWorkspace
  case detect
  case agent(String)

  /// The agent the project would store, nil for the other two.
  public var agentID: String? {
    if case .agent(let id) = self { return id }
    return nil
  }
}

/// The fields of the project dialog. Adding fills all of them; editing fills the ones a project keeps changing (its
/// source and directory are fixed once it is added).
public struct ProjectDraft: Equatable, Sendable {
  public var source: ControlInput.ProjectSource
  /// The directory of a local project or the parent directory searched for repositories.
  public var directory: String
  /// Where a repository is cloned into; kept apart from `directory` so switching the source loses neither.
  public var cloneDirectory: String
  public var remoteURL: String
  public var name: String
  public var description: String
  public var tags: [String]
  public var agent: ProjectAgentChoice
  /// Each agent's account; an agent left out inherits the workspace's reference.
  public var accounts: ProjectAccounts.Map
  /// Each agent's model, reasoning effort and compatibility switches; an agent left out has nothing set.
  public var launch: AgentLaunches.Map
  /// The project's own git workflow items; an item left nil follows the application-wide value.
  public var gitWorkflow: ControlOutput.GitWorkflowOverride

  public init(
    source: ControlInput.ProjectSource = .local, directory: String = "", cloneDirectory: String = "",
    remoteURL: String = "", name: String = "", description: String = "", tags: [String] = [],
    agent: ProjectAgentChoice = .sameAsWorkspace, accounts: ProjectAccounts.Map = [:],
    launch: AgentLaunches.Map = [:], gitWorkflow: ControlOutput.GitWorkflowOverride = .init()
  ) {
    self.source = source
    self.directory = directory
    self.cloneDirectory = cloneDirectory
    self.remoteURL = remoteURL
    self.name = name
    self.description = description
    self.tags = tags
    self.agent = agent
    self.accounts = accounts
    self.launch = launch
    self.gitWorkflow = gitWorkflow
  }

  /// The form of an existing project as the dialog opens on it.
  public init(editing project: ControlOutput.Project) {
    let source = ControlInput.ProjectSource(rawValue: project.source.rawValue)
    switch source {
    case .local, .parent, .git: self.source = source
    case .unrecognized: self.source = .local
    }
    directory = project.path
    cloneDirectory = ""
    remoteURL = project.remoteUrl ?? ""
    name = project.name
    description = project.description ?? ""
    tags = project.tags
    agent = project.defaultAgent.map { .agent($0) } ?? .sameAsWorkspace
    accounts = project.accounts
    launch = project.launch
    gitWorkflow = project.gitWorkflow
  }

  /// The path the form asks about and sends: the clone directory for a repository URL, else the directory.
  public var path: String {
    get { source == .git ? cloneDirectory : directory }
    set { if source == .git { cloneDirectory = newValue } else { directory = newValue } }
  }

  /// Changes the source the way the dialog does: "Detect from files" is selected on arriving at a parent directory
  /// and given up on leaving it.
  public mutating func changeSource(_ next: ControlInput.ProjectSource) {
    source = next
    if next == .parent {
      agent = .detect
    } else if agent == .detect {
      agent = .sameAsWorkspace
    }
  }
}

/// What is wrong with a field of the project dialog, worded by the view from the case.
public struct ProjectFormErrors: Equatable, Sendable {
  public enum Name: Equatable, Sendable {
    case required
    case tooLong(limit: Int)
  }

  /// A directory is required (not for a repository URL, whose clone directory the daemon defaults).
  public var directoryRequired = false
  public var name: Name?
  public var descriptionTooLong: Int?

  public var isEmpty: Bool { !directoryRequired && name == nil && descriptionTooLong == nil }
}

/// The project dialog's validation and the requests it sends, ported from the UI's `ProjectDialog`.
public enum ProjectForm {
  public static let nameLimit = 100
  public static let descriptionLimit = 2_000

  /// How long the location rests before the daemon is asked about it (the UI's `DETECT_DELAY_MS`): a repository's
  /// address longer than a directory, since each ask reaches over the network.
  public static let directoryDetectionDelay: Duration = .milliseconds(400)
  public static let repositoryDetectionDelay: Duration = .milliseconds(800)

  /// The delay before asking about a location of `source`.
  public static func detectionDelay(_ source: ControlInput.ProjectSource) -> Duration {
    source == .git ? repositoryDetectionDelay : directoryDetectionDelay
  }

  /// Whether `value`, trimmed, differs from `initial` and is longer than `limit` characters; an unchanged legacy value
  /// is accepted so unrelated fields stay editable.
  public static func exceedsLimit(_ value: String, limit: Int, initial: String?) -> Bool {
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed != initial?.trimmingCharacters(in: .whitespacesAndNewlines) && trimmed.unicodeScalars.count > limit
  }

  /// What is wrong with `draft`. `read` is what the form opened on when editing (nil when adding).
  public static func errors(_ draft: ProjectDraft, read: ProjectDraft?) -> ProjectFormErrors {
    var errors = ProjectFormErrors()
    let editing = read != nil
    let addsParent = !editing && draft.source == .parent
    if !editing && draft.source != .git && draft.path.isEmpty { errors.directoryRequired = true }
    if !addsParent {
      if editing && draft.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        errors.name = .required
      } else if exceedsLimit(draft.name, limit: nameLimit, initial: read?.name) {
        errors.name = .tooLong(limit: nameLimit)
      }
      if exceedsLimit(draft.description, limit: descriptionLimit, initial: read?.description) {
        errors.descriptionTooLong = descriptionLimit
      }
    }
    return errors
  }

  /// The `add_project` request for `draft` in `workspace`.
  public static func addRequest(_ draft: ProjectDraft, workspace: String) -> ControlInput.RequestBody {
    let addsParent = draft.source == .parent
    let description = addsParent ? "" : draft.description.trimmingCharacters(in: .whitespacesAndNewlines)
    // Under "Detect from files" no agent is settled and the controls of one are out of sight, so what was set in them
    // before the source changed is not sent.
    let perAgent = draft.agent != .detect
    let accounts = perAgent ? ProjectAccounts.creation(draft.accounts) : [:]
    let launch = perAgent ? AgentLaunches.creation(draft.launch) : [:]
    return .addProject(
      ControlInput.RequestBody.AddProject(
        workspaceId: workspace, source: draft.source, path: draft.path.isEmpty ? nil : draft.path,
        remoteUrl: draft.source == .git ? draft.remoteURL : nil,
        name: addsParent || draft.name.isEmpty ? nil : draft.name, defaultAgent: draft.agent.agentID,
        accounts: accounts.isEmpty ? nil : accounts, launch: launch.isEmpty ? nil : launch,
        // What the form shows is what is stored: only "Detect from files" is detected again.
        detectDefaultAgent: draft.agent == .detect ? nil : false, tags: draft.tags,
        description: description.isEmpty ? nil : description,
        gitWorkflow: draft.gitWorkflow.creation.map { .value($0) } ?? .absent))
  }

  /// The `update_project` request carrying only what the user changed from `read`, based on the `versions` the form
  /// read of those fields, so a change another client made to a field left alone is neither overwritten nor in
  /// conflict. Nil when nothing changed.
  public static func updateRequest(
    _ draft: ProjectDraft, read: ProjectDraft, project: String, versions: [String: Int]
  ) -> ControlInput.RequestBody? {
    var update = ControlInput.RequestBody.UpdateProject(project: project)
    var changed: [String] = []
    if draft.name != read.name {
      update.name = draft.name
      changed.append("name")
    }
    let chosen = draft.agent.agentID
    if chosen != read.agent.agentID {
      update.defaultAgent = chosen.map { .value($0) } ?? .null
      changed.append("default_agent")
    }
    if draft.tags != read.tags {
      update.tags = draft.tags
      changed.append("tags")
    }
    let description = draft.description.trimmingCharacters(in: .whitespacesAndNewlines)
    if description != read.description {
      update.description = description.isEmpty ? .null : .value(description)
      changed.append("description")
    }
    let accounts = ProjectAccounts.changes(current: draft.accounts, initial: read.accounts)
    if !accounts.isEmpty {
      update.accounts = accounts
      changed += accounts.keys.sorted().map { "accounts.\($0)" }
    }
    let launch = AgentLaunches.changes(current: draft.launch, initial: read.launch)
    if !launch.isEmpty {
      update.launch = launch
      changed += AgentLaunches.paths(prefix: "launch", changes: launch)
    }
    let workflow = draft.gitWorkflow.changes(from: read.gitWorkflow)
    if !workflow.isEmpty {
      update.gitWorkflow = workflow
      changed += workflow.paths
    }
    guard !changed.isEmpty else { return nil }
    update.baseVersions = ConcurrentEdit.baseVersions(versions, for: changed)
    return .updateProject(update)
  }

  /// `draft` after the stored `project` moved on elsewhere (see `docs/product/concurrent-edits.md`): every field whose
  /// stored value differs from what the form read shows the stored value, whether or not the user had edited it, and
  /// the form is based on the new version of every field. A field whose version moved over the same value keeps the
  /// user's edit. Returns the paths of the fields the user had edited that were replaced, for the dialog to say.
  public static func follow(
    _ draft: inout ProjectDraft, read: inout ProjectDraft, versions: inout [String: Int],
    stored project: ControlOutput.Project
  ) -> [String] {
    let stored = ProjectDraft(editing: project)
    var follow = EditFollow(versions: versions, current: project.versions)
    func take<Value: Equatable>(
      _ path: String, _ get: (ProjectDraft) -> Value, _ set: (inout ProjectDraft, Value) -> Void
    ) {
      var own = get(draft)
      var seen = get(read)
      follow.take(path, &own, &seen, get(stored))
      set(&draft, own)
      set(&read, seen)
    }
    take("name", { $0.name }, { $0.name = $1 })
    take("default_agent", { $0.agent }, { $0.agent = $1 })
    take("tags", { $0.tags }, { $0.tags = $1 })
    take("description", { $0.description }, { $0.description = $1 })
    for path in ProjectAccounts.paths(
      maps: [draft.accounts, read.accounts, stored.accounts], versions: project.versions)
    {
      let agent = FieldPath(path).member ?? ""
      take(path, { ProjectAccounts.account($0.accounts, agent) }, { $0.accounts[agent] = $1 })
    }
    let launches = [draft.launch, read.launch, stored.launch]
    for path in AgentLaunches.paths(prefix: "launch", maps: launches, versions: project.versions) {
      let parsed = FieldPath(path)
      let (agent, key, setting) = (parsed.member ?? "", parsed.key ?? "", parsed.setting)
      take(
        path, { AgentLaunches.value($0.launch, agent: agent, key: key, setting: setting) },
        { AgentLaunches.set(&$0.launch, agent: agent, key: key, setting: setting, $1) })
    }
    for item in GitWorkflowItem.allCases {
      take(item.path, { $0.gitWorkflow.value(item) }, { $0.gitWorkflow.set(item, $1) })
    }
    follow.rebaseRest()
    versions = follow.versions
    return follow.edited
  }
}
