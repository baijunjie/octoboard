import XCTest

/// The base of the UI tests: launches the app's debug build in English, with the demo devices (`DemoDevices`) unless a
/// test asks for none, and from a clean state (`-resetState`: no saved device, the app's own settings at their
/// defaults). A failure prints the screen's accessibility tree, so the log shows what was there instead.
class UITestCase: XCTestCase {
  var app: XCUIApplication!

  override func setUp() {
    super.setUp()
    continueAfterFailure = false
  }

  override func record(_ issue: XCTIssue) {
    // XCTest records a UI test's failures on the main thread, where the app's tree can be read; one recorded on
    // another thread is reported without it rather than waiting on the main thread, which may be waiting on it.
    if Thread.isMainThread {
      let shown = app
      let tree: String? = MainActor.assumeIsolated {
        guard let shown, shown.state == .runningForeground else { return nil }
        return shown.debugDescription
      }
      if let tree { print("Screen at the failure:\n\(tree)") }
    }
    super.record(issue)
  }

  /// Launches the app with `arguments` after the standard ones; `demo: false` leaves the demo devices out, and
  /// `reset: false` keeps what the last launch saved.
  @MainActor
  @discardableResult
  func launch(_ arguments: [String] = [], demo: Bool = true, reset: Bool = true) -> XCUIApplication {
    let app = XCUIApplication()
    // A steady cursor: a blinking one keeps the app from ever being idle, which XCUITest waits for before each action.
    app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-steadyCursor", "YES"]
    if reset { app.launchArguments += ["-resetState", "YES"] }
    if demo { app.launchArguments += ["-demo", "YES"] }
    app.launchArguments += arguments
    app.launch()
    self.app = app
    return app
  }

  // MARK: Finding

  @MainActor
  func button(_ label: String) -> XCUIElement { app.buttons[label].firstMatch }

  /// The app's own buttons named `label`, leaving out the keyboard's (an iPad's keyboard has a Hide keyboard key of its
  /// own).
  @MainActor
  func buttonsOutsideTheKeyboard(_ label: String) -> [XCUIElement] {
    let keyboard = app.keyboards.firstMatch
    let keys = keyboard.exists ? keyboard.frame : .null
    let matches = app.buttons.matching(NSPredicate(format: "label == %@", label))
    return (0..<matches.count).map { matches.element(boundBy: $0) }.filter { !keys.contains($0.frame) }
  }

  /// `value` as the app shows it inside a sentence: kept in its own direction between first-strong isolates
  /// (`Localizer.isolated`), which a label matched exactly carries too.
  func isolated(_ value: String) -> String { "\u{2068}\(value)\u{2069}" }

  /// The last button labelled `label`: the one in front, in a sheet over a screen with a button of the same label.
  @MainActor
  func frontButton(_ label: String) -> XCUIElement {
    let all = app.buttons.matching(NSPredicate(format: "label == %@", label))
    _ = all.firstMatch.waitForExistence(timeout: 10)
    return all.allElementsBoundByIndex.last ?? all.firstMatch
  }

  /// The first button whose label starts with `prefix` (a row whose label goes on with its state).
  @MainActor
  func button(startingWith prefix: String) -> XCUIElement {
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
  }

  @MainActor
  func text(_ label: String) -> XCUIElement { app.staticTexts[label].firstMatch }

  /// The first static text whose label contains `part`.
  @MainActor
  func text(containing part: String) -> XCUIElement {
    app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch
  }

  /// The text field showing `placeholder` while empty, the way a form field without a label is found.
  @MainActor
  func field(_ placeholder: String) -> XCUIElement {
    app.textFields.matching(NSPredicate(format: "placeholderValue == %@ OR label == %@", placeholder, placeholder))
      .firstMatch
  }

  // MARK: Acting

