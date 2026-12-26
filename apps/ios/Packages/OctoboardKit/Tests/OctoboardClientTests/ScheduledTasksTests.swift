import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func event(_ fields: F.Fields) throws -> ControlOutput.Event {
  try JSONDecoder().decode(ControlOutput.Event.self, from: Data(F.frame(fields).utf8))
}

/// Words that echo the key and its arguments, so a test reads which message was chosen with what.
private let words = RequestSentence.Words(
  shared: { key, arguments in ([key] + arguments.map { "\($0)" }).joined(separator: "|") },
  app: { key, arguments in ([key] + arguments.map { "\($0)" }).joined(separator: "|") })

private let english = Locale(identifier: "en_US")
private let utc = TaskZone(daemon: "UTC", local: TimeZone(identifier: "UTC")!)

private func taskFields(
  id: String = "t-1", workspace: String = "c-1", project: String? = nil, schedule: F.Fields = ["kind": "manual"],
  enabled: Bool = true, launch: F.Fields = ["compatibility": F.Fields()], updatedAt: Int = 1,
  prompt: String = "Check the build"
) -> F.Fields {
  [
    "id": id, "workspace_id": workspace, "project_id": project.map { $0 as any Sendable } ?? NSNull(), "launch": launch,
    "prompt": prompt,
    "schedule": schedule, "enabled": enabled, "created_at": 1, "updated_at": updatedAt, "next_run_at": NSNull(),
    "last_run_at": NSNull(), "run_sessions": [String](),
    "auto_archive": false, "catch_up_hours": 0, "script_running": false,
  ]
}

private func task(_ fields: F.Fields) throws -> ControlOutput.ScheduledTask {
  guard case .scheduledTaskUpserted(let upserted) = try event(["type": "scheduled_task_upserted", "task": fields])
  else { throw CancellationError() }
  return upserted.task
}

private func listed(_ tasks: [F.Fields], zone: String? = "UTC") throws -> ControlOutput.Event {
  try event([
    "type": "scheduled_tasks_listed", "id": "r1", "tasks": tasks,
    "time_zone": zone.map { $0 as any Sendable } ?? NSNull(),
  ])
}

private func run(_ id: String, task: String) -> F.Fields {
  [
    "id": id, "task_id": task, "ran_at": 5, "due_at": NSNull(), "trigger": "run_now",
    "outcome": ["kind": "started", "session": "s-1", "started_independent": false] as F.Fields,
  ]
}

@MainActor
struct ScheduledTaskStoreTests {
  @Test func nothingIsHeldBeforeTheFirstListing() throws {
    let store = ScheduledTaskStore()
    store.apply(try event(["type": "scheduled_task_upserted", "task": taskFields()]))
    #expect(store.tasks == nil)
    #expect(store.enabledCount == nil)
  }

  @Test func aNewSnapshotDropsThePreviousConnectionsTaskData() throws {
    let store = ScheduledTaskStore()
    store.apply(try listed([taskFields(id: "old")], zone: "Asia/Tokyo"))
    store.apply(
      try event(["type": "scheduled_task_runs_listed", "id": "r", "task": "old", "runs": [run("1", task: "old")]]))
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(F.snapshot().utf8)))
    #expect(store.tasks == nil)
    #expect(store.timeZone == nil)
    #expect(store.runs.isEmpty)
    store.apply(try listed([]))
    #expect(store.tasks?.isEmpty == true)
  }

  @Test func aListingReplacesTheTasksAndNamesTheZone() throws {
    let store = ScheduledTaskStore()
    store.apply(try listed([taskFields(id: "a"), taskFields(id: "b", enabled: false)], zone: "Asia/Tokyo"))
    #expect(store.tasks?.map(\.id) == ["a", "b"])
    #expect(store.timeZone == "Asia/Tokyo")
    #expect(store.enabledCount == 1)
  }

  @Test func anUpsertReplacesOrAppendsButASaveReplyOnlySeeds() throws {
    let store = ScheduledTaskStore()
    store.apply(try listed([taskFields(id: "a", prompt: "old")]))
    store.apply(try event(["type": "scheduled_task_upserted", "task": taskFields(id: "a", prompt: "new")]))
    // The reply may arrive after a newer broadcast: it never overwrites a held task.
    store.apply(try event(["type": "scheduled_task_saved", "id": "r2", "task": taskFields(id: "a", prompt: "stale")]))
    store.apply(try event(["type": "scheduled_task_saved", "id": "r3", "task": taskFields(id: "c")]))
    #expect(store.task("a")?.prompt == "new")
    #expect(store.tasks?.map(\.id) == ["a", "c"])
  }

  @Test func deletionsTakeTheTasksAndTheirRuns() throws {
    let store = ScheduledTaskStore()
    store.apply(
      try listed([
        taskFields(id: "a"), taskFields(id: "b", workspace: "c-2"), taskFields(id: "p", project: "p-1"),
      ]))
    store.apply(
      try event(["type": "scheduled_task_runs_listed", "id": "r", "task": "a", "runs": [run("1", task: "a")]]))
    store.apply(try event(["type": "scheduled_task_deleted", "task": "a"]))
    #expect(store.runs["a"] == nil)
    store.apply(try event(["type": "workspace_deleted", "workspace": "c-2"]))
    store.apply(try event(["type": "project_deleted", "project": "p-1"]))
    #expect(store.tasks?.isEmpty == true)
  }

  @Test func anAddedRunJoinsOnlyListedRunsAndNeverTwice() throws {
    let store = ScheduledTaskStore()
    store.apply(try listed([taskFields(id: "a"), taskFields(id: "b")]))
    store.apply(try event(["type": "scheduled_task_run_added", "run": run("x", task: "b")]))
    #expect(store.runs["b"] == nil)
    store.apply(
      try event(["type": "scheduled_task_runs_listed", "id": "r", "task": "a", "runs": [run("1", task: "a")]]))
    store.apply(try event(["type": "scheduled_task_run_added", "run": run("2", task: "a")]))
    store.apply(try event(["type": "scheduled_task_run_added", "run": run("2", task: "a")]))
    #expect(store.runs["a"]?.map(\.id) == ["2", "1"])
  }

  @Test func runsAreKeptMostRecentFirstAtMostFiftyAndOnlyForListedTasks() throws {
    let store = ScheduledTaskStore()
    store.apply(try listed([taskFields(id: "a")]))
    store.apply(
      try event(["type": "scheduled_task_runs_listed", "id": "r", "task": "a", "runs": [run("0", task: "a")]]))
    for number in 1...ScheduledTaskStore.runsKept + 5 {
      store.apply(try event(["type": "scheduled_task_run_added", "run": run("\(number)", task: "a")]))
    }
    #expect(store.runs["a"]?.count == 50)
    #expect(store.runs["a"]?.first?.id == "\(ScheduledTaskStore.runsKept + 5)")
    // The runs of a task the daemon does not list are not kept.
    store.apply(
      try event(["type": "scheduled_task_runs_listed", "id": "r", "task": "gone", "runs": [run("1", task: "gone")]]))
    #expect(store.runs["gone"] == nil)
  }

  @Test func aListingDropsTheRunsOfTasksItNoLongerHolds() throws {
    let store = ScheduledTaskStore()
    store.apply(try listed([taskFields(id: "a"), taskFields(id: "b")]))
    for task in ["a", "b"] {
      store.apply(
        try event(["type": "scheduled_task_runs_listed", "id": "r", "task": task, "runs": [run("1", task: task)]]))
    }
    store.apply(try listed([taskFields(id: "b")]))
    #expect(store.runs.keys.sorted() == ["b"])
  }

  @Test func eachSnapshotIsCountedByTheDeviceStore() throws {
    let store = DeviceStore()
    #expect(store.snapshots == 0)
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(F.snapshot().utf8)))
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(F.snapshot().utf8)))
    #expect(store.snapshots == 2)
  }
}

