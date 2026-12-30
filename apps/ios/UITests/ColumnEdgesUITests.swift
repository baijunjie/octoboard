import UIKit
import XCTest

/// The edges of the iPad's columns: nothing marks one until it is held, and the panel's own button closes it.
final class ColumnEdgesUITests: UITestCase {
  private static let panels = ["Files", "Terminal", "Processes", "Report"]
  private static let appControlledColumns = ["-sessionColumns", "YES"]

  @MainActor
  private func launchColumns(
    _ arguments: [String], session: String = "s-sidebar", orientation: UIDeviceOrientation = .landscapeLeft
  ) throws {
    guard #available(iOS 26, *) else { throw XCTSkip("Column resizing requires iPadOS 26") }
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    let device = XCUIDevice.shared
    let original = device.orientation
    addTeardownBlock { @MainActor in device.orientation = original }
    device.orientation = orientation
    launchDetail(["-demoSavedLaptop", "YES", "-demoDevice", "0", "-demoSession", session] + arguments)
    if orientation.isLandscape {
      try XCTSkipUnless(app.frame.width >= 960)
    } else {
      turnWindow(to: orientation)
      try XCTSkipUnless(usesHomeColumns)
    }
    if arguments.starts(with: Self.appControlledColumns) {
      app.otherElements["Resize sidebar"].firstMatch.waitOrFail()
    }
  }

  @MainActor
  func testPanelEdgeShowsOnlyWhileHeld() throws {
    try launchColumns(["-demoPanel", "processes"])
    let panel = app.navigationBars["Processes"].waitOrFail()
    let drag: CGFloat = panel.restingFrame().width > 300 ? 50 : -50
    checkEdge("The panel's edge", of: panel, \.minX, drag: drag)
  }

  @MainActor
  func testQuickSwipesLeaveBothColumnEdgesInPlace() throws {
    try launchColumns(["-demoPanel", "processes"])
    let sidebar = app.navigationBars["Sessions"].waitOrFail()
    let panel = app.navigationBars["Processes"].waitOrFail()
    // Stay below the distance that changes panels, but move far enough to resize an unguarded edge.
    let origin = app.coordinate(withNormalizedOffset: .zero)
    let sidebarEdge = sidebar.restingFrame().maxX
    let panelFrame = panel.restingFrame()
    let sidebarDrag: CGFloat = sidebarEdge > 350 ? -45 : 45
    let panelDrag: CGFloat = panelFrame.width > 300 ? 45 : -45
    for (touchX, delta) in [(sidebarEdge + 10, sidebarDrag), (panelFrame.minX, panelDrag)] {
      let start = origin.withOffset(CGVector(dx: touchX, dy: app.frame.height * 0.4))
      start.press(
        forDuration: 0.01, thenDragTo: start.withOffset(CGVector(dx: delta, dy: 0)), withVelocity: .fast,
        thenHoldForDuration: 0)
      XCTAssertEqual(sidebar.restingFrame().maxX, sidebarEdge, accuracy: 2)
      XCTAssertEqual(panel.restingFrame().minX, panelFrame.minX, accuracy: 2)
    }
  }

  @MainActor
  func testPortraitFilesKeepsItsShadowBesideTheSidebar() throws {
    try launchColumns(["-demoPanel", "files"], orientation: .portrait)
    let modes = app.segmentedControls.containing(.button, identifier: "Changes").firstMatch.waitOrFail()
    let approximateEdge = 2 * modes.restingFrame().midX - app.frame.maxX
    let sidebar = app.navigationBars["Sessions"].waitOrFail().restingFrame()
    let files = app.navigationBars["Files"].waitOrFail().restingFrame()
    let bottom = button("README.md").waitOrFail().restingFrame().maxY
    let tabs = homeTabsFrame().minY
    XCTAssertLessThan(bottom, tabs)
    let y = (bottom + tabs) / 2

    let screenshot = XCUIScreen.main.screenshot()
    let attachment = XCTAttachment(screenshot: screenshot)
    attachment.name = "Portrait Files beside the sidebar"
    attachment.lifetime = .keepAlways
    add(attachment)
    let screen = ScreenPixels(screenshot.image, of: app.frame.size)

    // Read the actual junction by the sidebar's tint. The system can inset its surface independently of the column.
    func tint(at x: CGFloat, y: CGFloat) -> Int {
      let color = screen.color(at: CGPoint(x: x, y: y))
      return color[2] - color[0]
    }
    let sidebarX = (app.frame.minX + approximateEdge) / 2
    let sidebarTint = tint(at: sidebarX, y: sidebar.midY)
    let panelTint = tint(at: approximateEdge + 48, y: y)
    XCTAssertGreaterThan(abs(sidebarTint - panelTint), 2, "The two page backgrounds should be distinct")
    let edge = try XCTUnwrap(
      stride(from: approximateEdge + 24, through: approximateEdge - 24, by: -0.5).first { x in
        abs(tint(at: x, y: y) - sidebarTint) <= 1
      },
      "The sidebar should meet Files near the split")
    func light(at offset: CGFloat) -> Int {
      screen.color(at: CGPoint(x: edge + offset, y: y)).reduce(0, +)
    }
    XCTAssertGreaterThan(light(at: 38) - light(at: 2), 12, "The shadow should start immediately beside the sidebar")
    XCTAssertLessThanOrEqual(light(at: 2), light(at: 10) + 3, "The shadow should fade into Files from its leading edge")

    // Sample clear stretches beside the navigation bar headings and directly above them in the status strip.
    for (name, x, barY) in [
      ("Sessions", sidebarX, sidebar.midY),
      ("Files", edge + (app.frame.maxX - edge) / 4, files.midY),
    ] {
      let bar = screen.color(at: CGPoint(x: x, y: barY))
      let status = screen.color(at: CGPoint(x: x, y: app.frame.minY + 4))
      XCTAssertTrue(
        zip(bar, status).allSatisfy { abs($0 - $1) <= 2 }, "\(name) background: bar \(bar), status \(status)")
    }
  }

