import XCTest

/// Opening a session with its launch settings and acting on one, against a real daemon and the real Codex CLI, each
/// result compared with what a second client reads. The CLI has no login, so nothing here sends a message or makes the
/// daemon write one into a session: a conversation is one the test wrote into the scratch home, and a session is bound
/// to another as it is opened, which tells neither.
final class AcceptanceSessionActionsUITests: AcceptanceTestCase {
  // MARK: Opening

  @MainActor
  func testOpensAProjectSessionWithTheSettingsPicked() throws {
    let project = try addProject("library", name: "Launch settings")
    let lead = try openSession("Lead")
    waitUntilIdle(lead)
    let model = try modelToPick()
    try open()
    openProjectSessionForm(project)
    replaceText(in: field("Name prefix"), with: "Made in the app\n")
    pick("Lead｜\(workspace)", in: "Report to")
    reveal(button("Advanced"))
    tap("Advanced")
    pick(model.name, in: "Model")
    pick(model.effort, in: "Reasoning effort")
    pick("On", in: "Claude compatibility")
    attach("Launch settings")
    tapSheetAction("Open", in: "Open session")
    app.navigationBars["Open session"].waitGone(30)
    terminal.waitOrFail(30)

    let opened = try peer.first("sessions") {
      $0["project_id"] as? String == project && $0["title"] as? String == "Made in the app"
    }
    XCTAssertEqual(opened["agent"] as? String, "codex")
    XCTAssertNil(opened["account_id"] as? String, "The session is not on the default account")
    XCTAssertEqual(opened["bound_to"] as? String, lead)
    XCTAssertEqual(opened["model"] as? String, model.id)
    XCTAssertEqual(opened["effort"] as? String, model.effort)
    XCTAssertEqual(opened["compatibility"] as? [String: Bool], ["claude_compatibility": true])
    waitUntilIdle(try XCTUnwrap(opened["id"] as? String))
  }

  @MainActor
  func testResumesAConversationByItsSessionID() throws {
    let project = try addProject("library", name: "Resumed by ID")
    let conversation = try writeConversation()
    try open()
    askToResume(conversation.id, project)
    text(containing: "Found a record on \(isolated("Codex"))").waitOrFail(20)
    replaceText(in: field("Name prefix"), with: "Continued\n")
    attach("A conversation found by its ID")
    tapSheetAction("Open", in: "Open session")
    app.navigationBars["Open session"].waitGone(30)
    terminal.waitOrFail(30)

    let opened = try peer.first("sessions") { $0["agent_session_id"] as? String == conversation.id }
    let session = try XCTUnwrap(opened["id"] as? String)
    XCTAssertEqual(opened["title"] as? String, "Continued")
    XCTAssertEqual(opened["project_id"] as? String, project)
    XCTAssertEqual(opened["has_conversation"] as? Bool, true)
    waitUntilIdle(session)
    eventually("The CLI does not show the conversation", timeout: 30) { self.screen.contains(Self.reply) }
    XCTAssertTrue(peer.notices(session, code: "conversation_record_not_found").isEmpty)

    // The conversation is a running session's now, so the same ID only leads to it.
    backToSessions()
    askToResume(conversation.id, project)
    text(containing: "Found running session").waitOrFail(20)
    tapSheetAction("Go to session", in: "Open session")
    app.navigationBars["Open session"].waitGone()
    terminal.waitOrFail(30)
    XCTAssertEqual(peer.all("sessions").filter { $0["agent_session_id"] as? String == conversation.id }.count, 1)
  }

  // MARK: The session's menu

