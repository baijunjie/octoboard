import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

/// The scheduled task form's draft: what it follows, keeps and saves while the saved task changes elsewhere.
@MainActor
@Suite struct TaskDraftTests {
  private let zone = TimeZone(identifier: "UTC")!

  private func task(
    prompt: String = "Check", schedule: F.Fields = ["kind": "daily", "time": ["hour": 9, "minute": 0]],
    launch: F.Fields = ["agent": "codex", "model": "gpt", "compatibility": F.Fields()], project: String? = nil,
    enabled: Bool = true, updatedAt: Int = 1
  ) throws -> ControlOutput.ScheduledTask {
    let fields: F.Fields = [
      "id": "t-1", "console_id": "c-1", "project_id": project.map { $0 as any Sendable } ?? NSNull(), "launch": launch,
      "prompt": prompt, "schedule": schedule, "enabled": enabled, "created_at": 1, "updated_at": updatedAt,
      "next_run_at": NSNull(),
      "last_run_at": NSNull(), "run_sessions": [String](),
      "auto_archive": false, "catch_up_hours": 0, "script_running": false,
    ]
    let frame = F.frame(["type": "scheduled_task_upserted", "task": fields])
    guard
      case .scheduledTaskUpserted(let upserted) = try JSONDecoder().decode(
        ControlOutput.Event.self, from: Data(frame.utf8))
    else { throw CancellationError() }
    return upserted.task
  }

  private func changes(_ draft: TaskDraft) throws -> TaskSave {
    _ = try #require(draft.saved)
    return draft.changes(nil)
  }

  @Test func anUneditedFormFollowsAChangeMadeElsewhere() throws {
    let draft = TaskDraft(task: try task(prompt: "old"), console: "c-1", zone: zone)
    #expect(!draft.dirty(nil))
    let newer = try task(prompt: "new", schedule: ["kind": "hourly", "minute": 30])
    draft.follow(newer, zone: zone, settled: nil)
    #expect(draft.saved == newer)
    #expect(draft.fields.prompt == "new")
    #expect(draft.fields.kind == .hourly && draft.fields.minute == 30)
    #expect(!draft.dirty(nil))
  }

  @Test func anEditedFormKeepsItsEditsAndSavesOnlyThem() throws {
    let draft = TaskDraft(task: try task(prompt: "old"), console: "c-1", zone: zone)
    draft.fields.prompt = "mine"
    #expect(draft.dirty(nil))
    let newer = try task(prompt: "old", schedule: ["kind": "hourly", "minute": 30])
    draft.follow(newer, zone: zone, settled: nil)
    // The edit stays, and the change made elsewhere stands: the save leaves the schedule alone.
    #expect(draft.fields.prompt == "mine")
    #expect(draft.saved == newer)
    let save = try changes(draft)
    #expect(save.prompt == "mine")
    #expect(save.schedule == nil && save.launch == nil && save.enabled == nil)
  }

  @Test func eachPartNotEditedFollowsWhileAnotherIsEdited() throws {
    let draft = TaskDraft(task: try task(prompt: "old"), console: "c-1", zone: zone)
    draft.fields.prompt = "mine"
    let newer = try task(prompt: "old", schedule: ["kind": "hourly", "minute": 30], enabled: false, updatedAt: 2)
    draft.follow(newer, zone: zone, settled: nil)
    // The schedule and being on were not edited here: the form shows them as the task now holds them.
    #expect(draft.fields.kind == .hourly && draft.fields.minute == 30 && !draft.fields.enabled)
    #expect(draft.fields.prompt == "mine")
    let save = try changes(draft)
    #expect(save.prompt == "mine" && save.schedule == nil && save.enabled == nil)
  }

  @Test func anEditedPartTheTaskComesToMatchFollowsItFromThenOn() throws {
    let draft = TaskDraft(task: try task(prompt: "old"), console: "c-1", zone: zone)
    draft.fields.prompt = "mine"
    draft.fields.enabled = false
    draft.follow(try task(prompt: "mine", updatedAt: 2), zone: zone, settled: nil)
    // The prompt the task now holds is the user's: it is no edit any more, and follows the next change.
    #expect(try changes(draft).prompt == nil)
    draft.follow(try task(prompt: "theirs", updatedAt: 3), zone: zone, settled: nil)
    #expect(draft.fields.prompt == "theirs" && !draft.fields.enabled)
    #expect(try changes(draft).enabled == false)
  }

