import Foundation
import OctoboardProtocol

/// A session's request to create, change, turn on or off, delete or run a scheduled task, ported from the desktop
/// window's `store/sessionRequests.ts` and `dialogs/ScheduledTaskRequestMessage.tsx`: whether it carries what its
/// action needs, and the dialog's title, confirm button, sentence and the parts an update changes. The request's
/// `kind`, `workspace` and `project` are the task's target after the change, and its `agent` means nothing.
public enum TaskRequests {
  /// Whether `action` acts on a scheduled task.
  public static func isTaskAction(_ action: ControlOutput.SessionRequestAction) -> Bool {
    switch action {
    case .createScheduledTask, .updateScheduledTask, .setScheduledTaskEnabled, .deleteScheduledTask,
      .runScheduledTask:
      true
    default: false
    }
  }

  /// Whether a task request carries what its action needs: a create its whole task and a prompt (blank only where its
  /// script's condition is Never), the others the task; a schedule (where one is carried) of a kind this build words;
  /// and a script (where one is carried) whose source and condition this build can show in full, since approving runs
  /// it. One that does not is not offered, and the daemon's own timeout ends the call.
  public static func isComplete(_ request: ControlOutput.Event.SessionRequest) -> Bool {
    let asked = request.scheduledTask
    let knownSchedule = asked?.schedule.map { ScheduleKind($0) != nil } ?? true
    let script = script(request)
    let knownScript: Bool =
      switch script {
      case .value(let script): script.wire != nil && TaskScriptRules.labelKey(script.condition) != nil
      case .absent, .null: true
      }
    // An empty id names no task, as the desktop window reads it.
    let namesTask = !(asked?.task ?? "").isEmpty
    switch request.action {
    case .createScheduledTask:
      let never: Bool = if case .value(let script) = script { script.condition == .never } else { false }
      return asked?.launch != nil && asked?.schedule != nil && asked?.enabled != nil
        && (!(prompt(request) ?? "").isEmpty || never) && knownSchedule && knownScript
    case .updateScheduledTask:
      return namesTask && knownSchedule && knownScript
    case .setScheduledTaskEnabled:
      return namesTask && asked?.enabled != nil
    case .deleteScheduledTask, .runScheduledTask:
      return namesTask
    default:
      return false
    }
  }

  /// The prompt a create or an update carries: the request's own field, else, from a daemon that sends it only so, the
  /// event's text; nil where an update leaves the prompt alone, blank where it clears it.
  public static func prompt(_ request: ControlOutput.Event.SessionRequest) -> String? {
    request.scheduledTask?.prompt ?? request.prompt
  }

  /// The script step a create or an update carries: absent for none (a create without one, an update that leaves it
  /// alone), null for an update that removes it.
  public static func script(_ request: ControlOutput.Event.SessionRequest) -> Tristate<
    ControlOutput.ScheduledTaskScript
  > {
    request.scheduledTask?.script ?? .absent
  }

  /// The shared messages of the dialog's title and confirm button.
  public static func titleKey(_ request: ControlOutput.Event.SessionRequest) -> String {
    "dialog.sessionRequest.\(stem(request)).title"
  }

  public static func confirmKey(_ request: ControlOutput.Event.SessionRequest) -> String {
    "dialog.sessionRequest.\(stem(request)).confirm"
  }

  private static func stem(_ request: ControlOutput.Event.SessionRequest) -> String {
    switch request.action {
    case .createScheduledTask: "createTask"
    case .updateScheduledTask: "updateTask"
    case .setScheduledTaskEnabled: request.scheduledTask?.enabled == true ? "enableTask" : "disableTask"
    case .deleteScheduledTask: "deleteTask"
    default: "runTask"
    }
  }