  @MainActor
  func testRenamesPinsLocksAndDeletesFromTheMenu() throws {
    let project = try addProject("library", name: "Session menu")
    let session = try openSession("To rename", project: project)
    waitUntilIdle(session)
    try open()

    menu(on: row("To rename"))
    tapMenuItem("Rename")
    app.navigationBars["Rename session"].waitOrFail()
    replaceText(in: field("Name prefix"), with: "Renamed in the app")
    tapSheetAction("Save", in: "Rename session")
    app.navigationBars["Rename session"].waitGone(20)
    let renamed = row("Renamed in the app").waitOrFail()
    row("To rename").waitGone()
    expect("Renamed in the app", of: "title", in: session)

    menu(on: renamed)
    tapMenuItem("Pin")
    expect(true, of: "pinned", in: session)
    eventually("The row is not marked as pinned") { renamed.value as? String == "Pinned" }
    menu(on: renamed)
    tapMenuItem("Lock")
    expect(true, of: "locked", in: session)
    eventually("The row is not marked as locked") { renamed.value as? String == "Locked, Pinned" }

    menu(on: renamed)
    XCTAssertFalse(button(startingWith: "Delete").waitOrFail().isEnabled, "A locked session can be deleted")
    tapMenuItem("Unlock")
    expect(false, of: "locked", in: session)
    eventually("The row is still marked as locked") { renamed.value as? String == "Pinned" }
    menu(on: renamed)
    tapMenuItem("Unpin")
    expect(false, of: "pinned", in: session)

    // A session nothing was said in is deleted at once.
    menu(on: renamed)
    tapMenuItem("Delete")
    renamed.waitGone()
    eventually("The daemon still has the session") { self.peer.record("sessions", session) == nil }
  }

  /// Binding a session tells its new owner in a message, which starts a turn, so only what Bind to offers is checked.
  /// Unbinding tells nobody while neither session runs.
  @MainActor
  func testOffersOwnersAndUnbinds() throws {
    let project = try addProject("library", name: "Bound sessions")
    let lead = try openSession("Lead")
    let ended = try openSession("Ended")
    let free = try openSession("Reports to nobody", project: project)
    for session in [lead, ended, free] { waitUntilIdle(session) }
    let bound = try openSession("Reports to Lead", project: project, adding: ["bound_to": lead])
    waitUntilIdle(bound)
    quit(ended)
    try open()

    menu(on: row("Reports to nobody"))
    XCTAssertFalse(button("Unbind").exists, "A session without an owner can be unbound")
    tapMenuItem("Bind to")
    let picker = app.navigationBars["Bind session"].waitOrFail()
    app.searchFields.firstMatch.waitOrFail()
    let owner = { (title: String) in
      let name = "\(self.isolated(title))｜\(self.isolated(self.workspace))"
      return self.button(startingWith: "\(self.isolated(name)), ")
    }
    XCTAssertTrue(owner("Lead").waitOrFail().isEnabled)
    XCTAssertTrue(owner("Lead").label.contains("Codex"))
    XCTAssertFalse(owner("Ended").exists, "A session that is not running is offered as an owner")
    attach("Owners offered")
    tap("Cancel")
    picker.waitGone()

    // The owner goes first: a running one would be told that its session ended.
    for session in [lead, bound] { quit(session) }
    try open(reset: false)
    let child = row("Reports to Lead").waitOrFail()
    XCTAssertTrue(child.label.contains("Bound to"), child.label)
    menu(on: child)
    XCTAssertFalse(button("Bind to").exists, "A bound session can be bound again")
    tapMenuItem("Unbind")
    let question = text(containing: "will no longer report to").waitOrFail()
    frontButton("Unbind").tap()
    question.waitGone(20)
    eventually("The daemon still has the session bound") {
      self.peer.record("sessions", bound).map { $0["bound_to"] as? String == nil } == true
    }
    eventually("The row still names an owner") { !child.label.contains("Bound to") }
    for session in [bound, lead] { expect("interrupted", of: "status", in: session) }
  }

  @MainActor
  func testChangesTheModelEffortAndCompatibility() throws {
    let project = try addProject("library", name: "Model change")
    let session = try openSession("To change", project: project)
    waitUntilIdle(session)
    let model = try modelToPick()
    try open()
    menu(on: row("To change"))
    tapMenuItem("Change model")
    let bar = app.navigationBars["Change model"].waitOrFail()
    XCTAssertFalse(bar.buttons["Change model"].waitOrFail().isEnabled, "Nothing was changed yet")
    pick(model.name, in: "Model")
    pick(model.effort, in: "Reasoning effort")
    pick("Off", in: "Claude compatibility")
    attach("Change model")
    tapSheetAction("Change model", in: "Change model")
    bar.waitGone(60)
    expect(model.id, of: "model", in: session)
    expect(model.effort, of: "effort", in: session)
    expect(["claude_compatibility": false], of: "compatibility", in: session)
    waitUntilIdle(session)
  }

  // MARK: Archiving