  @Test func anEditedPartKeepsTheUsersValueOverAChangeElsewhere() throws {
    let draft = TaskDraft(task: try task(prompt: "old"), console: "c-1", zone: zone)
    draft.fields.prompt = "mine"
    draft.follow(try task(prompt: "theirs", updatedAt: 2), zone: zone, settled: nil)
    #expect(draft.fields.prompt == "mine")
    #expect(try changes(draft).prompt == "mine")
  }

  @Test func aNewTaskHasNoEditUntilAFieldOrPickerChanges() throws {
    let draft = TaskDraft(task: nil, console: "c-1", zone: zone)
    #expect(!draft.edited)
    draft.fields.name = "Nightly"
    #expect(draft.edited)
    draft.fields.name = ""
    draft.pickedIdentity = true
    #expect(draft.edited)
  }

  @Test func aChangeIsNotFollowedWhileSavingOrWhenThereIsNone() throws {
    let saved = try task(prompt: "old")
    let draft = TaskDraft(task: saved, console: "c-1", zone: zone)
    draft.follow(nil, zone: zone, settled: nil)
    draft.follow(saved, zone: zone, settled: nil)
    #expect(draft.saved == saved && draft.fields.prompt == "old")
    draft.busy = true
    draft.follow(try task(prompt: "new"), zone: zone, settled: nil)
    #expect(draft.saved == saved && draft.fields.prompt == "old")
  }

  @Test func revertingDropsEveryEditAndReadsTheTaskAfresh() throws {
    let draft = TaskDraft(task: try task(prompt: "old"), console: "c-1", zone: zone)
    draft.fields.prompt = "mine"
    draft.pickedIdentity = true
    draft.adjustedSettings = true
    draft.attempted = true
    draft.revert(zone: zone)
    #expect(draft.fields.prompt == "old")
    #expect(!draft.pickedIdentity && !draft.adjustedSettings && !draft.attempted)
    #expect(!draft.dirty(nil))
  }

  @Test func aSavedLaunchIsKeptAsSavedUntilAPickerIsUsed() throws {
    let saved = try task(launch: ["agent": "codex", "model": "gpt", "effort": NSNull(), "compatibility": ["x": true]])
    let draft = TaskDraft(task: saved, console: "c-1", zone: zone)
    // With no picker used the agent, the account left to the target, the model, the effort left to the agent and the
    // switches are what the task holds.
    let kept = draft.launch(nil)
    #expect(kept.agent == "codex" && kept.account == .absent)
    #expect(kept.model == .value("gpt") && kept.effort == .null && kept.compatibility == ["x": true])
    #expect(!draft.dirty(nil))
    // The pickers start from the saved launch.
    #expect(draft.picks.agent == "codex")
    #expect(draft.picks.overrides["codex"]?.model == .value("gpt"))
  }

  @Test func aNewTaskIsAlwaysSavedAndNamesNoLaunchOfItsOwn() throws {
    let draft = TaskDraft(task: nil, console: "c-1", zone: zone)
    #expect(draft.dirty(nil))
    #expect(draft.saved == nil)
    #expect(draft.fields.consoleID == "c-1" && draft.fields.projectID == nil)
    // With no settled picker there is nothing to save as the agent: the target's resolves at each run.
    #expect(draft.launch(nil).agent == nil)
  }

  @Test func aOneOffThatHasRunIsNotRefusedAsPastUnlessItsTimeIsChanged() throws {
    let saved = try task(schedule: ["kind": "once", "run_at": 1_000])
    let draft = TaskDraft(task: saved, console: "c-1", zone: zone)
    #expect(!draft.problems(now: 5_000).contains(.runAtPast))
    draft.fields.runAt = 2_000
    #expect(draft.problems(now: 5_000).contains(.runAtPast))
    draft.fields.runAt = 6_000
    #expect(!draft.problems(now: 5_000).contains(.runAtPast))
  }

