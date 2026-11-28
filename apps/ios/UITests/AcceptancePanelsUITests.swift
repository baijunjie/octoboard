import XCTest

/// The Files, Terminal and Processes panels and the viewers against a real daemon and real repositories, compared with
/// what a second client reads for the same project.
final class AcceptancePanelsUITests: AcceptanceTestCase {
  // MARK: Files

  @MainActor
  func testFilesShowsWhatASecondClientReads() throws {
    let project = try addProject("library", name: "Library files")
    try open()
    openPanel("Files", ofProject: project)
    let entries = try listing(project, "")
    XCTAssertGreaterThan(entries.count, 5)
    for (name, _) in entries { button(containing: name).waitOrFail() }
    button("\(isolated("build")), ignored").waitOrFail()

    tap("src")
    tap("app")
    for (name, _) in try listing(project, "src/app") { button(containing: name).waitOrFail() }
    attach("Files tree")
    tap("More actions")
    tap("Filter by file name")
    replaceText(in: field("File name contains"), with: "Leaf")
    button("Leaf.swift").waitOrFail()
    tap("More actions")
    tap("Hide the filter")

    find("needle-in-swift")
    result("needle-in-swift", "src/app/main.swift", 3).waitOrFail(20).tap()
    app.navigationBars["main.swift"].waitOrFail()
  }

  @MainActor
  func testChangesShowsWhatASecondClientReads() throws {
    let project = try addProject("mono/app", name: "Changed files")
    try open()
    openChanges(project)
    let branch = button("Branch").waitOrFail()
    eventually("The branch selector does not name main") { branch.value as? String == "main" }
    let listed = try peer.ask("list_project_changes", ["project": project])
    let names = Self.names(in: listed)
    button(startingWith: "Staged").waitOrFail()
    attach("Changes")
    // `leaving.md` is renamed to a file outside the project, so its row keeps the name inside.
    let changed = [
      "arrived.md", "arrived.svg", "leaving.md", "renamed.png", "renamed.txt", "edited.txt", "untracked.bin",
    ]
    for name in changed {
      XCTAssertTrue(names.contains(name), "The second client does not read \(name)")
      reveal(name)
    }
    for section in ["Unstaged", "Untracked"] { button(startingWith: section).waitOrFail() }
    openChange("edited.txt")
    app.textViews["after"].firstMatch.waitOrFail()
    app.textViews["before"].firstMatch.waitOrFail()
  }

  /// The branch selector lists what the second client reads, and choosing a branch lists what it committed since it left
  /// the one checked out, by file and by commit.
  @MainActor
  func testChoosingABranchShowsWhatItCommitted() throws {
    let project = try addProject("branches", name: "Compared branches")
    let branches = try peer.ask("list_project_branches", ["project": project])["branches"] as? [DaemonPeer.Record] ?? []
    XCTAssertEqual(Set(branches.compactMap { $0["name"] as? String }), ["main", "topic"])
    let compared = try peer.ask("compare_project_branches", ["project": project, "left": "main", "right": "topic"])
    let names = Self.names(in: compared["changes"] ?? [])
    XCTAssertEqual(names, ["shared.txt", "added.txt", "topic.md"])

    try open()
    openChanges(project)
    let picker = button("Branch").waitOrFail()
    eventually("The branch selector does not name main") { picker.value as? String == "main" }
    // `main` has no remote branch, so its own commits are listed, the one that added `shared.txt` among them.
    for name in names where name != "shared.txt" {
      XCTAssertFalse(change(name).exists, "main lists a change of topic")
    }
    picker.tap()
    for branch in branches {
      let name = try XCTUnwrap(branch["name"] as? String)
      let commit = try XCTUnwrap(branch["commit"] as? String)
      let option = button(startingWith: name).waitOrFail()
      XCTAssertTrue(option.label.contains(commit.prefix(7)), "\(option.label) does not name \(commit)")
      XCTAssertEqual(option.isSelected, name == "main")
    }
    button(startingWith: "topic").tap()
    eventually("The branch selector does not name topic") { picker.value as? String == "topic" }
    button(startingWith: "Committed").waitOrFail()
    for name in names { change(name).waitOrFail() }
    attach("Changes of a chosen branch")

    tap("Group by commit")
    for subject in ["Edit the shared file", "Add two files"] { button(containing: subject).waitOrFail() }
    openChange("shared.txt")
    app.textViews["two"].firstMatch.waitOrFail()
    closeViewer("shared.txt")

    picker.tap()
    button(startingWith: "main").waitOrFail().tap()
    eventually("The branch selector does not name main again") { picker.value as? String == "main" }
    change("added.txt").waitGone()
  }

