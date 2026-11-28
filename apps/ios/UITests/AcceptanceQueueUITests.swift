import XCTest

/// The composer queue against a real daemon, changed by a second client while the app edits, saves and transfers its
/// messages. No message reaches a model: a session whose When idle messages have to wait has its CLI ended first, and
/// every other message is Manual.
///
/// The host runs either the current daemon or a released one that ignores the content an edit began from (0.2.5,
/// 0.2.6); `host.mjs start --octoboardd` takes it. Tests of a refusal only the current one gives are skipped on the
/// others. That a mode is not put back where the queue already shows other content by the time a save is answered
/// depends on which of two messages milliseconds apart comes first, so `ComposerQueueTests` checks it, not these.
final class AcceptanceQueueUITests: AcceptanceTestCase {
  /// How long the slowed link holds each message, each way: time to act in the app before it hears of a change.
  private static let latency = 5_000
  /// Long enough for a request over the slowed link, its answer and the request that follows.
  private static let slowTimeout: TimeInterval = 45

  private var isLinkSlow = false

  override func tearDownWithError() throws {
    if isLinkSlow {
      // Messages on their way would be overtaken on the faster link, so the app's connection ends first.
      let shown = app
      MainActor.assumeIsolated { shown?.terminate() }
      try AcceptanceHost.tell(Self.hostVariable, "throttle", "off")
    }
    try super.tearDownWithError()
  }

  // MARK: An edit another client overtakes

  @MainActor
  func testContentChangedElsewhereEndsTheEditAndLeavesTheMessageManual() throws {
    let session = try openInterruptedSession("Overtaken edit")
    let message = try enqueue("Original", mode: "when_idle", in: session)
    replaceText(in: composer.waitOrFail(30), with: "New draft")
    edit(row: 0, of: 1)
    waitForQueue(of: session, [Queued("Original", "manual")])
    replaceText(in: editor, with: "My edit")

    // Only the mode changes. The message queued after it shows that the app has heard of it.
    try peer.ask("set_queued_message_mode", ["session": session, "message": message, "mode": "when_idle"])
    try enqueue("Marker", in: session)
    button("2 queued messages").waitOrFail()
    XCTAssertTrue(button("Cancel").exists, "A change of mode alone ended the edit")
    XCTAssertEqual(editor.value as? String, "My edit")
    try peer.ask("set_queued_message_mode", ["session": session, "message": message, "mode": "manual"])

    try change(message, of: session, to: "Changed elsewhere")
    expectEditKept()
    XCTAssertEqual(queue(of: session), [Queued("Changed elsewhere", "manual"), Queued("Marker", "manual")])
  }

  @MainActor
  func testACommandFlagChangedElsewhereEndsTheEdit() throws {
    let session = try openInterruptedSession("Overtaken command")
    let message = try enqueue("/compact", mode: "when_idle", in: session)
    replaceText(in: composer.waitOrFail(30), with: "New draft")
    edit(row: 0, of: 1)
    waitForQueue(of: session, [Queued("/compact", "manual")])
    replaceText(in: editor, with: "My edit")

    try peer.ask("update_queued_message", ["session": session, "message": message, "command": true])
    expectEditKept()
    XCTAssertEqual(queue(of: session), [Queued("/compact", "manual", command: true)])
  }

  @MainActor
  func testASaveRefusedForAConflictKeepsTheEditAsANewMessage() throws {
    let session = try openInterruptedSession("Conflicting save")
    try XCTSkipUnless(try checksContent(in: session), "This daemon ignores the content an edit began from")
    let message = try enqueue("Original", mode: "when_idle", in: session)
    replaceText(in: composer.waitOrFail(30), with: "New draft")
    edit(row: 0, of: 1)
    waitForQueue(of: session, [Queued("Original", "manual")])
    replaceText(in: editor, with: "My edit")

    // The app saves before it can hear of the change.
    try slowLink()
    try change(message, of: session, to: "Changed elsewhere")
    tap("Save")
    let alert = app.alerts["Could not change the queued message"].waitOrFail(Self.slowTimeout)
    XCTAssertFalse(keptNotice.exists, "The notice shows behind the alert")
    alert.buttons["OK"].tap()
    expectEditKept()
    XCTAssertEqual(queue(of: session), [Queued("Changed elsewhere", "manual")])
  }