  @MainActor
  func testPortraitFileRowMenuStaysInFiles() throws {
    try launchColumns(["-demoPanel", "files"], orientation: .portrait)
    let modes = app.segmentedControls.containing(.button, identifier: "Changes").firstMatch.waitOrFail()
    let edge = 2 * modes.restingFrame().midX - app.frame.maxX
    menu(on: button("Sources"))
    let find = button("Find in folder").waitOrFail().restingFrame()
    XCTAssertGreaterThanOrEqual(find.minX, edge - 2, "The row menu should open in the Files column")
    let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    screenshot.name = "Portrait folder row context menu"
    screenshot.lifetime = .keepAlways
    add(screenshot)
  }

  @MainActor
  func testSidebarEdgeShowsOnlyWhileHeldInEveryTab() throws {
    try launchColumns([])
    for (tab, bar) in [
      ("Sessions", "Sessions"), ("Devices", "Remote devices"), ("Scheduled tasks", "Scheduled tasks"),
      ("Settings", "Settings"),
    ] {
      homeTab(tab).waitOrFail().tap()
      let sidebar = app.navigationBars[bar].waitOrFail()
      checkEdge("The sidebar's edge in \(tab)", of: sidebar, \.maxX, drag: -40)
    }
  }

  @MainActor
  func testSidebarEdgeResizesFromTheFilesSideInPortrait() throws {
    try launchColumns(["-demoPanel", "files"], orientation: .portrait)
    let sidebar = app.navigationBars["Sessions"].waitOrFail()
    let files = app.navigationBars["Files"].waitOrFail()
    let sources = button("Sources").waitOrFail()
    let sourceName = app.staticTexts["Sources"].firstMatch.waitOrFail()
    let before = sourceName.restingFrame()
    let drag: CGFloat = sidebar.restingFrame().maxX > 300 ? -50 : 50
    // A file row takes a stationary press for its context menu. Start in the blank list below the last file.
    let lastFileBottom = button("README.md").waitOrFail().restingFrame().maxY
    let tabsTop = homeTabsFrame().minY
    XCTAssertLessThan(lastFileBottom, tabsTop)
    checkEdge(
      "The sidebar's edge beside Files", of: sidebar, \.maxX, drag: drag, offset: 10,
      touchY: (lastFileBottom + tabsTop) / 2, heights: [0.08, 0.25, 0.5, 0.75, 0.85])
    XCTAssertTrue(files.exists && sources.isHittable)
    XCTAssertGreaterThan((sourceName.restingFrame().minX - before.minX) * drag, 0)
  }

  @MainActor
  func testPortraitFilesCanNarrowTo240AfterRotation() throws {
    try launchColumns(Self.appControlledColumns + ["-demoPanel", "files"])
    let files = app.navigationBars["Files"].waitOrFail()
    turnWindow(to: .portrait)
    let sidebar = app.navigationBars["Sessions"].waitOrFail()
    let sources = button("Sources").waitOrFail()
    let modes = app.segmentedControls.containing(.button, identifier: "Changes").firstMatch.waitOrFail()
    let window = app.frame

    let wideSidebar = resizeSidebar(sidebar, toward: window.maxX - 226)
    XCTAssertGreaterThan(wideSidebar.width, 400)
    let filesLeading = 2 * modes.restingFrame().midX - window.maxX
    XCTAssertEqual(window.maxX - filesLeading, 240, accuracy: 20)
    XCTAssertEqual(filesLeading, wideSidebar.maxX, accuracy: 20)
    XCTAssertTrue(files.exists && sources.isHittable)
    XCTAssertFalse(button("Find in folder").exists)

    menu(on: sources)
    button("Find in folder").waitOrFail()
  }

  @MainActor
  func testPortraitSidebarResizesPast400AndKeepsBothColumnsAtLeast240Points() throws {
    try launchColumns([], orientation: .portrait)
    let sidebar = app.navigationBars["Sessions"].waitOrFail()
    let terminal = app.otherElements["Terminal input"].waitOrFail()
    let window = app.frame
    let minimum: CGFloat = 240
    // A small overrun reaches the resize stop without pulling the sidebar shut.
    let overrun: CGFloat = 14
    // UIKit insets the bar and terminal within their native columns.
    let insetAllowance: CGFloat = 20

    let wideSidebar = resizeSidebar(sidebar, toward: window.maxX - minimum + overrun)
    let narrowTerminal = recordPortraitColumns("Widest sidebar", sidebar: wideSidebar, terminal: terminal)
    XCTAssertGreaterThan(wideSidebar.width, 400)
    XCTAssertEqual(window.maxX - wideSidebar.maxX, minimum, accuracy: insetAllowance)
    XCTAssertEqual(narrowTerminal.width, minimum, accuracy: insetAllowance)

    let narrowSidebar = resizeSidebar(sidebar, toward: window.minX + minimum - overrun)
    let wideTerminal = recordPortraitColumns("Narrowest sidebar", sidebar: narrowSidebar, terminal: terminal)
    XCTAssertEqual(narrowSidebar.width, minimum, accuracy: insetAllowance)
    XCTAssertGreaterThan(wideTerminal.width, 400)
    XCTAssertEqual(wideTerminal.width, window.maxX - narrowSidebar.maxX, accuracy: insetAllowance)
  }

