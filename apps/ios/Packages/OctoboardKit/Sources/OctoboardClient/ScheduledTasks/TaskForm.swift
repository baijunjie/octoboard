import Foundation
import OctoboardProtocol

/// What a task is called in the list, the header and the confirmations: its name, else the first line of its prompt,
/// else (a prompt may be blank where the script's condition is Never) what names its script, as the daemon host
/// (`windows`) writes paths; so it is never blank. A task still to be created, which a request carries as its launch
/// settings, prompt and script, is named the same. Ported from the desktop window's `scheduledTasks/taskName.ts`.
public func scheduledTaskName(
  title: String?, prompt: String, script: ControlOutput.ScheduledTaskScript? = nil, windows: Bool = false
) -> String {
  if let title = title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty { return title }
  let first = prompt.trimmingCharacters(in: .whitespacesAndNewlines).split(
    omittingEmptySubsequences: false, whereSeparator: \.isNewline
  ).first
  let line = first.map { String($0).trimmingCharacters(in: .whitespaces) } ?? ""
  return line.isEmpty ? TaskScriptRules.name(script, windows: windows) : line
}

extension ControlOutput.ScheduledTask {
  /// Its name as `scheduledTaskName` gives it, a script's file named as the daemon host (`windows`) writes paths.
  public func name(windows: Bool) -> String {
    scheduledTaskName(title: launch.title, prompt: prompt, script: script, windows: windows)
  }
}

extension DeviceStore {
  /// What `task` is called, as this device's host writes paths.
  public func name(of task: ControlOutput.ScheduledTask) -> String { task.name(windows: hostPaths.windows) }
}

/// The prompt rule the daemon refuses a task by (`is_blank_once_stripped`), ported from the desktop window's
/// `scheduledTasks/blankPrompt.ts`: nothing but whitespace once the control characters (but a newline and a tab) and
/// the invisible characters are left out. `apps/daemon/testdata/blank_prompt_cases.json` pins it.
public enum BlankPrompt {
  private static let invisible: [ClosedRange<UInt32>] = [
    0x00AD...0x00AD, 0x034F...0x034F, 0x061C...0x061C, 0x115F...0x1160, 0x17B4...0x17B5, 0x180B...0x180F,
    0x200B...0x200F, 0x2028...0x202E, 0x2060...0x206F, 0x3164...0x3164, 0xFE00...0xFE0F, 0xFEFF...0xFEFF,
    0xFFA0...0xFFA0, 0xFFF0...0xFFFB, 0x1107F...0x1107F, 0x13430...0x1343F, 0x16FE4...0x16FE4, 0x1BCA0...0x1BCA3,
    0x1D173...0x1D17A, 0xE0000...0xE0FFF,
  ]

  public static func isBlank(_ text: String) -> Bool {
    let kept = text.unicodeScalars.filter { scalar in
      let control = scalar.properties.generalCategory == .control && scalar != "\n" && scalar != "\t"
      return !control && !invisible.contains { $0.contains(scalar.value) }
    }
    return String(String.UnicodeScalarView(kept)).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }
}