  /// Checks that the edit has ended, what the editor held following the message set aside, and that the user is told.
  /// The notice comes well after the edit ended, so a mode put back at its end has reached the daemon by then.
  @MainActor
  private func expectEditKept() {
    keptNotice.waitOrFail(20)
    button("Cancel").waitGone()
    XCTAssertEqual(composer.waitOrFail().value as? String, "New draft\nMy edit")
  }

  @MainActor
  private var keptNotice: XCUIElement {
    app.descendants(matching: .any)
      .matching(NSPredicate(format: "label CONTAINS 'Your edit is kept as a new message'")).firstMatch
  }

  // MARK: Saving and cancelling

  /// The whole of what a daemon that ignores the content an edit began from is to give, and the same on the current one.
  @MainActor
  func testSavingAndCancellingGiveTheModeBack() throws {
    let session = try openInterruptedSession("Saved edit")
    let checks = try checksContent(in: session)
    XCTContext.runActivity(named: "The daemon \(checks ? "checks" : "ignores") the content an edit began from") { _ in }
    try enqueue("Original", mode: "when_idle", in: session)
    replaceText(in: composer.waitOrFail(30), with: "New draft")
    edit(row: 0, of: 1)
    waitForQueue(of: session, [Queued("Original", "manual")])
    replaceText(in: editor, with: "Saved in the app")
    tap("Save")
    button("Cancel").waitGone()
    waitForQueue(of: session, [Queued("Saved in the app", "when_idle")])
    XCTAssertEqual(composer.waitOrFail().value as? String, "New draft")

    edit(row: 0, of: 1)
    waitForQueue(of: session, [Queued("Saved in the app", "manual")])
    replaceText(in: editor, with: "Never saved")
    tap("Cancel")
    waitForQueue(of: session, [Queued("Saved in the app", "when_idle")])
    XCTAssertEqual(composer.waitOrFail().value as? String, "New draft")
    XCTAssertFalse(app.alerts.firstMatch.exists, "A save or a mode put back was refused")
  }

  @MainActor
  func testWhileASaveIsOnItsWayNoOtherEditStartsAndCancelIsUnavailable() throws {
    let session = try openInterruptedSession("Slow save")
    try enqueue("First", mode: "when_idle", in: session)
    try enqueue("Other", in: session)
    composer.waitOrFail(30)
    edit(row: 0, of: 2)
    waitForQueue(of: session, [Queued("First", "manual"), Queued("Other", "manual")])
    replaceText(in: editor, with: "Saved slowly")

    try slowLink()
    tap("Save")
    XCTAssertFalse(button("Cancel").waitOrFail().isEnabled, "Cancel is available while the save is on its way")
    openActions(row: 1, of: 2)
    XCTAssertFalse(button(startingWith: "Edit").waitOrFail().isEnabled, "Edit is available while a save is on its way")
    waitForQueue(
      of: session, [Queued("Saved slowly", "when_idle"), Queued("Other", "manual")], timeout: Self.slowTimeout)
  }

  // MARK: Queue actions

  @MainActor
  func testQueueActionsReachTheDaemonAndAnEditKeepsTheMentionInPlace() throws {
    let session = try openInterruptedSession("Queue actions")
    let mention: DaemonPeer.Record = [
      "kind": "mention", "mention": "file", "label": "README.md", "content": host.fixture("library/README.md"),
    ]
    let segments: [DaemonPeer.Record] = [
      ["kind": "text", "text": "Read "], mention, ["kind": "text", "text": " first"],
    ]
    try peer.ask("create_queued_message", ["session": session, "segments": segments, "mode": "manual"])
    try enqueue("Second", mode: "when_idle", in: session)
    try enqueue("Third", in: session)
    composer.waitOrFail(30)

    openActions(row: 0, of: 3)
    XCTAssertTrue(button(containing: "README.md").exists, "The queue does not show the mention")
    tapMenuItem("Move later")
    let mentioning = Queued("Read \(host.fixture("library/README.md")) first", "manual")
    waitForQueue(of: session, [Queued("Second", "when_idle"), mentioning, Queued("Third", "manual")])
    openRowActions(0)
    tapMenuItem("Manual")
    waitForQueue(of: session, [Queued("Second", "manual"), mentioning, Queued("Third", "manual")])
    openRowActions(2)
    tapMenuItem("Withdraw")
    waitForQueue(of: session, [Queued("Second", "manual"), mentioning])
    tap("Close")

    edit(row: 1, of: 2)
    eventually("The editor does not name the mention") {
      (self.editor.value as? String)?.contains("README.md") == true
    }
    // Nothing was typed in the composer before, and the caret is at the end of the message all the same.
    editor.typeText(" now")
    tap("Save")
    button("Cancel").waitGone()
    eventually("The daemon does not have the edited message") {
      self.queue(of: session).last?.text == "\(mentioning.text) now"
    }
    let saved = messages(of: session).last?["segments"] as? [DaemonPeer.Record] ?? []
    XCTAssertEqual(saved.compactMap { $0["kind"] as? String }, ["text", "mention", "text"])
    XCTAssertEqual(saved.dropFirst().first?["content"] as? String, mention["content"] as? String)
  }

