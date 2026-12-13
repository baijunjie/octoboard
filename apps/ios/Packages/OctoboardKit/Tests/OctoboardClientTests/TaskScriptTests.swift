import Foundation
import OctoboardProtocol
import OctoboardTransport
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func event(_ fields: F.Fields) throws -> ControlOutput.Event {
  try JSONDecoder().decode(ControlOutput.Event.self, from: Data(F.frame(fields).utf8))
}

/// A saved task as the daemon sends it; `extra` adds or replaces fields (`auto_archive`, `script`, `script_running`).
private func task(prompt: String = "Check", title: String? = nil, _ extra: F.Fields = [:]) throws
  -> ControlOutput.ScheduledTask
{
  var launch: F.Fields = ["compatibility": F.Fields()]
  if let title { launch["title"] = title }
  var fields: F.Fields = [
    "id": "t-1", "console_id": "c-1", "project_id": NSNull(), "launch": launch, "prompt": prompt,
    "schedule": ["kind": "manual"] as F.Fields, "enabled": true, "created_at": 1, "updated_at": 1,
    "next_run_at": NSNull(), "last_run_at": NSNull(), "run_sessions": [String](),
    "auto_archive": false, "catch_up_hours": 0, "script_running": false,
  ]
  for (key, value) in extra { fields[key] = value }
  return try decoded(fields)
}

private func inline(_ text: String, condition: String = "always", timeout: Int = 600) -> F.Fields {
  ["source": ["kind": "inline", "text": text] as F.Fields, "condition": condition, "timeout_seconds": timeout]
}

private func file(_ path: String, args: [String] = [], condition: String = "always", timeout: Int = 600) -> F.Fields {
  [
    "source": ["kind": "file", "path": path, "args": args] as F.Fields, "condition": condition,
    "timeout_seconds": timeout,
  ]
}

private let zone = TimeZone(identifier: "UTC")!
private let home = HostPaths(home: "/home/dev")

/// The script step and automatic archiving of a scheduled task, as the form reads, edits and saves them
/// ("The script step" and "Archiving the sessions a run starts" in `docs/product/scheduled-tasks.md`).
@MainActor
@Suite struct TaskScriptFormTests {
  @Test func aNewTaskHasNoScriptAndKeepsItsSessions() {
    let fields = TaskFields(task: nil, console: "c-1", now: 0, zone: zone)
    #expect(fields.scriptKind == .none && !fields.autoArchive)
    #expect(fields.scriptCondition == .always)
    #expect(fields.scriptTimeout == 10 && fields.scriptTimeoutUnit == .minutes)
  }

  @Test func aSavedScriptIsReadIntoTheFieldsInTheLargestWholeUnit() throws {
    let saved = try task([
      "auto_archive": true,
      "script": file("/home/dev/bin/check", args: ["-a", "b c"], condition: "never", timeout: 7200),
    ])
    let fields = TaskFields(task: saved, console: "c-1", now: 0, zone: zone, paths: home)
    #expect(fields.autoArchive)
    #expect(fields.scriptKind == .file)
    #expect(fields.scriptPath == "~/bin/check")
    #expect(fields.scriptArgs == "-a\nb c")
    #expect(fields.scriptCondition == .never)
    #expect(fields.scriptTimeout == 2 && fields.scriptTimeoutUnit == .hours)
    #expect(TaskScriptRules.timeoutParts(90) == (90, .seconds))
  }

  /// The data-safety rule: a save sends only the parts the form changed, so a task's script and archiving, which the
  /// form shows but the user did not touch, are never cleared or rewritten by an edit of another part.
  @Test func anEditOfAnotherPartLeavesTheScriptAndArchivingAlone() throws {
    let saved = try task(["auto_archive": true, "script": inline("make check", condition: "stdout_not_empty")])
    let draft = TaskDraft(task: saved, console: "c-1", zone: zone, paths: home)
    draft.fields.prompt = "Another"
    let save = draft.changes(nil)
    #expect(save.prompt == "Another")
    #expect(save.autoArchive == nil && save.script == .absent)
    guard case .updateScheduledTask(let update)? = save.requests(task: "t-1").first else {
      Issue.record("no update")
      return
    }
    #expect(update.autoArchive == nil && update.script == .absent)
  }

