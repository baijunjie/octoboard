import XCTest

/// Sessions, projects, workspaces, scheduled tasks and memory against a real daemon, each result compared with what a
/// second client reads from it.
final class AcceptanceSessionsUITests: AcceptanceTestCase {
  // MARK: Following another client

  @MainActor
  func testTheListFollowsAnotherClient() throws {
    let project = try addProject("library", name: "Library")
    let session = try openSession("Watched session")
    waitUntilIdle(session)
    try open()
    button("project-fold-\(project)").waitOrFail()
    // A hub session's row names its workspace after the title.
    let row = { (title: String) in
      self.button(startingWith: "\(self.isolated(title))｜\(self.isolated(self.workspace)), ")
    }
    XCTAssertTrue(row("Watched session").waitOrFail().label.contains(", Codex, Awaiting instructions"))

    try peer.ask("rename_session", ["session": session, "title": "Renamed elsewhere"])
    row("Renamed elsewhere").waitOrFail()
    row("Watched session").waitGone()
    try peer.ask("update_project", ["project": project, "name": "Library elsewhere"])
    button(startingWith: "Library elsewhere").waitOrFail()
    try peer.ask("archive_session", ["session": session])
    row("Renamed elsewhere").waitGone()
    try peer.ask("delete_project", ["project": project])
    button("project-fold-\(project)").waitGone()
  }

  @MainActor
  func testEachDeviceShowsItsOwnStateAndADroppedLinkComesBackAfresh() throws {
    let second = try Self.scratchHost(Self.secondHostVariable)
    let other = try DaemonPeer(port: second.daemonPort, key: second.daemonKey)
    let otherWorkspace = "Second \(UUID().uuidString.prefix(8))"
    let otherID = try makeWorkspace(otherWorkspace, on: other)
    addTeardownBlock { try other.ask("delete_workspace", ["workspace": otherID]) }
    let project = try addProject("library", name: "On the first")
    try open([host, second])
    button("project-fold-\(project)").waitOrFail()

    show(second)
    choose(workspace: otherWorkspace)
    button("project-fold-\(project)").waitGone()
    show(host)
    eventually("The first device's workspace is not the one shown") { self.shownWorkspace() == self.workspace }
    button("project-fold-\(project)").waitOrFail()

    // What changes while the link is down can only reach the app in the snapshot of its next connection.
    try AcceptanceHost.tell(Self.hostVariable, "ssh", "down")
    addTeardownBlock { try AcceptanceHost.tell(Self.hostVariable, "ssh", "up") }
    text(containing: "Reconnecting").waitOrFail(60)
    try peer.ask("update_project", ["project": project, "name": "Renamed while away"])
    try AcceptanceHost.tell(Self.hostVariable, "ssh", "up")
    button(startingWith: "Renamed while away").waitOrFail(90)
  }

  @MainActor
  private func show(_ device: ScratchHost) {
    homeTab("Devices").waitOrFail().tap()
    button(startingWith: device.name).waitOrFail().tap()
    homeTab("Sessions").waitOrFail().tap()
    button("Switch workspace").waitOrFail()
  }

  // MARK: Projects

  @MainActor
  func testAddsEditsTagsAndRemovesAProject() throws {
    try open()
    tap("Actions for workspace \(isolated(workspace))")
    tap("Add project")
    app.navigationBars["Add project"].waitOrFail()
    replaceText(in: field("Ex. ~/code"), with: host.fixture("added-later"))
    let form = app.collectionViews.containing(.textField, identifier: "Name").firstMatch
    let tags = field("No tags")
    for _ in 0..<6 where !tags.exists { form.swipeUp(velocity: .slow) }
    replaceText(in: tags, with: "ios\n")
    tapSheetAction("Add", in: "Add project")
    app.navigationBars["Add project"].waitGone(30)
    let project = try id("projects", where: "name", is: "added-later", on: peer)
    XCTAssertEqual(peer.record("projects", project)?["tags"] as? [String], ["ios"])
    XCTAssertEqual(peer.record("projects", project)?["path"] as? String, host.fixture("added-later"))

    projectAction("Project settings", project)
    app.navigationBars["Project settings"].waitOrFail()
    replaceText(in: field("Name"), with: "Edited in the app")
    tapSheetAction("Save", in: "Project settings")
    app.navigationBars["Project settings"].waitGone()
    button(startingWith: "Edited in the app").waitOrFail()
    XCTAssertEqual(peer.record("projects", project)?["name"] as? String, "Edited in the app")

    projectAction("View archive", project)
    text("No archived sessions").waitOrFail()
    backToSessions()

    projectAction("Remove project", project)
    text("The project \(isolated("Edited in the app")) will be removed.").waitOrFail()
    frontButton("Remove").tap()
    button("project-fold-\(project)").waitGone()
    eventually("The daemon still has the project") { self.peer.record("projects", project) == nil }
    XCTAssertTrue(FileManager.default.fileExists(atPath: host.fixture("added-later")), "The folder was removed")
  }