/// What the task form edits besides the agent and its launch settings, which the session dialog's launch pickers hold
/// (`LaunchPicks`). Ported from the desktop window's `scheduledTasks/taskFields.ts`; the date and the times are held as
/// the phone's pickers hold them.
public struct TaskFields: Equatable, Sendable {
  public var workspaceID: String
  /// The project the task starts a session in; nil for a hub session.
  public var projectID: String?
  public var name: String
  /// The hub session a project task's session reports to; nil for none.
  public var boundTo: String?
  public var prompt: String
  /// The schedule's kind; nil for a saved task whose kind this build does not know, which saves no schedule until one
  /// is picked.
  public var kind: ScheduleKind?
  /// A one-off's instant, in milliseconds.
  public var runAt: Int
  /// An hourly schedule's minute past the hour.
  public var minute: Int
  /// A yearly schedule's month, 1 to 12.
  public var month: Int
  /// A monthly or yearly schedule's day of the month, 1 to 31 (a yearly one is held to its month's last day when
  /// saved).
  public var day: Int
  /// The time of day of a daily, weekdays, weekly, monthly or yearly schedule.
  public var hour: Int
  public var timeMinute: Int
  /// A weekly schedule's days, in week order.
  public var days: [ControlOutput.Weekday]
  public var enabled: Bool
  /// Whether the sessions a run starts are archived once their first turn ends.
  public var autoArchive: Bool
  /// How many hours old a missed run may be and still be made up, one of `catchUpWindows` or a window a newer daemon
  /// allows; 0 for none.
  public var catchUpHours: Int
  /// The script step: none, an inline script's text, or a file with arguments. The text, the path and the arguments
  /// are each kept while another kind is picked, so switching back finds what was typed.
  public var scriptKind: ScriptKind
  public var scriptText: String
  /// A file script's path as the form shows it (`TaskScriptRules.shownPath`).
  public var scriptPath: String
  /// A file script's arguments, one to a line, as the field holds them.
  public var scriptArgs: String
  /// The saved file script's arguments and the field's text for them: while the field holds that text, the arguments
  /// are saved as they were, since one with a line break in it, or an empty one, has no line of its own to be read back
  /// from.
  var savedArgs: SavedArgs?

  struct SavedArgs: Equatable, Sendable {
    var text: String
    var args: [String]
  }
  /// The condition as the task holds it, which may be one this build does not know (a newer daemon's): the form shows
  /// none picked and a save keeps it until one is picked.
  public var scriptCondition: ControlOutput.ScriptCondition
  /// The timeout as a number of `scriptTimeoutUnit`s.
  public var scriptTimeout: Int
  public var scriptTimeoutUnit: TimeoutUnit

  /// The catch-up windows this build lists, in hours (`CATCH_UP_HOURS` of the daemon's protocol), 0 for none.
  public static let catchUpWindows = [0, 1, 6, 12, 24, 72, 168]

  /// The fields as `task` holds them, or a new task's start: a daily schedule at 9:00, a one-off at the next full hour
  /// after `now`, a monthly or yearly schedule on the day (and month) `now` falls on in `zone`, a hub session of
  /// `workspace`. A schedule's other kinds start at their defaults, so switching to one shows sensible values. A new
  /// task has no script, does not archive its sessions and makes up no missed run; a script's file path is shown as
  /// the host's paths are (`paths`).
  public init(
    task: ControlOutput.ScheduledTask?, workspace: String, now: Int, zone: TimeZone, paths: HostPaths = HostPaths()
  ) {
    let nextHour = ((now + 1 + ScheduleText.hour - 1) / ScheduleText.hour) * ScheduleText.hour
    let schedule = task?.schedule
    workspaceID = task?.workspaceId ?? workspace
    projectID = task?.projectId
    name = task?.launch.title ?? ""
    boundTo = task?.projectId == nil ? nil : task?.launch.boundTo
    prompt = task?.prompt ?? ""
    kind = task.map { ScheduleKind($0.schedule) } ?? .daily
    runAt = nextHour
    minute = 0
    month = ScheduleText.month(at: now, zone: zone)
    day = ScheduleText.dayOfMonth(at: now, zone: zone)
    hour = 9
    timeMinute = 0
    days = [.monday]
    enabled = task?.enabled ?? true
    autoArchive = task?.autoArchive ?? false
    catchUpHours = task?.catchUpHours ?? 0
    let script = task?.script
    switch script?.source {
    case nil: scriptKind = .none
    case .inline?: scriptKind = .inline
    case .file?: scriptKind = .file
    case .unrecognized?: scriptKind = .unknown
    }
    scriptText = ""
    scriptPath = ""
    scriptArgs = ""
    if case .inline(let inline)? = script?.source { scriptText = inline.text }
    if case .file(let file)? = script?.source {
      scriptPath = TaskScriptRules.shownPath(file.path, paths: paths)
      scriptArgs = file.args.joined(separator: "\n")
      savedArgs = SavedArgs(text: scriptArgs, args: file.args)
    }
    scriptCondition = script?.condition ?? .always
    let timeout = TaskScriptRules.timeoutParts(script?.timeoutSeconds ?? TaskScriptRules.defaultTimeoutSeconds)
    scriptTimeout = timeout.value
    scriptTimeoutUnit = timeout.unit
    switch schedule {
    case .once(let once): runAt = once.runAt
    case .hourly(let hourly): minute = hourly.minute
    case .daily(let daily): setTime(daily.time)
    case .weekdays(let weekdays): setTime(weekdays.time)
    case .weekly(let weekly):
      setTime(weekly.time)
      days = ScheduleText.weekdays.filter(weekly.days.contains)
    case .monthly(let monthly):
      setTime(monthly.time)
      day = monthly.day
    case .yearly(let yearly):
      setTime(yearly.time)
      month = yearly.month
      day = yearly.day
    case .manual, .unrecognized, nil: break
    }
  }

