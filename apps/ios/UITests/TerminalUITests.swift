import XCTest
import notify

/// A session's terminal and its composer, and the terminal's path links. The demo terminals echo what they are sent,
/// control characters in caret notation, and the terminal exposes the rows on screen as its accessibility value, so
/// what reached the terminal can be read, and each path link on screen as a link element.
final class TerminalUITests: UITestCase {
  @MainActor
  private var terminal: XCUIElement { app.otherElements["Terminal input"].firstMatch }

  @MainActor
  private var screen: String { terminal.value as? String ?? "" }

  /// The rows on screen run together: a line longer than the terminal is wide goes on in the next row.
  @MainActor
  private var unwrapped: String { screen.replacingOccurrences(of: "\n", with: "") }

  /// Waits until the terminal shows `text`, on one row or wrapped across several.
  @MainActor
  private func expectScreen(_ text: String, file: StaticString = #filePath, line: UInt = #line) {
    eventually("The terminal does not show \(text):\n\(screen)", file: file, line: line) {
      self.unwrapped.contains(text)
    }
  }

  /// Types `text` with the software keyboard's keys. The iPhone's input accessory can leave the keys without
  /// XCTest hit points even while their frames are on screen.
  @MainActor
  private func typeOnKeyboard(_ text: String) {
    app.keyboards.firstMatch.waitOrFail()
    // A fresh simulator can cover the keys with the system's slide-to-type introduction.
    if self.text(containing: "Speed up your typing by sliding").exists {
      tap("Continue")
    }
    for character in text {
      let key = app.keyboards.keys[String(character)].waitOrFail()
      key.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    }
  }

  @MainActor
  private func openTerminal(_ arguments: [String] = []) {
    launchDetail(["-demoDevice", "0"] + arguments)
    terminal.waitOrFail()
    expectScreen("Tests: 27 passed")
  }

  @MainActor
  func testDeviceReconnectTakesPrecedenceAndLeavesBackAvailable() {
    launchDetail(["-demoDevice", "0", "-demoConnection", "reconnecting", "-demoTerminal", "reconnecting"])
    let feedback = app.descendants(matching: .any).matching(identifier: "loading-toast")
    eventually("Expected one device reconnect message") {
      feedback.count == 1 && feedback.firstMatch.label.hasPrefix("Reconnecting")
        && !feedback.firstMatch.label.contains("the terminal")
    }
    XCTAssertFalse(app.navigationBars.progressIndicators.firstMatch.exists)
    backToSessions()
    expectSessionList()
    eventually("The list should retain the device feedback") { feedback.count == 1 }
  }

  @MainActor
  func testTerminalRetriesWhileTheDeviceRemainsConnected() {
    launchDetail(["-demoDevice", "0", "-demoTerminal", "reconnecting"])
    let feedback = app.descendants(matching: .any).matching(identifier: "loading-toast")
    eventually("Expected a single terminal reconnect message") {
      feedback.count == 1 && feedback.firstMatch.label == "Reconnecting the terminal…"
    }
  }

  @MainActor
  func testInterruptedSessionKeepsItsResumeActionDuringDeviceReconnect() {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-docs", "-demoConnection", "reconnecting"])
    app.descendants(matching: .any).matching(identifier: "loading-toast").firstMatch.waitOrFail()
    XCTAssertTrue(button("Resume").isHittable)
    XCTAssertFalse(text("Reconnecting the terminal…").exists)
  }

  @MainActor
  func testRefusalReplacesProgressWithRetry() {
    launchDetail(["-demoDevice", "0", "-demoConnection", "refused"])
    button("Try again").waitOrFail()
    XCTAssertFalse(app.descendants(matching: .any).matching(identifier: "loading-toast").firstMatch.exists)
    tap("Try again")
    button("Try again").waitGone()
  }