struct ScheduleTextTests {
  @Test func eachKindHasItsWords() {
    let daily = ControlOutput.Schedule.daily(.init(time: .init(hour: 9, minute: 30)))
    let words9 = ScheduleText.words(daily, locale: english, zone: utc, words)
    #expect(words9?.hasPrefix("scheduledTasks.scheduleWords.daily|9:30") == true)
    #expect(
      ScheduleText.words(.hourly(.init(minute: 15)), locale: english, zone: utc, words)
        == "scheduledTasks.scheduleWords.hourly|15")
    #expect(ScheduleText.words(.manual, locale: english, zone: utc, words) == "scheduledTasks.scheduleWords.manual")
    #expect(ScheduleText.words(.unrecognized("biennial"), locale: english, zone: utc, words) == nil)
    let weekly = ControlOutput.Schedule.weekly(.init(time: .init(hour: 8, minute: 0), days: [.friday, .monday]))
    #expect(ScheduleText.words(weekly, locale: english, zone: utc, words)?.contains("Mon and Fri") == true)
  }

  @Test func anEveryYearScheduleIsWordedWithItsMonthDayAndTime() {
    let at = ControlOutput.TimeOfDay(hour: 9, minute: 30)
    let schedule = ControlOutput.Schedule.yearly(.init(month: 3, day: 15, time: at))
    #expect(
      ScheduleText.words(schedule, locale: english, zone: utc, words)?.hasPrefix(
        "scheduledTasks.scheduleWords.yearly|March 15|9:30") == true)
    #expect(
      ScheduleText.short(schedule, locale: english, zone: utc, words)?.hasPrefix(
        "scheduledTasks.scheduleShort.yearly|Mar 15|9:30") == true)
    // 29 February has a name though no year is given.
    #expect(ScheduleText.monthDay(english, month: 2, day: 29, long: true) == "February 29")
    #expect(
      ScheduleText.maxDayOfMonth(2) == 29 && ScheduleText.maxDayOfMonth(4) == 30 && ScheduleText.maxDayOfMonth(12) == 31
    )
    #expect(ScheduleText.monthName(english, 3) == "March")
  }

  @Test func anHourlyRowSaysOnTheHourOrTheMinuteInTwoDigits() {
    #expect(
      ScheduleText.short(.hourly(.init(minute: 0)), locale: english, zone: utc, words)
        == "scheduledTasks.scheduleShort.hourlyOnTheHour")
    #expect(
      ScheduleText.short(.hourly(.init(minute: 5)), locale: english, zone: utc, words)
        == "scheduledTasks.scheduleShort.hourly|05")
  }

  @Test func theCountdownNamesTheLargestUnitsRoundedDown() {
    let minute = ScheduleText.minute
    #expect(ScheduleText.countdown(to: 30_000, now: 0, locale: english, words) == "scheduledTasks.countdown.soon")
    #expect(ScheduleText.countdown(to: -5, now: 0, locale: english, words) == "scheduledTasks.countdown.soon")
    let twoHours = ScheduleText.countdown(to: 135 * minute + 59_000, now: 0, locale: english, words)
    #expect(twoHours.hasPrefix("scheduledTasks.countdown.in|2"))
    #expect(twoHours.contains("15"))
    let oneUnit = ScheduleText.countdown(to: 135 * minute, now: 0, units: 1, locale: english, words)
    #expect(!oneUnit.contains("15"))
  }

  @Test func theDaemonsZoneIsNamedOnlyWhereItDiffers() {
    let local = TimeZone(identifier: "Europe/Paris")!
    #expect(TaskZone(daemon: "Asia/Tokyo", local: local).named)
    #expect(!TaskZone(daemon: "Europe/Paris", local: local).named)
    let unknown = TaskZone(daemon: "Not/AZone", local: local)
    #expect(unknown.zone == local && !unknown.named)
  }

  private func instant(_ year: Int, _ month: Int, _ day: Int, _ hour: Int, _ minute: Int) -> Int {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    let date = calendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour, minute: minute))!
    return Int(date.timeIntervalSince1970 * 1_000)
  }

  @Test func everyKindIsWordedWithItsTimesAndDays() {
    let at = ControlOutput.TimeOfDay(hour: 9, minute: 30)
    let once = ScheduleText.words(
      .once(.init(runAt: instant(2026, 11, 24, 9, 30))), locale: english, zone: utc, words)
    #expect(once?.hasPrefix("scheduledTasks.scheduleWords.once|") == true)
    #expect(once?.contains("Nov 24") == true && once?.contains("2026") == true && once?.contains("9:30") == true)
    let weekdays = ScheduleText.words(.weekdays(.init(time: at)), locale: english, zone: utc, words)
    #expect(weekdays?.hasPrefix("scheduledTasks.scheduleWords.weekdays|9:30") == true)
    let monthly = ScheduleText.words(.monthly(.init(day: 15, time: at)), locale: english, zone: utc, words)
    #expect(monthly?.hasPrefix("scheduledTasks.scheduleWords.monthly|15|9:30") == true)
    let hourly = ScheduleText.words(.hourly(.init(minute: 5)), locale: english, zone: utc, words)
    #expect(hourly == "scheduledTasks.scheduleWords.hourly|5")
  }

  @Test func theNarrowRowWordsEveryKindAndLeavesOutOneItDoesNotKnow() {
    let at = ControlOutput.TimeOfDay(hour: 8, minute: 0)
    #expect(
      ScheduleText.short(.daily(.init(time: at)), locale: english, zone: utc, words)?.hasPrefix(
        "scheduledTasks.scheduleShort.daily|8:00") == true)
    #expect(
      ScheduleText.short(.weekdays(.init(time: at)), locale: english, zone: utc, words)?.hasPrefix(
        "scheduledTasks.scheduleShort.weekdays|8:00") == true)
    #expect(
      ScheduleText.short(.monthly(.init(day: 3, time: at)), locale: english, zone: utc, words)?.hasPrefix(
        "scheduledTasks.scheduleShort.monthly|3|8:00") == true)
    #expect(ScheduleText.short(.manual, locale: english, zone: utc, words) == "scheduledTasks.scheduleShort.manual")
    let weekly = ScheduleText.short(
      .weekly(.init(time: at, days: [.sunday, .monday])), locale: english, zone: utc, words)
    #expect(weekly?.hasPrefix("scheduledTasks.scheduleShort.weekly|Mon and Sun|8:00") == true)
    let once = ScheduleText.short(.once(.init(runAt: instant(2026, 11, 21, 4, 7))), locale: english, zone: utc, words)
    #expect(once?.contains("Nov 21") == true && once?.contains("4:07") == true)
    #expect(ScheduleText.short(.unrecognized("biennial"), locale: english, zone: utc, words) == nil)
  }

  @Test func aZoneIsNamedAfterAnInstantOnlyWhereItDiffersFromThePhones() {
    let ms = instant(2026, 11, 24, 9, 30)
    let named = TaskZone(daemon: "Asia/Tokyo", local: TimeZone(identifier: "UTC")!)
    let tokyo = ScheduleText.instant(english, ms, zone: named)
    #expect(tokyo.contains("6:30") || tokyo.contains("18:30"))
    #expect(tokyo.contains("GMT+9") || tokyo.contains("JST"))
    let unnamed = ScheduleText.instant(english, ms, zone: utc)
    #expect(unnamed.contains("9:30") && !unnamed.contains("UTC") && !unnamed.contains("GMT"))
  }

  @Test func theDayOfMonthIsTheOneInTheZoneNotInUTC() {
    let ms = instant(2026, 11, 30, 23, 30)
    #expect(ScheduleText.dayOfMonth(at: ms, zone: TimeZone(identifier: "UTC")!) == 30)
    #expect(ScheduleText.dayOfMonth(at: ms, zone: TimeZone(identifier: "Asia/Tokyo")!) == 1)
  }

  @Test func theCountdownLeavesOutAUnitThatIsZeroAndWaitsForAWholeMinute() {
    let minute = ScheduleText.minute
    #expect(ScheduleText.countdown(to: minute - 1, now: 0, locale: english, words) == "scheduledTasks.countdown.soon")
    let oneMinute = ScheduleText.countdown(to: minute, now: 0, locale: english, words)
    #expect(oneMinute.hasPrefix("scheduledTasks.countdown.in|") && oneMinute.contains("1"))
    let wholeDays = ScheduleText.countdown(to: 2 * ScheduleText.day, now: 0, locale: english, words)
    #expect(wholeDays.contains("2") && !wholeDays.contains("0"))
    let daysAndHours = ScheduleText.countdown(
      to: 2 * ScheduleText.day + 3 * ScheduleText.hour + 59 * minute, now: 0, locale: english, words)
    #expect(daysAndHours.contains("2") && daysAndHours.contains("3") && !daysAndHours.contains("59"))
    // Counted from `now`, not from zero.
    let later = ScheduleText.countdown(to: 5_000 + 2 * ScheduleText.hour, now: 5_000, locale: english, words)
    #expect(later.contains("2") && !later.contains("5"))
  }

  @Test func aWeekdayIsNamedFromMonday() {
    #expect(ScheduleText.weekdayName(english, .monday) == "Mon")
    #expect(ScheduleText.weekdayName(english, .sunday, long: true) == "Sunday")
    #expect(ScheduleText.weekdayName(english, .unrecognized("x")) == nil)
  }
}