  private mutating func setTime(_ time: ControlOutput.TimeOfDay) {
    hour = time.hour
    timeMinute = time.minute
  }

  /// Turns one day of a weekly schedule on or off, keeping the days in week order.
  public mutating func setDay(_ day: ControlOutput.Weekday, _ on: Bool) {
    days = ScheduleText.weekdays.filter { $0 == day ? on : days.contains($0) }
  }

  /// Picks a yearly schedule's month, lowering the day to the most the month has.
  public mutating func setMonth(_ month: Int) {
    self.month = month
    day = min(day, ScheduleText.maxDayOfMonth(month))
  }

  /// Picks the target workspace, which starts a hub session again until a project is picked.
  public mutating func setWorkspace(_ workspace: String) {
    guard workspace != workspaceID else { return }
    workspaceID = workspace
    projectID = nil
    boundTo = nil
  }

  /// Sets the timeout's unit, keeping the number, lowered to the most the unit allows within a day where it is over it.
  public mutating func setTimeoutUnit(_ unit: TimeoutUnit) {
    scriptTimeoutUnit = unit
    scriptTimeout = min(max(scriptTimeout, TaskScriptRules.minTimeoutSeconds), TaskScriptRules.maxTimeout(unit))
  }

  /// Whether the prompt may be blank: the script's condition is Never, so no session is ever started.
  public var promptOptional: Bool { scriptKind != .none && scriptCondition == .never }

