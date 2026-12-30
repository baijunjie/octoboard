import XCTest

/// The right-hand panels: the Files tree, find in files, the Git changes and their diffs, the file viewer, the Report
/// panel's form and charts, and the processes panel.
final class PanelsUITests: UITestCase {
  private func opening(_ kind: String) -> [String] { ["-demoPanel", kind] }

  @MainActor
  private func openFiles(_ arguments: [String] = []) {
    launchDetail(["-demoDevice", "0"] + opening("files") + arguments)
  }

  /// Opens a panel from the session's toolbar. In narrow portrait columns its buttons fold into More.
  @MainActor
  private func togglePanel(_ name: String) {
    let direct = button("Show \(name.lowercased()) panel")
    let more = app.navigationBars.buttons["More"].firstMatch
    let column = app.frame.width - app.navigationBars["Sessions"].waitOrFail().restingFrame().maxX
    if app.otherElements["Terminal input"].exists, app.frame.width < app.frame.height, column < 540 {
      eventually("The bar of a \(column) pt column should offer More") { more.exists && more.isHittable }
      XCTAssertTrue(direct.isOutOfReach, "The \(name) button should be folded in a \(column) pt column")
      more.tap()
      choosePanel(name)
    } else {
      eventually("The bar of a \(column) pt column should offer the \(name) button") {
        direct.exists && direct.isHittable
      }
      XCTAssertTrue(more.isOutOfReach, "More should not stand in the bar of a \(column) pt column")
      direct.tap()
    }
  }

  /// Scrolls the panel that shows `title`, wherever its column is.
  @MainActor
  private func scrollPanel(with title: XCUIElement, toShow element: XCUIElement) {
    let x = title.restingFrame().midX
    let origin = app.coordinate(withNormalizedOffset: .zero)
    for _ in 0..<6 where !element.isHittable {
      origin.withOffset(CGVector(dx: x, dy: app.frame.height * 0.7))
        .press(
          forDuration: 0.05, thenDragTo: origin.withOffset(CGVector(dx: x, dy: app.frame.height * 0.3)),
          withVelocity: .default, thenHoldForDuration: 0.1)
    }
  }

  @MainActor
  private func checkFilesMenu() {
    let search = button("Find in files").waitOrFail()
    let more = button("More actions").waitOrFail()
    XCTAssertLessThan(search.frame.midX, more.frame.midX)
    XCTAssertEqual(search.frame.midY, more.frame.midY, accuracy: 1)
    XCTAssertFalse(button("Refresh").exists)
    tap("More actions")
    button("Filter by file name").waitOrFail()
    let menu = app.collectionViews.containing(NSPredicate(format: "label == %@", "Filter by file name")).firstMatch
    XCTAssertTrue(menu.buttons["Refresh"].exists)
    XCTAssertFalse(menu.buttons["Find in files"].exists)
  }

  @MainActor
  func testAddContextRevealsSession() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
    openFiles()
    let folder = button("Sources").waitOrFail()
    let draft = app.textViews["Message to the session"]
    XCTAssertTrue(draft.isOutOfReach)
    menu(on: folder)
    tapMenuItem("Add as context")