  /// The names of the files every `path` or `name` in `value` ends with, whatever record holds it.
  private static func names(in value: Any) -> Set<String> {
    if let list = value as? [Any] { return list.reduce(into: []) { $0.formUnion(names(in: $1)) } }
    guard let record = value as? DaemonPeer.Record else { return [] }
    return record.reduce(into: []) { found, field in
      if let path = field.value as? String, field.key.hasSuffix("path") || field.key == "name" {
        found.insert((path as NSString).lastPathComponent)
      } else {
        found.formUnion(names(in: field.value))
      }
    }
  }

  private func listing(_ project: String, _ path: String) throws -> [(name: String, kind: String)] {
    let reply = try peer.ask("list_project_dir", ["project": project, "path": path])
    return (reply["entries"] as? [DaemonPeer.Record] ?? []).compactMap { entry in
      guard let name = entry["name"] as? String, let kind = entry["kind"] as? String, name != ".git" else { return nil }
      return (name, kind)
    }
  }

  @MainActor
  private func find(_ query: String) {
    tap("Find in files")
    let search = app.searchFields.firstMatch.exists ? app.searchFields.firstMatch : field("Search file contents")
    replaceText(in: search, with: query)
    app.typeText("\n")
  }

  @MainActor
  private func result(_ part: String, _ path: String, _ line: Int) -> XCUIElement {
    let format = "label CONTAINS %@ AND label ENDSWITH %@"
    return app.buttons.matching(NSPredicate(format: format, part, "\(isolated(path)), line \(line)")).firstMatch
  }

  @MainActor
  private func openChanges(_ project: String) {
    openPanel("Files", ofProject: project)
    tap("Changes")
  }

  /// The row of the change to the file `name`. XCUITest reads the texts the row draws, its status letter first, and not
  /// the label the row gives itself, which starts with the name.
  @MainActor
  private func change(_ name: String) -> XCUIElement {
    let drawn = "[A-Z], \(NSRegularExpression.escapedPattern(for: name))(, .*)?"
    let format = "label BEGINSWITH %@ OR label MATCHES %@"
    return app.buttons.matching(NSPredicate(format: format, "\(isolated(name)), ", drawn)).firstMatch
  }

  @MainActor
  private func openChange(_ name: String) {
    reveal(name).tap()
    app.navigationBars[name].waitOrFail()
  }

  /// Scrolls the list to the first row of the change to the file `name`, looking from the top where it is not on screen:
  /// the committed changes further down can name the same file.
  @MainActor @discardableResult
  private func reveal(_ name: String) -> XCUIElement {
    let row = change(name)
    // A tap on a row at the very bottom is taken by the home indicator.
    let shown = { row.exists && row.isHittable && row.frame.maxY < self.app.frame.height * 0.9 }
    if !row.waitForExistence(timeout: 3) || !shown() {
      for _ in 0..<4 { app.swipeDown() }
      for _ in 0..<8 where !shown() { app.swipeUp(velocity: .slow) }
    }
    return row.waitOrFail()
  }

  // MARK: Terminal