struct TaskFormTests {
  private let zone = TimeZone(identifier: "UTC")!

  @Test func aTaskIsNamedByItsTitleElseTheFirstLineOfItsPrompt() {
    #expect(scheduledTaskName(title: "  Nightly ", prompt: "x") == "Nightly")
    #expect(scheduledTaskName(title: " ", prompt: "\n  First line \nsecond") == "First line")
  }

  /// The daemon's session/term/mod.rs and the desktop's blankPrompt.test.ts run this table too.
  @Test func aPromptIsBlankWhereTheDaemonRefusesIt() throws {
    struct Table: Decodable {
      struct Case: Decodable {
        var name: String
        var text: String
        var blank: Bool
      }
      var cases: [Case]
    }
    let file = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("daemon/testdata/blank_prompt_cases.json")
    let table = try JSONDecoder().decode(Table.self, from: Data(contentsOf: file))
    #expect(!table.cases.isEmpty)
    for testCase in table.cases {
      #expect(BlankPrompt.isBlank(testCase.text) == testCase.blank, "\(testCase.name)")
    }
  }

  @Test func aNewTaskStartsDailyAtNineAsAHubSession() {
    let fields = TaskFields(task: nil, workspace: "c-1", now: 3_600_000 * 10 + 5, zone: zone)
    #expect(fields.kind == .daily && fields.hour == 9 && fields.timeMinute == 0)
    #expect(fields.workspaceID == "c-1" && fields.projectID == nil && fields.enabled)
    #expect(fields.runAt == 3_600_000 * 11)
    #expect(fields.days == [.monday])
  }

