import Foundation
import Observation
import OctoboardProtocol

/// The draft of the task form over the saved task, kept while the detail switches between its settings and its run
/// history. Each part the user has not changed follows the saved task through a change made elsewhere, and a changed
/// part the task comes to match follows it again from then on; a save sends only the parts that differ from what the
/// form read, so a change made elsewhere to another part stands.
@MainActor
@Observable
public final class TaskDraft {
  /// The saved task the form read, or as the store holds it since; nil for a new task.
  public private(set) var saved: ControlOutput.ScheduledTask?
  /// The fields as the form read them, which an edit is judged against.
  public private(set) var baseFields: TaskFields
  public var fields: TaskFields
  /// The pickers of the agent, the account and the launch settings, started from the saved launch.
  public var picks: LaunchPicks
  /// Automatic: each run picks the agent, and the launch names no agent, account or setting. A new task starts on it,
  /// and so does a saved one that names neither an agent nor an account. The pickers behind it keep what they held, so
  /// an agent picked again finds its account and settings as they were, the saved task's agent the account saved with it.
  /// An agent's account has an Automatic of its own, held by the pickers as no account picked
  /// (`LaunchPicks.namesAccount`), which is what a newly picked agent starts on.
  public private(set) var automatic: Bool
  /// Whether the agent, Automatic or the account was picked, and whether a model, effort or switch was changed.
  public var pickedIdentity = false
  public var adjustedSettings = false
  /// A save was pressed with something wrong, which the fields then say.
  public var attempted = false
  public var busy = false
  /// How the daemon host writes paths, which a script's file path is shown and saved by.
  public let paths: HostPaths
  /// What the daemon holds, which says the agent of a launch that names an account alone.
  private let store: DeviceStore?

  public init(
    task: ControlOutput.ScheduledTask?, workspace: String, zone: TimeZone, now: Int = nowMilliseconds(),
    paths: HostPaths = HostPaths(), store: DeviceStore? = nil
  ) {
    self.paths = paths
    self.store = store
    let fields = TaskFields(task: task, workspace: workspace, now: now, zone: zone, paths: paths)
    saved = task
    baseFields = fields
    self.fields = fields
    picks = Self.picks(of: task, fields: fields, store: store)
    automatic = Self.startsAutomatic(task)
  }

  private static func startsAutomatic(_ task: ControlOutput.ScheduledTask?) -> Bool {
    task.map { TaskLaunch($0.launch).isAutomatic } ?? true
  }

  /// The picks `task`'s launch starts from, for the target the fields name (`TaskLaunchRules.picks`).
  private static func picks(of task: ControlOutput.ScheduledTask?, fields: TaskFields, store: DeviceStore?)
    -> LaunchPicks
  {
    let project = fields.projectID.flatMap { store?.projects[$0] }
    let target = store?.workspaces[fields.workspaceID].map {
      LaunchChoices.targetAgent(workspace: $0, project: project, projectSession: project != nil)
    }
    return TaskLaunchRules.picks(
      task.map { TaskLaunch($0.launch) }, accounts: store?.settings?.accounts ?? [], targetAgent: target)
  }

  public func pickAgent(_ agent: String) {
    let held = automatic ? Self.picks(of: saved, fields: fields, store: store) : nil
    if let held, held.agent == agent {
      picks.pickAgent(agent, accountFrom: held)
    } else if picks.agent == agent {
      picks.pickAgent(agent)
    } else {
      picks.pickAgent(agent, accountFrom: nil)
    }
    automatic = false
    pickedIdentity = true
  }

  /// Picks the Automatic account of `agent`: each run takes a usable one of its accounts.
  public func pickAutomaticAccount(_ agent: String) {
    automatic = false
    pickedIdentity = true
    picks.pickAgent(agent, accountFrom: nil)
  }

  public func pickAccount(_ choice: AccountChoice) {
    pickedIdentity = true
    picks.pick(choice)
  }

  public func pickAutomatic() {
    automatic = true
    pickedIdentity = true
  }

  /// Whether the account of `agent` is Automatic: none is picked, or the one picked in the form has been deleted since.
  /// The saved launch's account stays named once deleted.
  public func takesAutomaticAccount(_ agent: String) -> Bool {
    guard let named = picks.accounts[agent] else { return true }
    guard let id = named, let accounts = store?.settings?.accounts, !accounts.contains(where: { $0.id == id }) else {
      return false
    }
    return saved.map { TaskLaunch($0.launch).account } != .value(id)
  }

  /// Whether a picker of the launch was used, which makes the launch the user's.
  public var pickersUsed: Bool { pickedIdentity || adjustedSettings }

  /// Whether the user changed anything since the form read the task (or opened, for a new task, whose launch is the
  /// user's once an agent is picked in place of Automatic).
  public var edited: Bool { fields != baseFields || (saved == nil ? !automatic : pickersUsed) }