  @MainActor
  func testTerminalOpensSwitchesAndClosesShells() throws {
    let project = try addProject("library", name: "Shell tabs")
    let shells = { self.peer.all("shell_terminals").filter { $0["project_id"] as? String == project } }
    try open()
    openPanel("Terminal", ofProject: project)
    // The panel without a terminal offers the action a second time, in its middle.
    app.buttons.matching(identifier: "New terminal").element(boundBy: 0).waitOrFail().tap()
    terminal.waitOrFail(20)
    eventually("The daemon has no shell of the project") { shells().count == 1 }
    let first = try XCTUnwrap(shells().first?["id"] as? String)
    let typist = attachPeer(first)
    typist.type("echo first-$((40 + 2))\n")
    eventually("The app does not show the first shell") { self.screen.contains("first-42") }

    app.navigationBars.buttons["New terminal"].firstMatch.waitOrFail().tap()
    eventually("The daemon has no second shell") { shells().count == 2 }
    eventually("The second shell is not shown") { !self.screen.contains("first-42") }
    let picker = button("shell-terminal-menu").waitOrFail()
    XCTAssertEqual(picker.label, "Terminals (2)")
    let title = try XCTUnwrap(peer.record("shell_terminals", first)?["title"] as? String)
    picker.tap()
    app.buttons.matching(NSPredicate(format: "label == %@", title)).element(boundBy: 0).waitOrFail().tap()
    eventually("The first shell is not shown again") { self.screen.contains("first-42") }

    typist.type("sleep 600\n")
    eventually("The daemon does not see what the first shell runs", timeout: 30) {
      self.peer.record("shell_terminals", first)?["busy"] as? Bool == true
    }
    button(startingWith: "Actions for terminal").waitOrFail().tap()
    tapMenuItem("Close terminal")
    text(containing: "Closing it ends what runs there.").waitOrFail()
    frontButton("Close terminal").tap()
    eventually("The daemon still has the first shell") { self.peer.record("shell_terminals", first) == nil }
    XCTAssertEqual(shells().count, 1)
  }

  // MARK: Processes

  /// The processes are started through the CLI's own shell command, so they are the session's.
  @MainActor
  func testProcessesAreCountedFilteredKeptAndStopped() throws {
    let project = try addProject("library", name: "Processes")
    let owner = try openSession("Runs processes", project: project)
    let bystander = try openSession("Runs one more", project: project)
    let consoleSession = try openSession("Console processes")
    for session in [owner, bystander, consoleSession] { waitUntilIdle(session) }
    try start([4321, 4322], in: owner)
    try start([4323], in: consoleSession)
    try start([4324], in: bystander)

    try open()
    tap("Processes")
    text(containing: "Total memory: ").waitOrFail()
    text("Projects (1)").waitOrFail()
    text("Console sessions (1)").waitOrFail()
    let counts = try peer.ask("list_all_processes")["counts"] as? [DaemonPeer.Record] ?? []
    XCTAssertEqual(counts.first { $0["project_id"] as? String == project }?["trees"] as? Int, 3)
    XCTAssertEqual(counts.first { $0["session_id"] as? String == consoleSession }?["trees"] as? Int, 1)
    let row = button(startingWith: "\(isolated("Processes")) in ").waitOrFail()
    XCTAssertTrue(row.label.contains(" has 3 processes running."), row.label)
    XCTAssertTrue(row.label.contains(" of memory. Show the processes panel."), row.label)
    // Both clients read the counts again every few seconds, so they agree once their readings meet.
    eventually("The overview's memory is not what the second client reads", timeout: 30) {
      let reply = try? self.peer.ask("list_all_processes")
      let counts = reply?["counts"] as? [DaemonPeer.Record] ?? []
      let bytes = { (count: DaemonPeer.Record) in count["memory_bytes"] as? Int ?? 0 }
      guard let own = counts.first(where: { $0["project_id"] as? String == project }) else { return false }
      let total = "Total memory: \(Self.size(counts.map(bytes).reduce(0, +)))"
      return row.label.contains(" use \(Self.size(bytes(own))) of memory") && self.text(total).exists
    }
    attach("Processes overview")
    row.tap()
    app.navigationBars["Processes"].waitOrFail()

    let command = { (seconds: Int) in "/bin/sleep \(seconds)" }
    text(command(4321)).waitOrFail()
    XCTAssertFalse(text(command(4323)).exists, "Another owner's process is listed")
    filter("\(isolated("Runs one more"))｜\(isolated("Processes"))")
    text(command(4324)).waitOrFail()
    text(command(4321)).waitGone()
    filter("\(isolated("Runs processes"))｜\(isolated("Processes"))")
    text(command(4322)).waitOrFail()
    text(command(4324)).waitGone()
    text(containing: " of memory").waitOrFail()
    attach("Process cards")

    tap("Keep \(isolated(command(4321)))")
    text("Keep process").waitOrFail()
    frontButton("Keep").tap()
    tap("Stop \(isolated(command(4322)))")
    text("Stop process").waitOrFail()
    frontButton("Stop").tap()
    filter("All sessions")
    text("Project processes").waitOrFail()
    text(command(4321)).waitOrFail()
    text(command(4322)).waitGone()

    let left = try trees(["project_id": project])
    XCTAssertEqual(Set(left.compactMap { $0["command"] as? String }), [command(4321), command(4324)])
    let kept = left.filter { $0["kept"] as? Bool == true }.compactMap { $0["command"] as? String }
    XCTAssertEqual(kept, [command(4321)])
    try peer.ask("stop_processes", ["ids": left.compactMap { $0["id"] as? String }])
  }

