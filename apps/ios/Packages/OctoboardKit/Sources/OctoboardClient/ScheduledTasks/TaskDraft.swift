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
  /// Whether the agent or account was picked, and whether a model, effort or switch was changed.
  public var pickedIdentity = false
  public var adjustedSettings = false
  /// A save was pressed with something wrong, which the fields then say.
  public var attempted = false
  public var busy = false
  /// How the daemon host writes paths, which a script's file path is shown and saved by.
  public let paths: HostPaths

  public init(
    task: ControlOutput.ScheduledTask?, console: String, zone: TimeZone, now: Int = nowMilliseconds(),
    paths: HostPaths = HostPaths()
  ) {
    self.paths = paths
    let fields = TaskFields(task: task, console: console, now: now, zone: zone, paths: paths)
    saved = task
    baseFields = fields
    self.fields = fields
    picks = TaskLaunchRules.picks(task.map { TaskLaunch($0.launch) })
  }

  /// Whether a picker of the launch was used, which makes the launch the user's.
  public var pickersUsed: Bool { pickedIdentity || adjustedSettings }

  /// Whether the user changed anything since the form read the task (or opened, for a new task).
  public var edited: Bool { fields != baseFields || pickersUsed }

  /// The pickers' resolved choice for where the fields start the session, and the context it was resolved in; no
  /// choice where the console is gone, and `blocked` where no agent can be picked. An account last read as not logged
  /// in, or used up, may be chosen: whether it can run is decided when the task runs.
  public func settled(
    store: DeviceStore, now: Int, defaultName: String
  ) -> (choice: LaunchChoice?, context: LaunchContext, blocked: Bool) {
    let context = store.launchContext(now: now)
    guard let console = store.consoles[fields.consoleID] else { return (nil, context, false) }
    let input = LaunchChoiceInput(
      console: console, project: fields.projectID.flatMap { store.projects[$0] }, allowSignedOut: true,
      context: context, defaultName: defaultName)
    let resolved = LaunchChoices.resolve(picks, input)
    return resolved.blocked ? (nil, context, true) : (resolved, context, false)
  }

  /// The launch the form would save, with `settled` the pickers' resolved choice.
  public func launch(_ settled: LaunchChoice?) -> TaskLaunch {
    // A new task has no launch of its own to keep: it saves what the pickers show.
    let own = saved == nil
    return TaskLaunchRules.launch(
      saved: saved.map { TaskLaunch($0.launch) }, picked: pickedIdentity || own ? settled?.choice : nil,
      overrides: adjustedSettings || own ? settled?.overrides : nil, fields: fields)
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
      take(task, zone: zone)
    } else {
      revert(to: task, zone: zone)
    }
  }

  /// Takes `task` as the saved one, keeping the edits: after a change made elsewhere, or a save the daemon refused
  /// part of. Part by part (`TaskFields.Part`): one the user has not changed shows the task as it now is, and one they
  /// changed to what the task now holds stops being an edit and follows it from then on; any other keeps the user's
  /// value over what the form read, so a save still sends it. Pickers the user has not used show the launch now saved,
  /// which is what a save keeps.
  public func take(_ task: ControlOutput.ScheduledTask?, zone: TimeZone, now: Int = nowMilliseconds()) {
    guard let task else { return }
    saved = task
    let read = TaskFields(task: task, console: fields.consoleID, now: now, zone: zone, paths: paths)
    for part in TaskFields.Part.allCases {
      let edited = !fields.same(part, as: baseFields)
      if !edited || fields.same(part, as: read) {
        fields.take(part, from: read)
        baseFields.take(part, from: read)
      }
    }
    if !pickersUsed { picks = TaskLaunchRules.picks(TaskLaunch(task.launch)) }
  }

  /// Drops every edit, reading `task` (the saved one when nil) afresh.
  public func revert(to task: ControlOutput.ScheduledTask? = nil, zone: TimeZone, now: Int = nowMilliseconds()) {
    let task = task ?? saved
    saved = task
    baseFields = TaskFields(task: task, console: fields.consoleID, now: now, zone: zone, paths: paths)
    fields = baseFields
    picks = TaskLaunchRules.picks(task.map { TaskLaunch($0.launch) })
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