  // MARK: A message written in the app

  /// An image picked in Files goes as an image, as one of the photo library does. Both files come from the fixtures,
  /// saved from the file viewer to the Simulator's Files first.
  @MainActor
  func testAMessageWrittenWithChipsKeepsTheirPlacesInTheQueueAndTheEditor() throws {
    let project = try addProject("library", name: "Written with chips")
    let session = try openSession("Writing with chips", project: project)
    waitUntilIdle(session)
    try open()
    openPanel("Files", ofProject: project)
    for (folder, name) in [("attachments", "report.pdf"), ("images", "gradient.png")] {
      tap(folder)
      tap(name)
      saveToFiles(name)
    }

    try open(session: session, reset: false)
    // Held in the queue as Manual, the message never reaches the CLI.
    tap("When to send", timeout: 30)
    tapMenuItem("Manual")
    composer.waitOrFail().tap()
    composer.typeText("See @")
    let picker = app.navigationBars["Sessions and files"].waitOrFail()
    // The list without a search is longer than the sheet.
    replaceText(in: app.searchFields.firstMatch, with: "README.md")
    pickerRow("README.md").waitOrFail().tap()
    picker.waitGone()
    typeAtTheEnd("and ")
    attachFromFiles("gradient.png")
    typeAtTheEnd(" with ")
    attachFromFiles("report.pdf")
    typeAtTheEnd(" today")
    eventually("The field does not show the message with its chips in place", timeout: 60) {
      self.composer.value as? String == "See README.md and gradient.png with report.pdf today"
    }
    attach("Written message")
    tap("Add to queue")

    eventually("The message did not reach the queue", timeout: 30) { self.messages(of: session).count == 1 }
    XCTAssertEqual(messages(of: session).first?["mode"] as? String, "manual")
    let sent = sentSegments(of: session)
    let image = try XCTUnwrap(sent.first { $0["kind"] == "image" }?["path"], "No image in \(sent)")
    let file = try XCTUnwrap(sent.first { $0["kind"] == "file" }?["path"], "No file in \(sent)")
    XCTAssertEqual(
      sent,
      [
        ["kind": "text", "text": "See "],
        ["kind": "mention", "mention": "file", "label": "README.md", "content": "README.md"],
        ["kind": "text", "text": " and "], ["kind": "image", "path": image],
        ["kind": "text", "text": " with "], ["kind": "file", "path": file], ["kind": "text", "text": " today"],
      ])
    let originals = [image: "library/images/gradient.png", file: "library/attachments/report.pdf"]
    try expectWhole(originals, of: session)

    // The daemon names a saved image itself, and a chip is named by its file.
    let imageName = URL(fileURLWithPath: image).lastPathComponent
    let fileName = URL(fileURLWithPath: file).lastPathComponent
    tap("1 queued message")
    let line = button(containing: "README.md").waitOrFail().label
    expect(["See", "README.md", "and", imageName, "with", fileName, "today"], inOrderIn: line)
    attach("Chips in the queue")
    openRowActions(0)
    tapMenuItem("Edit")
    let restored = "See README.md and \(imageName) with \(fileName) today"
    eventually("The editor does not have the chips back in place") { self.editor.value as? String == restored }
    attach("Chips in the editor")
    editor.typeText(" again")
    tap("Save")
    button("Cancel").waitGone()
    let edited = Array(sent.dropLast()) + [["kind": "text", "text": " today again"]]
    eventually("The saved message is \(self.sentSegments(of: session)), not \(edited)") {
      self.sentSegments(of: session) == edited
    }
    try expectWhole(originals, of: session)
  }