  @MainActor
  func testAppControlledPortraitSidebarKeepsItsWidthThroughSheetAndVisibilityChanges() throws {
    try launchColumns(Self.appControlledColumns, orientation: .portrait)
    let sidebar = app.navigationBars["Sessions"].waitOrFail()
    let terminal = app.otherElements["Terminal input"].waitOrFail()
    let window = app.frame
    let minimum: CGFloat = 240
    let overrun: CGFloat = 14
    let insetAllowance: CGFloat = 20

    let narrow = resizeSidebar(sidebar, toward: window.minX + minimum - overrun)
    let wideTerminal = recordPortraitColumns("App-controlled narrowest sidebar", sidebar: narrow, terminal: terminal)
    XCTAssertEqual(narrow.width, minimum, accuracy: insetAllowance)
    XCTAssertGreaterThan(wideTerminal.width, 400)
    XCTAssertEqual(wideTerminal.width, window.maxX - narrow.maxX, accuracy: insetAllowance)

    let wide = resizeSidebar(sidebar, toward: window.maxX - minimum + overrun)
    let narrowTerminal = recordPortraitColumns("App-controlled widest sidebar", sidebar: wide, terminal: terminal)
    XCTAssertGreaterThan(wide.width, 400)
    XCTAssertEqual(narrowTerminal.width, minimum, accuracy: insetAllowance)

    let add = button("project-new-session-p-octoboard")
    let dialog = app.navigationBars["Open session"]
    scrollSidebar(to: add)
    add.tap()
    dialog.waitOrFail()
    XCTAssertTrue(app.staticTexts["session.context"].waitOrFail().label.contains("octoboard"))
    tapSheetAction("Cancel", in: "Open session")
    dialog.waitGone()
    eventually("The session should stay beside the wide sidebar after cancelling") {
      terminal.isHittable && abs(sidebar.frame.width - wide.width) <= 2
    }

    tapSidebarButton(.hide)
    sidebar.waitGone()
    eventually("Hiding the sidebar should give its width to the session") {
      terminal.isHittable && terminal.frame.width > wideTerminal.width
    }
    tapSidebarButton(.show)
    sidebar.waitOrFail()
    eventually("Showing the sidebar should restore its width beside the session") {
      terminal.isHittable && abs(sidebar.frame.width - wide.width) <= 2
        && abs(terminal.frame.width - narrowTerminal.width) <= 2
    }
  }

  @MainActor
  func testPortraitSidebarStillWidensAfterNewSessionSheetAndRotation() throws {
    try launchColumns([], orientation: .portrait)
    let sidebar = app.navigationBars["Sessions"].waitOrFail()
    let terminal = app.otherElements["Terminal input"].waitOrFail()
    let add = button("project-new-session-p-octoboard")
    let dialog = app.navigationBars["Open session"]
    scrollSidebar(to: add)
    add.tap()
    dialog.waitOrFail()

    turnWindow(to: .landscapeLeft)
    tapSheetAction("Cancel", in: "Open session")
    dialog.waitGone()
    eventually("The selected session should be usable after closing the sheet in landscape") { terminal.isHittable }

    turnWindow(to: .portrait)
    let window = app.frame
    let wideSidebar = resizeSidebar(sidebar, toward: window.maxX - 240 + 14)
    let narrowTerminal = recordPortraitColumns(
      "Widest sidebar after sheet and rotation", sidebar: wideSidebar, terminal: terminal)
    XCTAssertGreaterThan(wideSidebar.width, 400)
    XCTAssertEqual(window.maxX - wideSidebar.maxX, 240, accuracy: 20)
    XCTAssertEqual(narrowTerminal.width, 240, accuracy: 20)
  }

  @MainActor
  private func recordPortraitColumns(
    _ label: String, sidebar: CGRect, terminal: XCUIElement, file: StaticString = #filePath, line: UInt = #line
  ) -> CGRect {
    let content = terminal.restingFrame(file: file, line: line)
    print("\(label). Window \(app.frame), sidebar \(sidebar), terminal \(content)")
    let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    screenshot.name = label
    screenshot.lifetime = .keepAlways
    add(screenshot)
    XCTAssertTrue(terminal.isHittable, file: file, line: line)
    XCTAssertGreaterThanOrEqual(content.minX, sidebar.maxX - 2, file: file, line: line)
    return content
  }