  @Test func aSavedTaskIsReadIntoTheFields() throws {
    let saved = try task(
      taskFields(
        project: "p-1",
        schedule: ["kind": "weekly", "time": ["hour": 7, "minute": 45], "days": ["friday", "monday"]],
        launch: ["title": "Deps", "bound_to": "s-owner", "compatibility": F.Fields()]))
    let fields = TaskFields(task: saved, workspace: "other", now: 0, zone: zone)
    #expect(fields.workspaceID == "c-1" && fields.projectID == "p-1" && fields.boundTo == "s-owner")
    #expect(fields.kind == .weekly && fields.hour == 7 && fields.timeMinute == 45 && fields.days == [.monday, .friday])
    #expect(fields.name == "Deps")
    let unknown = try task(taskFields(schedule: ["kind": "biennial"]))
    #expect(TaskFields(task: unknown, workspace: "c", now: 0, zone: zone).kind == nil)
  }

  @Test func aSavedEveryYearTaskAndItsCatchUpWindowAreReadIntoTheFields() throws {
    let saved = try task(
      taskFields(schedule: ["kind": "yearly", "month": 3, "day": 15, "time": ["hour": 7, "minute": 45]])
        .merging(["catch_up_hours": 72]) { $1 })
    let fields = TaskFields(task: saved, workspace: "c", now: 0, zone: zone)
    #expect(fields.kind == .yearly && fields.month == 3 && fields.day == 15 && fields.hour == 7)
    #expect(fields.catchUpHours == 72)
    // A task that makes up no missed run reads 0, and so does a new one.
    let older = try task(taskFields())
    #expect(TaskFields(task: older, workspace: "c", now: 0, zone: zone).catchUpHours == 0)
    #expect(TaskFields(task: nil, workspace: "c", now: 0, zone: zone).catchUpHours == 0)
    // A window a newer daemon allows is read as it is.
    let newer = try task(taskFields().merging(["catch_up_hours": 48]) { $1 })
    #expect(TaskFields(task: newer, workspace: "c", now: 0, zone: zone).catchUpHours == 48)
  }

  @Test func theCatchUpWindowsTheFormListsAreOffFirstThenOneSixTwelveAndTwentyFourHoursThreeAndSevenDays() {
    #expect(TaskFields.catchUpWindows == [0, 1, 6, 12, 24, 72, 168])
  }

  @Test func aNewTaskStartsItsEveryYearScheduleOnTodaysMonthAndDay() {
    // 1970-03-15 12:00 UTC.
    let now = (31 + 28 + 14) * 86_400_000 + 12 * 3_600_000
    let fields = TaskFields(task: nil, workspace: "c", now: now, zone: zone)
    #expect(fields.month == 3 && fields.day == 15)
  }

  @Test func anEveryYearScheduleHoldsItsDayToTheMonthsLastDay() {
    var fields = TaskFields(task: nil, workspace: "c", now: 0, zone: zone)
    fields.kind = .yearly
    fields.hour = 6
    fields.month = 2
    fields.day = 29
    #expect(fields.schedule == .yearly(.init(month: 2, day: 29, time: .init(hour: 6, minute: 0))))
    fields.day = 31
    fields.setMonth(4)
    #expect(fields.day == 30)
    // A day the month never has is lowered even where the month was set without `setMonth`.
    fields.month = 2
    #expect(fields.schedule == .yearly(.init(month: 2, day: 29, time: .init(hour: 6, minute: 0))))
  }

  @Test func theProblemsAreThoseTheDaemonWouldRefuse() {
    var fields = TaskFields(task: nil, workspace: "c", now: 0, zone: zone)
    fields.prompt = " "
    fields.kind = .once
    fields.runAt = 10
    #expect(fields.problems(now: 20, checkPast: true) == [.promptMissing, .runAtPast])
    #expect(fields.problems(now: 20, checkPast: false) == [.promptMissing])
    fields.prompt = "go"
    fields.kind = .weekly
    fields.setDay(.monday, false)
    #expect(fields.problems(now: 0, checkPast: true) == [.daysMissing])
    #expect(fields.schedule == nil)
  }

  @Test func theScheduleIsBuiltFromTheKindsFields() {
    var fields = TaskFields(task: nil, workspace: "c", now: 0, zone: zone)
    fields.kind = .monthly
    fields.day = 31
    fields.hour = 6
    #expect(fields.schedule == .monthly(.init(day: 31, time: .init(hour: 6, minute: 0))))
    fields.kind = .weekly
    fields.setDay(.sunday, true)
    fields.setDay(.wednesday, true)
    #expect(fields.days == [.monday, .wednesday, .sunday])
    fields.kind = nil
    #expect(fields.schedule == nil)
  }