  /// A console session's row in the overview leads to a panel of its own, which lists that session's processes alone.
  @MainActor
  func testAConsoleSessionsProcessesOpenFromTheOverview() throws {
    let session = try openSession("Runs two")
    let other = try openSession("Runs another")
    for session in [session, other] { waitUntilIdle(session) }
    try start([4331, 4332], in: session)
    try start([4333], in: other)

    try open()
    tap("Processes")
    text("Console sessions (2)").waitOrFail()
    let row = { (title: String) in self.button(startingWith: "\(self.isolated("\(title)｜\(self.console)")) in ") }
    let rows = [(row("Runs two").waitOrFail(), session, 2), (row("Runs another").waitOrFail(), other, 1)]
    // Both clients read the counts again every few seconds, so they agree once their readings meet.
    eventually("The rows do not show the counts and memory the second client reads", timeout: 30) {
      let counts = (try? self.peer.ask("list_all_processes"))?["counts"] as? [DaemonPeer.Record] ?? []
      return rows.allSatisfy { row, session, trees in
        guard let count = counts.first(where: { $0["session_id"] as? String == session }),
          count["trees"] as? Int == trees, let bytes = count["memory_bytes"] as? Int
        else { return false }
        let running = trees == 1 ? "has 1 process running. It uses" : "has \(trees) processes running. They use"
        return row.label.hasSuffix(" \(running) \(Self.size(bytes)) of memory. Show the processes panel.")
      }
    }
    attach("Console sessions in the processes overview")

    rows[0].0.tap()
    for seconds in [4331, 4332] { text("/bin/sleep \(seconds)").waitOrFail() }
    XCTAssertFalse(text("/bin/sleep 4333").exists, "Another session's process is listed")
    XCTAssertFalse(button("Filter by session").exists, "A console session's panel offers a session filter")
    let cards = app.staticTexts.matching(NSPredicate(format: "label CONTAINS ' of memory'"))
    eventually("The cards do not show the memory the second client reads", timeout: 30) {
      let read = ((try? self.trees(["session_id": session])) ?? []).compactMap { $0["memory_bytes"] as? Int }
      let shown = cards.allElementsBoundByIndex.map { $0.label.components(separatedBy: " of memory")[0] }
      return read.count == 2 && shown.sorted() == read.map(Self.size).sorted()
    }
    attach("Process cards of a console session")
    let ids = try [session, other].flatMap { try trees(["session_id": $0]) }.compactMap { $0["id"] as? String }
    try peer.ask("stop_processes", ["ids": ids])
  }

  /// `bytes` as the desktop writes a size: in decimal units, with one fraction digit at most.
  private static func size(_ bytes: Int) -> String {
    let units = ["bytes", "kB", "MB", "GB"]
    var value = Double(bytes)
    var unit = 0
    while value >= 1000, unit < units.count - 1 {
      value /= 1000
      unit += 1
    }
    let rounded = (value * 10).rounded(.toNearestOrAwayFromZero) / 10
    let whole = rounded == rounded.rounded()
    return "\(whole ? String(Int(rounded)) : String(rounded)) \(units[unit])"
  }