  /// The script step the fields describe, a file's path saved as `TaskScriptRules.filePath` takes it with `paths`.
  public func scriptStep(paths: HostPaths) -> ScriptStep {
    let source: ControlInput.ScriptSource
    switch scriptKind {
    case .none: return .none
    case .unknown: return .unknown
    case .inline:
      if scriptText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return .incomplete }
      source = .inline(.init(text: scriptText))
    case .file:
      if scriptPath.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return .incomplete }
      let args = savedArgs.flatMap { $0.text == scriptArgs ? $0.args : nil } ?? TaskScriptRules.args(scriptArgs)
      source = .file(.init(path: TaskScriptRules.filePath(scriptPath, paths: paths), args: args))
    }
    return .script(
      ControlInput.ScheduledTaskScript(
        source: source, condition: ControlInput.ScriptCondition(rawValue: scriptCondition.rawValue),
        timeoutSeconds: scriptTimeout * scriptTimeoutUnit.seconds))
  }

  /// A part of the fields that follows the saved task as one (`TaskDraft.take`): the target, the name, the hub
  /// session to report to, the prompt, the schedule, whether the task is on, whether it archives its sessions, its
  /// catch-up window, and its script step.
  public enum Part: CaseIterable, Sendable {
    case target, name, boundTo, prompt, schedule, enabled, autoArchive, catchUp, script
  }

  /// Whether `part` holds the same in `self` and `other`. The schedule compares what the daemon would hold, as a save
  /// does, so a field its kind does not use (the day under a daily schedule) is no difference.
  public func same(_ part: Part, as other: TaskFields) -> Bool {
    switch part {
    case .target: workspaceID == other.workspaceID && projectID == other.projectID
    case .name: name == other.name
    case .boundTo: boundTo == other.boundTo
    case .prompt: prompt == other.prompt
    case .schedule: kind == other.kind && schedule == other.schedule
    case .enabled: enabled == other.enabled
    case .autoArchive: autoArchive == other.autoArchive
    case .catchUp: catchUpHours == other.catchUpHours
    case .script:
      scriptKind == other.scriptKind && scriptText == other.scriptText && scriptPath == other.scriptPath
        && scriptArgs == other.scriptArgs && scriptCondition == other.scriptCondition
        && scriptTimeout == other.scriptTimeout && scriptTimeoutUnit == other.scriptTimeoutUnit
    }
  }

  /// Sets `part` to what `other` holds.
  public mutating func take(_ part: Part, from other: TaskFields) {
    switch part {
    case .target:
      workspaceID = other.workspaceID
      projectID = other.projectID
    case .name: name = other.name
    case .boundTo: boundTo = other.boundTo
    case .prompt: prompt = other.prompt
    case .schedule:
      kind = other.kind
      runAt = other.runAt
      minute = other.minute
      month = other.month
      day = other.day
      hour = other.hour
      timeMinute = other.timeMinute
      days = other.days
    case .enabled: enabled = other.enabled
    case .autoArchive: autoArchive = other.autoArchive
    case .catchUp: catchUpHours = other.catchUpHours
    case .script:
      scriptKind = other.scriptKind
      scriptText = other.scriptText
      scriptPath = other.scriptPath
      scriptArgs = other.scriptArgs
      savedArgs = other.savedArgs
      scriptCondition = other.scriptCondition
      scriptTimeout = other.scriptTimeout
      scriptTimeoutUnit = other.scriptTimeoutUnit
    }
  }

  /// What is wrong with the fields; empty when they can be saved. A one-off's time must be in the future only while
  /// the schedule is being changed (`checkPast`), so a saved one-off that has run stays as it is.
  public func problems(now: Int, checkPast: Bool) -> Set<TaskFieldProblem> {
    var problems: Set<TaskFieldProblem> = []
    if !promptOptional && BlankPrompt.isBlank(prompt) { problems.insert(.promptMissing) }
    if scriptKind == .inline && scriptText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      problems.insert(.scriptTextMissing)
    }
    if scriptKind == .file && scriptPath.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      problems.insert(.scriptPathMissing)
    }
    if kind == .once && checkPast && runAt <= now { problems.insert(.runAtPast) }
    if kind == .weekly && days.isEmpty { problems.insert(.daysMissing) }
    return problems
  }

  /// The schedule the fields describe; nil while no kind is picked or a weekly one has no day.
  public var schedule: ControlInput.Schedule? {
    let time = ControlInput.TimeOfDay(hour: hour, minute: timeMinute)
    switch kind {
    case .once: return .once(.init(runAt: runAt))
    case .hourly: return .hourly(.init(minute: minute))
    case .daily: return .daily(.init(time: time))
    case .weekdays: return .weekdays(.init(time: time))
    case .weekly:
      return days.isEmpty
        ? nil : .weekly(.init(time: time, days: days.map { ControlInput.Weekday(rawValue: $0.rawValue) }))
    case .monthly: return .monthly(.init(day: day, time: time))
    case .yearly:
      return .yearly(.init(month: month, day: min(day, ScheduleText.maxDayOfMonth(month)), time: time))
    case .manual: return .manual
    case nil: return nil
    }
  }
}

/// A field of the task form that holds what the daemon would refuse.
public enum TaskFieldProblem: Hashable, Sendable {
  case promptMissing, scriptTextMissing, scriptPathMissing, runAtPast, daysMissing

