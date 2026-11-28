import XCTest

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

  /// Types `text` with the software keyboard's keys.
  @MainActor
  private func typeOnKeyboard(_ text: String) {
    for character in text { app.keyboards.keys[String(character)].waitOrFail().tap() }
  }

  @MainActor
  private func openTerminal(_ arguments: [String] = []) {
    launch(["-demoDevice", "0", "-demoView", "terminal"] + arguments)
    terminal.waitOrFail()
    expectScreen("Tests: 27 passed")
  }

  /// A message is sent from the composer, which empties it.
  @MainActor
  func testComposerSendsAMessage() {
    openTerminal()
    let composer = app.textViews["Message to the session"]
    XCTAssertFalse(button("Send").isEnabled)
    replaceText(in: composer, with: "Run the tests")
    XCTAssertTrue(button("Send").isEnabled)
    tap("Send")
    eventually("The composer was not emptied") {
      (composer.value as? String ?? "").isEmpty || composer.value as? String == "Message"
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

  /// The key row sends the keys a phone keyboard lacks: Escape, Tab, Control with the next letter, and the arrows.
  @MainActor
  func testKeyRowSendsTheMissingKeys() {
    openTerminal()
    terminal.tap()
    button("Escape").waitOrFail()
    // The terminal's own key row hides the keyboard; the composer field's bar is not added over it.
    XCTAssertEqual(
      buttonsOutsideTheKeyboard("Hide keyboard").count, 1, "Hide keyboard is offered twice")
    tap("Escape")
    expectScreen("^[")
    tap("Tab")
    expectScreen("^I")
    tap("Control")
    // Typed on the keyboard's keys: the terminal takes the keys without exposing a focused text element to type into.
    typeOnKeyboard("c")
    expectScreen("^C")
    tap("Up arrow")
    eventually("The up arrow was not sent:\n\(screen)") { self.screen.contains("^[[A") || self.screen.contains("^[OA") }
    typeOnKeyboard("ls")
    expectScreen("ls")
    tap("Hide keyboard")
    button("Escape").waitGone()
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
    button("Escape").waitOrFail()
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
    button("Escape").waitOrFail()
    typeOnKeyboard("x")
    expectScreen("> x")
  }

  /// A terminal another client holds at its size is watched until taken over, and given back with Watch.
  @MainActor
  func testTakesOverAndWatches() {
    openTerminal(["-demoTerminal", "watching"])
    tap("Take over")
    button("Watch").waitOrFail()
    tap("Watch")
    button("Take over").waitOrFail()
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
    openTerminal()
    UIGraphicsBeginImageContext(CGSize(width: 8, height: 8))
    UIColor.orange.setFill()
    UIRectFill(CGRect(x: 0, y: 0, width: 8, height: 8))
    let image = UIGraphicsGetImageFromCurrentImageContext()!
    UIGraphicsEndImageContext()
    UIPasteboard.general.image = image
    terminal.tap()
    button("Escape").waitOrFail()
    // The terminal's edit menu, where Paste is the person's own act, so the system does not ask first.
    terminal.press(forDuration: 1.2)
    let paste = app.menuItems["Paste"].exists ? app.menuItems["Paste"] : app.buttons["Paste"]
    paste.waitOrFail().tap()
    expectScreen("paste-1-0.png")
  }

  /// Switching to another session shows that session's terminal, and switching back attaches the first one again: its
  /// screen is painted afresh by a live stream (its input box, which a saved preview does not draw), what was typed into
  /// it before gone with the stream that held it, and a tap on it takes the input again. Each demo terminal names its
  /// target in its first and last lines.
  @MainActor
  func testSwitchingSessionsAttachesEachOnesTerminal() {
    openTerminal()
    expectScreen("(s-sidebar)")
    terminal.tap()
    typeOnKeyboard("abc")
    expectScreen("> abc")
    // Out of the way of the sidebar, which lists only the rows above the keyboard.
    tap("Hide keyboard")

    showSidebar()
    button(startingWith: "Update the features page,").waitOrFail().tap()
    // A session opens in its message view until its conversation view is chosen.
    tap("Show conversation view")
    expectScreen("(s-site)")
    XCTAssertFalse(screen.contains("(s-sidebar)"), "The first session's terminal is still shown:\n\(screen)")

    showSidebar()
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

  /// The Terminal panel's tabs switch between shell terminals: a new terminal is shown at once, and the first one's tab
  /// attaches it again, painted afresh by a live stream, what was typed into it before gone with the stream that held it,
  /// and a tap on it takes the input again.
  @MainActor
  func testShellTabsSwitchTerminals() {
    launch(["-demoDevice", "0", "-demoOverlay", "terminal", "-demoPanels", "terminal"])
    terminal.waitOrFail()
    expectScreen("(t-1)")
    terminal.tap()
    typeOnKeyboard("abc")
    expectScreen("> abc")
    // Out of the way of the tabs and New terminal, which the keyboard can cover.
    tap("Hide keyboard")

    tap("New terminal")
    expectScreen("(t-2)")
    XCTAssertFalse(screen.contains("(t-1)"), "The first terminal is still shown:\n\(screen)")

    // The first tab's name, just before its close mark.
    let firstClose = app.buttons.matching(NSPredicate(format: "label == 'Close terminal'")).element(boundBy: 0)
    firstClose.coordinate(withNormalizedOffset: CGVector(dx: -0.5, dy: 0.5)).tap()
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