  /// The pickers' resolved choice for where the fields start the session, and the context it was resolved in; no
  /// choice where the workspace is gone, and `blocked` where no agent can be picked. An account last read as not logged
  /// in, or used up, may be chosen: whether it can run is decided when the task runs.
  public func settled(
    store: DeviceStore, now: Int, defaultName: String
  ) -> (choice: LaunchChoice?, context: LaunchContext, blocked: Bool) {
    let context = store.launchContext(now: now)
    guard let workspace = store.workspaces[fields.workspaceID] else { return (nil, context, false) }
    let input = LaunchChoiceInput(
      workspace: workspace, project: fields.projectID.flatMap { store.projects[$0] }, allowSignedOut: true,
      context: context, defaultName: defaultName)
    let resolved = LaunchChoices.resolve(picks, input)
    return resolved.blocked ? (nil, context, true) : (resolved, context, false)
  }

  /// The launch the form would save, with `settled` the pickers' resolved choice.
  public func launch(_ settled: LaunchChoice?) -> TaskLaunch {
    // A new task has no launch of its own to keep: it saves what the pickers show.
    let own = saved == nil
    // A launch's model, effort and switches belong to the agent they were set for, so a pick of another agent (any
    // agent, over an automatic launch) takes the pickers', which hold them by agent.
    let movedAgent =
      pickedIdentity && settled?.choice.agent != Self.picks(of: saved, fields: baseFields, store: store).agent
    return TaskLaunchRules.launch(
      saved: saved.map { TaskLaunch($0.launch) }, picked: pickedIdentity || own ? settled?.choice : nil,
      overrides: adjustedSettings || own || movedAgent ? settled?.overrides : nil, fields: fields,
      automatic: automatic, automaticAccount: settled.map { takesAutomaticAccount($0.choice.agent) } ?? false)
  }

  /// What a save of the saved task would send; empty for a new task.
  public func changes(_ settled: LaunchChoice?) -> TaskSave {
    guard let saved else { return TaskSave() }
    return TaskSave.changes(
      from: saved, fields: fields, launch: launch(settled), baseFields: baseFields, pickersUsed: pickersUsed,
      paths: paths)
  }

  /// Whether the form would save something other than the task holds; always for a new task.
  public func dirty(_ settled: LaunchChoice?) -> Bool {
    saved == nil || !changes(settled).isEmpty
  }

  /// Follows a change of the saved task made elsewhere: read afresh while the form holds no edit; with an edit, the
  /// edits stay and every other part follows (`take`).
  public func follow(_ task: ControlOutput.ScheduledTask?, zone: TimeZone, settled: LaunchChoice?) {
    guard let task, let saved, task != saved, !busy else { return }
    if dirty(settled) {
      take(task, zone: zone, settled: settled)
    } else {
      revert(to: task, zone: zone)
    }
  }

  /// Takes `task` as the saved one, keeping the edits: after a change made elsewhere, or a save the daemon refused
  /// part of. Part by part (`TaskFields.Part`): one the user has not changed shows the task as it now is, and one they
  /// changed to what the task now holds stops being an edit and follows it from then on; any other keeps the user's
  /// value over what the form read, so a save still sends it. The pickers are one such part, `settled` their resolved
  /// choice: those that hold no edit of the launch, having built the one saved before or building the one saved now, are
  /// read afresh from the task, so that a save keeps what was stored elsewhere.
  public func take(
    _ task: ControlOutput.ScheduledTask?, zone: TimeZone, settled: LaunchChoice? = nil, now: Int = nowMilliseconds()
  ) {
    guard let task else { return }
    let builtSaved = !pickersUsed || builds(saved, settled)
    saved = task
    let read = TaskFields(task: task, workspace: fields.workspaceID, now: now, zone: zone, paths: paths)
    for part in TaskFields.Part.allCases {
      let edited = !fields.same(part, as: baseFields)
      if !edited || fields.same(part, as: read) {
        fields.take(part, from: read)
        baseFields.take(part, from: read)
      }
    }
    if builtSaved || builds(task, settled) {
      picks = Self.picks(of: task, fields: fields, store: store)
      automatic = Self.startsAutomatic(task)
      pickedIdentity = false
      adjustedSettings = false
    }
  }

  /// Whether the pickers build the agent, account and settings `task` holds; never where they show no choice, since what
  /// they hold then says nothing of the launch.
  private func builds(_ task: ControlOutput.ScheduledTask?, _ settled: LaunchChoice?) -> Bool {
    guard let task, automatic || settled != nil else { return false }
    return launch(settled).settings == TaskLaunch(task.launch).settings
  }

  /// Drops every edit, reading `task` (the saved one when nil) afresh.
  public func revert(to task: ControlOutput.ScheduledTask? = nil, zone: TimeZone, now: Int = nowMilliseconds()) {
    let task = task ?? saved
    saved = task
    baseFields = TaskFields(task: task, workspace: fields.workspaceID, now: now, zone: zone, paths: paths)
    fields = baseFields
    picks = Self.picks(of: task, fields: fields, store: store)
    automatic = Self.startsAutomatic(task)
    pickedIdentity = false
    adjustedSettings = false
    attempted = false
  }

  /// What is wrong with the fields, once a save was pressed.
  public func problems(now: Int) -> Set<TaskFieldProblem> {
    let scheduleChanged = saved == nil || fields.schedule != baseFields.schedule
    return fields.problems(now: now, checkPast: scheduleChanged)
  }
}