  @MainActor
  func testPullsPushesSwitchesAndRestores() throws {
    let behind = try addProject("behind", name: "Behind")
    let ahead = try addProject("ahead", name: "Ahead")
    let status = { (project: String) in self.peer.record("git_statuses", project) }
    for project in [behind, ahead] { try peer.ask("refresh_project_git_status", ["project": project]) }
    try open()

    let behindRow = button("project-fold-\(behind)")
    let aheadRow = button("project-fold-\(ahead)")
    eventually("The badge does not say the branch is behind") { behindRow.label.contains("1 commit behind") }
    eventually("The badge does not say the branch is ahead") { aheadRow.label.contains("1 commit ahead") }
    XCTAssertEqual(status(behind)?["behind"] as? Int, 1)
    XCTAssertEqual(status(ahead)?["ahead"] as? Int, 1)

    gitAction("Pull current branch", behind)
    eventually("The branch was not pulled", timeout: 30) { status(behind)?["behind"] as? Int == 0 }
    eventually("The badge still says the branch is behind") { !behindRow.label.contains("behind") }
    XCTAssertEqual(try contents("behind/shared.txt"), "one\ntwo\n")

    gitAction("Push current branch", ahead)
    // What the app confirms in passing is gone before XCUITest looks, so only what became of it is checked.
    eventually("The daemon still reads the branch as ahead", timeout: 30) { status(ahead)?["ahead"] as? Int == 0 }

    try Data("edited\n".utf8).write(to: URL(fileURLWithPath: host.fixture("ahead/edited.txt")))
    gitAction("Restore file changes", ahead)
    text(containing: "The file changes in \(isolated("Ahead")) will be restored.").waitOrFail()
    frontButton("Restore file changes").tap()
    eventually("The file was not restored", timeout: 30) {
      (try? self.contents("ahead/edited.txt")) == "committed\n"
    }

    gitAction("Switch branch", ahead)
    app.navigationBars["Switch branch"].waitOrFail()
    XCTAssertTrue(button("main").waitOrFail().isSelected)
    tap("feature/switch-target")
    app.navigationBars["Switch branch"].waitGone(30)
    eventually("The daemon does not read the new branch") {
      status(ahead)?["branch"] as? String == "feature/switch-target"
    }
    eventually("The badge does not name the new branch") { aheadRow.label.contains("feature/switch-target") }
  }

  @MainActor
  private func projectAction(_ action: String, _ project: String) {
    let projectRow = button("project-fold-\(project)")
    scrollSidebar(to: projectRow)
    menu(on: projectRow)
    tapMenuItem(action)
  }

  @MainActor
  private func gitAction(_ action: String, _ project: String) {
    projectAction("Git", project)
    tapMenuItem(action)
  }

  private func contents(_ path: String) throws -> String {
    try String(contentsOf: URL(fileURLWithPath: host.fixture(path)), encoding: .utf8)
  }

  // MARK: Workspaces