  public var messageKey: String {
    switch self {
    case .promptMissing: "scheduledTasks.form.prompt.required"
    case .scriptTextMissing: "scheduledTasks.form.script.text.required"
    case .scriptPathMissing: "scheduledTasks.form.script.path.required"
    case .runAtPast: "scheduledTasks.form.runAt.past"
    case .daysMissing: "scheduledTasks.form.days.required"
    }
  }
}

/// The launch settings a task holds, as the form builds them: the agent (absent: the target's at each run) and account
/// (absent: a usable one of the agent's at each run; nil: the agent's default account), the model and effort (absent inherits, nil is the agent's
/// own), the switches it holds a value for, the name and the hub session it reports to.
public struct TaskLaunch: Equatable, Sendable {
  public var title: String?
  public var agent: String?
  public var account: Tristate<String>
  public var model: Tristate<String>
  public var effort: Tristate<String>
  public var compatibility: [String: Bool]
  public var boundTo: String?

  public init(
    title: String? = nil, agent: String? = nil, account: Tristate<String> = .absent, model: Tristate<String> = .absent,
    effort: Tristate<String> = .absent, compatibility: [String: Bool] = [:], boundTo: String? = nil
  ) {
    self.title = title
    self.agent = agent
    self.account = account
    self.model = model
    self.effort = effort
    self.compatibility = compatibility
    self.boundTo = boundTo
  }

  public init(_ launch: ControlOutput.ScheduledTaskLaunch) {
    self.init(
      title: launch.title, agent: launch.agent, account: launch.account, model: launch.model, effort: launch.effort,
      compatibility: launch.compatibility, boundTo: launch.boundTo)
  }

  /// The launch with a blank title as none, so two that save the same compare equal.
  var normalized: TaskLaunch {
    var copy = self
    let title = title?.trimmingCharacters(in: .whitespacesAndNewlines)
    copy.title = title?.isEmpty == false ? title : nil
    return copy
  }

  /// Whether each run picks the agent itself, the form's Automatic: the launch names neither an agent nor an account.
  /// One that names an account alone keeps to that account's agent.
  public var isAutomatic: Bool { agent == nil && account == .absent }

  /// Whether each run takes a usable account of the agent the launch names, the account picker's Automatic.
  public var takesAutomaticAccount: Bool { agent != nil && account == .absent }

  /// Whether an automatic launch holds a model, effort or switch, which only a run on the default agent takes.
  public var holdsDefaultAgentSettings: Bool {
    isAutomatic && (model != .absent || effort != .absent || !compatibility.isEmpty)
  }

  /// The agent, account and launch settings alone, without the name and the hub session to report to.
  public var settings: TaskLaunch {
    var copy = self
    copy.title = nil
    copy.boundTo = nil
    return copy
  }

  public var wire: ControlInput.ScheduledTaskLaunch {
    ControlInput.ScheduledTaskLaunch(
      title: normalized.title, agent: agent, account: account, model: model, effort: effort,
      compatibility: compatibility, boundTo: boundTo)
  }
}

/// What a save of the task form sends: the whole task for a new one, only the parts that changed for a saved one, so a
/// change made elsewhere to another part stands. `projectID` follows the daemon's tri-state.
public struct TaskSave: Equatable, Sendable {
  public var workspaceID: String?
  public var projectID: Tristate<String> = .absent
  public var launch: TaskLaunch?
  public var prompt: String?
  public var schedule: ControlInput.Schedule?
  public var enabled: Bool?
  public var autoArchive: Bool?
  public var catchUpHours: Int?
  /// The script step, sent whole where it changed, or as removed (`null`).
  public var script: Tristate<ControlInput.ScheduledTaskScript> = .absent

  public init() {}

  public var isEmpty: Bool {
    workspaceID == nil && projectID == .absent && launch == nil && prompt == nil && schedule == nil && enabled == nil
      && autoArchive == nil && catchUpHours == nil && script == .absent
  }