  @Test func choosingAnotherWorkspaceStartsAHubSessionAgain() {
    var fields = TaskFields(task: nil, workspace: "c", now: 0, zone: zone)
    fields.projectID = "p"
    fields.boundTo = "s"
    fields.setWorkspace("c")
    #expect(fields.projectID == "p")
    fields.setWorkspace("d")
    #expect(fields.projectID == nil && fields.boundTo == nil)
  }

  @Test func aSaveSendsOnlyThePartsThatChanged() throws {
    let saved = try task(taskFields(schedule: ["kind": "daily", "time": ["hour": 9, "minute": 0]]))
    let base = TaskFields(task: saved, workspace: "c-1", now: 0, zone: zone)
    var fields = base
    let launch = TaskLaunchRules.launch(saved: TaskLaunch(saved.launch), picked: nil, overrides: nil, fields: fields)
    #expect(TaskSave.changes(from: saved, fields: fields, launch: launch, baseFields: base).isEmpty)
    fields.prompt = "New prompt"
    fields.enabled = false
    let save = TaskSave.changes(from: saved, fields: fields, launch: launch, baseFields: base)
    #expect(save.prompt == "New prompt" && save.enabled == false)
    #expect(save.schedule == nil && save.launch == nil && save.projectID == .absent)
    let requests = save.requests(task: "t-1")
    #expect(requests.count == 2)
    #expect(requests.first.map { $0.tag } == "update_scheduled_task")
    #expect(requests.last == .setScheduledTaskEnabled(.init(task: "t-1", enabled: false)))
  }

  @Test func theCatchUpWindowIsSentOnlyWhereItChanged() throws {
    let saved = try task(taskFields())
    let base = TaskFields(task: saved, workspace: "c-1", now: 0, zone: zone)
    var fields = base
    let launch = TaskLaunchRules.launch(saved: TaskLaunch(saved.launch), picked: nil, overrides: nil, fields: fields)
    #expect(TaskSave.changes(from: saved, fields: fields, launch: launch, baseFields: base).catchUpHours == nil)
    fields.catchUpHours = 168
    let save = TaskSave.changes(from: saved, fields: fields, launch: launch, baseFields: base)
    #expect(save.catchUpHours == 168 && !save.isEmpty)
    guard case .updateScheduledTask(let update)? = save.requests(task: "t-1").first else {
      Issue.record("not an update")
      return
    }
    #expect(update.catchUpHours == 168)
    fields.catchUpHours = 0
    #expect(TaskSave.changes(from: saved, fields: fields, launch: launch, baseFields: base).catchUpHours == nil)
  }

  @Test func aNewTaskLeavesTheCatchUpWindowOutUnlessOneIsPicked() throws {
    var fields = TaskFields(task: nil, workspace: "c-1", now: 0, zone: zone)
    fields.prompt = "go"
    let launch = TaskLaunchRules.launch(
      saved: nil, picked: AccountChoice(agent: "claude", account: nil), overrides: nil, fields: fields)
    guard case .createScheduledTask(let off)? = TaskSave.create(fields: fields, launch: launch) else {
      Issue.record("not a create")
      return
    }
    #expect(off.catchUpHours == nil)
    fields.catchUpHours = 24
    guard case .createScheduledTask(let on)? = TaskSave.create(fields: fields, launch: launch) else {
      Issue.record("not a create")
      return
    }
    #expect(on.catchUpHours == 24)
  }

  @Test func movingToAHubSessionSendsANullProject() throws {
    let saved = try task(taskFields(project: "p-1"))
    let base = TaskFields(task: saved, workspace: "c-1", now: 0, zone: zone)
    var fields = base
    fields.projectID = nil
    let launch = TaskLaunchRules.launch(saved: TaskLaunch(saved.launch), picked: nil, overrides: nil, fields: fields)
    let save = TaskSave.changes(from: saved, fields: fields, launch: launch, baseFields: base)
    #expect(save.projectID == .null)
    #expect(save.workspaceID == nil)
  }

  @Test func aNewTaskIsCreatedWholeAndOnUnlessTurnedOff() throws {
    var fields = TaskFields(task: nil, workspace: "c-1", now: 0, zone: zone)
    fields.prompt = "go"
    let launch = TaskLaunchRules.launch(
      saved: nil, picked: AccountChoice(agent: "claude", account: nil), overrides: nil, fields: fields)
    let on = try #require(TaskSave.create(fields: fields, launch: launch))
    guard case .createScheduledTask(let create) = on else { Issue.record("not a create"); return }
    #expect(create.enabled == nil && create.workspaceId == "c-1" && create.projectId == nil)
    #expect(create.launch?.agent == "claude" && create.launch?.account == .null)
    fields.enabled = false
    guard case .createScheduledTask(let off)? = TaskSave.create(fields: fields, launch: launch) else {
      Issue.record("not a create")
      return
    }
    #expect(off.enabled == false)
  }

  @Test func aSavedLaunchIsKeptUntilAPickerIsUsed() {
    let saved = TaskLaunch(agent: "codex", account: .absent, model: .value("gpt"), compatibility: ["x": true])
    var fields = TaskFields(task: nil, workspace: "c", now: 0, zone: zone)
    fields.name = " Named "
    let kept = TaskLaunchRules.launch(saved: saved, picked: nil, overrides: nil, fields: fields)
    #expect(kept.agent == "codex" && kept.account == .absent && kept.model == .value("gpt"))
    #expect(kept.title == "Named" && kept.boundTo == nil)
    var overrides = LaunchRules.Overrides()
    overrides.effort = .value("high")
    overrides.compatibility = ["x": nil, "y": false]
    let picked = TaskLaunchRules.launch(
      saved: saved, picked: AccountChoice(agent: "claude", account: "acc"), overrides: overrides, fields: fields)
    #expect(picked.agent == "claude" && picked.account == .value("acc"))
    #expect(picked.model == .absent && picked.effort == .value("high") && picked.compatibility == ["y": false])
  }