  @MainActor
  func testCreatesEditsAndDeletesAWorkspace() throws {
    let name = "Made in the app \(UUID().uuidString.prefix(6))"
    try open()
    tap("Switch workspace")
    tap("New workspace")
    app.navigationBars["New workspace"].waitOrFail()
    replaceText(in: field("Name this workspace"), with: name)
    tapSheetAction("Create", in: "New workspace")
    app.navigationBars["New workspace"].waitGone()
    eventually("The new workspace is not shown") { self.shownWorkspace() == name }
    let made = try id("workspaces", where: "name", is: name, on: peer)

    workspaceAction("Workspace settings", name)
    app.navigationBars["Workspace settings"].waitOrFail()
    tap("Choose image")
    let photo = app.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo'")).firstMatch
    tapCentre(of: photo.waitOrFail(20))
    button("Replace image").waitOrFail(20)
    let advanced = button("Advanced")
    for _ in 0..<4 where !(advanced.exists && advanced.isHittable) { app.swipeUp(velocity: .slow) }
    advanced.tap()
    let instructions = field("Write instructions for hub sessions")
    for _ in 0..<6 where !(instructions.exists && instructions.isHittable) { app.swipeUp(velocity: .slow) }
    replaceText(in: instructions, with: "Answer briefly.")
    tapSheetAction("Save", in: "Workspace settings")
    app.navigationBars["Workspace settings"].waitGone(20)
    let saved = try XCTUnwrap(peer.record("workspaces", made))
    XCTAssertEqual(saved["hub_session_prompt"] as? String, "Answer briefly.")
    XCTAssertFalse((saved["icon"] as? String ?? "").isEmpty, "The daemon has no avatar")
    XCTAssertEqual(saved["default_agent"] as? String, "codex")
    XCTAssertNil(saved["project_session_agent"] as? String)

    pickAgents(name, [("Hub sessions", "Qwen Code"), ("Project sessions", "Codex")])
    eventually("The daemon does not have the agents picked") {
      let agents = self.peer.record("workspaces", made)
      return agents?["default_agent"] as? String == "qwen" && agents?["project_session_agent"] as? String == "codex"
    }
    pickAgents(name, [("Hub sessions", "Codex"), ("Project sessions", "Same as hub sessions")])
    eventually("The daemon does not have the agents picked back") {
      let agents = self.peer.record("workspaces", made)
      return agents?["default_agent"] as? String == "codex" && agents?["project_session_agent"] as? String == nil
    }

    workspaceAction("View archive", name)
    text("No archived sessions").waitOrFail()
    backToSessions()

    workspaceAction("Delete workspace", name)
    let question = app.alerts["Delete workspace"].waitOrFail()
    replaceText(in: question.textFields["Type \(isolated("DELETE")) to confirm"], with: "DELETE")
    question.buttons["Delete"].tap()
    eventually("The daemon still has the workspace") { self.peer.record("workspaces", made) == nil }
  }

  @MainActor
  private func workspaceAction(_ action: String, _ name: String) {
    tap("Actions for workspace \(isolated(name))")
    tapMenuItem(action)
  }

  /// Picks an agent for each kind of session in the settings of the workspace `name`, and saves them.
  @MainActor
  private func pickAgents(_ name: String, _ picks: [(kind: String, agent: String)]) {
    workspaceAction("Workspace settings", name)
    app.navigationBars["Workspace settings"].waitOrFail()
    for (kind, agent) in picks {
      let picker = button(startingWith: kind).waitOrFail()
      picker.tap()
      // The option to follow the workspace's sessions also names their agent.
      let option = button(startingWith: agent).waitOrFail()
      eventually("\(agent) cannot be picked") { option.isHittable }
      option.tap()
      eventually("\(kind) do not use \(agent)") { picker.label.contains(agent) }
    }
    attach("Workspace agents")
    tapSheetAction("Save", in: "Workspace settings")
    app.navigationBars["Workspace settings"].waitGone(20)
  }

  @MainActor
  func testReopensAndDeletesFromAWorkspacesArchive() throws {
    let reopened = try openSession("To reopen")
    let deleted = try openSession("To delete")
    for session in [reopened, deleted] {
      waitUntilIdle(session)
      try archive(session)
    }
    try open()
    workspaceAction("View archive", workspace)
    app.navigationBars["Archived hub sessions"].waitOrFail()
    deleteAndReopenFromTheArchive(deleted: deleted, reopened: reopened)
  }

  /// A project's archive lists the sessions of the project that a second client archived, and no other's.
  @MainActor
  func testReopensAndDeletesFromAProjectsArchive() throws {
    let project = try addProject("library", name: "Archived library")
    let reopened = try openSession("To reopen", project: project)
    let deleted = try openSession("To delete", project: project)
    let elsewhere = try openSession("Of the workspace")
    for session in [reopened, deleted, elsewhere] { waitUntilIdle(session) }
    try open()
    for session in [reopened, deleted, elsewhere] { try archive(session) }
    projectAction("View archive", project)
    app.navigationBars["Archived sessions"].waitOrFail()
    for title in ["To reopen", "To delete"] { button(containing: title).waitOrFail() }
    XCTAssertFalse(button(containing: "Of the workspace").exists, "The archive lists a hub session")
    attach("A project's archive")
    deleteAndReopenFromTheArchive(deleted: deleted, reopened: reopened)
    XCTAssertEqual(peer.record("sessions", reopened)?["project_id"] as? String, project)
  }