  @Test func aRenameMadeElsewhereIsNotUndoneByAnEditOfAnotherPart() throws {
    let draft = TaskDraft(
      task: try task(launch: ["title": "Old", "agent": "codex", "compatibility": F.Fields()]), console: "c-1",
      zone: zone)
    draft.fields.prompt = "mine"
    draft.follow(
      try task(launch: ["title": "Renamed", "agent": "codex", "compatibility": F.Fields()], updatedAt: 2), zone: zone,
      settled: nil)
    let save = try changes(draft)
    #expect(save.prompt == "mine")
    // The name was not edited here: nothing of the launch is sent, so the rename stands.
    #expect(save.launch == nil)
  }

  @Test func anEditedNameIsSentWithTheOwnerAndSettingsAsTheyNowAre() throws {
    let draft = TaskDraft(
      task: try task(
        launch: ["title": "Old", "agent": "codex", "bound_to": "s-1", "compatibility": F.Fields()], project: "p-1"),
      console: "c-1", zone: zone)
    draft.fields.name = "Mine"
    draft.follow(
      try task(
        launch: ["title": "Old", "agent": "claude", "bound_to": "s-2", "compatibility": F.Fields()], project: "p-1",
        updatedAt: 2), zone: zone, settled: nil)
    let launch = try #require(try changes(draft).launch)
    #expect(launch.title == "Mine")
    #expect(launch.boundTo == "s-2" && launch.agent == "claude")
  }

  @Test func untouchedPickersShowTheLaunchNowSavedWhileTheFormHasEdits() throws {
    let draft = TaskDraft(task: try task(), console: "c-1", zone: zone)
    draft.fields.prompt = "mine"
    draft.follow(
      try task(launch: ["agent": "claude", "compatibility": F.Fields()], updatedAt: 2), zone: zone, settled: nil)
    #expect(draft.picks.agent == "claude")
    // Pickers the user used keep what they hold.
    draft.picks.pickAgent("codex")
    draft.pickedIdentity = true
    draft.take(try task(launch: ["agent": "grok", "compatibility": F.Fields()], updatedAt: 3), zone: zone)
    #expect(draft.picks.agent == "codex")
  }

  @Test func aPartlyRefusedSaveKeepsTheEditsOverTheTaskAsItNowIs() throws {
    let draft = TaskDraft(task: try task(prompt: "old"), console: "c-1", zone: zone)
    draft.fields.prompt = "mine"
    draft.fields.enabled = false
    // The update was stored, turning it off was refused: the form takes the stored task and keeps both edits.
    let stored = try task(prompt: "mine", updatedAt: 2)
    draft.take(stored, zone: zone)
    #expect(draft.saved == stored)
    #expect(draft.fields.prompt == "mine" && !draft.fields.enabled)
    // The stored prompt is no longer an edit; turning it off still is, and is all a save sends.
    let save = try changes(draft)
    #expect(save.prompt == nil && save.enabled == false)
    // Revert reads the task as it is now.
    draft.revert(to: stored, zone: zone)
    #expect(draft.fields.prompt == "mine" && draft.fields.enabled && !draft.dirty(nil))
  }

  @Test func theLaunchChoiceIsResolvedForTheFieldsTarget() throws {
    let store = DeviceStore()
    _ = store.apply(
      try JSONDecoder().decode(
        ControlOutput.Event.self,
        from: Data(
          F.snapshot(
            consoles: [F.console(id: "c-1", name: "Ops")], providers: [F.provider(id: "claude", label: "Claude")]
          ).utf8)))
    let draft = TaskDraft(task: nil, console: "c-1", zone: zone)
    let settled = draft.settled(store: store, now: 0, defaultName: "Default")
    #expect(settled.choice?.choice.agent == "claude")
    #expect(!settled.blocked)
    draft.fields.setConsole("gone")
    #expect(draft.settled(store: store, now: 0, defaultName: "Default").choice == nil)
  }
}