  @Test func thePickersStartFromTheSavedLaunch() {
    let picks = TaskLaunchRules.picks(TaskLaunch(agent: "codex", account: .value("a"), model: .null))
    #expect(picks.agent == "codex")
    #expect(picks.accounts["codex"] == .some("a"))
    #expect(picks.overrides["codex"]?.model == .null)
    #expect(TaskLaunchRules.picks(TaskLaunch()).agent == nil)
  }

  @Test func automaticIsALaunchThatNamesNeitherAnAgentNorAnAccount() {
    #expect(TaskLaunch(model: .value("m")).isAutomatic)
    #expect(!TaskLaunch(agent: "codex").isAutomatic)
    #expect(!TaskLaunch(account: .null).isAutomatic)
    #expect(!TaskLaunch(account: .value("a")).isAutomatic)
  }

  @Test func anAccountNamedAloneStartsThePickersOnItsAgent() throws {
    let accounts = [try account("a", agent: "codex")]
    let owned = TaskLaunchRules.picks(TaskLaunch(account: .value("a")), accounts: accounts, targetAgent: "claude")
    #expect(owned.agent == "codex" && owned.accounts["codex"] == .some("a"))
    // The default account is the target's default agent's.
    let shared = TaskLaunchRules.picks(TaskLaunch(account: .null), accounts: accounts, targetAgent: "claude")
    #expect(shared.agent == "claude" && shared.accounts["claude"] == .some(nil))
  }

  @Test func anAutomaticLaunchNamesNothingButWhatASavedAutomaticOneHeld() {
    var fields = TaskFields(task: nil, workspace: "c", now: 0, zone: zone)
    fields.projectID = "p"
    fields.boundTo = "s"
    var overrides = LaunchRules.Overrides()
    overrides.effort = .value("high")
    let choice = AccountChoice(agent: "claude", account: "acc")
    let named = TaskLaunch(agent: "codex", model: .value("gpt"), compatibility: ["x": true])
    let dropped = TaskLaunchRules.launch(
      saved: named, picked: choice, overrides: overrides, fields: fields, automatic: true)
    #expect(dropped == TaskLaunch(boundTo: "s"))
    let held = TaskLaunch(model: .value("m"), effort: .null, compatibility: ["x": true])
    let kept = TaskLaunchRules.launch(saved: held, picked: nil, overrides: nil, fields: fields, automatic: true)
    #expect(kept == TaskLaunch(model: .value("m"), effort: .null, compatibility: ["x": true], boundTo: "s"))
  }
}

@MainActor
struct TaskRequestTests {
  /// The echoing words, keeping each name in its own direction as the app's localizer does.
  private let words = RequestSentence.Words(
    shared: { key, arguments in ([key] + arguments.map { "\($0)" }).joined(separator: "|") },
    app: { key, arguments in ([key] + arguments.map { "\($0)" }).joined(separator: "|") },
    isolate: { "\u{2068}\($0)\u{2069}" })

  private func request(
    _ action: String, task: F.Fields? = nil, prompt: String? = nil, project: String? = nil, id: String = "q1",
    at: Int = 1
  ) throws -> ControlOutput.Event.SessionRequest {
    var fields: F.Fields = [
      "type": "session_request", "request_id": id, "session": "s-1", "action": action, "kind": "hub",
      "workspace": "c-1", "project": project.map { $0 as any Sendable } ?? NSNull(), "agent": "claude",
      "target": NSNull(), "owner": NSNull(),
      "reopened_owners": [String](), "account": NSNull(), "conversation": NSNull(), "branches": [String](),
      "compatibility": F.Fields(), "requested_at": at,
    ]
    if let task { fields["scheduled_task"] = task }
    if let prompt { fields["prompt"] = prompt }
    guard case .sessionRequest(let request) = try event(fields) else { throw CancellationError() }
    return request
  }

  @Test func aTaskRequestIsOfferedOnlyWithWhatItsActionNeeds() throws {
    let whole: F.Fields = [
      "launch": ["compatibility": F.Fields()] as F.Fields, "schedule": ["kind": "manual"] as F.Fields, "enabled": true,
    ]
    #expect(PromptStore.isOffered(try request("create_scheduled_task", task: whole, prompt: "go")))
    #expect(!PromptStore.isOffered(try request("create_scheduled_task", task: whole)))
    var biennial = whole
    biennial["schedule"] = ["kind": "biennial"] as F.Fields
    #expect(!PromptStore.isOffered(try request("create_scheduled_task", task: biennial, prompt: "go")))
    #expect(PromptStore.isOffered(try request("update_scheduled_task", task: ["task": "t-1"])))
    #expect(!PromptStore.isOffered(try request("update_scheduled_task", task: [:])))
    #expect(!PromptStore.isOffered(try request("set_scheduled_task_enabled", task: ["task": "t-1"])))
    #expect(PromptStore.isOffered(try request("set_scheduled_task_enabled", task: ["task": "t-1", "enabled": false])))
    #expect(PromptStore.isOffered(try request("delete_scheduled_task", task: ["task": "t-1"])))
    #expect(!PromptStore.isOffered(try request("run_scheduled_task")))
  }

  @Test func theTitleAndConfirmFollowTheAction() throws {
    let disable = try request("set_scheduled_task_enabled", task: ["task": "t", "enabled": false])
    #expect(TaskRequests.titleKey(disable) == "dialog.sessionRequest.disableTask.title")
    let run = try request("run_scheduled_task", task: ["task": "t"])
    #expect(TaskRequests.confirmKey(run) == "dialog.sessionRequest.runTask.confirm")
  }