  /// Deletes the session `To delete` and reopens `To reopen` from the archive on screen.
  @MainActor
  private func deleteAndReopenFromTheArchive(deleted: String, reopened: String) {
    button(containing: "To delete").waitOrFail().swipeLeft()
    button(startingWith: "Delete session ").waitOrFail().tap()
    if text("Delete session").waitForExistence(timeout: 2) { frontButton("Delete").tap() }
    button(containing: "To delete").waitGone()
    eventually("The daemon still has the session") { self.peer.record("sessions", deleted) == nil }

    button(containing: "To reopen").waitOrFail().swipeRight()
    button(startingWith: "Reopen session ").waitOrFail().tap()
    eventually("The session was not reopened", timeout: 60) {
      let status = self.peer.record("sessions", reopened)?["status"] as? String
      return status != nil && status != "archived"
    }
  }

  // MARK: Scheduled tasks and memory

  @MainActor
  func testCreatesEditsDisablesAndDeletesAScheduledTask() throws {
    let name = "Task \(UUID().uuidString.prefix(6))"
    try open()
    homeTab("Scheduled tasks").waitOrFail().tap()
    app.navigationBars["Scheduled tasks"].buttons["New scheduled task"].waitOrFail().tap()
    let form = app.navigationBars["New scheduled task"].waitOrFail()
    replaceText(in: app.textFields["Name"].firstMatch, with: name)
    let prompt = app.textFields["Prompt"].exists ? app.textFields["Prompt"] : app.textViews["Prompt"]
    replaceText(in: prompt.firstMatch, with: "Review the build")
    XCTAssertTrue(
      button(startingWith: "Workspace, ").label.contains(workspace), "The task is not for the workspace shown")
    // A task only run by hand never starts a session while the test runs.
    choose("Runs", "Manual only")
    form.buttons["Save"].waitOrFail().tap()
    app.navigationBars[name].waitOrFail()

    let made = try XCTUnwrap(try task(name))
    XCTAssertEqual(made["workspace_id"] as? String, workspaceID)
    XCTAssertEqual(made["prompt"] as? String, "Review the build")
    XCTAssertEqual((made["schedule"] as? DaemonPeer.Record)?["kind"] as? String, "manual")

    replaceText(in: app.textFields["Name"].firstMatch, with: "\(name) edited")
    app.navigationBars.buttons["Save"].firstMatch.waitOrFail().tap()
    app.navigationBars["\(name) edited"].waitOrFail()
    XCTAssertNotNil(try task("\(name) edited"))
    if !usesHomeColumns {
      app.navigationBars.buttons["Scheduled tasks"].firstMatch.waitOrFail().tap()
    }

    let row = button(startingWith: "\(name) edited").waitOrFail()
    for (action, enabled) in [("Disable", false), ("Enable", true)] {
      menu(on: row)
      tapMenuItem(action)
      button(action).waitGone()
      XCTAssertEqual(try task("\(name) edited")?["enabled"] as? Bool, enabled)
    }
    row.swipeLeft()
    tap("Delete")
    text("Delete scheduled task").waitOrFail()
    frontButton("Delete").tap()
    row.waitGone()
    XCTAssertNil(try task("\(name) edited"))
  }

  /// Chooses `option` in the form's picker `name`, scrolling the form to it.
  @MainActor
  private func choose(_ name: String, _ option: String) {
    let picker = button(startingWith: name)
    for _ in 0..<8 where !(picker.exists && picker.isHittable) { app.swipeUp(velocity: .slow) }
    picker.waitOrFail().tap()
    tapMenuItem(option)
    eventually("\(name) is not \(option)") { picker.label.contains(option) || picker.value as? String == option }
  }