  /// The task's name: of a task to create, from its launch settings, prompt and script; of an existing one, from the
  /// list the store holds, else its id. A script's file is named as the daemon host (`windows`) writes paths.
  @MainActor
  public static func taskName(
    _ request: ControlOutput.Event.SessionRequest, tasks: ScheduledTaskStore, windows: Bool = false
  ) -> String {
    if request.action == .createScheduledTask {
      let script: ControlOutput.ScheduledTaskScript? =
        if case .value(let script)? = request.scheduledTask?.script { script } else { nil }
      return scheduledTaskName(
        title: request.scheduledTask?.launch?.title, prompt: request.prompt ?? "", script: script, windows: windows)
    }
    let id = request.scheduledTask?.task ?? ""
    return tasks.task(id)?.name(windows: windows) ?? id
  }

  /// The sentence: the requesting session as the `start` dialog names it, the action, the task, and the project and
  /// workspace, or the workspace alone, it starts its sessions in; each name kept in its own direction (`words.isolate`).
  @MainActor
  public static func question(
    _ request: ControlOutput.Event.SessionRequest, store: DeviceStore, tasks: ScheduledTaskStore,
    _ words: RequestSentence.Words
  ) -> String {
    let requesting = store.sessions[request.session]
    let session = words.isolate(RequestSentence.title(requesting, id: request.session))
    let requester = RequestSentence.requesterPhrase(
      request, requesting: requesting, session: session, store: store, words)
    let workspace = words.isolate(store.workspaces[request.workspace]?.name ?? request.workspace)
    let target =
      request.project.map {
        words.shared(
          "dialog.sessionRequest.task.target.project", [words.isolate(store.projects[$0]?.name ?? $0), workspace])
      } ?? words.shared("dialog.sessionRequest.task.target.hub", [workspace])
    let key =
      switch request.action {
      case .createScheduledTask: "dialog.sessionRequest.question.createTask"
      case .updateScheduledTask: "dialog.sessionRequest.question.updateTask"
      case .setScheduledTaskEnabled:
        request.scheduledTask?.enabled == true
          ? "dialog.sessionRequest.question.enableTask" : "dialog.sessionRequest.question.disableTask"
      case .deleteScheduledTask: "dialog.sessionRequest.question.deleteTask"
      default: "dialog.sessionRequest.question.runTask"
      }
    return words.shared(
      key, [requester, words.isolate(taskName(request, tasks: tasks, windows: store.hostPaths.windows)), target])
  }

  /// Whether the task's catch-up window is shown: not where its schedule (the request's, else the existing task's) is
  /// Manual only, which has no runs to miss.
  @MainActor
  public static func catchUpApplies(_ request: ControlOutput.Event.SessionRequest, tasks: ScheduledTaskStore) -> Bool {
    let schedule = request.scheduledTask?.schedule ?? request.scheduledTask?.task.flatMap(tasks.task)?.schedule
    if case .manual? = schedule { return false }
    return true
  }

  /// The parts of a task an update changes, as the sentence names them; its target only where the store holds the
  /// task as it is now, to compare with. Empty for any other action.
  @MainActor
  public static func changedParts(_ request: ControlOutput.Event.SessionRequest, tasks: ScheduledTaskStore) -> [String]
  {
    guard request.action == .updateScheduledTask else { return [] }
    let asked = request.scheduledTask
    var parts: [String] = []
    if prompt(request) != nil { parts.append("dialog.sessionRequest.task.change.prompt") }
    if asked?.schedule != nil { parts.append("dialog.sessionRequest.task.change.schedule") }
    if asked?.launch != nil { parts.append("dialog.sessionRequest.task.change.launch") }
    if asked?.autoArchive != nil { parts.append("dialog.sessionRequest.task.change.autoArchive") }
    if asked?.catchUpHours != nil && catchUpApplies(request, tasks: tasks) {
      parts.append("dialog.sessionRequest.task.change.catchUp")
    }
    if script(request) != .absent { parts.append("dialog.sessionRequest.task.change.script") }
    if let existing = asked?.task.flatMap(tasks.task),
      existing.workspaceId != request.workspace || existing.projectId != request.project
    {
      parts.append("dialog.sessionRequest.task.change.target")
    }
    return parts
  }
}