  @MainActor
  func testOpensInTheTerminalWithoutAViewSwitch() {
    openTerminal()
    app.textViews["Message to the session"].waitOrFail()
    XCTAssertFalse(button("Show message view").exists)
    XCTAssertFalse(button("Show conversation view").exists)
  }

  @MainActor
  func testAnswersAnApprovalInTheTerminal() {
    answerPrompt("permission", instruction: "Allow the build?", key: "y", confirmation: "Build allowed")
  }

  @MainActor
  func testAnswersAQuestionInTheTerminal() {
    answerPrompt("question", instruction: "Which color?", key: "b", confirmation: "Color selected: blue")
  }

  @MainActor
  private func answerPrompt(_ scenario: String, instruction: String, key: String, confirmation: String) {
    openTerminal(["-demoTerminal", scenario])
    let waiting = text("The agent is waiting for your answer in the conversation view.")
    expectScreen(instruction)
    XCTAssertFalse(waiting.exists)
    terminal.tap()
    typeOnKeyboard(key)
    let enter = app.keyboards.buttons["Return"].firstMatch.waitOrFail()
    enter.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    expectScreen(confirmation)
    XCTAssertFalse(waiting.exists)
  }

  @MainActor
  func testArchivedSessionShowsReadOnlyHistoryUntilReopened() {
    launch(["-demoDevice", "0", "-demoArchive", "project"])
    button(startingWith: "Old investigation").waitOrFail().tap()
    text("Session history").waitOrFail()
    text("The investigation is complete.").waitOrFail()
    XCTAssertFalse(terminal.exists)
    XCTAssertFalse(app.textViews["Message to the session"].exists)

    tap("Reopen")
    terminal.waitOrFail()
    expectScreen("(s-old)")
    app.textViews["Message to the session"].waitOrFail()
  }

  @MainActor
  func testInterruptedSessionResumesIntoItsTerminal() {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-docs"])
    text("Not running").waitOrFail()
    app.textViews["Message to the session"].waitOrFail()
    tap("Resume")
    button("Resume").waitGone()
    terminal.waitOrFail()
    expectScreen("(s-docs)")
    terminal.tap()
    typeOnKeyboard("x")
    expectScreen("> x")
  }

  /// A message is sent from the composer, which empties it.
  @MainActor
  func testComposerSendsAMessage() {
    launch(["-demoDevice", "0", "-demoSession", "s-sidebar", "-demoTerminal", "watching"])
    button(startingWith: "Review the iOS sidebar,").waitOrFail().tap()
    terminal.waitOrFail()
    expectScreen("Tests: 27 passed")
    expectDetailTabs()
    let composer = app.textViews["Message to the session"]
    XCTAssertFalse(button("Send").isEnabled)
    replaceText(in: composer, with: "Run the tests")
    XCTAssertTrue(button("Send").isEnabled)
    tap("Send")
    eventually("The composer was not emptied") {
      (composer.value as? String ?? "").isEmpty || composer.value as? String == "Write a message for the agent"
    }
  }

  /// While the composer's field has the keyboard, the composer offers Hide keyboard in the conversation view too, once,
  /// without the terminal's key row, and it lowers the keyboard.
  @MainActor
  func testComposerFieldHidesTheKeyboard() {
    openTerminal()
    app.textViews["Message to the session"].waitOrFail().tap()
    app.keyboards.firstMatch.waitOrFail()
    button("Hide keyboard").waitOrFail()
    let hide = buttonsOutsideTheKeyboard("Hide keyboard")
    XCTAssertEqual(hide.count, 1, "Hide keyboard is offered more than once")
    XCTAssertFalse(button("Escape").exists, "The terminal's key row shows over the composer's keyboard")
    hide.first?.tap()
    app.keyboards.firstMatch.waitGone()
  }

  /// Stop shows while the session works, and interrupts the turn.
  @MainActor
  func testStopInterruptsTheTurn() {
    openTerminal(["-demoSession", "s-sync"])
    tap("Stop")
    text(containing: "The turn was interrupted.").waitOrFail()
    button("Stop").waitGone()
  }