  private func task(_ title: String) throws -> DaemonPeer.Record? {
    let tasks = try peer.ask("list_scheduled_tasks")["tasks"] as? [DaemonPeer.Record] ?? []
    return tasks.first { ($0["launch"] as? DaemonPeer.Record)?["title"] as? String == title }
  }

  @MainActor
  func testKeepsWorkspaceAndProjectMemory() throws {
    // The menus offer the memory while its setting is on, which it is not at first.
    try peer.ask("update_settings", ["memory_enabled": true])
    let project = try addProject("library", name: "Remembered")
    try open()
    workspaceAction("Memory", workspace)
    try keepMemory("Workspace memory", scope: ["workspace": workspaceID])
    let projectRow = button("project-fold-\(project)")
    scrollSidebar(to: projectRow)
    menu(on: projectRow)
    tapMenuItem("Memory")
    try keepMemory("Project memory", scope: ["project": project])
  }

  /// Adds an entry in the open memory `title`, reads one another client saved, edits it and deletes both.
  @MainActor
  private func keepMemory(_ title: String, scope: DaemonPeer.Record) throws {
    let summaries = {
      let memories = try self.peer.ask("list_memories", scope)["memories"] as? [DaemonPeer.Record] ?? []
      return Set(memories.compactMap { $0["summary"] as? String })
    }
    app.navigationBars[title].waitOrFail()
    tap("Add entry")
    let content = app.textFields["Content"].exists ? app.textFields["Content"] : app.textViews["Content"]
    replaceText(in: field("Summary"), with: "Saved in the app")
    replaceText(in: content, with: "The content.")
    tapSheetAction("Add", in: "Add memory entry")
    button(startingWith: "Saved in the app").waitOrFail()
    XCTAssertEqual(try summaries(), ["Saved in the app"])

    try peer.ask("save_memory", scope.merging(["summary": "Saved elsewhere", "content": "Read me."]) { $1 })
    let entry = button(startingWith: "Saved elsewhere").waitOrFail()
    entry.tap()
    text(containing: "Read me.").waitOrFail()
    app.navigationBars.buttons["Edit"].firstMatch.waitOrFail().tap()
    replaceText(in: field("Summary"), with: "Edited in the app")
    tapSheetAction("Save", in: "Edit memory entry")
    eventually("The daemon does not have the edited entry") {
      (try? summaries()) == ["Saved in the app", "Edited in the app"]
    }
    let back = app.navigationBars.buttons["BackButton"].firstMatch
    if !app.navigationBars[title].exists, back.exists { back.tap() }

    for summary in ["Saved in the app", "Edited in the app"] {
      let row = button(startingWith: summary).waitOrFail()
      row.swipeLeft()
      tap("Delete")
      text("Delete entry").waitOrFail()
      frontButton("Delete").tap()
      row.waitGone()
    }
    XCTAssertEqual(try summaries(), [])
    tap("Close")
    app.navigationBars[title].waitGone()
  }

  // MARK: Accounts

  @MainActor
  func testOpensASessionOnAnAccountReadAsSignedOut() throws {
    let name = "Signed out \(UUID().uuidString.prefix(6))"
    let directory = "\(host.home)/.codex-signed-out"
    try peer.ask("create_account", ["agent": "codex", "name": name, "config_dir": directory])
    try open()
    tap("New hub session")
    app.navigationBars["Open hub session"].waitOrFail()
    replaceText(in: field("Name prefix"), with: "Not logged in")
    button(startingWith: "\(isolated("Codex")) account").waitOrFail().tap()
    button(containing: name).waitOrFail().tap()
    // The warning waits for the daemon's reading of the new account.
    text(containing: "was last read as logged out").waitOrFail(60)
    text("The session opens all the same, and its agent may ask you to log in.").waitOrFail()
    tapSheetAction("Open", in: "Open hub session")
    app.navigationBars["Open hub session"].waitGone(30)
    terminal.waitOrFail(30)
    let opened = try peer.first("sessions") {
      $0["workspace_id"] as? String == workspaceID && ($0["title"] as? String)?.hasPrefix("Not logged in") == true
    }
    XCTAssertNotNil(opened["account_id"] as? String)
    let session = try XCTUnwrap(opened["id"] as? String)
    eventually("The session was not told the account is unconfirmed") {
      !self.peer.notices(session, code: "account_sign_in_unconfirmed").isEmpty
    }
  }
}