  /// Waits for the button `label` and taps it.
  @MainActor
  func tap(_ label: String, timeout: TimeInterval = 10, file: StaticString = #filePath, line: UInt = #line) {
    let target = button(label).waitOrFail(timeout, file: file, line: line)
    // A menu item exists before its menu has finished opening, when a tap on it is lost.
    let hittable = XCTNSPredicateExpectation(predicate: NSPredicate(format: "hittable == true"), object: target)
    if XCTWaiter.wait(for: [hittable], timeout: timeout) != .completed {
      XCTFail("Not hittable: \(target)", file: file, line: line)
    }
    target.tap()
  }

  /// Taps the item `label` of the context menu that is open, scrolling the menu first when the item is below what it
  /// shows (a long menu scrolls).
  @MainActor
  func tapMenuItem(_ label: String, file: StaticString = #filePath, line: UInt = #line) {
    let item = button(label).waitOrFail(file: file, line: line)
    // Matched by the item's label: a menu item has no identifier of its own, which would match any list.
    let list = app.collectionViews.containing(NSPredicate(format: "label == %@", label)).firstMatch
    for _ in 0..<4 where !item.isHittable { list.swipeUp() }
    tap(label, file: file, line: line)
  }

  /// Taps the action `label` in the bar of the sheet titled `title` once it is enabled (a form can hold it while it
  /// checks what was entered), not a control of the same label behind the sheet.
  @MainActor
  func tapSheetAction(_ label: String, in title: String, file: StaticString = #filePath, line: UInt = #line) {
    let action = app.navigationBars[title].buttons[label].waitOrFail(file: file, line: line)
    eventually("\(label) in \(title) is not enabled", file: file, line: line) { action.isEnabled && action.isHittable }
    action.tap()
  }

  /// Scrolls `scroll` in short, slow drags until `element` lies within what it shows: a swipe's momentum can carry an
  /// element past the visible part of a short scroll view.
  @MainActor
  func scroll(_ scroll: XCUIElement, toShow element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
    for _ in 0..<10 {
      let shown = scroll.frame, at = element.frame
      if at.minY >= shown.minY && at.maxY <= shown.maxY { return }
      let (from, to) = at.maxY > shown.maxY ? (0.75, 0.35) : (0.35, 0.75)
      scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: from))
        .press(
          forDuration: 0.05, thenDragTo: scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: to)),
          withVelocity: .slow, thenHoldForDuration: 0.2)
    }
    XCTFail("\(element) is not scrolled into view", file: file, line: line)
  }

  /// Taps `element` once it exists, then types `text` into it, after deleting what it held.
  @MainActor
  func replaceText(in element: XCUIElement, with text: String, file: StaticString = #filePath, line: UInt = #line) {
    element.waitOrFail(file: file, line: line).tap()
    let current = (element.value as? String).flatMap { $0 == element.placeholderValue ? nil : $0 } ?? ""
    if !current.isEmpty {
      element.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count))
    }
    element.typeText(text)
  }

  /// Long-presses `element` for its context menu.
  @MainActor
  func menu(on element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
    element.waitOrFail(file: file, line: line).press(forDuration: 1.2)
  }

  /// Allows the permission a system alert Springboard shows asks for (the notification permission), if one is up now;
  /// whether it answered one. Its Allow is found as the alert's last button, not by its label: Springboard words the
  /// alert in the simulator's own language, which the app's launch arguments do not set.
  @MainActor
  @discardableResult
  func allowSystemAlert() -> Bool {
    let alert = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
    guard alert.exists, let allow = alert.buttons.allElementsBoundByIndex.last else { return false }
    allow.tap()
    return true
  }

  /// Waits until `condition` holds, failing with `message` when it does not within `timeout`: an
  /// `XCTNSPredicateExpectation` on it, which XCTest evaluates on the main thread while the test waits.
  @MainActor
  func eventually(
    _ message: @autoclosure () -> String, timeout: TimeInterval = 10, file: StaticString = #filePath,
    line: UInt = #line, _ condition: @escaping @MainActor () -> Bool
  ) {
    let predicate = NSPredicate { _, _ in
      guard !Thread.isMainThread else { return MainActor.assumeIsolated { condition() } }
      return DispatchQueue.main.sync { MainActor.assumeIsolated { condition() } }
    }
    let held = XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: predicate, object: nil)], timeout: timeout)
    if held != .completed { XCTFail(message(), file: file, line: line) }
  }

  /// Scrolls the narrow layout's sidebar up until `element` shows, as a long list only holds the rows near the screen.
  @MainActor
  func scrollSidebar(to element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
    for _ in 0..<6 where !(element.exists && element.isHittable) {
      let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.35, dy: 0.8))
      start.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.35, dy: 0.35)))
    }
    element.waitOrFail(file: file, line: line)
  }

  /// Checks in the sidebar that the session titled `title` is the one shown (the top bar truncates the title beside the
  /// view switch), leaving the sidebar open.
  @MainActor
  func expectShown(_ title: String, file: StaticString = #filePath, line: UInt = #line) {
    showSidebar()
    let row = button(startingWith: "\(title),")
    row.waitOrFail(file: file, line: line)
    XCTAssertTrue(row.isSelected, "\(title) is not the session shown", file: file, line: line)
  }

  /// The console the sidebar's switcher shows: the first phrase of its value, which goes on to say when other consoles
  /// have updates.
  @MainActor
  func shownConsole() -> String? {
    (button("Switch console").value as? String)?.components(separatedBy: ", ").first
  }

  /// Shows the narrow layout's sidebar.
  @MainActor
  func showSidebar() {
    if !button("Remote devices").exists { tap("Show sessions") }
    button("Remote devices").waitOrFail()
  }
}

