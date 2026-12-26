import XCTest

/// A scheduled task's Run now and run history, and a session's standing notices with their dismissal, against a real
/// daemon beside a second client. Nothing here signs in or reaches a model: a run either ends at its script, or starts a
/// Codex session that stops at its folder-trust confirmation, which holds the task's prompt back and which no test
/// accepts; the session with the notices is given no prompt.
final class AcceptanceScheduledRunsUITests: AcceptanceTestCase {
  // MARK: Run now and run history

  /// The task is off and its schedule is a daily one, so what runs it is only ever Run now, which leaves both alone.
  @MainActor
  func testRunNowAndAnotherClientsRunShowWhatTheScriptCameTo() throws {
    let name = "Checks \(UUID().uuidString.prefix(6))"
    let task = try makeTask(
      name,
      [
        "schedule": ["kind": "daily", "time": ["hour": 9, "minute": 30]],
        "script": script(["kind": "inline", "text": "echo checked by the script; exit 3"]),
      ])
    let before = try record(ofTask: task)
    try open()
    openTask(name)
    tap("Run history")
    text("No runs yet").waitOrFail()

    tap("Run now: \(isolated(name))")
    let unmet = text("Condition not met, no session started").waitOrFail(60)
    text("The script exited with code 3").waitOrFail()
    text("No runs yet").waitGone()
    tap("Script output")
    text(containing: "checked by the script").waitOrFail()
    var runs = try taskRuns(task)
    XCTAssertEqual(runs.map(Run.init), [Run(trigger: "run_now", outcome: "condition_not_met")])
    XCTAssertTrue(runs[0]["due_at"] is NSNull, "A run asked for by hand has a due time")
    attach("Condition not met")

    // The open history follows a run the other client asks for.
    try peer.ask(
      "update_scheduled_task",
      ["task": task, "script": script(["kind": "file", "path": host.fixture("no-such-script"), "args": [String]()])])
    try peer.ask("run_scheduled_task", ["task": task])
    let failed = button(startingWith: "Could not start a session").waitOrFail(60)
    XCTAssertLessThan(failed.frame.minY, unmet.frame.minY, "The latest run is not the first one listed")
    failed.tap()
    text(containing: "The script could not be started, so no session was started").waitOrFail()
    attach("Could not start")
    runs = try taskRuns(task)
    XCTAssertEqual(
      runs.map(Run.init),
      [Run(trigger: "run_now", outcome: "failed"), Run(trigger: "run_now", outcome: "condition_not_met")])
    XCTAssertEqual((runs[0]["outcome"] as? DaemonPeer.Record)?["code"] as? String, "script_could_not_start")

    let after = try record(ofTask: task)
    for field in ["schedule", "enabled", "next_run_at"] {
      XCTAssertEqual(after[field] as? NSObject, before[field] as? NSObject, "Run now changed the task's \(field)")
    }
    XCTAssertEqual(after["last_run_at"] as? Int, runs[0]["ran_at"] as? Int)
    XCTAssertTrue(sessions().isEmpty, "A run that ended at its script started a session")
  }

  @MainActor
  func testRunNowStartsASessionThatTheRunHistoryOpens() throws {
    let name = "Review \(UUID().uuidString.prefix(6))"
    // The daemon makes a new repository there, which Codex was never told to trust.
    let project = try addProject("runs-\(UUID().uuidString.prefix(8).lowercased())", name: "Untrusted")
    let task = try makeTask(name, ["project_id": project, "schedule": ["kind": "manual"]])
    try open()
    homeTab("Scheduled tasks").waitOrFail().tap()
    menu(on: button(startingWith: name))
    tapMenuItem("Run now")

    // The daemon's prompts wait until the Sessions tab is shown; elsewhere its badge tells of the wait.
    let tab = homeTab("Sessions")
    eventually("The Sessions tab does not say that a session waits", timeout: 60) {
      "\(tab.label) \(tab.value as? String ?? "")".contains("Waiting for you")
    }
    tab.tap()
    let trust = app.navigationBars["Trust this folder?"].waitOrFail(20)
    tapSheetAction("Not now", in: "Trust this folder?")
    trust.waitGone()
    let session = try XCTUnwrap(sessions().first)
    XCTAssertEqual(sessions().count, 1)
    XCTAssertEqual(session["project_id"] as? String, project)
    let id = try XCTUnwrap(session["id"] as? String)
    eventually("The session does not wait at the trust confirmation") {
      self.peer.record("sessions", id)?["status"] as? String == "waiting_user"
    }

    openTask(name)
    tap("Run history")
    let started = button(startingWith: "Started ").waitOrFail(30)
    XCTAssertTrue(started.label.contains(name), "The run names another session: \(started.label)")
    let runs = try taskRuns(task)
    XCTAssertEqual(runs.map(Run.init), [Run(trigger: "run_now", outcome: "started")])
    XCTAssertEqual((runs.first?["outcome"] as? DaemonPeer.Record)?["session"] as? String, id)
    attach("Started a session")
    started.tap()
    app.navigationBars.matching(NSPredicate(format: "identifier CONTAINS %@", name)).firstMatch.waitOrFail(20)
    terminal.waitOrFail()
    XCTAssertEqual(peer.record("sessions", id)?["status"] as? String, "waiting_user", "The prompt was let through")
  }