  @MainActor
  func testLandscapeSidebarResizesBetween260And400AndKeepsTheToolbarExpanded() throws {
    try launchColumns(Self.appControlledColumns)
    turnWindow(to: .landscapeLeft)
    let sidebar = app.navigationBars["Sessions"].waitOrFail()
    let session = app.navigationBars["Review the iOS sidebar"]
    let showFiles = session.buttons["Show files panel"].firstMatch
    let more = session.buttons["More"].firstMatch
    let files = app.navigationBars["Files"]
    let terminal = app.otherElements["Terminal input"].waitOrFail()
    let left = app.frame.minX
    let insetAllowance: CGFloat = 15

    func expectExpandedToolbar(file: StaticString = #filePath, line: UInt = #line) {
      eventually("The landscape session should offer Files in its toolbar", file: file, line: line) {
        showFiles.isHittable && more.isOutOfReach
      }
    }

    expectExpandedToolbar()
    let wide = resizeSidebar(sidebar, toward: left + 480)
    XCTAssertEqual(wide.width, 400, accuracy: insetAllowance)
    expectExpandedToolbar()

    showFiles.tap()
    let hideFiles = files.buttons["Hide files panel"].waitOrFail()
    eventually("Files should open beside the usable terminal in landscape") {
      hideFiles.isHittable && terminal.isHittable && terminal.frame.maxX <= files.frame.minX + 2
    }
    hideFiles.tap()
    files.waitGone()
    expectExpandedToolbar()

    let narrow = resizeSidebar(sidebar, toward: left + 248)
    XCTAssertEqual(narrow.width, 260, accuracy: insetAllowance)
    expectExpandedToolbar()
  }

  @MainActor
  func testLandscapeFilesResizesBetweenItsLimitsWithoutMovingTheSidebar() throws {
    try launchColumns(Self.appControlledColumns + ["-demoPanel", "files"])
    turnWindow(to: .landscapeLeft)
    let sidebar = app.navigationBars["Sessions"].waitOrFail()
    let files = app.navigationBars["Files"].waitOrFail()
    let terminal = app.otherElements["Terminal input"].waitOrFail()
    let window = app.frame
    let resizeArea = app.otherElements["Resize panel area"].firstMatch.waitOrFail()
    // Exercise the tighter available-width limit too when the landscape window is narrow.
    if sidebar.restingFrame().width < 390 {
      resizeSidebar(sidebar, toward: window.minX + 480)
    }
    let baseline = sidebar.restingFrame()
    let maximum = min(400, window.maxX - baseline.maxX - 240)

    @discardableResult
    func resizeFiles(toward width: CGFloat, file: StaticString = #filePath, line: UInt = #line) -> CGRect {
      let frame = files.restingFrame()
      // A software keyboard can leave only part of the resize area reachable.
      let start = resizeArea.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
      let target = start.withOffset(CGVector(dx: frame.width - width, dy: 0))
      XCTAssertTrue(
        resizes(files, \.minX, from: frame.minX) {
          start.press(forDuration: 0.3, thenDragTo: target, withVelocity: .default, thenHoldForDuration: 0.3)
        }, "Files should resize toward \(width) points", file: file, line: line)
      let left = sidebar.restingFrame(file: file, line: line)
      let center = terminal.restingFrame(file: file, line: line)
      let right = files.restingFrame(file: file, line: line)
      XCTAssertEqual(left.minX, baseline.minX, accuracy: 2, file: file, line: line)
      XCTAssertEqual(left.maxX, baseline.maxX, accuracy: 2, file: file, line: line)
      XCTAssertTrue(terminal.isHittable, file: file, line: line)
      XCTAssertGreaterThanOrEqual(center.minX, left.maxX - 2, file: file, line: line)
      XCTAssertLessThanOrEqual(center.maxX, right.minX + 2, file: file, line: line)
      XCTAssertGreaterThanOrEqual(center.width, 220, "The terminal may have content insets", file: file, line: line)
      return right
    }

    // The default width can already be at either stop.
    if files.restingFrame().width <= 223 {
      resizeFiles(toward: 275)
    }
    let narrow = resizeFiles(toward: 190)
    XCTAssertEqual(narrow.width, 220, accuracy: 8)

    let wide = resizeFiles(toward: 465)
    XCTAssertEqual(wide.width, maximum, accuracy: 15)
    XCTAssertLessThanOrEqual(wide.width, 402)
  }

  /// The system resizes from well beside the edge too, over the columns' content, and not from further away.
  @MainActor
  func testSidebarEdgeShowsWhereverTheSystemResizes() throws {
    try launchColumns([])
    homeTab("Settings").waitOrFail().tap()
    let sidebar = app.navigationBars["Settings"].waitOrFail()
    let origin = app.coordinate(withNormalizedOffset: .zero)
    for offset: CGFloat in [-30, -18, -8, 8, 18, 30] {
      let edge = sidebar.restingFrame().maxX
      let start = origin.withOffset(CGVector(dx: edge + offset, dy: app.frame.height * 0.75))
      // Reverse direction as the sidebar widens to leave space for the next drag.
      let drag: CGFloat = edge > 380 ? -50 : 50
      let before = shot()
      let shown = held { start.press(forDuration: $0) }.contains { line(in: $0, over: before, near: edge) != nil }
      let resized = resizes(sidebar, \.maxX, from: edge) {
        start.press(
          forDuration: 0.3, thenDragTo: start.withOffset(CGVector(dx: drag, dy: 0)),
          withVelocity: .default, thenHoldForDuration: 0.5)
      }
      XCTAssertEqual(shown, resized, "\(offset) pt from the edge")
      XCTAssertEqual(shown, abs(offset) < 20, "\(offset) pt from the edge")
    }
  }