  @Test func theSentenceNamesTheTaskAndWhereItStarts() throws {
    let store = DeviceStore()
    _ = store.apply(
      try JSONDecoder().decode(
        ControlOutput.Event.self,
        from: Data(
          F.snapshot(
            workspaces: [F.workspace(id: "c-1", name: "Ops")],
            projects: [F.project(id: "p-1", workspace: "c-1", name: "Web")]
          ).utf8)))
    let tasks = ScheduledTaskStore()
    tasks.apply(try listed([taskFields(id: "t-1", launch: ["title": "Nightly", "compatibility": F.Fields()])]))
    let delete = try request("delete_scheduled_task", task: ["task": "t-1"], project: "p-1")
    let sentence = TaskRequests.question(delete, store: store, tasks: tasks, words)
    #expect(sentence.hasPrefix("dialog.sessionRequest.question.deleteTask|"))
    // The requesting session, which the store does not hold, is named by its id, isolated too.
    #expect(sentence.contains("dialog.sessionRequest.requester.session|\u{2068}s-1\u{2069}|"))
    // Each name is kept in its own direction inside the sentence.
    #expect(
      sentence.contains(
        "|\u{2068}Nightly\u{2069}|dialog.sessionRequest.task.target.project|\u{2068}Web\u{2069}|\u{2068}Ops\u{2069}"))
    let unknown = try request("run_scheduled_task", task: ["task": "t-gone"])
    #expect(TaskRequests.question(unknown, store: store, tasks: tasks, words).contains("|\u{2068}t-gone\u{2069}|"))
    let create = try request(
      "create_scheduled_task",
      task: [
        "launch": ["compatibility": F.Fields()] as F.Fields, "schedule": ["kind": "manual"] as F.Fields,
        "enabled": true,
      ], prompt: "Check deps\nmore")
    #expect(TaskRequests.taskName(create, tasks: tasks) == "Check deps")
  }

  @Test func anUpdateNamesThePartsItChanges() throws {
    let tasks = ScheduledTaskStore()
    tasks.apply(try listed([taskFields(id: "t-1", workspace: "c-0")]))
    let update = try request(
      "update_scheduled_task", task: ["task": "t-1", "schedule": ["kind": "manual"] as F.Fields], prompt: "new")
    #expect(
      TaskRequests.changedParts(update, tasks: tasks) == [
        "dialog.sessionRequest.task.change.prompt", "dialog.sessionRequest.task.change.schedule",
        "dialog.sessionRequest.task.change.target",
      ])
    let run = try request("run_scheduled_task", task: ["task": "t-1"])
    #expect(TaskRequests.changedParts(run, tasks: tasks).isEmpty)
  }

  @Test func anEveryYearRequestIsOfferedAndNamesTheCatchUpWindowUnlessManualOnly() throws {
    let yearly: F.Fields = [
      "launch": ["compatibility": F.Fields()] as F.Fields, "enabled": true, "catch_up_hours": 72,
      "schedule": ["kind": "yearly", "month": 3, "day": 15, "time": ["hour": 9, "minute": 0] as F.Fields] as F.Fields,
    ]
    #expect(PromptStore.isOffered(try request("create_scheduled_task", task: yearly, prompt: "go")))
    let tasks = ScheduledTaskStore()
    tasks.apply(
      try listed([
        taskFields(id: "t-1"), taskFields(id: "t-2", schedule: ["kind": "daily", "time": ["hour": 8, "minute": 0]]),
      ]))
    // The existing task is Manual only: no window to change; one with a schedule of its own has one.
    let manual = try request("update_scheduled_task", task: ["task": "t-1", "catch_up_hours": 24])
    #expect(!TaskRequests.catchUpApplies(manual, tasks: tasks))
    #expect(TaskRequests.changedParts(manual, tasks: tasks).isEmpty)
    let daily = try request("update_scheduled_task", task: ["task": "t-2", "catch_up_hours": 24])
    #expect(TaskRequests.changedParts(daily, tasks: tasks) == ["dialog.sessionRequest.task.change.catchUp"])
    // A new schedule decides over the existing one.
    let moved = try request(
      "update_scheduled_task", task: ["task": "t-2", "catch_up_hours": 0, "schedule": ["kind": "manual"] as F.Fields])
    #expect(!TaskRequests.catchUpApplies(moved, tasks: tasks))
  }

  @Test func aTaskRequestWithAnUnknownScheduleOrNoTaskIdIsNotOffered() throws {
    let unknown: F.Fields = ["task": "t-1", "schedule": ["kind": "biennial"] as F.Fields]
    #expect(!PromptStore.isOffered(try request("update_scheduled_task", task: unknown)))
    let launchOnly: F.Fields = ["task": "t-1", "launch": ["compatibility": F.Fields()] as F.Fields]
    #expect(PromptStore.isOffered(try request("update_scheduled_task", task: launchOnly)))
    // An empty id names no task, as the desktop window reads it.
    for action in ["update_scheduled_task", "delete_scheduled_task", "run_scheduled_task"] {
      #expect(!PromptStore.isOffered(try request(action, task: ["task": ""])), "\(action)")
    }
    #expect(!PromptStore.isOffered(try request("set_scheduled_task_enabled", task: ["task": "", "enabled": true])))
  }

  @Test func aTaskRequestIsKeptInTheOrderItWasMadeAndForgottenWithItsSession() throws {
    let store = PromptStore()
    store.apply(.sessionRequest(try request("delete_scheduled_task", task: ["task": "t-1"], id: "q2", at: 20)))
    store.apply(.sessionRequest(try request("run_scheduled_task", task: ["task": "t-1"], id: "q1", at: 10)))
    // One that is not complete is not offered at all.
    store.apply(.sessionRequest(try request("delete_scheduled_task", id: "q3", at: 5)))
    #expect(store.sessionRequests.map(\.requestId) == ["q1", "q2"])
    store.apply(try event(["type": "session_deleted", "session": "s-1"]))
    #expect(store.sessionRequests.isEmpty)
  }

  @Test func theEnableAndDisableWordsFollowTheValueAsked() throws {
    let enable = try request("set_scheduled_task_enabled", task: ["task": "t", "enabled": true])
    #expect(TaskRequests.titleKey(enable) == "dialog.sessionRequest.enableTask.title")
    #expect(TaskRequests.confirmKey(enable) == "dialog.sessionRequest.enableTask.confirm")
    let create = try request(
      "create_scheduled_task",
      task: [
        "launch": ["compatibility": F.Fields()] as F.Fields, "schedule": ["kind": "manual"] as F.Fields,
        "enabled": true,
      ],
      prompt: "go")
    #expect(TaskRequests.titleKey(create) == "dialog.sessionRequest.createTask.title")
    let update = try request("update_scheduled_task", task: ["task": "t"])
    #expect(TaskRequests.titleKey(update) == "dialog.sessionRequest.updateTask.title")
    #expect(
      TaskRequests.confirmKey(try request("delete_scheduled_task", task: ["task": "t"])).hasSuffix("deleteTask.confirm")
    )
  }

  @Test func onlyTheFiveTaskActionsActOnATask() {
    for action in [
      ControlOutput.SessionRequestAction.createScheduledTask, .updateScheduledTask, .setScheduledTaskEnabled,
      .deleteScheduledTask, .runScheduledTask,
    ] {
      #expect(TaskRequests.isTaskAction(action))
    }
    for action in [
      ControlOutput.SessionRequestAction.start, .reopen, .resume, .resumeRecord, .claimBranches, .switch, .handoff,
      .unrecognized("x"),
    ] {
      #expect(!TaskRequests.isTaskAction(action))
    }
  }

  @Test func anUpdateNamesTheLaunchAndAMovedTargetOnlyWhereTheTaskIsHeld() throws {
    let tasks = ScheduledTaskStore()
    tasks.apply(try listed([taskFields(id: "t-1", workspace: "c-1")]))
    let launch: F.Fields = ["task": "t-1", "launch": ["compatibility": F.Fields()] as F.Fields]
    #expect(
      TaskRequests.changedParts(try request("update_scheduled_task", task: launch), tasks: tasks)
        == ["dialog.sessionRequest.task.change.launch"])
    // Moved to a project: the target changes.
    let moved = try request("update_scheduled_task", task: ["task": "t-1"], project: "p-1")
    #expect(TaskRequests.changedParts(moved, tasks: tasks) == ["dialog.sessionRequest.task.change.target"])
    // A task the store does not hold has nothing to compare with.
    let unknown = try request("update_scheduled_task", task: ["task": "t-gone"], project: "p-1")
    #expect(TaskRequests.changedParts(unknown, tasks: tasks).isEmpty)
  }
}