    eventually("The session did not show the added folder") {
      draft.isHittable && (draft.value as? String ?? "").contains("Sources")
    }
    XCTAssertTrue(folder.isOutOfReach)
  }

  @MainActor
  func testCollapseTargetsTheFilteredTree() {
    openFiles()
    button("Sources").waitOrFail()
    checkFilesMenu()
    XCTAssertFalse(button("Collapse all folders").waitOrFail().isEnabled)
    tap("Filter by file name")
    let filter = field("File name contains").waitOrFail()
    filter.tap()
    filter.typeText("SessionRow")
    button("SessionRow.swift").waitOrFail()
    tap("More actions")
    tap("Collapse all folders")
    button("Sidebar").waitGone()
    tap("Sources")
    button("Sidebar").waitOrFail()
    XCTAssertFalse(button("SessionRow.swift").exists)
    tap("More actions")
    tap("Hide the filter")
    button("Sidebar").waitGone()
    button("Sources").waitOrFail()
  }

  @MainActor
  func testUnbornBranchKeepsCopyAndCentersTheEmptyState() {
    openFiles(["-demoFilesMode", "git", "-demoUnborn", "YES", "-demoClipboard", "YES"])
    let empty = text("No changes").waitOrFail()
    let branch = button("Branch").waitOrFail()
    XCTAssertFalse(branch.isEnabled)
    XCTAssertEqual(branch.value as? String, "master")
    let copy = button("Copy branch name").waitOrFail()
    XCTAssertTrue(copy.isEnabled)
    let footer = text("No commits yet.").waitOrFail()
    assertCentered(empty, over: "Edits to files on this branch will appear here.", below: footer)
    copy.tap()
    text("Copied").waitOrFail()
  }

  /// A separate panel column moves the session’s panel actions into More.
  @MainActor
  func testTopBarTogglesThePanels() {
    launch(["-demoDevice", "0", "-demoSession", "s-sidebar"])
    button(startingWith: "Review the iOS sidebar,").waitOrFail().tap()
    XCTAssertFalse(button("Show sessions").exists)
    if !usesHomeColumns {
      app.tabBars.firstMatch.waitGone()
      XCTAssertFalse(button("Switch workspace").exists)
      button("More").waitOrFail()
      XCTAssertFalse(button("Show files panel").exists, "A panel toggle stands in the bar beside the More menu")
      tap("More")
      for name in ["Terminal", "Files", "Processes"] {
        XCTAssertFalse(panelMenuItem(name).waitOrFail().isSelected, "\(name) is checked with no panel open")
      }
      choosePanel("Files")
      tap("Sources")
      assertPanelActions(files: true)
      app.navigationBars.buttons["BackButton"].firstMatch.tap()
      tap("More")
      choosePanel("Processes")
      app.navigationBars["Processes"].waitOrFail()
      app.navigationBars.buttons["BackButton"].firstMatch.tap()
    } else {
      expectSessionList()
      XCTAssertFalse(button("Hide files panel").exists)
      togglePanel("Files")
      button("Sources").waitOrFail()
      let beside = app.frame.width >= 960 && app.frame.width > app.frame.height
      let terminal = app.otherElements["Terminal input"]
      eventually("The terminal should be reachable only when Files is beside it") {
        beside ? terminal.isHittable : terminal.isOutOfReach
      }
      if beside {
        tap("More")
        XCTAssertTrue(panelMenuItem("Files").waitOrFail().isSelected)
        XCTAssertFalse(panelMenuItem("Processes").isSelected)
        choosePanel("Processes")
      } else {
        let files = app.navigationBars["Files"].waitOrFail()
        assertFilesColumnToolbar(files)
        files.buttons["Hide files panel"].tap()
        files.waitGone()
        app.otherElements["Terminal input"].waitOrFail()
        togglePanel("Processes")
      }
      button("Sources").waitGone()
      if beside {
        tap("More")
        XCTAssertTrue(panelMenuItem("Processes").waitOrFail().isSelected)
        XCTAssertFalse(panelMenuItem("Files").isSelected)
        choosePanel("Processes")
      } else {
        let processes = app.navigationBars["Processes"].waitOrFail()
        processes.buttons["Hide processes panel"].waitOrFail().tap()
      }
    }
    app.otherElements["Terminal input"].waitOrFail()
    expectDetailTabs()
  }

  @MainActor
  func testTabletSwipeCyclesAndDismissesWithoutLeavingTheSession() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    openFiles()
    button("Sources").waitOrFail()
    swipe(from: 0.93, to: 0.65)
    app.navigationBars["Processes"].waitOrFail()
    button("Sources").waitGone()
    swipe(from: 0.65, to: 0.93)
    app.navigationBars["Processes"].waitGone()
    app.otherElements["Terminal input"].waitOrFail()
    let sessionBar = app.navigationBars["Review the iOS sidebar"].waitOrFail()
    let direct = sessionBar.buttons["Show processes panel"]
    let more = sessionBar.buttons["More"]
    eventually("The session toolbar should offer Processes after the swipe") {
      direct.isHittable || more.isHittable
    }
    expectSessionList()
  }

  private enum PanelClosing: CaseIterable { case menu, swipe, button }

  @MainActor
  func testLandscapePanelRoundTripsRestoreTheSessionToolbar() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    let device = XCUIDevice.shared
    let original = device.orientation
    defer { device.orientation = original }
    device.orientation = .landscapeLeft
    launchDetail(["-demoDevice", "0", "-demoSession", "s-sidebar"])
    try XCTSkipUnless(app.frame.width >= 960)
    let sidebar = button("Switch workspace").waitOrFail()
    let session = app.textViews["Message to the session"].waitOrFail()
    let title = app.staticTexts["Review the iOS sidebar"].firstMatch
    let tools = ["Terminal size", "Show terminal panel", "Show files panel", "Show processes panel"]
    for hidden in [false, true] {
      if hidden {
        tapSidebarButton(.hide)
        sidebar.waitGone()
      }
      let width = session.frame.width
      let titleY = title.waitOrFail().frame.midY
      let tabY = homeTab("Devices").waitOrFail().frame.midY
      let toolFrames = tools.map { button($0).waitOrFail().frame }
      XCTAssertLessThanOrEqual(title.frame.maxX, toolFrames[0].minX)
      for (leading, trailing) in zip(toolFrames, toolFrames.dropFirst()) {
        XCTAssertEqual(leading.midY, trailing.midY, accuracy: 2)
        XCTAssertLessThanOrEqual(leading.maxX, trailing.minX)
      }
      for name in ["Terminal", "Files"] {
        let kind = name.lowercased()
        let bar = app.navigationBars[name]
        for closing in PanelClosing.allCases {
          tap("Show \(kind) panel")
          bar.waitOrFail()
          let toggle = app.navigationBars.buttons["More"].firstMatch.waitOrFail()
          let size = button("Terminal size").waitOrFail()
          // The folded buttons keep their place behind More, too small and transparent to use.
          eventually("Opening \(name) should fold the panel buttons into More") {
            size.isHittable && toggle.isHittable && tools.dropFirst().allSatisfy { self.button($0).isOutOfReach }
          }
          XCTAssertLessThan(session.frame.width, width)
          XCTAssertEqual(sidebar.exists, !hidden)
          let tabStrip = homeTab("Devices").waitOrFail().frame.union(homeTab("Settings").waitOrFail().frame)
          XCTAssertFalse(title.waitOrFail().frame.intersects(tabStrip))
          XCTAssertLessThanOrEqual(title.frame.maxX, size.frame.minX)
          XCTAssertEqual(size.frame.midY, toggle.frame.midY, accuracy: 2)
          XCTAssertLessThanOrEqual(size.frame.maxX, toggle.frame.minX)
          XCTAssertLessThanOrEqual(toggle.frame.maxX, bar.frame.minX)
          XCTAssertEqual(tabStrip.midX, app.frame.midX, accuracy: 3)
          XCTAssertGreaterThanOrEqual(tabStrip.minY, session.frame.maxY)
          let hide = button("Hide \(kind) panel").waitOrFail()
          XCTAssertGreaterThanOrEqual(hide.frame.minX, bar.frame.minX, "The panel's own bar holds its button")
          switch closing {
          case .menu:
            toggle.tap()
            choosePanel(name)
          case .swipe:
            swipe(from: (bar.frame.minX + 36) / app.frame.width, to: 0.97)
          case .button:
            hide.tap()
          }
          bar.waitGone()
          eventually("Closing \(name) should restore the session and toolbar") {
            abs(session.frame.width - width) < 2 && abs(title.frame.midY - titleY) < 2
              && abs(self.homeTab("Devices").frame.midY - tabY) < 2
              && self.app.navigationBars.buttons["More"].firstMatch.isOutOfReach
              && zip(tools, toolFrames).allSatisfy { label, frame in
                let tool = self.button(label)
                return tool.exists && tool.isHittable && abs(tool.frame.midY - frame.midY) < 2
                  && abs(tool.frame.midX - frame.midX) < 2
              }
          }
          XCTAssertEqual(sidebar.exists, !hidden)
        }
      }
    }
  }

  @MainActor
  func testTabletRotationKeepsTheSessionDraftAndFilesSelection() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    let device = XCUIDevice.shared
    let original = device.orientation
    defer { device.orientation = original }
    device.orientation = .portrait
    launchDetail(["-demoDevice", "0"])
    let row = button(startingWith: "Review the iOS sidebar,").waitOrFail()
    let field = app.textViews["Message to the session"].waitOrFail()
    XCTAssertTrue(row.isSelected)
    XCTAssertLessThan(row.frame.maxX, field.frame.minX)
    field.tap()
    field.typeText("Keep this draft")
    togglePanel("Files")
    let files = button("Sources").waitOrFail()
    let sourceName = app.staticTexts["Sources"].firstMatch.waitOrFail()
    let size = app.navigationBars.buttons["Terminal size"]
    field.waitGone()
    eventually("Files should cover the portrait session toolbar") { size.isOutOfReach }
    // The native split lets the row's accessibility frame extend behind the sidebar.
    XCTAssertLessThan(row.frame.maxX, sourceName.frame.minX)
    turnWindow(to: .landscapeLeft)
    eventually("The composer should be reachable beside Files in landscape") { field.isHittable }
    XCTAssertTrue(row.isSelected)
    XCTAssertEqual(field.value as? String, "Keep this draft")
    XCTAssertLessThan(row.frame.maxX, field.frame.minX)
    XCTAssertLessThan(field.frame.maxX, sourceName.frame.minX)
    app.navigationBars["Review the iOS sidebar"].waitOrFail()
    app.navigationBars["Files"].waitOrFail()
    button("More").waitOrFail()
    let title = app.navigationBars.staticTexts["session-heading"].firstMatch.waitOrFail()
    XCTAssertEqual(title.label, "Review the iOS sidebar")
    XCTAssertEqual(size.waitOrFail().value as? String, "This device’s size when active")
    XCTAssertGreaterThan(title.frame.width, 0)
    XCTAssertLessThanOrEqual(title.frame.maxX, size.frame.minX)
    size.tap()
    eventually("The session size mode changes beside Files") { size.value as? String == "Following shared size" }
    size.tap()
    eventually("The session size mode switches back") { size.value as? String == "This device’s size when active" }
    tap("More")
    choosePanel("Processes")
    app.navigationBars["Processes"].waitOrFail()
    XCTAssertTrue(size.isHittable)
    tap("More")
    choosePanel("Files")
    files.waitOrFail()
    turnWindow(to: .portrait)
    field.waitGone()
    eventually("Files should cover the portrait session toolbar again") { files.isHittable && size.isOutOfReach }
    let filesBar = app.navigationBars["Files"].waitOrFail()
    assertFilesColumnToolbar(filesBar)
    filesBar.buttons["Hide files panel"].tap()
    eventually("Closing Files should restore the composer and its toolbar") { field.isHittable && size.isHittable }
    XCTAssertEqual(field.value as? String, "Keep this draft")
    XCTAssertTrue(row.isSelected)
    expectSessionList()
  }

  @MainActor
  func testTabletRotationKeepsTheOpenedFileViewer() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    let device = XCUIDevice.shared
    let original = device.orientation
    defer { device.orientation = original }
    device.orientation = .portrait
    openFiles()
    turnWindow(to: .portrait)
    try XCTSkipUnless(usesHomeColumns)
    button("Switch workspace").waitOrFail()
    tap("Sources")
    tap("Sidebar")
    tap("SessionRow.swift")
    let viewer = app.navigationBars["SessionRow.swift"]
    let close = viewer.buttons["Close"]
    close.waitOrFail()

    for orientation: UIDeviceOrientation in [.landscapeLeft, .portrait] {
      turnWindow(to: orientation)
      _ = close.waitOrFail().restingFrame()
      XCTAssertTrue(close.isHittable)
    }

    close.tap()
    viewer.waitGone()
    let files = app.navigationBars["Files"].waitOrFail()
    assertFilesColumnToolbar(files)
    let selected = app.buttons.matching(
      NSPredicate(
        format: "label CONTAINS %@ AND label ENDSWITH %@", "SessionRow.swift", ", selected")
    ).firstMatch
    XCTAssertTrue(selected.waitOrFail().isHittable)
    expectHomeTabs()
  }

  @MainActor
  func testQuestionsCoverTheConversationAndRestoreFiles() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    let device = XCUIDevice.shared
    let original = device.orientation
    defer { device.orientation = original }
    openFiles(["-demoQuestions", "YES"])
    let sidebar = button("Switch workspace").waitOrFail()
    let questions = app.navigationBars["Questions"].waitOrFail()
    let terminal = app.otherElements["Terminal input"]
    let terminalSize = button("Terminal size")
    let files = button("Sources")
    turnWindow(to: .portrait)
    eventually("Questions should cover the portrait detail, leaving the sidebar accessible") {
      questions.exists && sidebar.isHittable && terminal.isOutOfReach && terminalSize.isOutOfReach
        && files.isOutOfReach
    }
    turnWindow(to: .landscapeLeft)
    eventually("Questions should cover the conversation and Files after rotation") {
      questions.exists && sidebar.isHittable && terminal.isOutOfReach && terminalSize.isOutOfReach
        && files.isOutOfReach
    }
    let covered = questions.restingFrame()
    XCTAssertLessThanOrEqual(sidebar.frame.maxX, covered.minX)
    XCTAssertEqual(covered.maxX, app.frame.maxX, accuracy: 1)
    tap("Collapse questions")
    questions.waitGone()
    files.waitOrFail()
    XCTAssertTrue(terminalSize.waitOrFail().isHittable)
    XCTAssertLessThan(covered.minX, terminal.waitOrFail().frame.midX)
    tap("More")
    XCTAssertTrue(panelMenuItem("Files").waitOrFail().isSelected)
  }

  @MainActor
  private func assertFilesColumnToolbar(_ bar: XCUIElement) {
    let hide = bar.buttons["Hide files panel"].waitOrFail().restingFrame()
    let title = bar.staticTexts["Files"].firstMatch.waitOrFail().restingFrame()
    let search = bar.buttons["Find in files"].waitOrFail().restingFrame()
    let more = bar.buttons["More actions"].waitOrFail().restingFrame()
    let mode = app.segmentedControls.containing(.button, identifier: "Changes").firstMatch.waitOrFail().restingFrame()
    // The native inset sidebar can shift the title's center by half its 10 pt inset.
    XCTAssertEqual(title.midX, mode.midX, accuracy: 6)
    XCTAssertEqual(hide.midY, title.midY, accuracy: 2)
    XCTAssertEqual(search.midY, title.midY, accuracy: 2)
    XCTAssertEqual(more.midY, title.midY, accuracy: 2)
    XCTAssertLessThan(hide.midX, title.midX)
    XCTAssertLessThan(title.midX, search.midX)
    XCTAssertLessThan(search.midX, more.midX)
    XCTAssertFalse(bar.buttons["More"].exists)
    XCTAssertFalse(bar.buttons["Show terminal panel"].exists)
    XCTAssertFalse(bar.buttons["Show processes panel"].exists)
  }

  @MainActor
  private func assertPanelActions(files: Bool = false) {
    let buttons = app.navigationBars.buttons
    XCTAssertFalse(buttons["More"].exists)
    XCTAssertFalse(buttons["View"].exists)
    XCTAssertFalse(buttons["Refresh"].exists)
    XCTAssertEqual(buttons["Find in files"].exists, files)
    XCTAssertEqual(buttons["More actions"].exists, files)
  }

  @MainActor
  func testSessionMenuOpensTerminalWithoutAShell() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
    launchDetail(["-demoDevice", "0", "-demoSession", "s-site"])
    swipe(from: 0.8, to: 0.2)
    app.navigationBars["Files"].waitOrFail()
    app.navigationBars.buttons["BackButton"].firstMatch.tap()
    tap("More")
    choosePanel("Terminal")
    text("No terminals").waitOrFail()
    assertPanelActions()
  }

  @MainActor
  func testTerminalMenuOnlyOffersShellActions() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
    launchDetail(["-demoDevice", "0"] + opening("terminal"))
    let actions = button(startingWith: "Actions for terminal").waitOrFail()
    assertPanelActions()
    actions.tap()
    button("Rename terminal").waitOrFail()
    button("Close terminal").waitOrFail()
    XCTAssertFalse(button("Files").exists)
    XCTAssertFalse(button("Processes").exists)
    tapMenuItem("Close terminal")
    text("No terminals").waitOrFail()
    XCTAssertFalse(app.segmentedControls.firstMatch.exists)
    XCTAssertFalse(button("shell-terminal-menu").exists)
    XCTAssertFalse(actions.exists)
    let create = app.buttons.matching(identifier: "New terminal").element(boundBy: 1).waitOrFail()
    XCTAssertGreaterThan(create.frame.minY, app.navigationBars.firstMatch.frame.maxY)
    create.tap()
    app.otherElements["Terminal input"].waitOrFail()
    button(startingWith: "Actions for terminal").waitOrFail()
  }

  @MainActor
  func testPanelSwipesKeepOneBackStepAndTheDraft() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
    launchDetail(["-demoDevice", "0"])
    let draft = app.textViews["Message to the session"]
    draft.waitOrFail().tap()
    draft.typeText("Keep this draft")
    swipe(from: 0.8, to: 0.2)
    button("New terminal").waitOrFail()
    app.keyboards.firstMatch.waitGone()
    swipe(from: 0.8, to: 0.2)
    button("Sources").waitOrFail()
    assertPanelActions(files: true)
    swipe(from: 0.8, to: 0.2)
    app.navigationBars["Processes"].waitOrFail()
    assertPanelActions()
    swipe(from: 0.2, to: 0.8)
    XCTAssertEqual(draft.waitOrFail().value as? String, "Keep this draft")
    swipe(from: 0.8, to: 0.2)
    app.navigationBars["Processes"].waitOrFail()
    swipe(from: 0.005, to: 0.9)
    XCTAssertEqual(draft.waitOrFail().value as? String, "Keep this draft")
    XCTAssertFalse(app.tabBars.firstMatch.exists)
  }

  @MainActor
  func testLandscapeEmptyProcessesPanelInChinese() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    let device = XCUIDevice.shared
    let original = device.orientation
    defer {
      if original.isPortrait || original.isLandscape { device.orientation = original }
    }
    launchDetail([
      "-demoDevice", "0", "-demoSession", "s-coord", "-demoPanel", "processes", "-demoEmptyProcesses", "YES",
      "-demoLanguage", "zh-CN",
    ])
    text("没有进程").waitOrFail()
    turnWindow(to: .landscapeLeft)
    try XCTSkipUnless(usesHomeColumns && app.frame.width >= 960)

    let panel = app.navigationBars["进程"].waitOrFail()
    text("没有进程").waitOrFail()
    text("该会话启动的进程已全部结束。").waitOrFail()
    let width = panel.restingFrame().width
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = "empty-processes-panel-landscape-zh-CN"
    shot.lifetime = .keepAlways
    add(shot)
    XCTAssertLessThan(width, app.frame.width / 2)
  }

  @MainActor
  func testWorkspacePanelsCycleWithEmptyLists() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
    launchDetail([
      "-demoDevice", "0", "-demoSession", "s-coord", "-demoEmptyReport", "YES", "-demoEmptyProcesses", "YES",
    ])
    tap("More")
    tapMenuItem("Processes")
    let processes = text("No processes").waitOrFail()
    XCTAssertFalse(button("Filter by session").exists)
    let processY = processes.frame.midY
    swipe(from: 0.8, to: 0.2)
    let report = text("No pages yet").waitOrFail()
    // The descriptions can wrap to different line counts.
    XCTAssertEqual(processY, report.frame.midY, accuracy: 24)
    assertPanelActions()
    swipe(from: 0.8, to: 0.2)
    app.navigationBars["Processes"].waitOrFail()
    swipe(from: 0.8, to: 0.2)
    text("No pages yet").waitOrFail()
    swipe(from: 0.2, to: 0.8)
    app.otherElements["Terminal input"].waitOrFail()
  }

  @MainActor
  func testWorkspacePanelsCycleWithContent() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
    launchDetail(["-demoDevice", "0", "-demoSession", "s-coord"])
    swipe(from: 0.8, to: 0.2)
    text("Release results").waitOrFail()
    swipe(from: 0.8, to: 0.2)
    app.navigationBars["Processes"].waitOrFail()
    swipe(from: 0.8, to: 0.2)
    text("Release results").waitOrFail()
    swipe(from: 0.8, to: 0.2)
    app.navigationBars["Processes"].waitOrFail()
    swipe(from: 0.005, to: 0.9)
    app.otherElements["Terminal input"].waitOrFail()
  }

  @MainActor
  func testProjectPanelReturnsDirectlyToTheList() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
    launch(["-demoDevice", "0"])
    let projectRow = button("project-fold-p-octoboard")
    scrollSidebar(to: projectRow)
    menu(on: projectRow)
    tapMenuItem("Open panel")
    tapMenuItem("Files")
    button("Sources").waitOrFail()
    app.navigationBars["Files"].waitOrFail()
    app.navigationBars.buttons["BackButton"].firstMatch.tap()
    expectSessionList()
  }

  @MainActor
  private func swipe(from start: CGFloat, to end: CGFloat) {
    app.coordinate(withNormalizedOffset: CGVector(dx: start, dy: 0.35))
      .press(
        forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: end, dy: 0.35)),
        withVelocity: .fast, thenHoldForDuration: 0.1)
  }

  @MainActor
  func testFindInFileKeepsMatchesWhenTheKeyboardCloses() {
    openFiles()
    tap("Sources")
    tap("Sidebar")
    tap("SessionRow.swift")
    tap("Find in file")
    let query = app.searchFields["Find in file"].waitOrFail()
    XCTAssertFalse(button("Next match").waitOrFail().isEnabled)
    query.typeText("session")
    text("1 of 4").waitOrFail()
    tap("Previous match")
    text("4 of 4").waitOrFail()
    tap("Next match")
    text("1 of 4").waitOrFail()
    tap("Find options")
    tap("Match case")
    text("1 of 2").waitOrFail()
    tap("Hide keyboard")
    app.keyboards.firstMatch.waitGone()
    tap("Next match")
    text("2 of 2").waitOrFail()
    query.tap()
    query.typeText("xyz")
    text("No matches").waitOrFail()
    XCTAssertFalse(button("Previous match").isEnabled)
    tap("Find options")
    tap("Use regular expression")
    query.typeText("(")
    text("Invalid regular expression").waitOrFail()
    tap("Close find")
    query.waitGone()
    tap("Next file")
    app.navigationBars["SidebarView.swift"].waitOrFail()
  }

  /// Folders expand to show what they hold; a file opens in the viewer, which steps to the next and previous file.
  @MainActor
  func testFileTreeExpandsAndTheViewerSteps() {
    openFiles()
    tap("Sources")
    tap("Sidebar")
    tap("SessionRow.swift")
    app.navigationBars["SessionRow.swift"].waitOrFail()
    tap("Next file")
    app.navigationBars["SidebarView.swift"].waitOrFail()
    tap("Previous file")
    app.navigationBars["SessionRow.swift"].waitOrFail()
    tap("Close")
    button("Sources").waitOrFail()
    expectDetailTabs()
  }

  /// Find in files lists the matching lines, and a match opens its file.
  @MainActor
  func testFindsInFiles() {
    openFiles()
    tap("Find in files")
    let query = app.searchFields.firstMatch.exists ? app.searchFields.firstMatch : field("Search file contents")
    replaceText(in: query, with: "SidebarView")
    app.typeText("\n")
    let match = app.buttons.matching(NSPredicate(format: "label CONTAINS ', line '")).firstMatch
    match.waitOrFail()
    match.tap()
    app.navigationBars.matching(NSPredicate(format: "identifier ENDSWITH '.swift'")).firstMatch.waitOrFail()
  }

  /// The Git changes list by status, and grouped by folder on request.
  @MainActor
  func testGitChangesGroupByFolder() {
    let branch = "feature/ios/improve-the-project-panel-layout-and-sidebar-navigation"
    openFiles(["-demoFilesMode", "git", "-demoSidebarBranch", branch])
    // The folder is a path, kept in its own direction inside the row's label.
    let flat = button("M, SidebarView.swift, \(isolated("Sources/Sidebar")), +1")
    flat.waitOrFail()
    if UIDevice.current.userInterfaceIdiom == .phone { assertPanelActions(files: true) }
    let selector = button("Branch").waitOrFail()
    XCTAssertEqual(selector.value as? String, branch)
    let copy = button("Copy branch name").waitOrFail()
    XCTAssertTrue(copy.isHittable)
    XCTAssertFalse(selector.frame.intersects(copy.frame))
    checkFilesMenu()
    tap("Group by folder")
    flat.waitGone()
    button(startingWith: "M, SidebarView.swift").waitOrFail()
    button("Sources/Sidebar").waitOrFail()
    tap("More actions")
    tap("Collapse all folders")
    button(startingWith: "M, SidebarView.swift").waitGone()
    tap("More actions")
    tap("Expand all folders")
    button(startingWith: "M, SidebarView.swift").waitOrFail()
    tap("More actions")
    tap("Show as flat list")
    flat.waitOrFail()
  }

  @MainActor
  func testGitSectionsReopenAndKeepCommitFolds() {
    openFiles(["-demoFilesMode", "git"])
    let sections = ["Conflicted", "Staged", "Unstaged", "Untracked", "Committed"]
    for title in sections {
      let heading = button(startingWith: title).waitOrFail()
      // Tap the free space after the count, outside the chevron and title.
      heading.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)).tap()
    }
    for title in sections {
      XCTAssertTrue(button(startingWith: title).isHittable)
    }
    let conflict = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "merge.md")).firstMatch
    conflict.waitGone()
    button(startingWith: "Committed").tap()
    tap("Group by commit")
    let commit = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Add the session row")).firstMatch
    let file = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "SidebarTests.swift")).firstMatch
    file.waitOrFail()
    commit.tap()
    file.waitGone()
    button(startingWith: "Committed").tap()
    commit.waitGone()
    button(startingWith: "Committed").tap()
    commit.waitOrFail().tap()
    file.waitOrFail()
    button(startingWith: "Conflicted").tap()
    conflict.waitOrFail()
  }

  /// A long line in a later row must be reachable even when the file header fits without scrolling.
  @MainActor
  func testDiffScrollsToTheEndOfTheLongestLine() {
    openFiles(["-demoFilesMode", "git"])
    tap("M, SidebarView.swift, \(isolated("Sources/Sidebar")), +2, −2")
    let diff = app.scrollViews.containing(.staticText, identifier: "@@ -1,7 +1,7 @@").firstMatch.waitOrFail()
    let line = diff.textViews["/// The sidebar: projects, their sessions and the workspaces."].firstMatch.waitOrFail()
    if line.frame.maxX > diff.frame.maxX { diff.swipeLeft() }
    eventually("The end of the added line is still outside the diff") { line.frame.maxX <= diff.frame.maxX }

    tap("Previous file")
    app.navigationBars["notes.txt"].waitOrFail()
    let mode = "deleted file mode 100644"
    let notes = app.scrollViews.containing(.staticText, identifier: mode).firstMatch.waitOrFail()
    let header = notes.staticTexts[mode].firstMatch.waitOrFail()
    XCTAssertEqual(app.staticTexts.matching(identifier: "docs/notes.txt").count, 1)
    XCTAssertFalse(notes.staticTexts["docs/notes.txt"].exists)
    let start = header.frame.minX
    XCTAssertGreaterThanOrEqual(start, notes.frame.minX, "The shorter file kept the previous scroll offset")
    notes.swipeLeft()
    XCTAssertEqual(header.frame.minX, start, accuracy: 1, "The shorter file kept the previous diff's width")
  }

  /// A diff's run of unmodified lines expands on request; the change screen steps between changes.
  @MainActor
  func testDiffExpandsUnmodifiedLinesAndStepsBetweenChanges() {
    openFiles(["-demoFilesMode", "git"])
    tap("M, SidebarView.swift, \(isolated("Sources/Sidebar")), +2, −2")
    let expand = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Show'")).firstMatch
    expand.waitOrFail()
    let before = app.staticTexts.count
    let label = expand.label
    expand.tap()
    eventually("The unmodified lines did not expand (\(label))") { self.app.staticTexts.count > before }

    app.navigationBars["SidebarView.swift"].waitOrFail()
    tap("Next file")
    app.navigationBars["draft.md"].waitOrFail()
    tap("Previous file")
    app.navigationBars["SidebarView.swift"].waitOrFail()
  }

  /// A file too large to show is saved to Files through ranged reads.
  @MainActor
  func testSavesALargeFile() {
    openFiles()
    tap("\(isolated("logs")), ignored")
    button(startingWith: isolated("huge.log")).waitOrFail().tap()
    text("This file is too large to display").waitOrFail()
    tap("More")
    tap("Save to Files")
    // The system's document picker opens once the file is read, and saves it.
    let save = app.navigationBars["FullDocumentManagerViewControllerNavigationBar"].buttons["Save"]
    save.waitOrFail(30)
    save.tap()
    save.waitGone(30)
    XCTAssertFalse(app.alerts["Could not save the file"].exists)
  }

  @MainActor
  func testUnsubmittedReportFormShowsDefaultsWithoutSubmitters() {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-coord"] + opening("report") + ["-demoReportPage", "2"])
    let title = text("Release review").waitOrFail()
    text("Sam").waitOrFail()
    scrollPanel(with: title, toShow: text("Effort"))
    XCTAssertTrue(text("Effort").isHittable)
    XCTAssertFalse(text("Email").exists)
    XCTAssertFalse(button("Submit review").exists)
    XCTAssertFalse(text("Decision").exists)
    XCTAssertFalse(button("Approve").exists)
    XCTAssertFalse(button("Reject").exists)
  }

  @MainActor
  func testSubmittedReportFormShowsSavedValuesAndDisabledSubmitters() {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-coord"] + opening("report") + ["-demoReportPage", "3"])
    let title = text("Release review").waitOrFail()
    text("Submitted").waitOrFail()
    text("Alex").waitOrFail()
    let approve = button("Approve")
    scrollPanel(with: title, toShow: approve)
    XCTAssertTrue(text("alex@example.com").exists)
    for action in [button("Submit review"), approve, button("Reject")] {
      XCTAssertTrue(action.exists)
      XCTAssertFalse(action.isEnabled)
    }
    XCTAssertTrue(approve.isSelected)
    XCTAssertFalse(button("Reject").isSelected)
  }

  /// A Markdown file of a single piece opens as a document that draws its text.
  @MainActor
  func testShortMarkdownDocumentDraws() {
    openFiles(["-demoOpenFile", "docs/guide.md"])
    let item = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Watch the agent work'"))
      .firstMatch
    item.waitOrFail()
    XCTAssertTrue(item.isHittable, "The document is not drawn")
  }

  /// A Markdown file of many pieces, laid out as they come into view, draws its first text.
  @MainActor
  func testLongMarkdownDocumentDraws() {
    openFiles(["-demoOpenFile", "docs/history.md"])
    let item = app.descendants(matching: .any)
      .matching(NSPredicate(format: "label CONTAINS 'How the project came to be'")).firstMatch
    item.waitOrFail()
    XCTAssertTrue(item.isHittable, "The document is not drawn")
  }

  /// A section's Markdown, one block among the page's others, draws its text once scrolled to.
  @MainActor
  func testReportSectionMarkdownDraws() {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-coord"] + opening("report") + ["-demoReportPage", "0"])
    let title = text("Release check").waitOrFail()
    let prose = app.descendants(matching: .any)
      .matching(NSPredicate(format: "label CONTAINS 'needs a second look'")).firstMatch
    scrollPanel(with: title, toShow: prose)
    XCTAssertTrue(prose.isHittable, "The section's Markdown is not drawn")
    XCTAssertGreaterThan(prose.frame.height, 0)
  }

  /// A tap on a chart shows the tooltip of the place under the finger; dragging scrolls the window of its axis.
  @MainActor
  func testChartTooltipAndScrolling() {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-coord"] + opening("report") + ["-demoReportPage", "1"])
    let chart = app.otherElements["Requests per day, 14 days, the last 7 shown first"].firstMatch
    chart.waitOrFail()
    chart.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    eventually("The tap shows no tooltip") { !(chart.value as? String ?? "").isEmpty }
    let first = chart.value as? String ?? ""
    // The window opens on the latest days, so it moves back to earlier ones.
    chart.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.5))
      .press(
        forDuration: 0.05, thenDragTo: chart.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)),
        withVelocity: .fast, thenHoldForDuration: 0.1)
    chart.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    eventually("Dragging did not scroll the chart (\(first))") {
      let now = chart.value as? String ?? ""
      return !now.isEmpty && now != first
    }
  }

  @MainActor
  private func assertCentered(_ title: XCUIElement, over message: String, below controls: XCUIElement) {
    let viewport = app.scrollViews.containing(.staticText, identifier: title.label).firstMatch.waitOrFail().frame
    // A panel that reaches the bottom of the screen centers in what the home indicator leaves of it.
    let indicator: CGFloat = usesHomeColumns ? 20 : 34
    let bottom = min(viewport.maxY, app.frame.maxY - indicator)
    // The title's frame takes in the icon above it.
    let status = title.frame.union(text(message).waitOrFail().frame)
    XCTAssertEqual(status.midY, (controls.frame.maxY + bottom) / 2, accuracy: 12)
  }

  @MainActor
  func testEmptyProcessesCanSwitchToAllSessions() {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-lead"] + opening("processes"))
    let empty = text("No processes").waitOrFail()
    let filter = button("Filter by session").waitOrFail()
    assertCentered(empty, over: "Nothing the session started is still running.", below: filter)
    tap("Filter by session")
    tapMenuItem("All sessions")
    text("node scripts/watch-gallery.mjs").waitOrFail()
  }

  /// A process is kept, and another stopped, after each one's confirmation.
  @MainActor
  func testProcessesStopAndKeep() {
    launchDetail(["-demoDevice", "0"] + opening("processes"))
    let keep = button("Keep \(isolated("pnpm --filter @octoboard/ui dev --port 5173"))")
    keep.waitOrFail().tap()
    app.buttons.matching(NSPredicate(format: "label == 'Keep'")).allElementsBoundByIndex.last!.tap()
    keep.waitGone()

    let stop = button("Stop \(isolated("node scripts/watch-gallery.mjs"))")
    stop.tap()
    app.buttons.matching(NSPredicate(format: "label == 'Stop'")).allElementsBoundByIndex.last!.tap()
    text("node scripts/watch-gallery.mjs").waitGone()
  }
}
