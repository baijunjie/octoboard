import XCTest
import notify

/// The base of the UI tests: launches the app's debug build in English, with the demo devices (`DemoDevices`) unless a
/// test asks for none, and from a clean state (`-resetState`: no saved device, the app's own settings at their
/// defaults). A failure prints the screen's accessibility tree, so the log shows what was there instead.
class UITestCase: XCTestCase {
  var app: XCUIApplication!

  var checksLargeText: Bool {
    ProcessInfo.processInfo.environment["OCTOBOARD_LARGE_TEXT"] == "1"
  }

  var largeTextArguments: [String] {
    checksLargeText ? ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] : []
  }

  func requireLargeText() throws {
    try XCTSkipUnless(checksLargeText, "Set TEST_RUNNER_OCTOBOARD_LARGE_TEXT=1 to check large-text layout.")
  }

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
  /// `reset: false` keeps what the last launch saved. `environment` is added to the app's.
  @MainActor
  @discardableResult
  func launch(
    _ arguments: [String] = [], environment: [String: String] = [:], demo: Bool = true, reset: Bool = true
  ) -> XCUIApplication {
    let app = XCUIApplication()
    // A steady cursor: a blinking one keeps the app from ever being idle, which XCUITest waits for before each action.
    app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-steadyCursor", "YES"]
    if reset { app.launchArguments += ["-resetState", "YES"] }
    if demo {
      app.launchArguments += ["-demo", "YES"]
    }
    app.launchArguments += arguments
    app.launchEnvironment.merge(environment) { $1 }
    app.launch()
    self.app = app
    return app
  }

  /// Starts a detail fixture for tests of its controls. List navigation tests open the row themselves.
  @MainActor
  func launchDetail(_ arguments: [String] = [], environment: [String: String] = [:]) {
    let session = arguments.contains("-demoSession") ? [] : ["-demoSession", "s-sidebar"]
    launch(["-demoDetail", "YES"] + session + arguments, environment: environment)
  }

  /// Requests rotation after launch. The simulator can report the requested orientation before the window takes it up.
  @MainActor
  func turnWindow(
    to orientation: UIDeviceOrientation, file: StaticString = #filePath, line: UInt = #line
  ) {
    let landscape = orientation.isLandscape
    let windowMatches: @MainActor () -> Bool = {
      let frame = self.app.frame
      return landscape ? frame.width > frame.height : frame.height > frame.width
    }
    let device = XCUIDevice.shared
    if !windowMatches() {
      let current = device.orientation
      if landscape ? current.isLandscape : current.isPortrait {
        let opposite: UIDeviceOrientation = landscape ? .portrait : .landscapeLeft
        device.orientation = opposite
        eventually("The device should turn before requesting the window's orientation", file: file, line: line) {
          device.orientation == opposite
        }
      }
      device.orientation = orientation
    }
    eventually("The window should be in \(landscape ? "landscape" : "portrait")", file: file, line: line) {
      windowMatches()
    }
  }

  @MainActor
  func backToSessions() {
    if usesHomeColumns {
      let close = app.navigationBars.buttons["Close"].firstMatch
      if close.exists { close.tap() }
      button("Switch workspace").waitOrFail()
      return
    }
    let back = app.navigationBars.buttons["BackButton"].firstMatch
    back.waitOrFail().tap()
    homeTab("Sessions").waitOrFail()
  }

  @MainActor
  func expectSessionList() {
    homeTab("Sessions").waitOrFail()
    button("Switch workspace").waitOrFail()
    if !usesHomeColumns {
      XCTAssertFalse(app.otherElements["Terminal input"].exists)
      XCTAssertFalse(app.textViews["Message to the session"].exists)
    }
    XCTAssertFalse(button("Remote devices").exists)
  }

  @MainActor
  func expectHomeTabs(file: StaticString = #filePath, line: UInt = #line) {
    for label in ["Devices", "Sessions", "Scheduled tasks", "Settings"] {
      let tab = homeTab(label)
      eventually("The \(label) tab is unavailable or misplaced", file: file, line: line) {
        tab.exists && tab.isHittable
          && tab.frame.minY > self.app.frame.midY
      }
    }
  }

  @MainActor
  func expectHomeTabsCovered(file: StaticString = #filePath, line: UInt = #line) {
    let devices = homeTab("Devices")
    eventually("The tab bar is accessible behind the sheet", file: file, line: line) {
      !devices.exists || !devices.isHittable
    }
  }

  // MARK: Finding

  /// The home tabs named `name`, in the app's language. A test meets one of them at most.
  ///
  /// The iPad's columns draw their own bar, whose container XCUITest types as Other at times although it keeps the tab
  /// bar trait, and the parts of a tab as buttons of the same label then. There a tab is told from any other button by
  /// its identifier, which only the tabs have: their name, which their label also starts with. Elsewhere the bar is the
  /// system's, which is typed as one, and its tabs are told by their label.
  @MainActor
  func homeTabs(_ name: String) -> XCUIElementQuery {
    usesHomeColumns
      ? app.buttons.matching(NSPredicate(format: "identifier == %@ AND label BEGINSWITH %@", name, name))
      : app.tabBars.buttons.matching(NSPredicate(format: "label == %@", name))
  }

  /// The home tab named `name`, in the app's language, and never another button of that name (see `homeTabs`).
  @MainActor
  func homeTab(_ name: String) -> XCUIElement { homeTabs(name).element }

  /// The part of the screen from the first to the last home tab, in English, all of them shown.
  @MainActor
  func homeTabsFrame() -> CGRect { homeTab("Devices").frame.union(homeTab("Settings").frame) }

  /// The labels of all the home tabs, in their order, in English.
  @MainActor
  func homeTabLabels() throws -> [String] {
    guard usesHomeColumns else { return app.tabBars.firstMatch.buttons.allElementsBoundByIndex.map(\.label) }
    func bar(in element: any XCUIElementSnapshot) -> (any XCUIElementSnapshot)? {
      if element.children.contains(where: { $0.elementType == .button && $0.identifier == "Devices" }) {
        return element
      }
      for child in element.children {
        if let found = bar(in: child) { return found }
      }
      return nil
    }
    let screen = try app.snapshot()
    // The bar's other buttons are parts of its drawing, which have no identifier.
    return try XCTUnwrap(bar(in: screen), "No home tabs").children
      .filter { $0.elementType == .button && !$0.identifier.isEmpty }.map(\.label)
  }

  @MainActor
  func button(_ label: String) -> XCUIElement { app.buttons[label].firstMatch }

  enum SidebarAction: Equatable {
    case hide
    case show

    var opposite: Self { self == .hide ? .show : .hide }
  }

  /// Sessions can draw its own toggle. The other tabs still use the native split button.
  @MainActor
  func sidebarButton(_ action: SidebarAction, onSessions: Bool = true) -> XCUIElement {
    let native = action == .hide ? "Hide Sidebar" : "Show Sidebar"
    guard onSessions else { return button(native) }
    let sessions = action == .hide ? "Hide sessions" : "Show sessions"
    return app.buttons.matching(NSPredicate(format: "label IN %@", [native, sessions])).firstMatch
  }

  @MainActor
  func tapSidebarButton(
    _ action: SidebarAction, onSessions: Bool = true, file: StaticString = #filePath, line: UInt = #line
  ) {
    let toggle = sidebarButton(action, onSessions: onSessions).waitOrFail(file: file, line: line)
    tap(toggle.label, file: file, line: line)
  }

  /// The app's own buttons named `label`, leaving out the keyboard's (an iPad's keyboard has a Hide keyboard key of its
  /// own). A key counts by its center: on an iPad mini that key reaches past the edge of the keyboard's frame.
  @MainActor
  func buttonsOutsideTheKeyboard(_ label: String) -> [XCUIElement] {
    let keyboard = app.keyboards.firstMatch
    let keys = keyboard.exists ? keyboard.frame : .null
    let matches = app.buttons.matching(NSPredicate(format: "label == %@", label))
    return (0..<matches.count).map { matches.element(boundBy: $0) }.filter {
      !keys.contains(CGPoint(x: $0.frame.midX, y: $0.frame.midY))
    }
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

  /// Taps where `element` is: what the system's pickers show belongs to other processes and never reads as hittable.
  @MainActor
  func tapCentre(of element: XCUIElement) {
    element.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
  }

  /// Taps the item `label` of the context menu that is open, scrolling the menu first when the item is below what it
  /// shows (a long menu scrolls).
  @MainActor
  func tapMenuItem(_ label: String, file: StaticString = #filePath, line: UInt = #line) {
    showMenuItem(label, file: file, line: line)
    tap(label, file: file, line: line)
  }

  /// Taps `item` of the open menu as the record of `s-sidebar` changes under it (launch with `-demoContextEvents YES`).
  /// A touch lands about a tenth of a second after it is asked for: `round`, from 0 to 3, moves the change around that,
  /// and alternates what it is, so that each one changes the record.
  @MainActor
  func tapAsTheSessionChanges(_ item: XCUIElement, round: Int, file: StaticString = #filePath, line: UInt = #line) {
    _ = item.waitOrFail(file: file, line: line).restingFrame(file: file, line: line)
    DispatchQueue.global(qos: .userInteractive).asyncAfter(deadline: .now() + .milliseconds(90 + 10 * round)) {
      notify_post("dev.octoboard.demo.context.\(round.isMultiple(of: 2) ? "clear" : "grow")")
    }
    item.tap()
  }

  /// Scrolls the open menu until it shows the item `label`.
  @MainActor
  @discardableResult
  func showMenuItem(_ label: String, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
    let item = button(label).waitOrFail(file: file, line: line)
    // Matched by the item's label: a menu item has no identifier of its own, which would match any list.
    let list = app.collectionViews.containing(NSPredicate(format: "label == %@", label)).firstMatch
    // During the menu transition a visible row can still be unhittable. A swipe then selects a different row.
    // Scroll only for an item the menu at rest does not show, and let tap wait for the transition.
    if !item.isHittable {
      _ = item.restingFrame(file: file, line: line)
      scroll(list, toShow: item, within: { self.shownMenuFrame(with: label) }, file: file, line: line)
    }
    return item
  }

  /// The part of the screen in which the open menu with the item `label` shows its items. The menu's list reports a
  /// frame as tall as the screen however little of it shows, so it is cut to the frames of the views around it. Nil
  /// without such a menu.
  @MainActor
  private func shownMenuFrame(with label: String) -> CGRect? {
    func holdsItem(_ element: any XCUIElementSnapshot) -> Bool {
      element.children.contains { $0.label == label || holdsItem($0) }
    }
    func shownList(in element: any XCUIElementSnapshot, within bounds: CGRect) -> CGRect? {
      // A view without a size of its own cuts nothing off.
      let shown = element.frame.isEmpty ? bounds : bounds.intersection(element.frame)
      if element.elementType == .collectionView, holdsItem(element) { return shown }
      for child in element.children {
        if let found = shownList(in: child, within: shown) { return found }
      }
      return nil
    }
    guard let screen = try? app.snapshot() else { return nil }
    return shownList(in: screen, within: screen.frame)
  }

  /// The panel `name` in the session's open More menu. Looked up inside that menu, as the session list's Processes
  /// button and the Files panel's mode picker carry the same names.
  @MainActor
  func panelMenuItem(_ name: String) -> XCUIElement {
    app.collectionViews
      .containing(NSPredicate(format: "label == %@", "Processes"))
      .containing(NSPredicate(format: "label IN %@", ["Report", "Terminal"]))
      .firstMatch.buttons[name].firstMatch
  }

  /// Chooses the panel `name` in the session's open More menu.
  @MainActor
  func choosePanel(_ name: String, file: StaticString = #filePath, line: UInt = #line) {
    let item = panelMenuItem(name).waitOrFail(file: file, line: line)
    eventually("\(name) in the More menu is not hittable", file: file, line: line) { item.isHittable }
    let checked = item.isSelected
    item.tap()
    // XCTest can leave the native menu open after a tap. Retry only while the item still shows the state it had, as
    // a second choice would undo the first.
    if !item.waitForNonExistence(timeout: 2), item.isHittable, item.isSelected == checked { item.tap() }
  }

  /// Taps the action `label` in the bar of the sheet titled `title` once it is enabled (a form can hold it while it
  /// checks what was entered), not a control of the same label behind the sheet.
  @MainActor
  func tapSheetAction(_ label: String, in title: String, file: StaticString = #filePath, line: UInt = #line) {
    let action = app.navigationBars[title].buttons[label].waitOrFail(file: file, line: line)
    eventually("\(label) in \(title) is not enabled", file: file, line: line) { action.isEnabled && action.isHittable }
    action.tap()
  }

  /// Dismisses the sheet with the navigation bar `bar` by a swipe down.
  @MainActor
  func swipeSheetAway(_ bar: XCUIElement) {
    let start = bar.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: app.frame.height * 0.7)))
    bar.waitGone()
  }

  /// Starts to swipe the sheet with the navigation bar `bar` down and lets go too early to dismiss it.
  @MainActor
  func swipeSheetAndLetGo(_ bar: XCUIElement) {
    let shown = bar.frame
    let start = bar.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    start.press(
      forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 60)), withVelocity: .slow,
      thenHoldForDuration: 0.5)
    XCTAssertEqual(bar.waitOrFail().restingFrame(), shown, "The sheet did not go back to its place")
  }

  /// Pulls the sheet titled `title` up to its full height, which one that opens at half the screen has.
  @MainActor
  func raiseSheet(_ title: String, file: StaticString = #filePath, line: UInt = #line) {
    let bar = app.navigationBars[title].waitOrFail(file: file, line: line)
    _ = bar.restingFrame(file: file, line: line)
    let grip = bar.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    grip.press(forDuration: 0.05, thenDragTo: grip.withOffset(CGVector(dx: 0, dy: -app.frame.height * 0.5)))
    _ = bar.restingFrame(file: file, line: line)
  }

  /// Scrolls `scroll` in short, slow drags until `element` lies within what it shows: a swipe's momentum can carry an
  /// element past the visible part of a short scroll view. `visible` gives the part of the screen it shows its content
  /// in where that is less than its frame.
  @MainActor
  func scroll(
    _ scroll: XCUIElement, toShow element: XCUIElement, within visible: (@MainActor () -> CGRect?)? = nil,
    file: StaticString = #filePath, line: UInt = #line
  ) {
    for _ in 0..<10 {
      let frame = scroll.frame, at = element.frame
      let shown = visible?() ?? frame
      if at.minY >= shown.minY && at.maxY <= shown.maxY { return }
      let (from, to) = at.maxY > shown.maxY ? (0.75, 0.35) : (0.35, 0.75)
      func point(_ height: CGFloat) -> XCUICoordinate {
        scroll.coordinate(withNormalizedOffset: .zero)
          .withOffset(
            CGVector(dx: shown.midX - frame.minX, dy: shown.minY + shown.height * height - frame.minY))
      }
      point(from).press(forDuration: 0.05, thenDragTo: point(to), withVelocity: .slow, thenHoldForDuration: 0.2)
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

  /// Fails with `message` when `condition` stops holding within `window`. It polls, so it catches a passing change that
  /// lasts longer than one query. Like `staysAbsent(for:)`, it proves over a window what the app sends no signal of.
  @MainActor
  func holds(
    _ message: @autoclosure () -> String, for window: TimeInterval = XCUIElement.absenceWindow,
    file: StaticString = #filePath, line: UInt = #line, _ condition: @MainActor () -> Bool
  ) {
    let deadline = Date().addingTimeInterval(window)
    repeat {
      guard condition() else {
        XCTFail(message(), file: file, line: line)
        return
      }
    } while Date() < deadline
  }

  /// Scrolls the sidebar up until `element` shows, as a long list only holds the rows near the screen.
  @MainActor
  func scrollSidebar(to element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
    let x: CGFloat = usesHomeColumns ? 0.12 : 0.35
    for _ in 0..<6 where !(element.exists && element.isHittable) {
      let start = app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.8))
      start.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.35)))
    }
    element.waitOrFail(file: file, line: line)
  }

  /// Checks the remembered selection in the Sessions list.
  @MainActor
  func expectShown(_ title: String, file: StaticString = #filePath, line: UInt = #line) {
    expectSessionList()
    let row = button(startingWith: "\(title),")
    row.waitOrFail(file: file, line: line)
    XCTAssertTrue(row.isSelected, "\(title) is not the session shown", file: file, line: line)
  }

  /// Selects a workspace in the open native menu. Tap inside the row beyond the switcher's frame, which can
  /// overlap the first option when the menu opens downwards.
  @MainActor
  func selectWorkspaceMenuOption(_ name: String) {
    let option = button(startingWith: name).waitOrFail()
    eventually("The workspace menu option is not hittable") { option.isHittable }
    option.coordinate(withNormalizedOffset: CGVector(dx: 0.80, dy: 0.50)).tap()
  }

  /// The workspace the sidebar's switcher shows: the first phrase of its value, which goes on to say when other workspaces
  /// have updates.
  @MainActor
  func shownWorkspace() -> String? {
    (button("Switch workspace").value as? String)?.components(separatedBy: ", ").first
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
  /// app that something will not be shown, so its absence is proved over a window, as `docs/standards/tests.md`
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

  var hasKeyboardFocus: Bool { value(forKey: "hasKeyboardFocus") as? Bool == true }

  /// How long a frame must hold to count as at rest.
  static let restingWindow: TimeInterval = 0.5

  /// The element's frame once a presentation or the keyboard has stopped moving it, failing when it is still moving
  /// after `timeout`.
  func restingFrame(timeout: TimeInterval = 10, file: StaticString = #filePath, line: UInt = #line) -> CGRect {
    let deadline = Date().addingTimeInterval(timeout)
    var shown = frame
    var since = Date()
    while Date().timeIntervalSince(since) < Self.restingWindow {
      let next = frame
      if next != shown { (shown, since) = (next, Date()) }
      if Date() > deadline {
        XCTFail("Still moving: \(self)", file: file, line: line)
        break
      }
    }
    return shown
  }

  /// Whether a tap cannot reach the element: it is gone, or something else is in front of it.
  ///
  /// This is the check for a control the app hides but keeps in place. XCUITest on iOS 26.5 lists SwiftUI views under
  /// `accessibilityHidden(true)`, so `exists` stays true for them. It cannot tell what VoiceOver skips either.
  var isOutOfReach: Bool { !exists || !isHittable }

  /// Waits for the element to go away, failing the test when it is still there after `timeout`.
  func waitGone(_ timeout: TimeInterval = 10, file: StaticString = #filePath, line: UInt = #line) {
    let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: self)
    if XCTWaiter.wait(for: [gone], timeout: timeout) != .completed {
      XCTFail("Still shown: \(self)", file: file, line: line)
    }
  }
}
