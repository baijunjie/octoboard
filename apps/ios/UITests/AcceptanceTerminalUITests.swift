import XCTest

/// The terminal and the composer against a real daemon: who sets a terminal's size, files attached to a message, the
/// file picker, and what is quoted or added to the message. The sessions run the real CLI, which has no account.
final class AcceptanceTerminalUITests: AcceptanceTestCase {
  // MARK: The size of a terminal

  /// A shell takes the app's grid whenever the app shows it, though another client holds the terminal, and that client's
  /// again once the app shows it no longer.
  @MainActor
  func testAShellTakesTheAppsGridWhileItIsShown() throws {
    let project = try addProject("library", name: "Shells")
    let shell = try openShell(project)
    let holder = attachPeer(shell)
    eventually("The peer was told no size") { holder.size != nil }
    holder.resize(columns: 101, rows: 29)
    eventually("The daemon did not take the peer's size") { self.grid(holder) == [101, 29] }

    try open()
    openPanel("Terminal", ofProject: project)
    let taken = try takenGrid(holder)
    XCTAssertFalse(button("Terminal size").exists, "A shell offers to follow the shared size")
    attach("Shell at the app's grid")
    // The program is told the size the daemon publishes. The client that asks asks for no size, so it changes none.
    let reader = attachPeer(shell)
    eventually("The reader was told no size") { reader.size != nil }
    reader.type("echo grid-$(stty size | tr ' ' x)\n")
    eventually("The shell was not given the published grid") { reader.text.contains("grid-\(taken[1])x\(taken[0])") }
    XCTAssertEqual(grid(holder), taken, "A client that asks for no size changed it")

    backToSessions()
    eventually("Leaving the panel did not give the peer its size back") { self.grid(holder) == [101, 29] }
    openPanel("Terminal", ofProject: project)
    XCTAssertEqual(try takenGrid(holder), taken)
    app.terminate()
    eventually("Quitting the app did not give the peer its size back") { self.grid(holder) == [101, 29] }
  }

  /// Waits until the shell the app shows has another grid than the 101 by 29 `holder` asks for, and returns it.
  @MainActor
  private func takenGrid(_ holder: TerminalPeer) throws -> [Int] {
    terminal.waitOrFail(20)
    var last: [Int]?
    // The keyboard and the panel's transition can change the grid once more, so it is taken when it stays the same.
    eventually("The shell kept the peer's grid") {
      defer { last = self.grid(holder) }
      return last != nil && last != [101, 29] && last == self.grid(holder)
    }
    XCTAssertEqual(holder.size?.held, true)
    return try XCTUnwrap(grid(holder))
  }

  /// A session's terminal, unlike a shell's, is only watched when the app opens it, until its size button takes it over.
  @MainActor
  func testASessionIsWatchedUntilTakenOver() throws {
    let session = try openSession("Sized session")
    waitUntilIdle(session)
    let holder = attachPeer(session)
    eventually("The peer was told no size") { holder.size != nil }
    holder.resize(columns: 100, rows: 30)
    eventually("The daemon did not take the peer's size") { self.grid(holder) == [100, 30] }

    try open(session: session)
    let size = button("Terminal size").waitOrFail(30)
    terminal.waitOrFail(20)
    let expectSize = { (value: String) in
      self.eventually("Expected the terminal size: \(value)") { size.value as? String == value }
    }
    let shownRows = { (self.terminal.value as? String ?? "").components(separatedBy: "\n").count }
    expectSize("Following shared size")
    eventually("The app does not show the published rows") { shownRows() == 30 }
    XCTAssertEqual(grid(holder), [100, 30], "Opening the session changed its size")
    attach("Following")
    holder.resize(columns: 90, rows: 24)
    eventually("The app did not follow the new size") { shownRows() == 24 }
    XCTAssertEqual(grid(holder), [90, 24])

    size.tap()
    expectSize("This device’s size when active")
    eventually("The app's size does not count") { self.grid(holder) != [90, 24] }
    attach("Taken over")
    size.tap()
    expectSize("Following shared size")
    eventually("The app's size still counts") { self.grid(holder) == [90, 24] }
  }

  private func openShell(_ project: String) throws -> String {
    let reply = try peer.ask("create_shell_terminal", ["project": project])
    return try XCTUnwrap((reply["shell_terminal"] as? DaemonPeer.Record)?["id"] as? String)
  }

  private func grid(_ terminal: TerminalPeer) -> [Int]? { terminal.size.map { [$0.columns, $0.rows] } }

  // MARK: Attachments

  /// Each file is first saved from the file viewer to the Simulator's Files, then picked there.
  @MainActor
  func testFilesPickedInFilesArriveWhole() throws {
    let names = ["report.pdf", "server.log", "Sample.swift"]
    let project = try addProject("library", name: "Attachments")
    let session = try openSession("Attached files", project: project)
    waitUntilIdle(session)
    try open()
    openPanel("Files", ofProject: project)
    tap("attachments")
    for name in names {
      tap(name)
      saveToFiles(name)
    }

    try open(session: session, reset: false)
    // Held in the queue as Manual, the message can be read back and never reaches the CLI.
    tap("When to send", timeout: 30)
    tapMenuItem("Manual")
    for name in names { attachFromFiles(name) }
    attach("Attached files")
    eventually("The files were not uploaded", timeout: 60) { self.button("Add to queue").isEnabled }
    tap("Add to queue")
    eventually("The message did not reach the queue", timeout: 30) { self.queuedPaths(session).count == names.count }
    for (name, path) in zip(names, queuedPaths(session)) {
      XCTAssertTrue(path.contains("/\(session)/"), "\(path) is outside the session's scratch directory")
      let arrived = try Data(contentsOf: URL(fileURLWithPath: path))
      let original = try Data(contentsOf: URL(fileURLWithPath: host.fixture("library/attachments/\(name)")))
      XCTAssertEqual(arrived, original, "\(name) did not arrive whole")
    }
  }