  @MainActor
  private func showShortcuts() {
    tap("Terminal shortcuts")
    button("Control").waitOrFail()
  }

  @MainActor
  private func capture(_ name: String) {
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }

  @MainActor
  func testSuperSendsTheTerminalModifier() {
    openTerminal(["-demoSuper", "YES"])
    showShortcuts()
    let modifier = app.buttons.matching(NSPredicate(format: "label ENDSWITH 'Super'")).firstMatch
    modifier.waitOrFail().tap()
    tap("Choose key")
    tapMenuItem("A–M")
    tapMenuItem("c")
    expectScreen("^[[99;9u")
    XCTAssertFalse(modifier.isSelected)
  }

  /// Only choosing a key on the bar consumes its modifiers. Direct input keeps its own keyboard.
  @MainActor
  func testKeyRowSendsTheMissingKeys() {
    openTerminal()
    XCTAssertFalse(button("Escape").exists)
    terminal.tap()
    app.keyboards.firstMatch.waitOrFail()
    XCTAssertFalse(button("Escape").exists)
    capture("direct")
    showShortcuts()
    let shortcuts = button("Terminal shortcuts")
    XCTAssertTrue(shortcuts.isSelected)
    XCTAssertFalse(button("Super").exists)
    XCTAssertFalse(button("⌘ Super").exists)
    capture("bar")
    tap("Escape")
    expectScreen("^[")
    tap("Tab")
    expectScreen("^I")
    tap("Control")
    tap("Alt")
    capture("armed")
    tap("Choose key")
    capture("picker")
    tapMenuItem("A–M")
    tapMenuItem("c")
    expectScreen("^[^C")
    XCTAssertFalse(button("Control").isSelected)
    tap("Shift")
    tap("Shift")
    XCTAssertFalse(button("Shift").isSelected)
    tap("Choose key")
    tapMenuItem("F1–F12")
    tapMenuItem("F1")
    expectScreen("^[OP")
    tap("Control")
    tap("Alt")
    tap("Shift")
    button("Control").swipeLeft()
    tap("Up arrow")
    expectScreen("^[[1;8A")
    tap("Hide keyboard")
    app.keyboards.firstMatch.waitGone()
    shortcuts.tap()
    button("Escape").waitGone()
    XCTAssertFalse(shortcuts.isSelected)
  }