@MainActor
struct TaskSaveBoundaryTests {
  private let zone = TimeZone(identifier: "UTC")!

  @Test func aNewTaskStartsAtTheNextFullHourEvenRightOnTheHour() {
    let hour = ScheduleText.hour
    #expect(TaskFields(task: nil, workspace: "c", now: 10 * hour, zone: zone).runAt == 11 * hour)
    #expect(TaskFields(task: nil, workspace: "c", now: 10 * hour - 1, zone: zone).runAt == 10 * hour)
  }

  @Test func aOneOffMustBeStrictlyInTheFutureWhileItsTimeIsChanged() {
    var fields = TaskFields(task: nil, workspace: "c", now: 0, zone: zone)
    fields.prompt = "go"
    fields.kind = .once
    fields.runAt = 100
    #expect(fields.problems(now: 100, checkPast: true) == [.runAtPast])
    #expect(fields.problems(now: 99, checkPast: true).isEmpty)
  }

  @Test func aScheduleThatReadsTheSameIsNotSentAgain() throws {
    let saved = try task(taskFields(schedule: ["kind": "daily", "time": ["hour": 9, "minute": 0]]))
    let base = TaskFields(task: saved, workspace: "c-1", now: 0, zone: zone)
    // A field the daily schedule does not use makes no change to what the daemon holds.
    var fields = base
    fields.day = 17
    fields.minute = 45
    let launch = TaskLaunchRules.launch(saved: TaskLaunch(saved.launch), picked: nil, overrides: nil, fields: fields)
    #expect(TaskSave.changes(from: saved, fields: fields, launch: launch, baseFields: base).schedule == nil)
  }
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct ScheduledTaskRunNowTests {
  private func runRequests(_ link: ScriptedLink) -> [ControlInput.Request] {
    (link.current?.sent ?? []).filter { if case .runScheduledTask = $0.body { true } else { false } }
  }

  @Test func runNowIsNotAskedAgainWhileItsAnswerIsAwaited() async throws {
    let snapshot = F.snapshot()
    let link = ScriptedLink(deviceID: "d") { connection in connection.deliver(snapshot) }
    let client = DeviceClient(id: "d", name: "D", link: link, errors: ErrorCenter(), heartbeat: .idle)
    client.start()
    await eventually { client.state == .connected }
    let tasks = client.scheduledTasks

    let first = Task { try await tasks.runNow("t-1", client: client) }
    await eventually { runRequests(link).count == 1 }
    #expect(tasks.runsAsked == ["t-1"])
    // A second Run now while the first awaits its answer sends nothing and returns at once.
    try await tasks.runNow("t-1", client: client)
    await afterQueuedWork()
    #expect(runRequests(link).count == 1)

    let id = try #require(runRequests(link).first?.id)
    link.current?.deliver(F.ack(id: id))
    try await first.value
    #expect(tasks.runsAsked.isEmpty)

    // Once answered, Run now asks again.
    let again = Task { try await tasks.runNow("t-1", client: client) }
    await eventually { runRequests(link).count == 2 }
    link.current?.deliver(F.ack(id: try #require(runRequests(link).last?.id)))
    try await again.value
  }
}