  @Test func aChangedScriptIsSentWholeAndARemovedOneAsNull() throws {
    let draft = TaskDraft(task: try task(["script": inline("make check")]), console: "c-1", zone: zone, paths: home)
    draft.fields.scriptTimeout = 30
    draft.fields.scriptTimeoutUnit = .seconds
    #expect(
      draft.changes(nil).script
        == .value(.init(source: .inline(.init(text: "make check")), condition: .always, timeoutSeconds: 30)))
    draft.fields.scriptKind = .none
    #expect(draft.changes(nil).script == .null)
    draft.fields.autoArchive = true
    #expect(draft.changes(nil).autoArchive == true)
  }

  @Test func aFilesPathIsSavedTrimmedWithItsHomeExpandedAndItsArgumentsOneToALine() throws {
    var fields = TaskFields(task: nil, console: "c-1", now: 0, zone: zone)
    fields.scriptKind = .file
    fields.scriptPath = "  ~/bin/check "
    fields.scriptArgs = "-a\n   \n b c \r\n"
    #expect(
      fields.scriptStep(paths: home)
        == .script(
          .init(
            source: .file(.init(path: "/home/dev/bin/check", args: ["-a", " b c "])), condition: .always,
            timeoutSeconds: 600)))
    // A path stored with a literal `~` is shown as stored, so saving what is shown gives it back.
    let literal = try task(["script": file("~/x")])
    #expect(TaskFields(task: literal, console: "c-1", now: 0, zone: zone, paths: home).scriptPath == "~/x")
    #expect(TaskScriptRules.shownPath("~/x", paths: HostPaths()) == "~/x")
  }

  @Test func savedArgumentsTheFieldCannotHoldSurviveAnEditOfAnotherScriptField() throws {
    let saved = try task(["script": file("/bin/x", args: ["first\nsecond", "", " "])])
    let draft = TaskDraft(task: saved, console: "c-1", zone: zone, paths: home)
    draft.fields.scriptTimeout = 11
    guard case .value(let sent) = draft.changes(nil).script, case .file(let file) = sent.source else {
      Issue.record("not sent")
      return
    }
    #expect(file.args == ["first\nsecond", "", " "])
    // Edited, the field's lines are the arguments.
    draft.fields.scriptArgs += "\n--flag"
    guard case .value(let edited) = draft.changes(nil).script, case .file(let editedFile) = edited.source else {
      Issue.record("not sent")
      return
    }
    #expect(editedFile.args == ["first", "second", "--flag"])
  }

  @Test func aSourceOfAnUnknownKindIsNeverSentAndAnUnknownConditionIsKept() throws {
    let unknown = try task([
      "script": [
        "source": ["kind": "url", "url": "x"] as F.Fields, "condition": "always",
        "timeout_seconds": 5,
      ] as F.Fields
    ])
    let draft = TaskDraft(task: unknown, console: "c-1", zone: zone)
    #expect(draft.fields.scriptKind == .unknown)
    draft.fields.scriptTimeout = 9
    #expect(draft.changes(nil).script == .absent)
    draft.fields.scriptKind = .none
    #expect(draft.changes(nil).script == .null)

    let newer = TaskDraft(task: try task(["script": inline("x", condition: "sometimes")]), console: "c-1", zone: zone)
    newer.fields.scriptText = "y"
    guard case .value(let sent) = newer.changes(nil).script else {
      Issue.record("not sent")
      return
    }
    #expect(sent.condition.rawValue == "sometimes")
  }

  @Test func aScriptThatNeverStartsASessionMayHaveABlankPrompt() {
    var fields = TaskFields(task: nil, console: "c-1", now: 0, zone: zone)
    fields.prompt = " "
    #expect(fields.problems(now: 0, checkPast: false).contains(.promptMissing))
    fields.scriptKind = .inline
    fields.scriptCondition = .never
    #expect(fields.problems(now: 0, checkPast: false) == [.scriptTextMissing])
    fields.scriptKind = .file
    #expect(fields.problems(now: 0, checkPast: false) == [.scriptPathMissing])
    #expect(fields.scriptStep(paths: home) == .incomplete)
  }

  @Test func aNewTaskSendsItsScriptAndArchivingOnlyWhereItHasThem() throws {
    var fields = TaskFields(task: nil, console: "c-1", now: 0, zone: zone)
    fields.prompt = "Go"
    guard case .createScheduledTask(let plain)? = TaskSave.create(fields: fields, launch: TaskLaunch()) else {
      Issue.record("no create")
      return
    }
    #expect(plain.script == nil && plain.autoArchive == nil)
    fields.scriptKind = .inline
    #expect(TaskSave.create(fields: fields, launch: TaskLaunch()) == nil)
    fields.scriptText = "true"
    fields.autoArchive = true
    guard case .createScheduledTask(let full)? = TaskSave.create(fields: fields, launch: TaskLaunch()) else {
      Issue.record("no create")
      return
    }
    #expect(full.autoArchive == true)
    #expect(full.script?.source == .inline(.init(text: "true")))
  }

  @Test func changingTheUnitKeepsTheNumberWithinADay() {
    var fields = TaskFields(task: nil, console: "c-1", now: 0, zone: zone)
    fields.scriptTimeout = 30
    fields.setTimeoutUnit(.hours)
    #expect(fields.scriptTimeout == 24)
    fields.setTimeoutUnit(.seconds)
    #expect(fields.scriptTimeout == 24 && fields.scriptTimeoutUnit == .seconds)
    #expect(TaskScriptRules.maxTimeout(.minutes) == 1440)
  }

  @Test func theScriptAndArchivingFollowAChangeMadeElsewhereUnlessEdited() throws {
    let draft = TaskDraft(task: try task(), console: "c-1", zone: zone)
    draft.fields.prompt = "mine"
    draft.follow(try task(["auto_archive": true, "script": inline("ls")]), zone: zone, settled: nil)
    #expect(draft.fields.autoArchive && draft.fields.scriptKind == .inline && draft.fields.scriptText == "ls")
    let save = draft.changes(nil)
    #expect(save.prompt == "mine" && save.autoArchive == nil && save.script == .absent)
  }

  @Test func aTaskWithoutANameOrPromptIsNamedByItsScript() throws {
    #expect(
      try task(prompt: "", ["script": inline("\n  git fetch \nmore", condition: "never")]).name(windows: false)
        == "git fetch")
    #expect(
      try task(prompt: "", ["script": file("C:\\tools\\check.exe", condition: "never")]).name(windows: true)
        == "check.exe")
    #expect(try task(prompt: "Do it", ["script": inline("x")]).name(windows: false) == "Do it")
  }

  @Test func aTaskIsAtWorkWhileItsScriptRunsOrASessionItStartedWorks() throws {
    let sessions: [String: ControlOutput.Session] = try [
      "s-1": decoded(F.session(id: "s-1", console: "c-1", title: "A", status: "working")),
      "s-2": decoded(F.session(id: "s-2", console: "c-1", title: "B", status: "idle")),
    ]
    #expect(try task(["script_running": true]).atWork(sessions: [:]))
    #expect(try task(["run_sessions": ["s-1"]]).atWork(sessions: sessions))
    #expect(try !task(["run_sessions": ["s-2", "gone"]]).atWork(sessions: sessions))
  }
}