  @MainActor
  func testShortcutBarPreservesLandscapeDraft() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone, "A phone in landscape")
    XCUIDevice.shared.orientation = .landscapeLeft
    addTeardownBlock { @MainActor in XCUIDevice.shared.orientation = .portrait }
    // The fixed two-row composer can leave the demo's earlier test output above the viewport.
    launchDetail(["-demoDevice", "0"])
    terminal.waitOrFail()
    expectScreen("(s-sidebar)")
    let field = app.textViews["Message to the session"]
    let draft = String(repeating: "A draft with several lines of text. ", count: 6)
    replaceText(in: field, with: draft)
    let keyboard = app.keyboards.firstMatch.waitOrFail()
    XCTAssertFalse(button("Escape").exists)
    let cramped = keyboard.frame.minY - app.navigationBars.firstMatch.frame.maxY < 186
    showShortcuts()
    if cramped { keyboard.waitGone() }
    tap("Control")
    tap("Alt")
    tap("Left arrow")
    capture("landscape")
    XCTAssertEqual(field.value as? String, draft)
    let close = button("close-terminal-shortcuts")
    let send = button("Send")
    XCTAssertTrue(send.isEnabled)
    for element in [field, close, send] {
      XCTAssertTrue(element.isHittable, "\(element) out of reach")
      let bottom = keyboard.exists ? keyboard.frame.minY : app.windows.firstMatch.frame.maxY
      XCTAssertLessThanOrEqual(element.frame.maxY, bottom + 1)
    }
    XCTAssertGreaterThanOrEqual(terminal.frame.height, 44)
    tap("Shift")
    close.tap()
    button("Escape").waitGone()
    capture("closed")
    showShortcuts()
    XCTAssertFalse(button("Shift").isSelected)
    field.tap()
    keyboard.waitOrFail()
    if cramped { button("Escape").waitGone() }
    XCTAssertTrue(send.isHittable)
    XCTAssertEqual(field.value as? String, draft)
    tap("Hide keyboard")
    keyboard.waitGone()
    button("Escape").waitOrFail()
    XCTAssertEqual(field.value as? String, draft)
  }

  /// A program that asks for clicks (as Claude Code's and Codex's TUIs do) still has a tap raise the keyboard, and gets
  /// the click once, a press and a release, at the row tapped as the screen stood before the keyboard came up, as a
  /// click in the desktop window's terminal does both.
  @MainActor
  func testTapTakesTheInputWhereTheProgramTakesClicks() {
    openTerminal(["-demoMouse", "YES"])
    let rows = screen.components(separatedBy: "\n")
    // A row low on the screen, which the keyboard covers once it is up: a click reported after it rose would land
    // elsewhere. The surface holds the grid and between a quarter row and a row and a quarter more, taken as the middle.
    let row = rows.count - 6
    let frame = terminal.frame
    let rowHeight = frame.height / (CGFloat(rows.count) + 0.75)
    terminal.coordinate(withNormalizedOffset: .zero)
      .withOffset(CGVector(dx: 12, dy: (CGFloat(row) + 0.5) * rowHeight)).tap()
    app.keyboards.firstMatch.waitOrFail()
    // The click, in SGR encoding, echoed in caret notation: `^[[<0;<column>;<row>M`, then `m` for the release.
    eventually("The click's release was not reported:\n\(screen)") { self.clickReports().last?.end == "m" }
    let reports = clickReports()
    XCTAssertEqual(reports.map(\.end), ["M", "m"], "Not one press and one release:\n\(screen)")
    XCTAssertEqual(Set(reports.map(\.row)), [row + 1], "The click was not reported at the row tapped:\n\(screen)")
    typeOnKeyboard("x")
    expectScreen("x")
  }

  /// The mouse reports the screen shows, in order: their row and whether each is a press (`M`) or a release (`m`).
  @MainActor
  private func clickReports() -> [(row: Int, end: String)] {
    let text = unwrapped
    let pattern = try! NSRegularExpression(pattern: #"\^\[\[<0;\d+;(\d+)([Mm])"#)
    return pattern.matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap { match in
      guard let row = Range(match.range(at: 1), in: text), let end = Range(match.range(at: 2), in: text) else {
        return nil
      }
      return (Int(text[row]) ?? 0, String(text[end]))
    }
  }

  /// A terminal held at another client's size is scaled to fit, which leaves part of the surface under it empty; a tap
  /// there takes the input as a tap on the screen does.
  @MainActor
  func testTapBesideAScaledTerminalTakesTheInput() {
    openTerminal(["-demoTerminal", "watching"])
    // The bottom-right corner, beside the grid whichever side of it the fit leaves empty.
    terminal.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.98)).tap()
    app.keyboards.firstMatch.waitOrFail()
    typeOnKeyboard("x")
    expectScreen("> x")
  }

  /// Each tap changes the size policy directly in the navigation bar. Following still permits typing.
  @MainActor
  func testTakesOverAndWatches() {
    openTerminal(["-demoTerminal", "watching"])
    let size = app.navigationBars.buttons["Terminal size"].waitOrFail()
    func expectSize(_ value: String) {
      eventually("Expected terminal size: \(value)") { size.value as? String == value }
      XCTAssertTrue(size.isHittable)
      XCTAssertLessThanOrEqual(size.frame.maxY, terminal.frame.minY)
      let attachment = XCTAttachment(screenshot: app.screenshot())
      attachment.name = value
      attachment.lifetime = .keepAlways
      add(attachment)
    }
    expectSize("Following shared size")
    size.tap()
    expectSize("This device’s size when active")
    size.tap()
    expectSize("Following shared size")
    XCTAssertTrue(buttonsOutsideTheKeyboard("Hide keyboard").isEmpty)
    terminal.tap()
    typeOnKeyboard("x")
    expectScreen("> x")
    let hide = buttonsOutsideTheKeyboard("Hide keyboard")
    XCTAssertEqual(hide.count, 1)
    guard let control = hide.first else { return }
    XCTAssertGreaterThanOrEqual(control.frame.minY, terminal.frame.maxY)
    capture("following-with-keyboard")
    control.tap()
    app.keyboards.firstMatch.waitGone()
    XCTAssertTrue(buttonsOutsideTheKeyboard("Hide keyboard").isEmpty)
  }

  /// A photo picked from the library through the composer's attach menu is attached to the next message, as a chip in
  /// the field.
  @MainActor
  func testAttachesAPickedImage() {
    openTerminal()
    tap("Attach")
    tap("Photo library")
    // The system's photo picker; its first photo is chosen.
    let photo = app.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo'")).firstMatch
    photo.waitOrFail()
    photo.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    // The picker takes several photos, so the choice is confirmed with Done.
    app.navigationBars["Photos"].buttons["Done"].tap()
    // Its chip in the field, which the field's value reads by its name.
    let field = app.textViews["Message to the session"]
    eventually("The picked photo is not a chip in the field") {
      (field.value as? String)?.contains("image-") == true
    }
  }

  /// An image on the clipboard pasted into the terminal is saved and its path pasted in its place.
  @MainActor
  func testPastesAnImageIntoTheTerminal() {
    openTerminal(["-demoClipboard", "YES"])
    notify_post("dev.octoboard.demo.clipboard.image")
    terminal.tap()
    app.keyboards.firstMatch.waitOrFail()
    // The terminal's edit menu, where Paste is the person's own act, so the system does not ask first.
    terminal.press(forDuration: 1.2)
    let paste = app.menuItems["Paste"].exists ? app.menuItems["Paste"] : app.buttons["Paste"]
    paste.waitOrFail().tap()
    expectScreen("paste-1-0.png")
  }

  @MainActor
  func testPanelReturnKeepsTheScrollbackPosition() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
    openTerminal(["-demoScrollback", "YES"])
    terminal.swipeDown(velocity: .slow)
    expectScreen("History row")
    let before = screen
    tap("More")
    choosePanel("Files")
    button("Sources").waitOrFail()
    app.navigationBars.buttons["BackButton"].firstMatch.tap()
    expectScreen("History row")
    XCTAssertEqual(screen, before)
  }

  @MainActor
  func testPanelReturnKeepsTheLiveTerminal() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
    openTerminal()
    terminal.tap()
    typeOnKeyboard("abc")
    expectScreen("> abc")
    tap("More")
    choosePanel("Files")
    button("Sources").waitOrFail()
    app.navigationBars.buttons["BackButton"].firstMatch.tap()
    expectScreen("> abc")
    terminal.tap()
    typeOnKeyboard("de")
    expectScreen("> abcde")
  }

  /// Switching to another session shows that session's terminal, and switching back attaches the first one again: its
  /// screen is painted afresh by a live stream (its input box, which a saved preview does not draw), what was typed into
  /// it before gone with the stream that held it, and a tap on it takes the input again. Each demo terminal names its
  /// target in its first and last lines.
  @MainActor
  func testSwitchingSessionsAttachesEachOnesTerminal() {
    openTerminal()
    expectScreen("(s-sidebar)")
    showShortcuts()
    terminal.tap()
    typeOnKeyboard("abc")
    expectScreen("> abc")
    // Leave the keyboard before returning to the session list.
    tap("Hide keyboard")

    backToSessions()
    button(startingWith: "Update the features page,").waitOrFail().tap()
    expectScreen("(s-site)")
    XCTAssertFalse(button("Control").exists)
    XCTAssertFalse(screen.contains("(s-sidebar)"), "The first session's terminal is still shown:\n\(screen)")

    backToSessions()
    button(startingWith: "Review the iOS sidebar,").waitOrFail().tap()
    expectScreen("(s-sidebar)")
    eventually("The first session's terminal was not attached again:\n\(screen)") {
      self.screen.contains("(s-sidebar)") && self.screen.contains("│ > ") && !self.screen.contains("abc")
    }
    // Live again and taking the input: what is typed now is echoed.
    terminal.tap()
    typeOnKeyboard("de")
    expectScreen("> de")
  }

  @MainActor
  func testShellMenuSelectsAndClosesTheCurrentTerminal() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
    launchDetail(["-demoDevice", "0", "-demoPanel", "terminal"])
    expectScreen("(t-1)")
    let picker = button("shell-terminal-menu").waitOrFail()
    let shortHeight = picker.frame.height
    XCTAssertEqual(picker.label, "Terminals (1)")
    XCTAssertEqual(picker.value as? String, "zsh")
    XCTAssertFalse(app.segmentedControls.firstMatch.exists)
    for number in 2...5 {
      tap("New terminal")
      expectScreen("(t-\(number))")
      XCTAssertEqual(picker.label, "Terminals (\(number))")
    }
    picker.coordinate(withNormalizedOffset: CGVector(dx: 0.04, dy: 0.5)).tap()
    tapMenuItem("zsh")
    expectScreen("(t-1)")
    let actions = button(startingWith: "Actions for terminal").waitOrFail()
    XCTAssertTrue(actions.label.contains("zsh"))
    actions.tap()
    tapMenuItem("Close terminal")
    expectScreen("(t-2)")
    XCTAssertEqual(picker.label, "Terminals (4)")

    XCTAssertTrue(actions.label.contains("octoboard"))
    for name in ["oneqr-parking-pre-payment", "oneqr-parking-pre-payment-integration-and-checkout-regression"] {
      actions.tap()
      tapMenuItem("Rename terminal")
      replaceText(in: field("Name"), with: name)
      tapSheetAction("Save", in: "Rename terminal")
      eventually("The picker should announce the full terminal name") { picker.value as? String == name }
      XCTAssertTrue(actions.label.contains(name))
      XCTAssertEqual(picker.frame.height, shortHeight, accuracy: 0.5)
      XCTAssertGreaterThanOrEqual(actions.frame.minX, picker.frame.maxX - 1)
    }
    picker.tap()
    button("oneqr-parking-pre-payment-integration-and-checkout-regression").waitOrFail()
  }

  @MainActor
  func testShellPickerLeavesRoomForInputInLandscape() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
    XCUIDevice.shared.orientation = .landscapeLeft
    addTeardownBlock { @MainActor in XCUIDevice.shared.orientation = .portrait }
    launchDetail(["-demoDevice", "0", "-demoPanel", "terminal"])
    terminal.waitOrFail().tap()
    typeOnKeyboard("x")
    expectScreen("x")
    let picker = button("shell-terminal-menu").waitOrFail()
    let shortcuts = button("Escape").waitOrFail()
    XCTAssertLessThanOrEqual(picker.frame.maxY, terminal.frame.minY)
    XCTAssertGreaterThanOrEqual(screen.components(separatedBy: "\n").count, 2)
    XCTAssertLessThanOrEqual(terminal.frame.maxY, shortcuts.frame.minY)
    XCTAssertLessThanOrEqual(shortcuts.frame.maxY, app.keyboards.firstMatch.frame.minY + 1)
  }

  /// A new terminal is shown at once. Returning to the first one through the picker attaches a fresh stream
  /// without the old input. Tapping the terminal lets it receive input again.
  @MainActor
  func testShellPickerSwitchesTerminals() {
    launchDetail(["-demoDevice", "0", "-demoPanel", "terminal"])
    button("New terminal").waitOrFail()
    terminal.waitOrFail()
    if UIDevice.current.userInterfaceIdiom == .phone {
      XCTAssertEqual(app.otherElements.matching(identifier: "Terminal input").count, 1)
    }
    expectScreen("(t-1)")
    if UIDevice.current.userInterfaceIdiom == .phone {
      let add = app.navigationBars.buttons["New terminal"].waitOrFail()
      let menu = button(startingWith: "Actions for terminal").waitOrFail()
      let picker = button("shell-terminal-menu").waitOrFail()
      XCTAssertGreaterThan(menu.frame.minY, add.frame.maxY)
      XCTAssertEqual(menu.frame.midY, picker.frame.midY, accuracy: 1)
      XCTAssertGreaterThanOrEqual(menu.frame.width, 44)
      XCTAssertGreaterThanOrEqual(menu.frame.height, 44)
      XCTAssertGreaterThanOrEqual(menu.frame.minX, picker.frame.maxX - 1)
      XCTAssertEqual(terminal.frame.minY - picker.frame.maxY, 18, accuracy: 1)
      XCTAssertEqual(terminal.frame.minX, 8, accuracy: 1)
      XCTAssertEqual(app.frame.maxX - terminal.frame.maxX, 8, accuracy: 1)
      XCTAssertFalse(button("Terminal size").exists)
    }
    XCTAssertFalse(button("close-terminal-shortcuts").exists)
    XCTAssertGreaterThanOrEqual(button("Escape").frame.minY, terminal.frame.maxY)
    tap("Control")
    tap("Choose key")
    tapMenuItem("A–M")
    tapMenuItem("c")
    expectScreen("^C")
    tap("Escape")
    expectScreen("^C^[")
    terminal.tap()
    typeOnKeyboard("abc")
    expectScreen("^[abc")
    XCTAssertTrue(button("Choose key").isHittable)
    if UIDevice.current.userInterfaceIdiom == .phone {
      let first = button("Control").frame
      let last = button("Right arrow")
      let picker = button("Choose key").frame
      let start = app.coordinate(withNormalizedOffset: .zero)
      start.withOffset(CGVector(dx: picker.minX - 16, dy: first.midY))
        .press(
          forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: first.midX, dy: first.midY)),
          withVelocity: .fast, thenHoldForDuration: 0)
      eventually("The last key should settle fully before the picker") {
        last.isHittable && last.frame.maxX <= picker.minX && last.frame.width >= 44
      }
    }
    tap("Hide keyboard")
    app.keyboards.firstMatch.waitGone()
    XCTAssertTrue(button("Choose key").isHittable)

    tap("New terminal")
    expectScreen("(t-2)")
    XCTAssertFalse(screen.contains("(t-1)"), "The first terminal is still shown:\n\(screen)")

    tap("shell-terminal-menu")
    tapMenuItem("zsh")
    eventually("The first terminal was not attached again:\n\(screen)") {
      self.screen.contains("(t-1)") && self.screen.contains("│ > ") && !self.screen.contains("abc")
    }
    // Live again and taking the input: what is typed now is echoed.
    terminal.tap()
    typeOnKeyboard("de")
    expectScreen("> de")
  }

  /// Tapping a path the daemon knows as a file of the project opens it in the viewer over the terminal.
  @MainActor
  func testPathLinkOpensTheViewer() {
    openTerminal()
    let path = "Sources/App/main.swift"
    expectScreen(path)
    // The path is a link only once the daemon has answered for it; the terminal then exposes it as a link of its own.
    let link = app.links[path]
    link.waitOrFail(20)
    link.tap()
    app.navigationBars["main.swift"].waitOrFail()
    tap("Close")
    app.navigationBars["main.swift"].waitGone()
  }
}