  /// The sheet names what the archive takes along, one bound session and none of the others, and its choices reach the
  /// process each stands for, in both sessions.
  @MainActor
  func testArchivesWithItsBoundSessionAndTheProcessChoices() throws {
    let project = try addProject("library", name: "Archived with processes")
    addTeardownBlock {
      let left = try self.trees(["project_id": project]).compactMap { $0["id"] as? String }
      if !left.isEmpty { try self.peer.ask("stop_processes", ["ids": left]) }
    }
    let parent = try openSession("Runs processes", project: project)
    waitUntilIdle(parent)
    let child = try openSession("Reports to it", project: project, adding: ["bound_to": parent])
    let other = try openSession("On its own", project: project)
    for session in [child, other] { waitUntilIdle(session) }
    let (kept, stopped, ofChild) = ("/bin/sleep 4341", "/bin/sleep 4342", "/bin/sleep 4343")
    try start([4341, 4342], in: parent)
    try start([4343], in: child)
    // An archive asks only about what has run for 30 seconds.
    var trees: [String: DaemonPeer.Record] = [:]
    eventually("The daemon does not list the processes for an archive", timeout: 60) {
      let fields: DaemonPeer.Record = ["sessions": [parent, child], "processes": true]
      let found = (try? self.peer.ask("inspect_session_branches", fields))?["processes"] as? [DaemonPeer.Record]
      trees = Dictionary((found ?? []).map { ($0["command"] as? String ?? "", $0) }) { $1 }
      return Set(trees.keys) == [kept, stopped, ofChild]
    }
    XCTAssertEqual(trees.mapValues { $0["session_id"] as? String }, [kept: parent, stopped: parent, ofChild: child])
    let pids = try trees.mapValues { try pid(of: $0) }

    try open()
    menu(on: row("Runs processes"))
    tapMenuItem("Archive")
    app.navigationBars["Archive session"].waitOrFail()
    let subject = NSPredicate(format: "label BEGINSWITH %@ AND label ENDSWITH %@", "The session ", " will be archived.")
    let sheet = app.collectionViews.containing(subject).firstMatch.waitOrFail()
    XCTAssertTrue(sheet.staticTexts.matching(subject).firstMatch.label.contains(isolated("Runs processes")))
    text("Archived with it (1)").waitOrFail()
    let named = { (title: String) in
      sheet.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "\(self.isolated(title))｜")).count
    }
    XCTAssertEqual(named("Reports to it"), 1, "The bound session is not listed once")
    XCTAssertEqual(named("On its own"), 0, "A session that is not bound is listed")

    reveal(text("Selected processes will be stopped. Uncheck any to keep them running."))
    let choice = { (command: String) in
      sheet.switches.matching(NSPredicate(format: "label CONTAINS %@", command)).firstMatch
    }
    for command in [kept, stopped, ofChild] {
      reveal(choice(command))
      XCTAssertEqual(choice(command).value as? String, "1", "\(command) is not to be stopped at first")
    }
    for _ in 0..<4 where !(choice(kept).exists && choice(kept).isHittable) { sheet.swipeDown(velocity: .slow) }
    let nested = choice(kept).switches.firstMatch
    (nested.exists ? nested : choice(kept)).tap()
    eventually("The process is not to be kept") { choice(kept).value as? String == "0" }
    for command in [stopped, ofChild] {
      reveal(choice(command))
      XCTAssertEqual(choice(command).value as? String, "1", "Keeping \(kept) changed the choice for \(command)")
    }
    attach("Process choices")
    tapSheetAction("Archive", in: "Archive session")
    app.navigationBars["Archive session"].waitGone(30)
    for title in ["Runs processes", "Reports to it"] { row(title).waitGone(20) }
    for session in [parent, child] { expect("archived", of: "status", in: session) }
    expect("idle", of: "status", in: other)
    row("On its own").waitOrFail()

    // Its own process ID says whether each was stopped: one the daemon merely lost sight of would leave its list too.
    eventually("The processes not kept still run", timeout: 30) {
      [stopped, ofChild].allSatisfy { !self.isRunning(pids[$0]) }
    }
    XCTAssertTrue(isRunning(pids[kept]), "The process to keep was stopped")
    eventually("The processes left are not the one kept") {
      let left = (try? self.trees(["project_id": project])) ?? []
      return left.map { $0["id"] as? String } == [trees[kept]?["id"] as? String] && left[0]["kept"] as? Bool == true
    }
  }

  @MainActor
  func testAnArchivedConversationShowsItsHistoryReopensAndIsDeleted() throws {
    let project = try addProject("library", name: "Archived history")
    let conversation = try writeConversation()
    let resumed = ["resume_agent_session_id": conversation.id]
    let session = try openSession("With a history", project: project, adding: resumed)
    waitUntilIdle(session)
    try open()
    menu(on: row("With a history"))
    tapMenuItem("Archive")
    row("With a history").waitGone(20)
    expect("archived", of: "status", in: session)

    projectAction("View archive", project)
    app.navigationBars["Archived sessions"].waitOrFail()
    button(containing: "With a history").waitOrFail().tap()
    text("Session history").waitOrFail()
    for said in [Self.prompt, Self.reply] { element(containing: said).waitOrFail(20) }
    text("This session is archived").waitOrFail()
    XCTAssertFalse(terminal.exists, "An archived session shows its terminal")
    XCTAssertFalse(composer.exists, "An archived session takes messages")
    attach("Archived history")

    tap("Reopen")
    terminal.waitOrFail(30)
    waitUntilIdle(session)
    eventually("The CLI does not show the conversation", timeout: 30) { self.screen.contains(Self.reply) }
    XCTAssertEqual(peer.record("sessions", session)?["agent_session_id"] as? String, conversation.id)

    // Archived by another client, the session on screen turns into its history.
    try archive(session)
    text("This session is archived").waitOrFail()
    try open(reset: false)
    projectAction("View archive", project)
    button(containing: "With a history").waitOrFail().swipeLeft()
    button(startingWith: "Delete session ").waitOrFail().tap()
    app.navigationBars["Delete session"].waitOrFail()
    let records = app.switches["Also move the agent's own session records to the Trash"].firstMatch.waitOrFail()
    XCTAssertEqual(records.value as? String, "0")
    tapSheetAction("Delete", in: "Delete session")
    button(containing: "With a history").waitGone()
    eventually("The daemon still has the session") { self.peer.record("sessions", session) == nil }
    XCTAssertTrue(FileManager.default.fileExists(atPath: conversation.file), "The agent's record was removed")
  }

  // MARK: An interrupted session

  /// What the CLI leaves on its screen as it exits is its own, so the preview is compared with what a second client
  /// that attaches afterwards is given.
  @MainActor
  func testAnInterruptedSessionShowsItsPreviewAndResumes() throws {
    let project = try addProject("library", name: "Interrupted preview")
    let conversation = try writeConversation()
    let resumed = ["resume_agent_session_id": conversation.id]
    let session = try openSession("Interrupted", project: project, adding: resumed)
    waitUntilIdle(session)
    try open(session: session)
    terminal.waitOrFail(30)
    // The session reads idle before the CLI has loaded the conversation, when it takes no command yet.
    eventually("The CLI does not show the conversation", timeout: 30) { self.screen.contains(Self.reply) }
    // Selecting an interrupted session resumes it, so the CLI ends while the app shows the session.
    quit(session)
    text("Not running").waitOrFail()
    let resume = button("Resume").waitOrFail()
    eventually("The terminal shows no preview") { self.longestWord != nil }
    let word = try XCTUnwrap(longestWord)
    let other = attachPeer(session)
    eventually("Another client's preview does not hold \(word)") { other.text.contains(word) }
    attach("Interrupted session")
    expect("interrupted", of: "status", in: session)

    resume.tap()
    waitUntilIdle(session)
    text("Not running").waitGone()
    composer.waitOrFail(30)
    eventually("The CLI does not show the conversation", timeout: 30) { self.screen.contains(Self.reply) }
    XCTAssertEqual(peer.record("sessions", session)?["agent_session_id"] as? String, conversation.id)
  }

  /// The longest run of letters on the terminal's screen, nil while it is blank.
  @MainActor
  private var longestWord: String? {
    (terminal.value as? String ?? "").components(separatedBy: CharacterSet.letters.inverted)
      .filter { $0.count > 3 }.max { $0.count < $1.count }
  }

  // MARK: Setting up

  /// Opens a session of Codex in `project` through the second client, with `extra` in the request.
  private func openSession(_ title: String, project: String, adding extra: DaemonPeer.Record) throws -> String {
    let fields: DaemonPeer.Record = [
      "workspace_id": workspaceID, "project_id": project, "agent": "codex", "title": title,
    ]
    let session = try peer.ask("open_session", fields.merging(extra) { $1 })["session"] as? DaemonPeer.Record
    return try XCTUnwrap(session?["id"] as? String)
  }

  private static let prompt = "Which fruit is kept"
  private static let reply = "Tangerines"

  /// Writes a conversation of one turn into the records of the scratch home's Codex, as the CLI records one, and
  /// returns its ID and file. It took place in `library`. Codex 0.180.0 refuses to continue a record without its model
  /// provider, and shows no messages of one without the history mode and the ordinals that mode calls for.
  private func writeConversation() throws -> (id: String, file: String) {
    let id = UUID().uuidString.lowercased()
    let turn = UUID().uuidString.lowercased()
    let at = "2026-12-01T09:00:00.000Z"
    let message = { (role: String, kind: String, text: String) -> DaemonPeer.Record in
      ["type": "message", "role": role, "content": [["type": kind, "text": text]]]
    }
    let completed = { (item: DaemonPeer.Record) -> DaemonPeer.Record in
      [
        "type": "item_completed", "thread_id": id, "turn_id": turn, "item": item,
        "started_at_ms": 1_796_115_600_000, "completed_at_ms": 1_796_115_600_000,
      ]
    }
    let meta: DaemonPeer.Record = [
      "id": id, "timestamp": at, "cwd": host.fixture("library"), "originator": "codex-tui", "cli_version": "0.180.0",
      "source": "cli", "model_provider": "openai", "history_mode": "paginated",
    ]
    let asked: DaemonPeer.Record = [
      "type": "UserMessage", "id": UUID().uuidString.lowercased(),
      "content": [["type": "text", "text": Self.prompt, "text_elements": [String]()] as DaemonPeer.Record],
    ]
    let answered: DaemonPeer.Record = [
      "type": "AgentMessage", "id": UUID().uuidString.lowercased(),
      "content": [["type": "Text", "text": Self.reply]], "phase": "final_answer",
    ]
    let lines: [(String, DaemonPeer.Record)] = [
      ("session_meta", meta),
      ("event_msg", ["type": "task_started", "turn_id": turn, "started_at": 1_796_115_600]),
      ("response_item", message("user", "input_text", Self.prompt)),
      ("event_msg", completed(asked)),
      ("response_item", message("assistant", "output_text", Self.reply)),
      ("event_msg", completed(answered)),
      ("event_msg", ["type": "task_complete", "turn_id": turn, "last_agent_message": Self.reply]),
    ]
    var data = Data()
    for (ordinal, (type, payload)) in lines.enumerated() {
      let line: DaemonPeer.Record = ["timestamp": at, "ordinal": ordinal, "type": type, "payload": payload]
      data += try JSONSerialization.data(withJSONObject: line)
      data += Data("\n".utf8)
    }
    let folder = "\(host.home)/.codex/sessions/2026/12/01"
    try FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
    let file = "\(folder)/rollout-2026-12-01T09-00-00-\(id).jsonl"
    try data.write(to: URL(fileURLWithPath: file), options: .withoutOverwriting)
    return (id, file)
  }

  /// A model the scratch CLI offers other than the one it would use anyway, with one of its reasoning efforts.
  private func modelToPick() throws -> (id: String, name: String, effort: String) {
    let reply = try peer.ask("list_agent_models", ["agent": "codex"])
    let models = (reply["models"] as? [DaemonPeer.Record] ?? []).filter {
      $0["available"] as? Bool != false && $0["id"] as? String != reply["default_model"] as? String
        && !($0["efforts"] as? [String] ?? []).isEmpty
    }
    let reason = reply["unavailable"] ?? "no reason given"
    let model = try XCTUnwrap(models.first, "The CLI offers no other model: \(reason)")
    let efforts = model["efforts"] as? [String] ?? []
    return (
      try XCTUnwrap(model["id"] as? String), try XCTUnwrap(model["name"] as? String), try XCTUnwrap(efforts.last)
    )
  }

  /// Ends the CLI of `session` through the second client, which leaves the session interrupted.
  @MainActor
  private func quit(_ session: String) {
    let terminal = attachPeer(session)
    terminal.type("/quit")
    eventually("The CLI does not show the command") { terminal.text.contains("/quit") }
    // Codex takes an Enter right behind other keys for a line break in pasted text.
    Thread.sleep(forTimeInterval: 1)
    terminal.type("\r")
    eventually("The session's CLI did not end", timeout: 30) {
      self.peer.record("sessions", session)?["status"] as? String == "interrupted"
    }
  }

  /// Has the CLI of `session` leave a `sleep` of each of `seconds` running. Its shell stays for a few seconds more, as
  /// the daemon attributes a background program only when it sees it before its shell exits.
  @MainActor
  private func start(_ seconds: [Int], in session: String) throws {
    let terminal = attachPeer(session)
    let background = seconds.map { "/usr/bin/nohup /bin/sleep \($0) >/dev/null 2>&1 &" }.joined(separator: " ")
    terminal.type("!")
    eventually("The CLI does not take a shell command") { terminal.text.contains("Shell mode") }
    terminal.type("\(background) /bin/sleep 5; echo started-$((40 + 2))")
    eventually("The CLI does not show the command") { terminal.text.contains("started-") }
    terminal.type("\r")
    eventually("The command did not end", timeout: 30) { terminal.text.contains("started-42") }
  }

  private func trees(_ owner: DaemonPeer.Record) throws -> [DaemonPeer.Record] {
    try peer.ask("list_processes", owner)["trees"] as? [DaemonPeer.Record] ?? []
  }

  /// The ID of the top process of `tree`, whose own ID starts with it.
  private func pid(of tree: DaemonPeer.Record) throws -> pid_t {
    let id = try XCTUnwrap(tree["id"] as? String)
    return try XCTUnwrap(pid_t(id.prefix { $0 != ":" }), "Not a process's ID: \(id)")
  }

  /// Whether the Mac still runs the process, which the test's own process asks without touching it.
  private func isRunning(_ pid: pid_t?) -> Bool { pid.map { kill($0, 0) == 0 } ?? false }

  /// Waits until the daemon has `value` as `field` of `session`.
  @MainActor
  private func expect<Value: Equatable>(
    _ value: Value, of field: String, in session: String, file: StaticString = #filePath, line: UInt = #line
  ) {
    eventually("The daemon does not have \(field) as \(value)", timeout: 30, file: file, line: line) {
      self.peer.record("sessions", session)?[field] as? Value == value
    }
  }

  // MARK: The app

  /// The row of the project session `title`, which names its project's default name after the title.
  @MainActor
  private func row(_ title: String) -> XCUIElement { button(startingWith: "\(isolated(title))｜") }

  @MainActor
  private func element(containing part: String) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", part, part))
      .firstMatch
  }

  @MainActor
  private func projectAction(_ action: String, _ project: String) {
    let projectRow = button("project-fold-\(project)")
    scrollSidebar(to: projectRow)
    menu(on: projectRow)
    tapMenuItem(action)
  }

  @MainActor
  private func openProjectSessionForm(_ project: String) {
    let add = button("project-new-session-\(project)")
    scrollSidebar(to: add)
    add.tap()
    app.navigationBars["Open session"].waitOrFail()
  }

  /// Opens the dialog for a new session of `project` at its Resume tab with the session ID `id`.
  @MainActor
  private func askToResume(_ id: String, _ project: String) {
    openProjectSessionForm(project)
    tap("Resume conversation")
    replaceText(in: field("Session ID"), with: "\(id)\n")
  }

  /// Scrolls the open sheet's form until `element` can be tapped.
  @MainActor
  private func reveal(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
    for _ in 0..<8 where !(element.exists && element.isHittable) { app.swipeUp(velocity: .slow) }
    element.waitOrFail(file: file, line: line)
  }

  /// Picks `option` in the open sheet's picker `name`, once the picker can be used: the model pickers wait for the
  /// daemon's list. An option's label goes on with its detail on a line of its own.
  @MainActor
  private func pick(_ option: String, in name: String, file: StaticString = #filePath, line: UInt = #line) {
    let picker = button(startingWith: name)
    reveal(picker, file: file, line: line)
    eventually("\(name) cannot be used", timeout: 30, file: file, line: line) { picker.isEnabled && picker.isHittable }
    picker.tap()
    let item = app.buttons.matching(NSPredicate(format: "label == %@ OR label BEGINSWITH %@", option, "\(option)\n"))
      .firstMatch.waitOrFail(file: file, line: line)
    eventually("\(option) cannot be picked", file: file, line: line) { item.isEnabled && item.isHittable }
    item.tap()
    eventually("\(name) is not \(option)", file: file, line: line) {
      picker.label.contains(option) || (picker.value as? String)?.contains(option) == true
    }
  }
}