  /// The parts of `fields` and `launch` that differ from what the form read (`baseFields`). The launch is sent only
  /// when the name or the hub session to report to was edited, or a picker was used (`pickersUsed`), and then with
  /// the name and the owner of the task as it now is (`base`) wherever the user did not edit them, so a rename or a
  /// change of owner made elsewhere is not undone by an edit of another part.
  /// The script step is compared as a save would send it, its file's path read with `paths`; one this build cannot read
  /// in full (`ScriptStep.unknown`) or not yet complete is not sent.
  public static func changes(
    from base: ControlOutput.ScheduledTask, fields: TaskFields, launch: TaskLaunch, baseFields: TaskFields,
    pickersUsed: Bool = false, paths: HostPaths = HostPaths()
  ) -> TaskSave {
    var save = TaskSave()
    let targetEdited = fields.projectID != baseFields.projectID || fields.workspaceID != baseFields.workspaceID
    if fields.workspaceID != baseFields.workspaceID { save.workspaceID = fields.workspaceID }
    if targetEdited { save.projectID = fields.projectID.map { .value($0) } ?? .null }
    let nameEdited = fields.name != baseFields.name
    let ownerEdited = fields.boundTo != baseFields.boundTo || targetEdited
    if nameEdited || ownerEdited || pickersUsed {
      let current = TaskLaunch(base.launch)
      var sent = launch
      if !nameEdited { sent.title = current.title }
      if !ownerEdited { sent.boundTo = fields.projectID == nil ? nil : current.boundTo }
      if sent.normalized != current.normalized { save.launch = sent }
    }
    if fields.prompt != baseFields.prompt { save.prompt = fields.prompt }
    // The schedules the fields build are compared, not the fields: one the schedule's kind does not use (the day under
    // a daily schedule) changes nothing the daemon holds. Of a kind the form does not know, nothing is saved until one
    // is picked.
    if let schedule = fields.schedule, schedule != baseFields.schedule { save.schedule = schedule }
    if fields.enabled != baseFields.enabled { save.enabled = fields.enabled }
    if fields.autoArchive != baseFields.autoArchive { save.autoArchive = fields.autoArchive }
    if fields.catchUpHours != baseFields.catchUpHours { save.catchUpHours = fields.catchUpHours }
    let script = fields.scriptStep(paths: paths)
    if script != baseFields.scriptStep(paths: paths) {
      switch script {
      case .none: save.script = .null
      case .script(let wire): save.script = .value(wire)
      case .unknown, .incomplete: break
      }
    }
    return save
  }

  /// The requests a save sends for the saved task `task`: one `update_scheduled_task` for the definition, then a
  /// `set_scheduled_task_enabled` where whether it is on changed.
  public func requests(task: String) -> [ControlInput.RequestBody] {
    var requests: [ControlInput.RequestBody] = []
    if workspaceID != nil || projectID != .absent || launch != nil || prompt != nil || schedule != nil
      || autoArchive != nil || catchUpHours != nil || script != .absent
    {
      requests.append(
        .updateScheduledTask(
          .init(
            task: task, workspaceId: workspaceID, projectId: projectID, launch: launch?.wire, prompt: prompt,
            schedule: schedule, autoArchive: autoArchive, catchUpHours: catchUpHours, script: script)))
    }
    if let enabled { requests.append(.setScheduledTaskEnabled(.init(task: task, enabled: enabled))) }
    return requests
  }

  /// The `create_scheduled_task` of a new task; nil while the fields describe no schedule or an incomplete script.
  /// A task without a script sends none, one that does not archive its sessions leaves `auto_archive` out, and one that
  /// makes up no missed run leaves `catch_up_hours` out.
  public static func create(fields: TaskFields, launch: TaskLaunch, paths: HostPaths = HostPaths())
    -> ControlInput.RequestBody?
  {
    guard let schedule = fields.schedule else { return nil }
    let script: ControlInput.ScheduledTaskScript?
    switch fields.scriptStep(paths: paths) {
    case .none, .unknown: script = nil
    case .incomplete: return nil
    case .script(let wire): script = wire
    }
    return .createScheduledTask(
      .init(
        workspaceId: fields.workspaceID, projectId: fields.projectID, launch: launch.wire, prompt: fields.prompt,
        schedule: schedule, enabled: fields.enabled ? nil : false, autoArchive: fields.autoArchive ? true : nil,
        catchUpHours: fields.catchUpHours == 0 ? nil : fields.catchUpHours, script: script))
  }
}