  @MainActor
  func testEdgesMirrorInArabic() throws {
    try launchColumns(["-demoPanel", "processes", "-demoLanguage", "ar", "-AppleTextDirection", "YES"])
    let panel = app.navigationBars["العمليات"].waitOrFail()
    let sidebar = app.navigationBars["الجلسات"].waitOrFail()
    XCTAssertLessThan(panel.restingFrame().maxX, sidebar.restingFrame().minX)
    checkShadow(
      from: panel.frame.maxX, like: sidebar.frame.minX, towards: -1, at: [4, app.frame.height - 3])
    let panelDrag: CGFloat = panel.restingFrame().width > 300 ? -50 : 50
    checkEdge("The mirrored panel's edge", of: panel, \.maxX, drag: panelDrag)
    checkEdge("The mirrored sidebar's edge", of: sidebar, \.minX, drag: 40)
  }

  /// The session casts a shadow on the panel over its whole height, in either appearance, and leaves the button there usable.
  @MainActor
  func testTheSessionCastsAShadowOnThePanel() throws {
    try launchColumns(["-demoPanel", "terminal"])
    let panel = app.navigationBars["Terminal"].waitOrFail()
    // Below the bar, over the terminal, which has the session's own color.
    let sidebar = app.navigationBars["Sessions"].waitOrFail()
    checkShadow(
      from: panel.restingFrame().minX, like: sidebar.restingFrame().maxX, towards: 1,
      at: [4, app.frame.height * 0.55, app.frame.height - 3])
    chooseDark()
    homeTab("Sessions").waitOrFail().tap()
    // Neither over the bar, whose background is black already, nor over the terminal's keys, whose glass has a dark rim.
    let edge = panel.waitOrFail().restingFrame().minX
    checkShadow(
      from: edge, like: sidebar.restingFrame().maxX, towards: 1, at: [app.frame.height * 0.55])
    tap("Hide terminal panel")
    panel.waitGone()
  }

  /// In dark the sidebar can be told from what lies beside it, and looks the same in every tab.
  @MainActor
  func testTheDarkSidebarStandsOutInEveryTab() throws {
    try launchColumns([])
    chooseDark()
    var pages: [[Int]] = []
    for (tab, bar) in [
      ("Sessions", "Sessions"), ("Devices", "Remote devices"), ("Scheduled tasks", "Scheduled tasks"),
      ("Settings", "Settings"),
    ] {
      homeTab(tab).waitOrFail().tap()
      let edge = app.navigationBars[bar].waitOrFail().restingFrame().maxX
      let screen = shot()
      let (inside, beside) = (edge - 6, edge + 18)
      let y = app.frame.height * 0.8
      let colors = [inside, beside].map { screen.color(at: CGPoint(x: $0, y: y)).reduce(0, +) }
      pages.append(screen.color(at: CGPoint(x: inside, y: y)))
      XCTAssertGreaterThan(abs(colors[0] - colors[1]), 30, "The sidebar in \(tab): \(colors)")
    }
    for page in pages { XCTAssertTrue(zip(page, pages[0]).allSatisfy { abs($0 - $1) <= 2 }, "\(pages)") }
  }

