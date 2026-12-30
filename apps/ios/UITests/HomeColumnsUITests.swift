import UIKit
import XCTest

extension UITestCase {
  @MainActor var usesHomeColumns: Bool {
    UIDevice.current.userInterfaceIdiom == .pad && app.frame.width >= 680
  }

  @MainActor func expectDetailTabs() {
    if usesHomeColumns {
      expectHomeTabs()
    } else {
      app.tabBars.firstMatch.waitGone()
    }
  }
}

final class HomeColumnsUITests: UITestCase {
  @MainActor
  func testSidebarTitlesAndTogglesStayAlignedAcrossTabs() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    launch(["-demoDevice", "0", "-demoSavedLaptop", "YES"])
    try XCTSkipUnless(usesHomeColumns)
    expectSessionList()
    homeTab("Devices").waitOrFail().tap()
    let devices = app.navigationBars["Remote devices"].waitOrFail()
    eventually("Remote devices should show one heading") { self.heading("Remote devices") != nil }
    let reference = try XCTUnwrap(heading("Remote devices"))
    let toggle = button("Hide Sidebar").waitOrFail().frame
    XCTAssertGreaterThanOrEqual(reference.minX, devices.frame.minX)
    XCTAssertLessThanOrEqual(reference.minX - devices.frame.minX, 32)
    XCTAssertLessThan(reference.maxX, toggle.minX)
    for title in ["Sessions", "Scheduled tasks", "Settings"] {
      homeTab(title).waitOrFail().tap()
      app.navigationBars[title].waitOrFail()
      eventually("The \(title) title and sidebar toggle should line up with Remote devices") {
        guard let frame = self.heading(title) else { return false }
        let buttonFrame = self.sidebarButton(.hide, onSessions: title == "Sessions").frame
        return abs(frame.minX - reference.minX) <= 1 && frame.maxX < buttonFrame.minX
          && abs(frame.midY - reference.midY) <= 1 && abs(frame.height - reference.height) <= 1
          && abs(buttonFrame.midX - toggle.midX) <= 1 && abs(buttonFrame.midY - toggle.midY) <= 1
      }
    }
  }

  /// Where the sidebar titled `title` shows its heading, or nil unless it shows exactly one. The invisible item that
  /// takes the place of the bar's centered title carries the same label, one point large (`homeSidebarTitle`).
  @MainActor
  private func heading(_ title: String) -> CGRect? {
    func headings(in element: any XCUIElementSnapshot) -> [CGRect] {
      let shown =
        element.elementType == .staticText && element.label == title && element.frame.width > 1
        && element.frame.height > 1
      return (shown ? [element.frame] : []) + element.children.flatMap { headings(in: $0) }
    }
    guard let bar = try? app.navigationBars[title].snapshot() else { return nil }
    let found = headings(in: bar)
    return found.count == 1 ? found[0] : nil
  }

  /// Checks that the sidebar titled `sidebar`, with its `row`, ends before the detail's title and `content`, one of the
  /// detail's widest rows. On iPadOS 26 the detail's bar runs on behind the sidebar, so the bar's own frame does not
  /// tell where the detail starts.
  @MainActor
  private func expectSidebar(
    _ sidebar: String, row: XCUIElement, beside detail: String, content: XCUIElement, file: StaticString = #filePath,
    line: UInt = #line
  ) {
    let edge = max(
      app.navigationBars[sidebar].waitOrFail(file: file, line: line).frame.maxX,
      row.waitOrFail(file: file, line: line).frame.maxX)
    let title = app.navigationBars[detail].staticTexts[detail].firstMatch
    for part in [title, content] {
      XCTAssertLessThanOrEqual(edge, part.waitOrFail(file: file, line: line).frame.minX, file: file, line: line)
    }
  }

  /// Nothing sets the status bar's area and the row of tabs apart from the page between them.
  @MainActor
  func testEachPageBackgroundRunsFromTopToBottom() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    let device = XCUIDevice.shared
    let orientation = device.orientation
    defer { device.orientation = orientation }
    device.orientation = .landscapeLeft
    for theme in ["Light", "Dark"] {
      launchDetail(["-demoDevice", "0", "-demoSavedLaptop", "YES"])
      try XCTSkipUnless(app.frame.width >= 960)
      app.otherElements["Terminal input"].waitOrFail()
      homeTab("Settings").waitOrFail().tap()
      tap("Appearance")
      button(startingWith: "Theme").waitOrFail().tap()
      let choice = button(theme)
      tap(theme)
      // A tap while the menu is still opening can leave it open.
      if !choice.waitForNonExistence(timeout: 2), choice.isHittable { choice.tap() }
      choice.waitGone()
      for tab in ["Sessions", "Devices", "Scheduled tasks", "Settings"] {
        homeTab(tab).waitOrFail().tap()
        if tab == "Devices" {
          field("Host").waitOrFail()
          app.swipeUp()
        }
        // Shown and hidden, whichever the tab opens with: `testSidebarVisibilityFollowsTheWindowAcrossTabs` checks that.
        for _ in 0..<2 {
          let sessions = tab == "Sessions"
          let action: SidebarAction = sidebarButton(.show, onSessions: sessions).exists ? .show : .hide
          let label = sidebarButton(action, onSessions: sessions).waitOrFail().label
          tapSidebarButton(action, onSessions: sessions)
          sidebarButton(action.opposite, onSessions: sessions).waitOrFail()
          expectOneBackground(
            "\(tab), \(theme), after \(label)", dark: theme == "Dark",
            and: [CGPoint(x: 4, y: 4)])
        }
        if tab == "Sessions" {
          tap("Show processes panel")
          let bar = app.navigationBars["Processes"].waitOrFail().frame
          expectOneBackground(
            "Processes beside the session, \(theme)", dark: theme == "Dark",
            and: [CGPoint(x: bar.maxX - 4, y: bar.midY)])
        }
      }
    }
  }

  /// Compares points by the trailing edge, clear of the rows and the tab bar: the status bar's area, the middle of the
  /// page, the row of tabs and the bottom edge. `others` are more points that show nothing else, such as the
  /// leading end of the status bar's area, above the sidebar when it shows.
  @MainActor
  private func expectOneBackground(
    _ page: String, dark: Bool, and others: [CGPoint], file: StaticString = #filePath, line: UInt = #line
  ) {
    let row = homeTab("Devices").waitOrFail().frame.midY
    let size = app.frame.size
    var seen = ""
    eventually("\(page) should have one background from top to bottom, not \(seen)", file: file, line: line) {
      let shot = XCUIScreen.main.screenshot().image
      let points =
        [size.height / 2, 4, row, size.height - 4].map { CGPoint(x: size.width - 4, y: $0) }
        + others
      let colors = points.map { self.color(in: shot, at: $0, of: size) }
      seen = "\(colors)"
      return colors.allSatisfy { color in
        color.allSatisfy { dark ? $0 < 64 : $0 > 192 } && zip(color, colors[0]).allSatisfy { abs($0 - $1) <= 2 }
      }
    }
  }

  /// The red, green and blue, from 0 to 255, of a point of an app `size` large that fills the screen in `landscapeLeft`.
  @MainActor
  private func color(in image: UIImage, at point: CGPoint, of size: CGSize) -> [Int] {
    // The screen can be shot as it is held upright, where the app's top edge is on the right.
    let turned = (image.size.width > image.size.height) != (size.width > size.height)
    let point = turned ? CGPoint(x: size.height - point.y, y: point.x) : point
    let scale = image.size.width / (turned ? size.height : size.width)
    var bytes = [UInt8](repeating: 0, count: 4)
    bytes.withUnsafeMutableBytes { buffer in
      guard
        let context = CGContext(
          data: buffer.baseAddress, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
      else { return }
      context.translateBy(x: 0, y: 1)
      context.scaleBy(x: 1, y: -1)
      UIGraphicsPushContext(context)
      image.draw(at: CGPoint(x: -point.x * scale, y: -point.y * scale))
      UIGraphicsPopContext()
    }
    return bytes.prefix(3).map(Int.init)
  }

  @MainActor
  func testSessionListLeavesRoomForDetailAndFiles() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    let device = XCUIDevice.shared
    let original = device.orientation
    defer { device.orientation = original }
    device.orientation = .portrait
    launchDetail(["-demoDevice", "0"])
    try XCTSkipUnless(usesHomeColumns)
    let row = button(startingWith: "Review the iOS sidebar,").waitOrFail()
    let cell = app.cells.containing(.button, identifier: row.label).firstMatch.waitOrFail()
    let terminal = app.otherElements["Terminal input"].waitOrFail()
    XCTAssertLessThan(row.frame.maxX, terminal.frame.minX)
    XCTAssertGreaterThanOrEqual(terminal.frame.width, 380)
    if app.frame.width >= 1000 {
      XCTAssertGreaterThanOrEqual(cell.frame.width, 320)
    }

    turnWindow(to: .landscapeLeft)
    try XCTSkipUnless(app.frame.width >= 960)
    tap("Show files panel")
    let files = button("Sources").waitOrFail()
    XCTAssertLessThan(row.frame.maxX, terminal.frame.minX)
    XCTAssertLessThan(terminal.frame.maxX, files.frame.minX)
    if app.frame.width >= 1300 {
      XCTAssertGreaterThanOrEqual(cell.frame.width, 320)
    }
    expectHomeTabs()
    let originalFrame = homeTabsFrame()
    XCTAssertEqual(originalFrame.midX, app.frame.midX, accuracy: 3)
    homeTab("Settings").tap()
    app.navigationBars["General"].waitOrFail()
    // A row spans the detail evenly, while the detail's bar runs on behind the sidebar on iPadOS 26.
    let settings = app.buttons["app-language"].firstMatch.waitOrFail()
    expectSidebar("Settings", row: button("General"), beside: "General", content: settings)
    eventually("The tab bar should stay centered when switching to Settings") {
      guard self.homeTabs("Settings").count == 1 else { return false }
      let frame = self.homeTabsFrame()
      return abs(frame.midX - originalFrame.midX) <= 1 && abs(frame.midY - originalFrame.midY) <= 1
    }
    homeTab("Sessions").tap()
    eventually("Returning to Sessions should leave the bar and panel in place") {
      let frame = self.homeTabsFrame()
      return files.exists && abs(frame.midX - originalFrame.midX) <= 1
        && abs(frame.midY - originalFrame.midY) <= 1
    }
  }

  @MainActor
  func testDraggingAcrossTabsCommitsAtReleaseAndCancelsOutside() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    launchDetail(["-demoDevice", "0"])
    try XCTSkipUnless(usesHomeColumns)
    let sessions = homeTab("Sessions").waitOrFail()
    let settings = homeTab("Settings").waitOrFail()
    let center = CGVector(dx: 0.5, dy: 0.5)
    let start = sessions.coordinate(withNormalizedOffset: center)
    let end = settings.coordinate(withNormalizedOffset: center)
    start.press(forDuration: 0.5, thenDragTo: end.withOffset(CGVector(dx: 0, dy: -90)))
    XCTAssertTrue(sessions.isSelected)
    XCTAssertTrue(app.otherElements["Terminal input"].exists)
    start.press(forDuration: 0.5, thenDragTo: end)
    app.navigationBars["General"].waitOrFail()
    XCTAssertTrue(settings.isSelected)
    XCTAssertFalse(sessions.isSelected)
    sessions.tap()
    app.otherElements["Terminal input"].waitOrFail()
    XCTAssertTrue(sessions.isSelected)
  }

  @MainActor
  func testTheTabBarStaysCenteredInTheWindowInEitherDirection() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    XCUIDevice.shared.orientation = .landscapeLeft
    for (language, sessions, ends) in [
      ("en", "Sessions", ["Devices", "Settings"]), ("ar", "الجلسات", ["الأجهزة", "الإعدادات"]),
    ] {
      let mirrored = language == "ar"
      launch(
        ["-demoDevice", "0", "-demoLanguage", language] + (mirrored ? ["-AppleTextDirection", "YES"] : []))
      try XCTSkipUnless(usesHomeColumns)
      app.navigationBars[sessions].waitOrFail()
      eventually("The tabs in \(language) should be centered in the window") {
        let bar = self.homeTab(ends[0]).frame.union(self.homeTab(ends[1]).frame)
        return abs(bar.midX - self.app.frame.midX) <= 2
      }
    }
  }

  @MainActor
  func testDockedKeyboardReclaimsTheTabBarSpace() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    launchDetail(["-demoDevice", "0"])
    try XCTSkipUnless(usesHomeColumns)
    let devices = homeTab("Devices").waitOrFail()
    let settings = homeTab("Settings").waitOrFail()
    let original = homeTabsFrame()
    let editor = app.textViews["Message to the session"].waitOrFail()
    editor.tap()
    let keyboard = app.keyboards.firstMatch
    try XCTSkipUnless(keyboard.waitForExistence(timeout: 3) && keyboard.frame.width >= app.frame.width - 1)
    let hide = try XCTUnwrap(buttonsOutsideTheKeyboard("Hide keyboard").first)
    // The system's bar of shortcuts and predictions stands on the keys, outside the keyboard's own frame.
    let assistant = app.otherElements["SystemInputAssistantView"].firstMatch
    eventually("The composer should meet the docked keyboard with no tab row") {
      let keys = keyboard.frame.minY
      let top = assistant.exists ? min(assistant.frame.minY, keys) : keys
      let gap = top - hide.frame.maxY
      return gap >= -1 && gap < 24 && editor.isHittable
    }
    eventually("The docked keyboard should cover the tabs") {
      [devices, settings].allSatisfy { tab in
        !tab.exists || (tab.frame.minY >= keyboard.frame.minY && tab.isOutOfReach)
      }
    }
    hide.tap()
    keyboard.waitGone()
    eventually("The same bar should return to its original position") {
      guard devices.exists, settings.exists, devices.isHittable, settings.isHittable else { return false }
      let frame = self.homeTabsFrame()
      return abs(frame.midX - original.midX) <= 1 && abs(frame.midY - original.midY) <= 1
    }
  }

  @MainActor
  func testSidebarVisibilityFollowsTheWindowAcrossTabs() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    let device = XCUIDevice.shared
    let original = device.orientation
    defer { device.orientation = original }
    device.orientation = .landscapeLeft
    launchDetail(["-demoSavedLaptop", "YES", "-demoDevice", "0", "-demoPanel", "files"])
    try XCTSkipUnless(app.frame.width >= 960)
    let files = button("Sources").waitOrFail()
    let sessions = button("Switch workspace").waitOrFail()
    let laptop = app.descendants(matching: .any)["device-sidebar-laptop"].firstMatch
    let task = button(startingWith: "Dependency updates")
    let general = button("General")
    tapSidebarButton(.hide)
    sessions.waitGone()
    for (tab, row, detail) in [
      ("Devices", laptop, field("Host")),
      ("Scheduled tasks", task, app.navigationBars["Dependency updates"]),
      ("Settings", general, app.buttons["app-language"].firstMatch),
      ("Sessions", sessions, files),
    ] {
      homeTab(tab).waitOrFail().tap()
      row.staysAbsent(until: detail, "The sidebar appeared while switching to \(tab)")
      XCTAssertFalse(row.exists, tab)
    }

    tapSidebarButton(.show)
    sessions.waitOrFail()
    for (tab, row) in [
      ("Devices", laptop), ("Scheduled tasks", task), ("Settings", general), ("Sessions", sessions),
    ] {
      homeTab(tab).waitOrFail().tap()
      row.waitOrFail()
      if tab == "Settings" {
        tap("Appearance")
        app.navigationBars["Appearance"].waitOrFail()
      }
    }
    XCTAssertTrue(files.exists)
    homeTab("Settings").tap()
    XCTAssertTrue(button("Appearance").waitOrFail().isSelected)
  }

  /// The other tabs open for the first time after the sidebar was hidden, so their splits are laid out from scratch.
  @MainActor
  func testHiddenSidebarStaysHiddenInTabsOpenedForTheFirstTime() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    let device = XCUIDevice.shared
    let original = device.orientation
    defer { device.orientation = original }
    for orientation in [UIDeviceOrientation.portrait, .landscapeLeft] {
      device.orientation = orientation
      launchDetail(["-demoSavedLaptop", "YES", "-demoDevice", "0"])
      try XCTSkipUnless(usesHomeColumns)
      button("Switch workspace").waitOrFail()
      setSidebar(shown: false)
      for tab in ["Devices", "Scheduled tasks", "Settings", "Sessions"] {
        homeTab(tab).waitOrFail().tap()
        expectSidebar(shown: false, "\(tab), \(app.frame.size)", onSessions: tab == "Sessions")
      }
      setSidebar(shown: true)
    }
  }

  /// Settings leaves the screen with its sidebar shown, and the other tabs hide and show theirs before it returns.
  @MainActor
  func testShownSidebarStaysShownInTabsOpenedBeforeItWasHidden() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    let device = XCUIDevice.shared
    let original = device.orientation
    defer { device.orientation = original }
    device.orientation = .landscapeLeft
    launchDetail(["-demoSavedLaptop", "YES", "-demoDevice", "0"])
    try XCTSkipUnless(usesHomeColumns)
    button("Switch workspace").waitOrFail()
    homeTab("Settings").waitOrFail().tap()
    expectSidebar(shown: true, "Settings, opened first", onSessions: false)
    for tab in ["Sessions", "Devices", "Scheduled tasks", "Settings", "Sessions", "Devices"] {
      homeTab(tab).waitOrFail().tap()
      let sessions = tab == "Sessions"
      expectSidebar(shown: true, tab, onSessions: sessions)
      setSidebar(shown: false, onSessions: sessions)
      setSidebar(shown: true, onSessions: sessions)
    }
  }

  /// Uses the sidebar's own button and waits for the sidebar to follow.
  @MainActor
  private func setSidebar(shown: Bool, onSessions: Bool = true, file: StaticString = #filePath, line: UInt = #line) {
    let action: SidebarAction = shown ? .show : .hide
    tapSidebarButton(action, onSessions: onSessions, file: file, line: line)
    sidebarButton(action.opposite, onSessions: onSessions).waitOrFail(file: file, line: line)
  }

  /// The sidebar's button names what the split shows. The opposite name must not come up late either.
  @MainActor
  private func expectSidebar(
    shown: Bool, _ place: String, onSessions: Bool, file: StaticString = #filePath, line: UInt = #line
  ) {
    let action: SidebarAction = shown ? .hide : .show
    sidebarButton(action, onSessions: onSessions).waitOrFail(file: file, line: line)
    sidebarButton(action.opposite, onSessions: onSessions).staysAbsent(
      "The sidebar should be \(shown ? "shown" : "hidden"): \(place)", file: file, line: line)
  }

  @MainActor
  func testQuestionsCoverAndReopenOverTheLandscapeConversation() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    let device = XCUIDevice.shared
    let original = device.orientation
    defer {
      if original.isPortrait || original.isLandscape { device.orientation = original }
    }
    launchDetail(["-demoDevice", "0", "-demoQuestions", "YES"])
    turnWindow(to: .landscapeLeft)
    let sidebar = button("Switch workspace").waitOrFail()
    let questions = app.navigationBars["Questions"].waitOrFail()
    let terminal = app.otherElements["Terminal input"]
    let devicesTab = homeTab("Devices")
    text("How often should the summary be sent?").waitOrFail()
    devicesTab.waitGone()
    let cover = questions.restingFrame()
    let next = button("Next").waitOrFail().restingFrame()
    keepPanelScreenshot("iPad landscape Questions cover")
    XCTAssertTrue(sidebar.isHittable)
    XCTAssertTrue(terminal.isOutOfReach)
    XCTAssertLessThanOrEqual(sidebar.frame.maxX, cover.minX)
    XCTAssertEqual(app.frame.maxX, cover.maxX, accuracy: 1)
    tap("Collapse questions")
    questions.waitGone()
    expectHomeTabs()
    XCTAssertGreaterThan(next.maxY, homeTabsFrame().minY)
    let conversation = terminal.waitOrFail().restingFrame()
    XCTAssertLessThanOrEqual(cover.minX, conversation.minX + 1)
    XCTAssertGreaterThanOrEqual(cover.maxX, conversation.maxX - 1)
    tap("Show questions")
    questions.waitOrFail()
    eventually("Reopened Questions should cover the terminal") { terminal.isOutOfReach }
    devicesTab.waitGone()
    XCTAssertTrue(sidebar.isHittable)

    let answer = app.textViews["Additional instructions (optional)"]
    let draft = "Include the release notes"
    replaceText(in: answer, with: draft)
    tap("Hide keyboard")
    button(startingWith: "Coordinate the iOS app,").waitOrFail().tap()
    questions.waitGone()
    app.navigationBars["Coordinate the iOS app"].waitOrFail()
    expectHomeTabs()

    button(startingWith: "Review the iOS sidebar,").waitOrFail().tap()
    questions.waitOrFail()
    devicesTab.waitGone()
    XCTAssertEqual(answer.waitOrFail().value as? String, draft)
  }

  @MainActor
  func testSidebarChoiceSurvivesQuestionsPanelsAndRotation() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    let device = XCUIDevice.shared
    let original = device.orientation
    defer {
      if original.isPortrait || original.isLandscape { device.orientation = original }
    }
    launchDetail(["-demoDevice", "0", "-demoPanel", "files", "-demoQuestions", "YES"])
    let questions = app.navigationBars["Questions"].waitOrFail()
    turnWindow(to: .landscapeLeft)
    let sidebar = button("Switch workspace").waitOrFail()
    XCTAssertTrue(sidebar.isHittable)
    let terminal = app.otherElements["Terminal input"]
    func expectQuestionsWithSidebarHidden() {
      sidebar.waitGone()
      eventually("Questions should cover the full detail with the sidebar hidden") {
        questions.exists && abs(questions.frame.minX - self.app.frame.minX) <= 1 && terminal.isOutOfReach
      }
    }
    tapSidebarButton(.hide)
    expectQuestionsWithSidebarHidden()
    tapSidebarButton(.show)
    eventually("The sidebar should reappear beside the expanded Questions") {
      sidebar.exists && sidebar.isHittable && questions.exists
        && sidebar.frame.maxX <= questions.frame.minX && terminal.isOutOfReach
    }
    tapSidebarButton(.hide)
    expectQuestionsWithSidebarHidden()
    tap("Collapse questions")
    questions.waitGone()
    let files = button("Sources").waitOrFail()
    terminal.waitOrFail()
    XCTAssertFalse(sidebar.exists)
    XCTAssertLessThan(terminal.frame.maxX, files.frame.minX)
    turnWindow(to: .portrait)
    eventually("The panel should stay beside the session in portrait with the sidebar hidden") {
      self.app.frame.width < self.app.frame.height
        && terminal.exists && files.exists && terminal.frame.maxX < files.frame.minX
    }
    XCTAssertFalse(sidebar.exists)
    tap("Hide files panel")
    files.waitGone()
    terminal.waitOrFail()
    XCTAssertFalse(sidebar.exists)
    turnWindow(to: .landscapeLeft)
    tap("Show files panel")
    files.waitOrFail()
    XCTAssertFalse(sidebar.exists)
    tapSidebarButton(.show)
    sidebar.waitOrFail()
    XCTAssertLessThan(sidebar.frame.maxX, terminal.frame.minX)
    XCTAssertLessThan(terminal.frame.maxX, files.frame.minX)
    expectHomeTabs()
  }

  @MainActor
  func testPortraitPanelFollowsSidebarAndKeepsResizedWidth() throws {
    guard #available(iOS 26, *) else { throw XCTSkip("Column resizing requires iPadOS 26") }
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    let device = XCUIDevice.shared
    let original = device.orientation
    defer {
      if original.isPortrait || original.isLandscape { device.orientation = original }
    }
    launchDetail(["-demoDevice", "0"])
    let terminal = app.otherElements["Terminal input"].waitOrFail()
    turnWindow(to: .portrait)
    try XCTSkipUnless(usesHomeColumns)

    let sidebar = button("Switch workspace").waitOrFail()
    let hide = sidebarButton(.hide)
    func expectDockedSidebar() {
      eventually("The portrait sidebar should leave the session visible beside it") {
        sidebar.isHittable && hide.isHittable && terminal.isHittable && terminal.frame.minX >= hide.frame.maxX
      }
    }
    expectDockedSidebar()
    expectHomeTabs()
    let tabs = homeTabsFrame()
    XCTAssertEqual(tabs.midX, app.frame.midX, accuracy: 2)
    let lastNewSession = button("project-new-session-p-daemon")
    scrollSidebar(to: lastNewSession)
    XCTAssertTrue(lastNewSession.isHittable)
    XCTAssertLessThanOrEqual(lastNewSession.restingFrame().maxY, tabs.minY)
    func expectFixedTabs() {
      let frame = homeTabsFrame()
      XCTAssertEqual(frame.midX, tabs.midX, accuracy: 1)
      XCTAssertEqual(frame.midY, tabs.midY, accuracy: 1)
      XCTAssertEqual(frame.width, tabs.width, accuracy: 1)
    }
    let sessionBar = app.navigationBars["Review the iOS sidebar"].waitOrFail()
    // The terminal and Files mode picker have symmetric insets, even when accessibility frames span behind the sidebar.
    let sessionStart = 2 * terminal.restingFrame().midX - app.frame.maxX
    let tools = sessionBar.buttons
    let show = tools["Show files panel"].firstMatch
    let more = tools["More"].firstMatch
    eventually("The session toolbar should offer Files directly or through More") {
      show.isHittable || more.isHittable
    }
    if show.isHittable {
      show.tap()
    } else {
      more.tap()
      choosePanel("Files")
    }
    let sources = button("Sources").waitOrFail()
    let files = app.navigationBars["Files"].waitOrFail()
    let sidebarBar = app.navigationBars["Sessions"]
    let sourceName = app.staticTexts["Sources"].firstMatch
    let modes = app.segmentedControls.containing(.button, identifier: "Changes").firstMatch
    let hideFiles = files.buttons["Hide files panel"].firstMatch

    func expectCoveringSession() {
      eventually("Files should cover the session while the sidebar remains usable") {
        guard sidebar.isHittable, terminal.isOutOfReach, sources.isHittable, hideFiles.isHittable,
          sourceName.exists, modes.exists
        else { return false }
        let left = sidebarBar.frame.maxX
        let filesStart = 2 * modes.frame.midX - self.app.frame.maxX
        return sourceName.frame.minX >= left && hideFiles.frame.minX >= left && modes.frame.minX >= left
          && abs(filesStart - sessionStart) <= 2
      }
    }

    func expectBesideSession() {
      eventually("Files should sit beside the session while the sidebar is hidden") {
        !sidebar.exists && terminal.exists && files.exists && terminal.frame.maxX <= files.frame.minX + 2
      }
    }

    expectCoveringSession()
    expectFixedTabs()
    keepPanelScreenshot("Portrait panel with sidebar")

    tapSidebarButton(.hide)
    expectBesideSession()
    let initial = files.restingFrame()
    XCTAssertEqual(initial.width, app.frame.width / 2, accuracy: 4)
    expectFixedTabs()
    keepPanelScreenshot("Portrait panel at half width")

    let start = app.coordinate(withNormalizedOffset: .zero)
      .withOffset(CGVector(dx: initial.minX, dy: terminal.frame.midY))
    start.press(forDuration: 0.3, thenDragTo: start.withOffset(CGVector(dx: -60, dy: 0)))
    eventually("Dragging the divider should widen Files") {
      files.exists && files.frame.width > initial.width + 20
    }
    expectBesideSession()
    let resized = files.restingFrame()
    expectFixedTabs()
    keepPanelScreenshot("Portrait panel after resizing")

    tapSidebarButton(.show)
    expectCoveringSession()
    tapSidebarButton(.hide)
    expectBesideSession()
    let restored = files.restingFrame()
    XCTAssertEqual(restored.width, resized.width, accuracy: 2)
    XCTAssertEqual(restored.minX, resized.minX, accuracy: 2)

    tap("Hide files panel")
    files.waitGone()
    terminal.waitOrFail()
    XCTAssertFalse(sidebar.exists)
    func drag(from x: CGFloat, by distance: CGFloat) {
      let start = app.coordinate(withNormalizedOffset: .zero)
        .withOffset(CGVector(dx: x, dy: terminal.frame.midY))
      start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: distance, dy: 0)))
    }
    drag(from: 8, by: 180)
    expectDockedSidebar()
    expectFixedTabs()
    keepPanelScreenshot("Portrait session beside sidebar")
    drag(from: app.frame.width - 80, by: -160)
    expectDockedSidebar()
    XCTAssertFalse(files.exists)
    drag(from: app.frame.width - 8, by: -180)
    expectCoveringSession()
    expectHomeTabs()
  }

  @MainActor
  private func keepPanelScreenshot(_ name: String) {
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }

  @MainActor
  func testResizingKeepsTheFilesPanelOpen() throws {
    guard #available(iOS 26, *) else { throw XCTSkip("Column resizing requires iPadOS 26") }
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    let device = XCUIDevice.shared
    let original = device.orientation
    defer { device.orientation = original }
    device.orientation = .landscapeLeft
    launchDetail(["-demoDevice", "0", "-demoPanel", "files"])
    button("Sources").waitOrFail()
    let files = app.navigationBars["Files"].waitOrFail()
    let terminal = app.otherElements["Terminal input"].waitOrFail()
    let resizeArea = app.otherElements["Resize panel area"].firstMatch.waitOrFail()
    let firstDrag: CGFloat = files.restingFrame().width > 300 ? 60 : -60
    for delta in [firstDrag, -firstDrag] {
      let before = files.restingFrame().minX
      let start = resizeArea.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
      start.press(forDuration: 0.3, thenDragTo: start.withOffset(CGVector(dx: delta, dy: 0)))
      eventually("The divider should move in the drag direction without switching panels") {
        files.exists && (files.frame.minX - before) * delta > 0
      }
      XCTAssertTrue(terminal.exists)
      XCTAssertTrue(self.button("Sources").exists)
    }
  }

  @MainActor
  func testSidebarKeepsEachResizedPanelInPlace() throws {
    guard #available(iOS 26, *) else { throw XCTSkip("Column resizing requires iPadOS 26") }
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    let device = XCUIDevice.shared
    let original = device.orientation
    defer { device.orientation = original }
    device.orientation = .landscapeLeft
    for title in ["Files", "Terminal", "Processes", "Report"] {
      let session = title == "Report" ? "s-coord" : "s-sidebar"
      launchDetail(["-demoDevice", "0", "-demoSession", session, "-demoPanel", title.lowercased()])
      try XCTSkipUnless(app.frame.width >= 960)
      let panel = app.navigationBars[title].waitOrFail()
      let sidebar = button("Switch workspace").waitOrFail()
      let initial = panel.frame
      let delta: CGFloat = initial.width > 300 ? 50 : -50
      let start = app.coordinate(withNormalizedOffset: .zero)
        .withOffset(CGVector(dx: initial.minX, dy: app.frame.midY))
      start.press(forDuration: 0.3, thenDragTo: start.withOffset(CGVector(dx: delta, dy: 0)))
      eventually("The \(title) divider should move") { abs(panel.frame.width - initial.width) > 20 }
      let resized = panel.frame
      let toggle = app.navigationBars.buttons["More"].firstMatch.waitOrFail()
      let actionY = toggle.frame.midY
      if title == "Files" {
        tap("Sources")
        button("Sidebar").waitOrFail()
      }
      tapSidebarButton(.hide)
      sidebar.waitGone()
      XCTAssertEqual(panel.frame.width, resized.width, accuracy: 1, title)
      XCTAssertEqual(panel.frame.minX, resized.minX, accuracy: 1, title)
      XCTAssertEqual(toggle.frame.midY, actionY, accuracy: 1, title)
      if title == "Files" {
        XCTAssertTrue(button("Sidebar").exists)
        toggle.tap()
        choosePanel("Processes")
        let processes = app.navigationBars["Processes"].waitOrFail()
        XCTAssertFalse(sidebar.exists)
        XCTAssertEqual(processes.frame.width, resized.width, accuracy: 1)
        toggle.tap()
        choosePanel("Processes")
        processes.waitGone()
        XCTAssertFalse(sidebar.exists)
        tap("Show files panel")
        panel.waitOrFail()
        XCTAssertFalse(sidebar.exists)
        XCTAssertEqual(panel.frame.width, resized.width, accuracy: 1)
      }
      tapSidebarButton(.show)
      sidebar.waitOrFail()
      XCTAssertEqual(toggle.frame.midY, actionY, accuracy: 1, title)
      XCTAssertEqual(panel.frame.width, resized.width, accuracy: 1, title)
      XCTAssertEqual(panel.frame.minX, resized.minX, accuracy: 1, title)
    }
  }

  @MainActor
  func testDeviceSidebarToggleKeepsTheCurrentDevice() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    launch(["-demoSavedLaptop", "YES"])
    let laptop = app.descendants(matching: .any)["device-sidebar-laptop"].firstMatch.waitOrFail()
    let host = field("Host").waitOrFail()
    tap("Hide Sidebar")
    laptop.waitGone()
    XCTAssertEqual(host.value as? String, "127.0.0.1")
    tap("Show Sidebar")
    XCTAssertLessThanOrEqual(laptop.waitOrFail().frame.maxX, host.frame.minX)
    expectHomeTabs()
  }

  @MainActor
  func testTaskNotificationAndSettingsKeepSelectionAcrossRotation() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    let device = XCUIDevice.shared
    let original = device.orientation
    defer { device.orientation = original }
    device.orientation = .portrait
    launch(["-demoTaskNotification", "t-ci"])
    let task = button(startingWith: "Fix a failing main").waitOrFail()
    let detail = app.navigationBars["Fix a failing main"].waitOrFail()
    let run = button(startingWith: "Run now")
    XCTAssertTrue(task.isSelected)
    expectSidebar("Scheduled tasks", row: task, beside: "Fix a failing main", content: run)
    tap("Hide Sidebar")
    task.waitGone()
    XCTAssertTrue(detail.exists)
    tap("Show Sidebar")
    XCTAssertTrue(task.waitOrFail().isSelected)
    tap("Run history")
    device.orientation = .landscapeLeft
    text("Condition not met, no session started").waitOrFail()
    XCTAssertTrue(task.isSelected)
    expectSidebar("Scheduled tasks", row: task, beside: "Fix a failing main", content: run)
    expectHomeTabs()
    homeTab("Settings").tap()
    XCTAssertTrue(button("General").waitOrFail().isSelected)
    app.buttons["app-language"].firstMatch.waitOrFail()
    tap("Appearance")
    app.navigationBars["Appearance"].waitOrFail()
    let appearance = button("Appearance").waitOrFail()
    XCTAssertTrue(appearance.isSelected)
    let sidebarBar = app.navigationBars["Settings"].waitOrFail()
    let detailBar = app.navigationBars["Appearance"].waitOrFail()
    expectSidebar("Settings", row: appearance, beside: "Appearance", content: button(startingWith: "Theme"))
    eventually("The sidebar and detail titles should share the top row") {
      (sidebarBar.frame.minY...sidebarBar.frame.maxY).contains(detailBar.frame.midY)
    }
    tap("Hide Sidebar")
    appearance.waitGone()
    XCTAssertTrue(detailBar.exists)
    tap("Show Sidebar")
    XCTAssertTrue(appearance.waitOrFail().isSelected)
    tap("Security")
    device.orientation = .portrait
    let security = button("Security").waitOrFail()
    let lock = app.switches["app-lock"].firstMatch.waitOrFail()
    XCTAssertTrue(security.isSelected)
    XCTAssertFalse(appearance.isSelected)
    XCTAssertLessThanOrEqual(security.frame.maxX, lock.frame.minX)
    expectHomeTabs()
    homeTab("Scheduled tasks").tap()
    text("Condition not met, no session started").waitOrFail()
    XCTAssertTrue(task.isSelected)
  }
}