  // MARK: Standing notices

  /// Two notices of one launch, both from the project's Claude Code agents, which the session's Claude compatibility
  /// gives Codex: one asks for a model Codex has none for, the other has the name of a role of Codex's own.
  @MainActor
  func testStandingNoticesAreListedAndDismissedInThisAppAlone() throws {
    // Within the trusted repository, so Codex starts at its composer, in a directory that repository ignores.
    let directory = "library/build/notices-\(UUID().uuidString.prefix(8).lowercased())"
    let agents = URL(fileURLWithPath: host.fixture("\(directory)/.claude/agents"))
    try FileManager.default.createDirectory(at: agents, withIntermediateDirectories: true)
    for (name, model) in [("reviewer", "no-such-model"), ("explorer", "inherit")] {
      let definition = "---\nname: \(name)\ndescription: An acceptance fixture\nmodel: \(model)\n---\nDo nothing.\n"
      try Data(definition.utf8).write(to: agents.appendingPathComponent("\(name).md"))
    }
    let project = try addProject(directory, name: "With agents")
    let opened = try peer.ask(
      "open_session",
      [
        "workspace_id": workspaceID, "project_id": project, "agent": "codex", "title": "Has notices",
        "compatibility": ["claude_compatibility": true],
      ])
    let session = try XCTUnwrap((opened["session"] as? DaemonPeer.Record)?["id"] as? String)
    waitUntilIdle(session)
    let standing = standingNotices(session)
    XCTAssertEqual(standing.compactMap { $0["code"] as? String }, ["agent_models_unmatched", "items_skipped"])

    // The banner counts them, and the list holds both.
    try open(session: session)
    let count = text("2 items to note").waitOrFail(30)
    attach("Two notices")
    tap("All")
    for part in ["explorer", "already has one with this name", "reviewer (no-such-model)"] {
      words(part).waitOrFail()
    }
    attach("Both notices")
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9)).tap()
    words("already has one with this name").waitGone()

    // They are dismissed together.
    let dismiss = button("Dismiss all")
    dismiss.waitOrFail().tap()
    count.waitGone()
    dismiss.waitGone()
    XCTAssertFalse(button("Dismiss").exists, "A notice was left")
    dismiss.staysAbsent("A dismissed notice came back")
    terminal.waitOrFail()
    XCTAssertEqual(
      standingNotices(session) as NSArray, standing as NSArray, "The dismissal reached the other client")

    // Dismissed only for as long as the app runs, while the condition stands.
    try open(session: session, reset: false)
    count.waitOrFail(30)
  }

  // MARK: The daemon

  private struct Run: Equatable {
    var trigger: String?
    var outcome: String?

    init(trigger: String, outcome: String) { (self.trigger, self.outcome) = (trigger, outcome) }

    init(_ run: DaemonPeer.Record) {
      trigger = run["trigger"] as? String
      outcome = (run["outcome"] as? DaemonPeer.Record)?["kind"] as? String
    }
  }

  /// Adds a Codex task to the test's workspace, turned off, and returns its ID. It goes with the workspace.
  private func makeTask(_ name: String, _ fields: DaemonPeer.Record) throws -> String {
    let task: DaemonPeer.Record = [
      "workspace_id": workspaceID, "prompt": "Reply with the word ready.", "enabled": false,
      "launch": ["title": name, "agent": "codex", "compatibility": [String: Bool]()] as DaemonPeer.Record,
    ]
    let saved = try peer.ask("create_scheduled_task", task.merging(fields) { $1 })["task"] as? DaemonPeer.Record
    return try XCTUnwrap(saved?["id"] as? String)
  }

  /// A script step whose session starts only after the exit code 0.
  private func script(_ source: DaemonPeer.Record) -> DaemonPeer.Record {
    ["source": source, "condition": "exit_code_zero", "timeout_seconds": 60]
  }

  private func record(ofTask id: String) throws -> DaemonPeer.Record {
    let tasks = try peer.ask("list_scheduled_tasks")["tasks"] as? [DaemonPeer.Record]
    return try XCTUnwrap(tasks?.first { $0["id"] as? String == id })
  }

  /// The runs of the task `id`, most recent first.
  private func taskRuns(_ id: String) throws -> [DaemonPeer.Record] {
    try XCTUnwrap(try peer.ask("list_scheduled_task_runs", ["task": id])["runs"] as? [DaemonPeer.Record])
  }

  private func sessions() -> [DaemonPeer.Record] {
    peer.all("sessions").filter { $0["workspace_id"] as? String == workspaceID }
  }

  private func standingNotices(_ session: String) -> [DaemonPeer.Record] {
    peer.record("sessions", session)?["standing_notices"] as? [DaemonPeer.Record] ?? []
  }

  // MARK: The app

  @MainActor
  private func openTask(_ name: String) {
    homeTab("Scheduled tasks").waitOrFail().tap()
    button(startingWith: name).waitOrFail().tap()
  }

  /// The element whose label holds `part`, of whatever kind: an entry of the notices' list is read as one element.
  @MainActor
  private func words(_ part: String) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch
  }
}