  /// A finger that rests where the system would resize from marks the edge, and one that scrolls from there does not.
  /// `ColumnEdgesTests` covers a tap, whose line would be too brief to capture.
  @MainActor
  func testScrollingTheSidebarFromItsEdgeLeavesItUnmarked() throws {
    try launchColumns([])
    homeTab("Settings").waitOrFail().tap()
    let edge = app.navigationBars["Settings"].waitOrFail().restingFrame().maxX
    let start = app.coordinate(withNormalizedOffset: .zero)
      .withOffset(CGVector(dx: edge - 18, dy: app.frame.height * 0.7))
    let row = button("Appearance").waitOrFail().restingFrame()
    let before = shot()
    let resting = held { start.press(forDuration: $0) }
    XCTAssertTrue(
      resting.contains { line(in: $0, over: before, near: edge) != nil }, "The touch starts beside the edge")
    let scrolled = held(showing: { !$0.matches(before, in: row) }) {
      start.press(
        forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -120)), withVelocity: .default,
        thenHoldForDuration: $0)
    }
    XCTAssertTrue(scrolled.allSatisfy { line(in: $0, over: before, near: edge) == nil })
  }

  /// The context menu of a row that reaches the strip the system resizes from takes the touch over.
  @MainActor
  func testAContextMenuBesideTheSidebarEdgeLeavesNoLine() throws {
    try launchColumns([])
    let sidebar = app.navigationBars["Sessions"].waitOrFail().restingFrame()
    // A session without a context ring, whose own target would take the end of the row.
    let session = button(startingWith: "Update the features page,")
    scrollSidebar(to: session)
    let row = session.restingFrame()
    let point = CGPoint(x: sidebar.maxX - 18, y: row.midY)
    XCTAssertTrue(row.contains(point), "The row should reach the strip beside the edge")
    let start = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: point.x, dy: point.y))
    var item = CGRect.zero
    var open: ScreenPixels?
    let underMenu = held(showing: { picture in open.map { picture.matches($0, in: item) } == true }) {
      // A hold too short to be captured with the menu open leaves the menu there.
      if open != nil {
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.1)).tap()
        self.button("Rename").waitGone()
      }
      start.press(forDuration: $0)
      item = self.button("Rename").waitOrFail().restingFrame()
      open = self.shot()
    }
    XCTAssertNil(line(in: try XCTUnwrap(open), near: sidebar.maxX), "The line stays under the menu")
    XCTAssertTrue(underMenu.allSatisfy { line(in: $0, near: sidebar.maxX) == nil }, "The line stays while held")
  }

  /// Resizing the sidebar from the session's side of the edge is not a swipe between panels.
  @MainActor
  func testResizingTheSidebarFromTheSessionLeavesThePanelsAlone() throws {
    for open in [nil, "Files"] {
      try launchColumns(open.map { ["-demoPanel", $0.lowercased()] } ?? [])
      let sidebar = app.navigationBars["Sessions"].waitOrFail()
      // Further than the 56 pt that make a swipe.
      let firstDrag: CGFloat = sidebar.restingFrame().width > 330 ? -100 : 100
      for drag in [firstDrag, -firstDrag] {
        let edge = sidebar.restingFrame().maxX
        let start = app.coordinate(withNormalizedOffset: .zero)
          .withOffset(CGVector(dx: edge + 10, dy: app.frame.height * 0.4))
        XCTAssertTrue(
          resizes(sidebar, \.maxX, from: edge) {
            start.press(
              forDuration: 0.3, thenDragTo: start.withOffset(CGVector(dx: drag, dy: 0)), withVelocity: .default,
              thenHoldForDuration: 0.3)
          }, "Dragging by \(drag) should resize the sidebar")
        holds("Dragging the sidebar's edge by \(drag) changed the panel") {
          Self.panels.allSatisfy { app.navigationBars[$0].exists == ($0 == open) }
        }
      }
    }
  }

  @MainActor
  func testPanelButtonClosesEachPanelAndKeepsItsWidthAndState() throws {
    for (index, title) in Self.panels.enumerated() {
      try launchColumns(["-demoPanel", title.lowercased()], session: title == "Report" ? "s-coord" : "s-sidebar")
      let bar = app.navigationBars[title].waitOrFail()
      let first = bar.restingFrame()
      let start = app.coordinate(withNormalizedOffset: .zero)
        .withOffset(CGVector(dx: first.minX, dy: app.frame.midY))
      let delta: CGFloat = first.width > 300 ? 50 : -50
      start.press(forDuration: 0.3, thenDragTo: start.withOffset(CGVector(dx: delta, dy: 0)))
      eventually("The \(title) panel should resize") { abs(bar.frame.width - first.width) > 20 }
      let resized = bar.restingFrame()
      if title == "Files" {
        tap("Sources")
        button("Sidebar").waitOrFail()
      }
      let name = "Hide \(title.lowercased()) panel"
      let close = bar.buttons[name].waitOrFail()
      XCTAssertTrue(close.isHittable, title)
      XCTAssertLessThan(close.frame.midX - resized.minX, 60, title)
      // The system's bar button reports less than it takes: tap just inside a different side of its 44 pt target in each panel,
      // which starts where the edge's own strip ends.
      let center = CGPoint(x: close.frame.midX, y: close.frame.midY)
      let target = CGRect(x: center.x - 21, y: center.y - 21, width: 42, height: 42)
      let sides = [
        CGPoint(x: target.minX, y: target.midY), CGPoint(x: target.maxX, y: target.midY),
        CGPoint(x: target.midX, y: target.minY), CGPoint(x: target.midX, y: target.maxY),
      ]
      let side = sides[index]
      app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: side.x, dy: side.y)).tap()
      bar.waitGone()
      app.otherElements["Terminal input"].waitOrFail()
      let show = button("Show \(title.lowercased()) panel").waitOrFail()
      eventually("The panel buttons should unfold after \(title)") { show.isHittable }
      show.tap()
      bar.waitOrFail()
      XCTAssertEqual(bar.restingFrame().width, resized.width, accuracy: 1, title)
      if title == "Files" { XCTAssertTrue(button("Sidebar").exists) }
    }
  }

  // MARK: - Reading the shadow

  @MainActor
  private func chooseDark() {
    homeTab("Settings").waitOrFail().tap()
    tap("Appearance")
    button(startingWith: "Theme").waitOrFail().tap()
    let choice = button("Dark")
    tap("Dark")
    // A tap while the menu is still opening can leave it open.
    if !choice.waitForNonExistence(timeout: 2), choice.isHittable { choice.tap() }
    choice.waitGone()
    eventually("The app should turn dark") { self.shot().color(at: CGPoint(x: 4, y: 4)).reduce(0, +) < 200 }
  }

  /// Reads the panel beside the session's edge at `heights` that hold no content there, and compares how much darker it
  /// gets towards `edge` with the session beside the sidebar's edge at `reference`.
  @MainActor
  private func checkShadow(
    from edge: CGFloat, like reference: CGFloat, towards side: CGFloat, at heights: [CGFloat],
    file: StaticString = #filePath, line number: UInt = #line
  ) {
    let screen = shot()
    func loss(beside edge: CGFloat, at y: CGFloat) -> [CGFloat] {
      let light = [1, 8, 16, 38].map {
        CGFloat(screen.color(at: CGPoint(x: edge + side * $0, y: y)).reduce(0, +))
      }
      return light.dropLast().map { 1 - $0 / max(1, light[3]) }
    }
    let sidebar = loss(beside: reference, at: app.frame.height * 0.55)
    XCTAssertGreaterThan(sidebar[0], 0.02, "The sidebar's own shadow: \(sidebar)", file: file, line: number)
    for y in heights {
      let panel = loss(beside: edge, at: y)
      XCTAssertGreaterThan(panel[0], 0.02, "At \(y): \(panel)", file: file, line: number)
      for (ours, system) in zip(panel, sidebar) {
        // In dark one step of a channel is 0.03 of the surface's light.
        XCTAssertEqual(ours, system, accuracy: 0.035, "At \(y): \(panel), \(sidebar)", file: file, line: number)
      }
    }
  }

  // MARK: - Reading the line

  /// Holds the edge still, then drags it, and compares the screen with how it looks at rest in the same layout.
  /// `side` is the side of `column` that lies on the edge.
  @MainActor
  private func checkEdge(
    _ name: String, of column: XCUIElement, _ side: KeyPath<CGRect, CGFloat>, drag: CGFloat,
    offset: CGFloat = 0, touchY: CGFloat? = nil, heights: [CGFloat] = [0.2, 0.4, 0.6],
    file: StaticString = #filePath, line number: UInt = #line
  ) {
    let edge = column.restingFrame()[keyPath: side]
    let y = touchY ?? app.frame.midY
    let start = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: edge + offset, dy: y))
    let before = shot()
    let still = held { start.press(forDuration: $0) }
    XCTAssertTrue(
      still.allSatisfy { self.line(in: $0, over: before, near: edge, at: heights) != nil },
      "\(name) should show while it is held still at (\(edge + offset), \(y))", file: file, line: number)
    XCTAssertNil(
      line(in: shot(), over: before, near: edge, at: heights), "\(name) stays after a press", file: file, line: number)

    var dragged: [Capture] = []
    let resized = resizes(column, side, from: edge) {
      dragged = shots {
        start.press(
          forDuration: 0.3, thenDragTo: start.withOffset(CGVector(dx: drag, dy: 0)), withVelocity: .default,
          thenHoldForDuration: 3)
      }
    }
    XCTAssertTrue(resized, "\(name) should move with the drag", file: file, line: number)
    let moved = column.restingFrame()[keyPath: side]
    let after = shot()
    XCTAssertTrue(
      dragged.contains { self.line(in: $0.pixels, over: after, near: moved, at: heights) != nil },
      "\(name) should stay marked where it was dragged", file: file, line: number)
    XCTAssertNil(line(in: after, near: moved), "\(name) stays after a drag", file: file, line: number)
  }

  @MainActor
  @discardableResult
  private func resizeSidebar(
    _ sidebar: XCUIElement, toward target: CGFloat, file: StaticString = #filePath, line: UInt = #line
  ) -> CGRect {
    let window = app.frame
    let edge = sidebar.restingFrame().maxX
    let resizeArea = app.otherElements["Resize sidebar"].firstMatch
    let start =
      resizeArea.exists
      ? resizeArea.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
      : app.coordinate(withNormalizedOffset: .zero).withOffset(
        CGVector(dx: edge - window.minX + 10, dy: window.height * 0.4))
    XCTAssertTrue(
      resizes(sidebar, \.maxX, from: edge) {
        start.press(
          forDuration: 0.3, thenDragTo: start.withOffset(CGVector(dx: target - edge, dy: 0)),
          withVelocity: .default, thenHoldForDuration: 0.3)
      }, "The sidebar should resize toward \(target)", file: file, line: line)
    return sidebar.restingFrame()
  }

  /// Whether `drag` moves the edge, in three tries: a single synthesized drag is now and then lost, for a reason not
  /// found. On an 11-inch iPad with iPadOS 26.5 it was in 9 of 120 without `SidebarEdge.watch`, and in 15 of 120 with it.
  @MainActor
  private func resizes(
    _ column: XCUIElement, _ side: KeyPath<CGRect, CGFloat>, from edge: CGFloat, drag: () -> Void
  ) -> Bool {
    for _ in 0..<3 {
      drag()
      if abs(column.restingFrame()[keyPath: side] - edge) > 3 { return true }
    }
    return false
  }

  @MainActor private func shot() -> ScreenPixels {
    ScreenPixels(XCUIScreen.main.screenshot().image, of: app.frame.size)
  }

  /// The screen at a moment of a press, from the start to the end of taking it, in seconds after the press was asked for.
  private struct Capture {
    let time: ClosedRange<TimeInterval>
    let pixels: ScreenPixels
  }

  /// What the screen showed while the finger was still and down, at least once with `evidence` in it. `press` is asked
  /// to end with holding the finger still for so many seconds, more of them until there is such a picture.
  ///
  /// When the finger went down is not known, only that it held still for the time asked and had left when `press`
  /// returned. That bounds the hold from both sides, and only pictures taken within the bounds count.
  @MainActor
  private func held(
    showing evidence: (ScreenPixels) -> Bool = { _ in true }, file: StaticString = #filePath, line: UInt = #line,
    press: (TimeInterval) -> Void
  ) -> [ScreenPixels] {
    for still: TimeInterval in [3, 6, 12] {
      var end: TimeInterval = 0
      let taken = shots(until: &end) { press(still) }
      // The line shows on a column's content only after a short rest.
      let sure = taken.filter { $0.time.lowerBound >= end - still + 0.5 && $0.time.upperBound <= still }
      let shown = sure.map(\.pixels).filter(evidence)
      if !shown.isEmpty { return shown }
    }
    XCTFail("The screen was not captured in the state asked for while the finger was down", file: file, line: line)
    return []
  }

  /// The screen every quarter of a second while `press` runs, which holds the test but keeps the main queue going.
  @MainActor
  private func shots(during press: () -> Void) -> [Capture] {
    var end: TimeInterval = 0
    return shots(until: &end, during: press)
  }

  /// The same, with the time `press` returned.
  @MainActor
  private func shots(until end: inout TimeInterval, during press: () -> Void) -> [Capture] {
    @MainActor final class Recording {
      var images: [(ClosedRange<TimeInterval>, UIImage)] = []
      var running = true
      let start = ProcessInfo.processInfo.systemUptime
    }
    let recording = Recording()
    @MainActor func next() {
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
        MainActor.assumeIsolated {
          guard recording.running else { return }
          let from = ProcessInfo.processInfo.systemUptime - recording.start
          let image = XCUIScreen.main.screenshot().image
          recording.images.append((from...(ProcessInfo.processInfo.systemUptime - recording.start), image))
          next()
        }
      }
    }
    next()
    press()
    end = ProcessInfo.processInfo.systemUptime - recording.start
    recording.running = false
    return recording.images.map { Capture(time: $0, pixels: ScreenPixels($1, of: app.frame.size)) }
  }

  /// The middle of a line that `held` draws near `edge` and `rest` does not, at most 4 pt wide and at each height read.
  @MainActor
  private func line(
    in held: ScreenPixels, over rest: ScreenPixels, near edge: CGFloat, at heights: [CGFloat] = [0.2, 0.4, 0.6]
  ) -> CGFloat? {
    let heights = heights.map { app.frame.height * $0 }
    let columns = stride(from: edge - 16, through: edge + 16, by: 0.5).filter { x in
      heights.allSatisfy { y in
        zip(held.color(at: CGPoint(x: x, y: y)), rest.color(at: CGPoint(x: x, y: y))).contains { abs($0 - $1) > 24 }
      }
    }
    guard let first = columns.first, let last = columns.last, last - first <= 4 else { return nil }
    return (first + last) / 2
  }

  /// The middle of a line on a light screen without a picture at rest to compare it with: darker than what lies on
  /// either side of it at each height read.
  @MainActor
  private func line(in screen: ScreenPixels, near edge: CGFloat) -> CGFloat? {
    let heights = [0.2, 0.4, 0.6].map { app.frame.height * $0 }
    func light(_ x: CGFloat, _ y: CGFloat) -> Int { screen.color(at: CGPoint(x: x, y: y)).reduce(0, +) }
    return stride(from: edge - 2, through: edge + 2, by: 0.5).first { x in
      heights.allSatisfy { y in light(x - 4, y) - light(x, y) > 72 && light(x + 4, y) - light(x, y) > 72 }
    }
  }
}