/// How the form builds the task's launch from its pickers, ported from the desktop window's `useTaskLaunch`: a saved
/// task's agent and account are kept as they are (including an account left to each run) until one of the two
/// pickers is used, and its model, effort and switches until one of them is changed or another agent is picked, which
/// has its own. Automatic names none of them.
public enum TaskLaunchRules {
  /// The launch the form saves: the pickers' agent and account where given (`choice`), else the saved launch's; the
  /// pickers' model, effort and switches where given (`overrides`), else the saved launch's; the name and, for a
  /// project task, the hub session to report to from the fields. With `automaticAccount` the picked agent's account
  /// is left out, for each run to choose. On `automatic` it names no agent, account or
  /// setting, but that a saved launch which was automatic keeps the model, effort and switches it holds.
  public static func launch(
    saved: TaskLaunch?, picked choice: AccountChoice?, overrides: LaunchRules.Overrides?, fields: TaskFields,
    automatic: Bool = false, automaticAccount: Bool = false
  ) -> TaskLaunch {
    var launch = TaskLaunch()
    let title = fields.name.trimmingCharacters(in: .whitespacesAndNewlines)
    launch.title = title.isEmpty ? nil : title
    let kept = automatic && saved?.isAutomatic != true ? nil : saved
    let picked = automatic ? nil : choice
    let changed = automatic ? nil : overrides
    if let picked {
      launch.agent = picked.agent
      launch.account = automaticAccount ? .absent : picked.account.map { .value($0) } ?? .null
    } else if let kept {
      launch.agent = kept.agent
      launch.account = kept.account
    }
    if let changed {
      launch.model = changed.model
      launch.effort = changed.effort
      launch.compatibility = changed.compatibility.compactMapValues { $0 }
    } else if let kept {
      launch.model = kept.model
      launch.effort = kept.effort
      launch.compatibility = kept.compatibility
    }
    launch.boundTo = fields.projectID == nil ? nil : fields.boundTo
    return launch
  }

  /// The agent of the account `launch` names, for a launch that names no agent; nil where the launch names an agent,
  /// leaves the agent to each run, names the default account (every agent has one) or an account that is gone.
  public static func accountsAgent(_ launch: TaskLaunch, _ accounts: [ControlOutput.Account]) -> String? {
    guard launch.agent == nil, case .value(let id) = launch.account else { return nil }
    return accounts.first { $0.id == id }?.agent
  }

  /// The picks a saved launch starts the pickers from: its agent and account, and the model, effort and switches it
  /// holds; none for one that leaves the agent to each run (`TaskLaunch.isAutomatic`). One that names an account
  /// alone starts on that account's agent, the default account being that of `targetAgent`, the agent its target
  /// resolves to.
  public static func picks(
    _ launch: TaskLaunch?, accounts: [ControlOutput.Account] = [], targetAgent: String? = nil
  ) -> LaunchPicks {
    var picks = LaunchPicks()
    guard let launch, !launch.isAutomatic,
      let agent = launch.agent ?? accountsAgent(launch, accounts) ?? targetAgent
    else { return picks }
    switch launch.account {
    case .absent: picks.pickAgent(agent)
    case .null: picks.pick(AccountChoice(agent: agent, account: nil))
    case .value(let id): picks.pick(AccountChoice(agent: agent, account: id))
    }
    var overrides = LaunchRules.Overrides()
    overrides.model = launch.model
    overrides.effort = launch.effort
    overrides.compatibility = launch.compatibility.mapValues { Optional($0) }
    picks.overrides[agent] = overrides
    return picks
  }
}