  /// Types `text` at the end of the message. A system picker can leave the field without focus, which a tap beside its
  /// last line gives back with the caret at the end, as a tap on a file's chip would open the file.
  @MainActor
  private func typeAtTheEnd(_ text: String) {
    composer.waitOrFail()
    if !composer.hasKeyboardFocus {
      composer.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.95)).tap()
      eventually("The field did not take focus") { self.composer.hasKeyboardFocus }
    }
    composer.typeText(text)
  }

  /// The segments of the first queued message as the second client reads them, each with its text fields.
  private func sentSegments(of session: String) -> [[String: String]] {
    let segments = messages(of: session).first?["segments"] as? [DaemonPeer.Record] ?? []
    return segments.map { $0.compactMapValues { $0 as? String } }
  }

  /// Checks that the file at each path is the session's own and holds what its fixture does.
  private func expectWhole(_ files: [String: String], of session: String) throws {
    for (path, fixture) in files {
      XCTAssertTrue(path.contains("/\(session)/"), "\(path) is outside the session's directory")
      let original = try Data(contentsOf: URL(fileURLWithPath: host.fixture(fixture)))
      XCTAssertEqual(try Data(contentsOf: URL(fileURLWithPath: path)), original, "\(fixture) did not arrive whole")
    }
  }

  private func expect(_ parts: [String], inOrderIn line: String) {
    var rest = line[...]
    for part in parts {
      guard let found = rest.range(of: part) else {
        XCTFail("\(part) is not in its place in: \(line)")
        return
      }
      rest = rest[found.upperBound...]
    }
  }

  // MARK: Transfer to

  /// The sessions a project's session is offered are its project's alone, one with no process running among them.
  @MainActor
  func testTransferFromAProjectsSessionListsOnlyThatProjectsOtherSessions() throws {
    try requirePhone()
    let project = try addProject("library", name: "Own project")
    let sibling = try addProject("library/docs", name: "Sibling project")
    let elsewhere = try makeConsole("Elsewhere \(UUID().uuidString.prefix(8))", on: peer)
    addTeardownBlock { try self.removeConsole(elsewhere) }
    // The same directory, as a project of another console.
    let twin = try addProject("library", name: "Twin project", in: elsewhere)

    let source = try openSession("Source", project: project)
    let interrupted = try openSession("Interrupted target", project: project)
    waitUntilIdle(interrupted)
    endCLI(of: interrupted)
    try archive(try openSession("Archived target", project: project))
    let newer = try openSession("Newer target", project: project)
    _ = try openSession("In the sibling project", project: sibling)
    _ = try openSession("At the console")
    _ = try openSession("In the twin project", project: twin, in: elsewhere)
    _ = try openSession("At the other console", in: elsewhere)
    try enqueue("Already there", in: interrupted)
    try enqueue("Moved", in: source)
    try enqueue("Staying", in: source)

    try open(session: source)
    composer.waitOrFail(30)
    openActions(row: 0, of: 2)
    tapMenuItem("Transfer to")
    let interruptedItem = offered("Interrupted target").waitOrFail()
    let newerItem = offered("Newer target").waitOrFail()
    XCTAssertLessThan(newerItem.frame.minY, interruptedItem.frame.minY, "The newest session is not first")
    let others = [
      "Source", "Archived target", "In the sibling project", "At the console", "In the twin project",
      "At the other console",
    ]
    for title in others { XCTAssertFalse(offered(title).exists, "\(title) is offered") }
    attach("Transfer to in a project")
    interruptedItem.tap()
    waitForQueue(of: interrupted, [Queued("Already there", "manual"), Queued("Moved", "manual")])
    waitForQueue(of: source, [Queued("Staying", "manual")])
    XCTAssertEqual(queue(of: newer), [])
  }

  @MainActor
  func testTransferListsTheLevelsSessionsNewestFirstAndMovesTheMessage() throws {
    try requirePhone()
    let project = try addProject("library", name: "Another level")
    _ = try openSession("In a project", project: project)
    let source = try openSession("Source")
    try enqueue("Moved", in: source)
    try open(session: source)
    composer.waitOrFail(30)
    openActions(row: 0, of: 1)
    tapMenuItem("Transfer to")
    XCTAssertFalse(button("No sessions to transfer to").waitOrFail().isEnabled)
    XCTAssertFalse(offered("In a project").exists, "A project's session is offered to a console session")
    closeMenu()

    let older = try openSession("Older target")
    try archive(try openSession("Archived target"))
    let newer = try openSession("Newer target")
    try enqueue("Already there", in: older)
    // Heard after the sessions, so the app knows them once it counts this message.
    try enqueue("Staying", in: source)
    tap("Close")
    button("2 queued messages").waitOrFail()

    openActions(row: 0, of: 2)
    tapMenuItem("Transfer to")
    let olderItem = offered("Older target").waitOrFail()
    let newerItem = offered("Newer target").waitOrFail()
    XCTAssertLessThan(newerItem.frame.minY, olderItem.frame.minY, "The newest session is not first")
    for item in [olderItem, newerItem] {
      XCTAssertTrue(item.label.contains("("), "No account beside the agent: \(item.label)")
    }
    for title in ["Source", "Archived target", "In a project"] {
      XCTAssertFalse(offered(title).exists, "\(title) is offered")
    }
    attach("Transfer to")
    olderItem.tap()
    waitForQueue(of: older, [Queued("Already there", "manual"), Queued("Moved", "manual")])
    waitForQueue(of: source, [Queued("Staying", "manual")])
    XCTAssertEqual(queue(of: newer), [])

    openRowActions(0)
    tapMenuItem("Edit")
    editor.waitOrFail()
    openActions(row: 0, of: 1)
    XCTAssertFalse(button("Transfer to").waitOrFail().isEnabled, "Transfer to is available while the message is edited")
  }

  @MainActor
  func testATransferToAFullQueueNamesTheTarget() throws {
    try requirePhone()
    let source = try openSession("Source")
    let target = try openSession("Full target")
    for number in 1...100 { try enqueue("Message \(number)", in: target) }
    try enqueue("Refused", in: source)
    try open(session: source)
    composer.waitOrFail(30)
    openActions(row: 0, of: 1)
    tapMenuItem("Transfer to")
    offered("Full target").waitOrFail().tap()
    expectTransferRefused(naming: "Full target")
    XCTAssertEqual(queue(of: source), [Queued("Refused", "manual")])
    XCTAssertEqual(queue(of: target).count, 100)
  }

  @MainActor
  func testATransferToASessionArchivedMeanwhileNamesTheTarget() throws {
    try requirePhone()
    let source = try openSession("Source")
    let target = try openSession("Leaving target")
    try enqueue("Refused", in: source)
    try open(session: source)
    composer.waitOrFail(30)
    openActions(row: 0, of: 1)
    tapMenuItem("Transfer to")
    let item = offered("Leaving target").waitOrFail()
    // The menu still offers the session: the app hears of its archiving only after the choice.
    try slowLink()
    try archive(target)
    item.tap()
    expectTransferRefused(naming: "Leaving target")
    XCTAssertEqual(queue(of: source), [Queued("Refused", "manual")])
  }

  /// On an iPad the sidebar behind the queue lists the same sessions, so what the menu offers cannot be told apart.
  @MainActor
  private func requirePhone() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone, "The sidebar lists the same sessions on an iPad")
  }

  /// The session `title` in the open Transfer to menu, whose items are read out with their agent.
  @MainActor
  private func offered(_ title: String) -> XCUIElement {
    let item = NSPredicate(format: "label BEGINSWITH %@ AND label CONTAINS %@", isolated(title), isolated("Codex"))
    return app.buttons.matching(item).firstMatch
  }

  @MainActor
  private func expectTransferRefused(naming target: String) {
    let alert = app.alerts["Could not transfer the message"].waitOrFail(Self.slowTimeout)
    let named = alert.staticTexts.matching(
      NSPredicate(format: "label CONTAINS 'Session: ' AND label CONTAINS %@", isolated(target)))
    XCTAssertTrue(named.firstMatch.exists, "The alert does not name \(target)")
    attach("Refused transfer")
    alert.buttons["OK"].tap()
  }

  // MARK: Setting up

  /// Shows a session in the app and ends its CLI, so that its When idle messages wait until it is resumed. Choosing an
  /// interrupted session in the list would resume it, so the CLI ends once the app shows the session. The composer
  /// is back with the first message queued.
  @MainActor
  private func openInterruptedSession(_ title: String) throws -> String {
    let session = try openSession(title)
    waitUntilIdle(session)
    try open(session: session)
    composer.waitOrFail(30)
    endCLI(of: session)
    button("Resume").waitOrFail()
    return session
  }

  /// Ends the CLI of `session`, which awaits a message, as its user would.
  @MainActor
  private func endCLI(of session: String) {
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

  /// Queues `text` through the second client and returns the message's ID.
  @discardableResult
  private func enqueue(_ text: String, mode: String = "manual", in session: String) throws -> String {
    let fields: DaemonPeer.Record = ["session": session, "segments": segments(text), "mode": mode]
    return try XCTUnwrap(try peer.ask("create_queued_message", fields)["message"] as? String)
  }

  private func change(_ message: String, of session: String, to text: String) throws {
    try peer.ask("update_queued_message", ["session": session, "message": message, "segments": segments(text)])
  }

  private func segments(_ text: String) -> [DaemonPeer.Record] { [["kind": "text", "text": text]] }

  /// Whether the daemon checks the content a change is for, which its answer to one that names it tells. Leaves the
  /// queue of `session` empty.
  private func checksContent(in session: String) throws -> Bool {
    let message = try enqueue("Probe", in: session)
    let base: DaemonPeer.Record = ["segments": segments("Probe"), "command": false]
    let fields: DaemonPeer.Record = [
      "session": session, "message": message, "base": base, "segments": segments("Probed"),
    ]
    let reply = try peer.ask("update_queued_message", fields)
    try peer.ask("withdraw_queued_message", ["session": session, "message": message])
    return reply["type"] as? String == "queued_message_updated"
  }

  /// Slows the host's link for the rest of the test.
  private func slowLink() throws {
    isLinkSlow = true
    try AcceptanceHost.tell(Self.hostVariable, "throttle", "100000", "100000", "\(Self.latency)")
  }

  // MARK: The queue as the second client reads it

  /// A queued message: its text with each mention as what it sends, the mode it waits in and whether it is a command.
  private struct Queued: Equatable {
    var text: String
    var mode: String
    var command: Bool

    init(_ text: String, _ mode: String, command: Bool = false) {
      self.text = text
      self.mode = mode
      self.command = command
    }
  }

  private func messages(of session: String) -> [DaemonPeer.Record] {
    peer.record("message_queues", session)?["messages"] as? [DaemonPeer.Record] ?? []
  }

  private func queue(of session: String) -> [Queued] {
    messages(of: session).map { message in
      let segments = message["segments"] as? [DaemonPeer.Record] ?? []
      let text = segments.compactMap { ($0["text"] ?? $0["content"]) as? String }.joined()
      return Queued(text, message["mode"] as? String ?? "", command: message["command"] as? Bool ?? false)
    }
  }

  @MainActor
  private func waitForQueue(
    of session: String, _ expected: [Queued], timeout: TimeInterval = 10, file: StaticString = #filePath,
    line: UInt = #line
  ) {
    eventually(
      "The daemon's queue is \(self.queue(of: session)), not \(expected)", timeout: timeout, file: file, line: line
    ) { self.queue(of: session) == expected }
  }

  // MARK: The queue in the app

  /// The composer's field while it holds a queued message.
  @MainActor
  private var editor: XCUIElement { app.textViews["Queued message"].firstMatch }

  /// Opens the queue of `count` messages and the actions of the one in `row`.
  @MainActor
  private func openActions(row: Int, of count: Int) {
    tap(count == 1 ? "1 queued message" : "\(count) queued messages")
    openRowActions(row)
  }

  /// Opens the actions of the message in `row` of the open queue.
  @MainActor
  private func openRowActions(_ row: Int) {
    let menus = app.buttons.matching(NSPredicate(format: "label == 'Message actions'"))
    let menu = menus.element(boundBy: row).waitOrFail()
    eventually("The message's actions are unavailable") { menu.isEnabled && menu.isHittable }
    menu.tap()
  }

  @MainActor
  private func edit(row: Int, of count: Int) {
    openActions(row: row, of: count)
    tapMenuItem("Edit")
    editor.waitOrFail()
  }

  /// Closes the open menu with a tap beside it, which reaches nothing else.
  @MainActor
  private func closeMenu() {
    let item = button("No sessions to transfer to")
    for _ in 0..<2 where item.exists {
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.97)).tap()
      _ = item.waitForNonExistence(timeout: 2)
    }
    button("Withdraw").waitGone()
  }
}