/// A session's request to create or change a task with a script, which the user reads in full before approving.
@MainActor
@Suite struct TaskScriptRequestTests {
  private func request(_ action: String, task: F.Fields, prompt: String? = nil) throws
    -> ControlOutput.Event.SessionRequest
  {
    var fields: F.Fields = [
      "type": "session_request", "request_id": "q1", "session": "s-1", "action": action, "kind": "console",
      "console": "c-1", "project": NSNull(), "agent": "claude", "target": NSNull(), "owner": NSNull(),
      "reopened_owners": [String](), "account": NSNull(), "conversation": NSNull(), "branches": [String](),
      "compatibility": F.Fields(), "requested_at": 1, "scheduled_task": task,
    ]
    if let prompt { fields["prompt"] = prompt }
    guard case .sessionRequest(let request) = try event(fields) else { throw CancellationError() }
    return request
  }

  private let whole: F.Fields = [
    "launch": ["compatibility": F.Fields()] as F.Fields, "schedule": ["kind": "manual"] as F.Fields, "enabled": true,
  ]

  @Test func aCreateWithABlankPromptIsOfferedOnlyWhereItsScriptNeverStartsASession() throws {
    var never = whole
    never["script"] = inline("true", condition: "never")
    never["prompt"] = ""
    #expect(TaskRequests.isComplete(try request("create_scheduled_task", task: never)))
    var always = whole
    always["script"] = inline("true")
    #expect(!TaskRequests.isComplete(try request("create_scheduled_task", task: always)))
  }