  private func queuedPaths(_ session: String) -> [String] {
    let messages = peer.record("message_queues", session)?["messages"] as? [DaemonPeer.Record] ?? []
    let segments = messages.flatMap { $0["segments"] as? [DaemonPeer.Record] ?? [] }
    return segments.filter { $0["kind"] as? String == "file" }.compactMap { $0["path"] as? String }
  }

  // MARK: The file picker

  @MainActor
  func testThePickerWalksIntoFoldersAndFindsWholePaths() throws {
    let project = try addProject("library", name: "Mentions")
    let session = try openSession("Mentioning files", project: project)
    waitUntilIdle(session)
    try open(session: session)
    composer.waitOrFail(30).tap()
    composer.typeText("@")
    let picker = app.navigationBars["Sessions and files"].waitOrFail()
    for folder in ["src", "src/app", "src/app/deeply", "src/app/deeply/nested"] {
      pickerRow(folder).waitOrFail().tap()
      text("This folder").waitOrFail()
    }
    attach("Walked into a folder")
    pickerRow("src/app/deeply/nested/Leaf.swift").waitOrFail().tap()
    picker.waitGone()
    eventually("The file is not in the message") { (self.composer.value as? String ?? "").contains("Leaf.swift") }

    composer.typeText(" @")
    picker.waitOrFail()
    replaceText(in: app.searchFields.firstMatch, with: "src/app/main.swift")
    pickerRow("src/app/main.swift").waitOrFail().tap()
    picker.waitGone()
    eventually("The file found by its path is not in the message") {
      (self.composer.value as? String ?? "").contains("main.swift")
    }
  }

  // MARK: Into the message

  @MainActor
  func testAddsAFileAndQuotesTheViewer() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone, "The panel covers the session on a phone")
    let project = try addProject("library", name: "Context")
    let session = try openSession("Taking context", project: project)
    waitUntilIdle(session)
    try open(session: session)
    composer.waitOrFail(30)
    tap("More")
    choosePanel("Files")
    menu(on: button("README.md"))
    tapMenuItem("Add as context")
    eventually("Add as context did not uncover the composer with the added path") {
      self.composer.isHittable && (self.composer.value as? String ?? "").contains("README.md")
    }

    tap("More")
    choosePanel("Files")
    tap("attachments")
    tap("Sample.swift")
    app.navigationBars["Sample.swift"].waitOrFail()
    let source = app.textViews.firstMatch.waitOrFail()
    let start = source.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 42, dy: 16))
    start.press(forDuration: 1)
    element("Select all").waitOrFail().tap()
    if !element("Quote").waitForExistence(timeout: 1) { start.tap() }
    element("Quote").waitOrFail().tap()
    eventually("Quote did not uncover the composer with the file and the quote") {
      let message = self.composer.value as? String ?? ""
      return self.composer.isHittable && message.contains("README.md")
        && message.contains("> func sample() -> Int { 42 }")
    }
  }

  @MainActor
  func testQuotesTheTerminalsSelection() throws {
    let session = try openSession("Quoted terminal")
    waitUntilIdle(session)
    try open(session: session)
    terminal.waitOrFail(30)
    eventually("The CLI drew nothing", timeout: 30) { self.screen.contains("Codex") }
    let rows = (terminal.value as? String ?? "").components(separatedBy: "\n")
    let row = try XCTUnwrap(rows.firstIndex { $0.contains("Codex") })
    let column = try XCTUnwrap(rows[row].range(of: "Codex")).lowerBound.utf16Offset(in: rows[row]) + 2
    let width = try XCTUnwrap(peerWidth(session))
    let cell = CGSize(
      width: terminal.frame.width / CGFloat(width), height: terminal.frame.height / CGFloat(rows.count))
    terminal.coordinate(withNormalizedOffset: .zero)
      .withOffset(CGVector(dx: (CGFloat(column) + 0.5) * cell.width, dy: (CGFloat(row) + 0.5) * cell.height))
      .press(forDuration: 1.2)
    // The menu first offers to select the word pressed on, and Quote once there is a selection.
    element("Select").waitOrFail().tap()
    let quote = element("Quote").waitOrFail()
    attach("Terminal selection")
    quote.tap()
    // The CLI can redraw between the reading and the press, so the word may be another one; the composer draws the quote's
    // mark instead of its characters.
    let quoted = { (self.composer.value as? String ?? "").trimmingCharacters(in: CharacterSet(charactersIn: "> \n")) }
    let words = Set(rows.joined(separator: " ").split(whereSeparator: { !$0.isLetter }).map(String.init))
    eventually("The selection is not quoted in the message") { words.contains(quoted()) }
    attach("Quoted selection")
  }

  @MainActor
  private func peerWidth(_ session: String) -> Int? {
    let watcher = attachPeer(session)
    eventually("The peer was told no size") { watcher.size != nil }
    return watcher.size?.columns
  }
}