  /// Has the CLI of `session` run a `sleep` of each of `seconds` that outlives the command. The daemon attributes a
  /// system program left in the background only when it sees it before its shell exits, and looks about every 2 seconds
  /// (`docs/product/background-processes.md`), so the shell stays for a few more.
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
    let commands = Set(seconds.map { "/bin/sleep \($0)" })
    eventually("The daemon does not list the processes as the session's", timeout: 15) {
      Set(((try? self.trees(["session_id": session])) ?? []).compactMap { $0["command"] as? String }) == commands
    }
  }

  private func trees(_ owner: DaemonPeer.Record) throws -> [DaemonPeer.Record] {
    try peer.ask("list_processes", owner)["trees"] as? [DaemonPeer.Record] ?? []
  }

  @MainActor
  private func filter(_ option: String) {
    let picker = button("Filter by session").waitOrFail()
    picker.tap()
    tapMenuItem(option)
    eventually("The filter is not \(option)") { (picker.value as? String)?.hasPrefix(option) == true }
  }

  // MARK: The file viewer

  @MainActor
  func testTheViewerShowsFindsAndExports() throws {
    let project = try addProject("library", name: "Viewed files")
    try open()
    openPanel("Files", ofProject: project)
    tap("images")
    openFile("gradient.png")
    expectPinchZooms(image("gradient.png"))
    closeViewer("gradient.png")

    tap("docs")
    openFile("guide.md")
    text("Guide").waitOrFail()
    XCTAssertFalse(button("Find in file").exists, "A document offers Find in file")
    attach("Markdown document")
    // XCUITest finds no hit point in a link within a text.
    tapCentre(of: app.links["the notes"].firstMatch.waitOrFail())
    app.navigationBars["notes.md"].waitOrFail()
    app.navigationBars.buttons["BackButton"].firstMatch.waitOrFail().tap()
    tap("Show source")
    button("Find in file").waitOrFail()
    tap("Show document")
    button("Find in file").waitGone()
    closeViewer("guide.md")

    tap("src")
    tap("app")
    openFile("main.swift")
    // The colours of the highlighting can only be looked at.
    attach("Highlighted source")
    tap("Find in file")
    app.searchFields["Find in file"].waitOrFail().typeText("greeting")
    text("1 of 2").waitOrFail()
    tap("Close find")
    tap("More")
    tapMenuItem("Share")
    let sheet = app.otherElements["ActivityListView"].firstMatch.waitOrFail(20)
    attach("Share sheet")
    // The sheet hangs from the button, so a tap below it closes it.
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9)).tap()
    sheet.waitGone()
    tap("More")
    tapMenuItem("Save to Files")
    let save = app.navigationBars["FullDocumentManagerViewControllerNavigationBar"].buttons["Save"]
    save.waitOrFail(30).tap()
    if button("Replace").waitForExistence(timeout: 3) { tapCentre(of: button("Replace")) }
    save.waitGone(30)
    XCTAssertFalse(app.alerts["Could not save the file"].exists)
  }

  @MainActor
  func testSVGsShowAsImagesAndRememberTheirSource() throws {
    let project = try addProject("library", name: "Vector images")
    try open()
    openPanel("Files", ofProject: project)
    tap("images")
    openFile("circle.svg")
    // The checkerboard has no element of its own.
    attach("SVG on the checkerboard")
    expectPinchZooms(image("circle.svg"))
    XCTAssertFalse(button("Find in file").exists, "An SVG's image offers Find in file")
    expectWrap(false)
    tap("Show source")
    image("circle.svg").waitGone()
    button("Find in file").waitOrFail()
    expectWrap(true)
    closeViewer("circle.svg")

    openFile("square.svg")
    button("Find in file").waitOrFail()
    XCTAssertFalse(image("square.svg").exists, "The choice of the source was not remembered")
    closeViewer("square.svg")
    tap("docs")
    openFile("guide.md")
    text("Guide").waitOrFail()
    XCTAssertFalse(button("Find in file").exists, "The SVG choice changed the Markdown one")
    closeViewer("guide.md")
    openFile("circle.svg")
    tap("Show image")
    image("circle.svg").waitOrFail()
    closeViewer("circle.svg")

    openFile("broken.svg")
    tap("Notes")
    text("This image cannot be displayed, so its text is shown instead.").waitOrFail()
    for choice in ["Show source", "Show image"] {
      XCTAssertFalse(button(choice).exists, "An SVG that does not decode offers a choice")
    }
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9)).tap()
    closeViewer("broken.svg")

    // Opened at a line, an SVG shows its source though its image was chosen last.
    find("needle-in-svg")
    result("needle-in-svg", "images/square.svg", 2).waitOrFail(20).tap()
    app.navigationBars["square.svg"].waitOrFail()
    button("Find in file").waitOrFail()
    XCTAssertFalse(image("square.svg").exists, "An SVG opened at a line shows its image")
    tap("Show image")
    image("square.svg").waitOrFail()
  }

  @MainActor
  func testPathsInAShellOpenInTheViewer() throws {
    let project = try addProject("library", name: "Linked paths")
    let reply = try peer.ask("create_shell_terminal", ["project": project])
    let shell = try XCTUnwrap((reply["shell_terminal"] as? DaemonPeer.Record)?["id"] as? String)
    try open()
    openPanel("Terminal", ofProject: project)
    terminal.waitOrFail(20)
    let typist = attachPeer(shell)
    typist.type("clear; ls src/app/main.swift images/circle.svg\n")
    for path in ["src/app/main.swift", "images/circle.svg"] {
      let name = (path as NSString).lastPathComponent
      app.links[path].firstMatch.waitOrFail(30).tap()
      app.navigationBars[name].waitOrFail()
      if name.hasSuffix(".svg") { image(name).waitOrFail() }
      closeViewer(name)
    }
  }

  @MainActor
  private func openFile(_ name: String) {
    let row = button(name)
    for _ in 0..<4 where !(row.exists && row.isHittable) { app.swipeUp(velocity: .slow) }
    row.waitOrFail().tap()
    app.navigationBars[name].waitOrFail()
  }

  @MainActor
  private func closeViewer(_ name: String) {
    tap("Close")
    app.navigationBars[name].waitGone()
  }

  /// Checks whether the viewer's More menu offers Wrap lines, and closes the menu.
  @MainActor
  private func expectWrap(_ offered: Bool) {
    tap("More")
    button("Copy path").waitOrFail()
    XCTAssertEqual(button("Wrap lines").exists, offered)
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9)).tap()
    button("Copy path").waitGone()
  }

  // MARK: The change viewer

  @MainActor
  func testChangesOfferImagesAndDocuments() throws {
    let project = try addProject("mono/app", name: "Rendered changes")
    try open()
    openChanges(project)
    let old = "The previous version is outside this project, at"
    let new = "The new version is outside this project, at"
    for (name, note) in [("untracked.svg", nil), ("arrived.svg", old), ("leaving.svg", new)] {
      openChange(name)
      if let note { text(containing: note).waitOrFail() }
      expectImageOrSource(name)
      closeViewer(name)
    }
    for (name, title, note) in [
      ("untracked.md", "Untracked", nil), ("arrived.md", "Arriving", old), ("leaving.md", "Leaving", new),
    ] {
      openChange(name)
      if let note { text(containing: note).waitOrFail() }
      expectDocumentOrSource(name, title: title)
      closeViewer(name)
    }

    openChange("untracked.bin")
    text("This file cannot be displayed").waitOrFail()
    text(containing: "1.5 kB").waitOrFail()
    attach("Binary stand-in")
  }

  @MainActor
  func testUnchangedRenamesShowTheirFile() throws {
    let project = try addProject("mono/app", name: "Unchanged renames")
    try open()
    openChanges(project)
    let note = text("Renamed without changes to its content.")
    openChange("renamed.txt")
    note.waitOrFail()
    app.textViews.firstMatch.waitOrFail()
    closeViewer("renamed.txt")
    openChange("renamed.png")
    note.waitOrFail()
    attach("Renamed image")
    expectPinchZooms(image("renamed.png"))
    closeViewer("renamed.png")
    // Neither side of a renamed link is a file whose content can be read, so the stand-in shows alone.
    openChange("renamed-link")
    text("Renamed without changes").waitOrFail()
    XCTAssertFalse(note.exists, "The note says the file is shown")
    attach("Renamed link")
  }

  /// The daemon delivers no file over 4 MiB whole, so such a file's rename shows the stand-in, with why above it.
  @MainActor
  func testAnUnchangedRenameTooLargeToReadSaysWhy() throws {
    let project = try addProject("mono/app", name: "Large rename")
    try open()
    openChanges(project)
    openChange("renamed-large.txt")
    let note = text("The full file is unavailable here, so its content is not shown.").waitOrFail()
    let standIn = text("Renamed without changes").waitOrFail()
    XCTAssertLessThan(note.frame.maxY, standIn.frame.minY, "The reason is not above the stand-in")
    XCTAssertFalse(text("Renamed without changes to its content.").exists, "The note says the file is shown")
    XCTAssertFalse(app.textViews.firstMatch.exists, "The file is shown")
    attach("Renamed file too large to read")
  }

  @MainActor
  func testUnchangedRenamesOfferImagesAndDocuments() throws {
    let project = try addProject("mono/app", name: "Renamed images and documents")
    try open()
    openChanges(project)
    let note = text("Renamed without changes to its content.")
    openChange("renamed.svg")
    note.waitOrFail()
    expectImageOrSource("renamed.svg")
    XCTAssertTrue(note.exists, "Switching to the source and back took the note away")
    closeViewer("renamed.svg")
    openChange("renamed.md")
    note.waitOrFail()
    expectDocumentOrSource("renamed.md", title: "Renamed")
    note.waitOrFail()
    closeViewer("renamed.md")
  }

  /// A file put back to what the index holds between the listing and the opening has an empty patch.
  @MainActor
  func testAChangePutBackShowsTheFile() throws {
    let project = try addProject("ahead", name: "Put back")
    try open()
    openChanges(project)
    try openPutBack("ahead/edited.txt")
    text("No differences: both sides now hold the same content.").waitOrFail()
    app.textViews.firstMatch.waitOrFail()
    attach("Change put back")
    closeViewer("edited.txt")

    try openPutBack("ahead/large.txt")
    let note = text("The full file is unavailable here, so its content is not shown.").waitOrFail()
    let standIn = text("No differences").waitOrFail()
    XCTAssertLessThan(note.frame.maxY, standIn.frame.minY, "The reason is not above the stand-in")
    XCTAssertFalse(app.textViews.firstMatch.exists, "The file is shown")
    attach("Large change put back")
  }

  @MainActor
  func testChangesPutBackOfferImagesAndDocuments() throws {
    let project = try addProject("library", name: "Put back images")
    try open()
    openChanges(project)
    let note = text("No differences: both sides now hold the same content.")
    try openPutBack("library/images/circle.svg")
    note.waitOrFail()
    expectImageOrSource("circle.svg")
    note.waitOrFail()
    closeViewer("circle.svg")
    try openPutBack("library/docs/guide.md")
    note.waitOrFail()
    expectDocumentOrSource("guide.md", title: "Guide")
    note.waitOrFail()
    closeViewer("guide.md")
    try openPutBack("library/images/gradient.png")
    note.waitOrFail()
    image("gradient.png").waitOrFail()
    attach("Image put back")
  }

  @MainActor
  func testConflictsShowTheirSource() throws {
    let project = try addProject("conflict", name: "Conflicts")
    try open()
    openChanges(project)
    button(startingWith: "Conflicted").waitOrFail()
    for name in ["logo.svg", "guide.md"] {
      openChange(name)
      text(containing: "Both modified.").waitOrFail()
      app.textViews.firstMatch.waitOrFail()
      for choice in ["Show source", "Show image", "Show document"] {
        XCTAssertFalse(button(choice).exists, "A conflicted file offers a choice")
      }
      attach("Conflicted \(name)")
      closeViewer(name)
    }
  }

  /// Edits the fixture `path`, puts it back once the open list has the change, and opens that change. The list has just
  /// been read again when the row appears, so it keeps the row until the next reading, ten seconds later.
  @MainActor
  private func openPutBack(_ path: String) throws {
    let file = URL(fileURLWithPath: host.fixture(path))
    let committed = try Data(contentsOf: file)
    addTeardownBlock { try committed.write(to: file) }
    try (committed + Data("\n<!-- edited -->\n".utf8)).write(to: file)
    // A branch without a remote lists the commit that added the file too, as `A`.
    let modified = "M, \(NSRegularExpression.escapedPattern(for: file.lastPathComponent))(, .*)?"
    let row = app.buttons.matching(NSPredicate(format: "label MATCHES %@", modified)).firstMatch.waitOrFail(30)
    try committed.write(to: file)
    row.tap()
    app.navigationBars[file.lastPathComponent].waitOrFail()
  }

  /// Checks that the open change to the SVG `name` shows its image, and its source while that is chosen.
  @MainActor
  private func expectImageOrSource(_ name: String) {
    image(name).waitOrFail()
    expectToolbarFits()
    attach(name)
    tap("Show source")
    image(name).waitGone()
    app.textViews.firstMatch.waitOrFail()
    tap("Show image")
    image(name).waitOrFail()
  }

  /// Checks that the open change to the Markdown file `name` shows its document, whose image is drawn and whose link
  /// opens, and its source while that is chosen.
  @MainActor
  private func expectDocumentOrSource(_ name: String, title: String) {
    let link = app.links["the notes"].firstMatch
    link.waitOrFail()
    text(title).waitOrFail()
    // The badge is 64 points on a side, half of it red.
    eventually("\(name) does not draw its image") { self.badgeRed() > 1500 }
    expectToolbarFits()
    attach(name)
    tap("Show source")
    link.waitGone()
    app.textViews.firstMatch.waitOrFail()
    XCTAssertLessThan(badgeRed(), 100, "The source of \(name) draws the image")
    tap("Show document")
    link.waitOrFail()
    eventually("\(name) does not draw its image again") { self.badgeRed() > 1500 }
    tapCentre(of: link)
    app.navigationBars["notes.md"].waitOrFail()
    text("Reached through a link.").waitOrFail()
    app.navigationBars.buttons["BackButton"].firstMatch.waitOrFail().tap()
    app.navigationBars[name].waitOrFail()
  }

  /// How much of the screen, in square points, has the red of the fixtures' `badge.png`.
  @MainActor
  private func badgeRed() -> Int {
    guard let shot = app.screenshot().image.cgImage else { return 0 }
    let (width, height) = (Int(app.frame.width), Int(app.frame.height))
    var pixels = [UInt8](repeating: 0, count: width * height * 4)
    pixels.withUnsafeMutableBytes { buffer in
      let context = CGContext(
        data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
        space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
      context?.interpolationQuality = .none
      context?.draw(shot, in: CGRect(x: 0, y: 0, width: width, height: height))
    }
    let red: [Int] = [220, 60, 60]
    return stride(from: 0, to: pixels.count, by: 4).count { start in
      red.indices.allSatisfy { abs(Int(pixels[start + $0]) - red[$0]) <= 12 }
    }
  }

  /// Checks that the change viewer's buttons are all on the bar, apart from each other.
  @MainActor
  private func expectToolbarFits() {
    let labels = ["Show source", "Previous file", "Next file", "More"]
    let buttons = labels.map { app.navigationBars.buttons[$0].firstMatch }
    for button in buttons {
      button.waitOrFail()
      XCTAssertTrue(app.frame.contains(button.frame), "\(button) is off the screen")
    }
    for (left, right) in zip(buttons, buttons.dropFirst()) {
      XCTAssertLessThanOrEqual(left.frame.maxX, right.frame.minX + 1)
    }
  }
}