  @Test func aScriptThisBuildCannotShowInFullIsNotOffered() throws {
    var condition = whole
    condition["script"] = inline("true", condition: "sometimes")
    #expect(!TaskRequests.isComplete(try request("create_scheduled_task", task: condition, prompt: "go")))
    let source: F.Fields = [
      "task": "t-1",
      "script": ["source": ["kind": "url"] as F.Fields, "condition": "always", "timeout_seconds": 5] as F.Fields,
    ]
    #expect(!TaskRequests.isComplete(try request("update_scheduled_task", task: source)))
    #expect(TaskRequests.isComplete(try request("update_scheduled_task", task: ["task": "t-1", "script": NSNull()])))
  }

  @Test func anUpdateNamesTheArchivingAndTheScriptAmongItsChanges() throws {
    let update = try request(
      "update_scheduled_task", task: ["task": "t-1", "prompt": "", "auto_archive": true, "script": NSNull()])
    #expect(TaskRequests.prompt(update) == "")
    #expect(TaskRequests.script(update) == .null)
    #expect(
      TaskRequests.changedParts(update, tasks: ScheduledTaskStore()) == [
        "dialog.sessionRequest.task.change.prompt", "dialog.sessionRequest.task.change.autoArchive",
        "dialog.sessionRequest.task.change.script",
      ])
  }
}

/// The notification of a run's outcome, by the daemon's switch for that outcome.
@MainActor
@Suite struct RunNotificationTests {
  private func run(_ outcome: F.Fields) throws -> ControlOutput.ScheduledTaskRun {
    try decoded([
      "id": "r-1", "task_id": "t-1", "ran_at": 5, "due_at": NSNull(), "trigger": "scheduled", "outcome": outcome,
    ])
  }

  private func store(_ settings: F.Fields) throws -> (DeviceStore, ScheduledTaskStore) {
    let store = DeviceStore()
    let snapshot = F.snapshot(
      consoles: [F.console(id: "c-1", name: "Work")],
      sessions: [F.session(id: "s-1", console: "c-1", title: "Nightly")],
      providers: [F.provider(id: "claude", label: "Claude Code")], settings: settings)
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
    let tasks = ScheduledTaskStore()
    tasks.apply(
      try event([
        "type": "scheduled_tasks_listed", "id": "r1", "time_zone": "UTC",
        "tasks": [
          [
            "id": "t-1", "console_id": "c-1", "project_id": NSNull(),
            "launch": ["title": "Backup", "compatibility": F.Fields()] as F.Fields, "prompt": "x",
            "schedule": ["kind": "manual"] as F.Fields, "enabled": true, "created_at": 1, "updated_at": 1,
            "next_run_at": NSNull(), "last_run_at": NSNull(), "run_sessions": [String](),
            "auto_archive": false, "catch_up_hours": 0, "script_running": false,
          ] as F.Fields
        ],
      ]))
    return (store, tasks)
  }