extension XCUIElement {
  /// Waits for the element to exist, failing the test when it does not within `timeout`.
  @discardableResult
  func waitOrFail(_ timeout: TimeInterval = 10, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
    if !waitForExistence(timeout: timeout) {
      XCTFail("Not found: \(self)", file: file, line: line)
    }
    return self
  }

  /// How long `staysAbsent(until:)` waits for the element that ends its watch, failing when it does not show, as
  /// `waitOrFail` fails.
  static let watchTimeout: TimeInterval = 15
  /// How long `staysAbsent(for:)` watches for an element that must not come back: an XCUITest gets no signal from the
  /// app that something will not be shown, so its absence is proved over a window, as `docs/conventions/tests.md`
  /// ("Time in tests") allows where no signal exists.
  static let absenceWindow: TimeInterval = 3

  /// Fails with `message` when the element shows at any moment before `end` does, then waits for `end`. XCUITest gets
  /// no signal from the app when it presents something, so this polls the accessibility tree, each query a round trip
  /// to the app: it catches an element shown for longer than one query, not a flash shorter than that.
  func staysAbsent(
    until end: XCUIElement, _ message: String, timeout: TimeInterval = XCUIElement.watchTimeout,
    file: StaticString = #filePath, line: UInt = #line
  ) {
    let deadline = Date().addingTimeInterval(timeout)
    while !end.exists, Date() < deadline {
      if exists {
        XCTFail(message, file: file, line: line)
        break
      }
    }
    end.waitOrFail(max(0, deadline.timeIntervalSinceNow), file: file, line: line)
  }

  /// Fails with `message` when the element shows within `window`: proof, over a window, that it does not come (back),
  /// since the app sends no signal that it will not.
  func staysAbsent(
    for window: TimeInterval = XCUIElement.absenceWindow, _ message: String, file: StaticString = #filePath,
    line: UInt = #line
  ) {
    if waitForExistence(timeout: window) { XCTFail(message, file: file, line: line) }
  }

  /// Waits for the element to go away, failing the test when it is still there after `timeout`.
  func waitGone(_ timeout: TimeInterval = 10, file: StaticString = #filePath, line: UInt = #line) {
    let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: self)
    if XCTWaiter.wait(for: [gone], timeout: timeout) != .completed {
      XCTFail("Still shown: \(self)", file: file, line: line)
    }
  }
}