/// A screenshot's pixels, read by a point of an app `size` large that fills the screen in `landscapeLeft`.
private struct ScreenPixels {
  private let bytes: [UInt8]
  private let width: Int
  private let height: Int
  private let scale: CGFloat
  /// The screen can be shot as it is held upright, where the app's top edge is on the right.
  private let turnedHeight: CGFloat?

  init(_ image: UIImage, of size: CGSize) {
    let turned = (image.size.width > image.size.height) != (size.width > size.height)
    turnedHeight = turned ? size.height : nil
    width = Int(image.size.width * image.scale)
    height = Int(image.size.height * image.scale)
    scale = CGFloat(width) / (turned ? size.height : size.width)
    var bytes = [UInt8](repeating: 0, count: width * height * 4)
    let (width, height) = (width, height)
    bytes.withUnsafeMutableBytes { buffer in
      guard
        let context = CGContext(
          data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
      else { return }
      context.translateBy(x: 0, y: CGFloat(height))
      context.scaleBy(x: 1, y: -1)
      UIGraphicsPushContext(context)
      image.draw(in: CGRect(x: 0, y: 0, width: width, height: height))
      UIGraphicsPopContext()
    }
    self.bytes = bytes
  }

  /// Whether both screens look the same in `area`, read in a grid of points.
  func matches(_ other: ScreenPixels, in area: CGRect) -> Bool {
    stride(from: area.minX, through: area.maxX, by: 2).allSatisfy { x in
      stride(from: area.minY, through: area.maxY, by: 2).allSatisfy { y in
        let point = CGPoint(x: x, y: y)
        return zip(color(at: point), other.color(at: point)).allSatisfy { abs($0 - $1) <= 24 }
      }
    }
  }

  func color(at point: CGPoint) -> [Int] {
    let point = turnedHeight.map { CGPoint(x: $0 - point.y, y: point.x) } ?? point
    let x = min(width - 1, max(0, Int(point.x * scale)))
    let y = min(height - 1, max(0, Int(point.y * scale)))
    return (0..<3).map { Int(bytes[(y * width + x) * 4 + $0]) }
  }
}