  private let failed: F.Fields = [
    "kind": "failed", "code": "script_timed_out", "params": ["timeout_seconds": "60"] as F.Fields, "message": "late",
  ]
  private let notMet: F.Fields = [
    "kind": "condition_not_met",
    "script": [
      "end": ["kind": "exited", "code": 1] as F.Fields, "stdout_tail": "", "stderr_tail": "", "stdout_cut": false,
      "stderr_cut": false, "condition_held": false,
    ] as F.Fields,
  ]
  private let started: F.Fields = ["kind": "started", "session": "s-1", "started_independent": false]

  @Test func byDefaultOnlyAFailedRunNotifies() throws {
    let (store, tasks) = try store([:])
    let notice = { (outcome: F.Fields) in
      RunNotificationRule.notice(try self.run(outcome), store: store, tasks: tasks, deviceID: "d", deviceName: "Mac")
    }
    let failure = try notice(failed)
    #expect(
      failure?.outcome
        == .failed(
          DaemonError(
            code: "script_timed_out", params: ["timeout_seconds": "60"],
            message: "late")))
    #expect(failure?.taskName == "Backup" && failure?.deviceName == "Mac")
    // The failure is worded with the device's agents, so a used-up account's refusal names its window as they do.
    #expect(!store.providers.isEmpty && failure?.providers == store.providers && failure?.host == store.host)
    #expect(try notice(notMet) == nil)
    #expect(try notice(started) == nil)
  }

  @Test func eachOutcomeFollowsItsOwnSwitch() throws {
    let (store, tasks) = try store([
      "notify_scheduled_task_failed": false, "notify_scheduled_task_condition_not_met": true,
      "notify_scheduled_task_started": true,
    ])
    let notice = { (outcome: F.Fields) in
      RunNotificationRule.notice(try self.run(outcome), store: store, tasks: tasks, deviceID: "d", deviceName: "Mac")
    }
    #expect(try notice(failed) == nil)
    #expect(try notice(notMet)?.outcome == .conditionNotMet)
    #expect(try notice(started)?.outcome == .started(session: "Nightly"))
  }

  @Test func theWatcherRaisesARunsNoticeAsTheDaemonRecordsIt() async throws {
    final class Recorder: RunNotificationSink {
      var notices: [RunNotice] = []
      func notify(_ notice: RunNotice) { notices.append(notice) }
    }
    let recorder = Recorder()
    let watcher = RunWatcher(sink: recorder)
    let snapshot = F.snapshot(consoles: [F.console(id: "c-1", name: "Work")])
    let link = ScriptedLink(deviceID: "d1") { $0.deliver(snapshot) }
    let client = DeviceClient(id: "d1", name: "Mac", link: link, errors: ErrorCenter())
    watcher.follow([client])
    client.start()
    await eventually { client.state == .connected }
    link.current?.deliver(
      F.frame([
        "type": "scheduled_task_run_added",
        "run": [
          "id": "r-1", "task_id": "t-9", "ran_at": 5, "due_at": NSNull(), "trigger": "run_now", "outcome": failed,
        ] as F.Fields,
      ]))
    await eventually { recorder.notices.count == 1 }
    // A task the device does not hold is not named.
    #expect(recorder.notices.first?.taskID == "t-9" && recorder.notices.first?.taskName == nil)
    watcher.follow([])
    client.stop()
  }
}

/// The notification switches, read from the daemon's settings.
@Suite struct NotificationSwitchDefaultsTests {
  @Test func theSwitchesAreReadFromTheSettings() throws {
    let settings: ControlOutput.Settings = try decoded(F.settings())
    #expect(DaemonSwitch.notifySessionWaiting.value(settings))
    #expect(DaemonSwitch.notifyScheduledTaskFailed.value(settings))
    #expect(!DaemonSwitch.notifyScheduledTaskConditionNotMet.value(settings))
    #expect(!DaemonSwitch.notifyScheduledTaskStarted.value(settings))
    let off: ControlOutput.Settings = try decoded(F.settings(["notify_session_waiting": false]))
    #expect(!DaemonSwitch.notifySessionWaiting.value(off))
    #expect(DaemonSwitch.notifySessionWaiting.change(false).notifySessionWaiting == false)
  }
}
