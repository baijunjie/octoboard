import XCTest

final class SidebarHeaderUITests: UITestCase {
  @MainActor
  func testCountedSidebarHeadingsKeepBothSectionsOpen() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    launchDetail(["-demoDevice", "0"])
    try XCTSkipUnless(usesHomeColumns)
    let console = button(startingWith: "Coordinate the iOS app,").waitOrFail()
    let project = button(startingWith: "Review the iOS sidebar,").waitOrFail()
    let terminal = app.otherElements["Terminal input"].waitOrFail()
    for (heading, row, other) in [("Projects (4)", project, console), ("Console sessions (1)", console, project)] {
      row.tap()
      eventually("The session must be selected before tapping the heading") { row.isSelected }
      let header = app.staticTexts[heading].waitOrFail()
      XCTAssertFalse(button(heading).exists)
      header.tap()
      XCTAssertTrue(row.isHittable && row.isSelected)
      XCTAssertTrue(other.isHittable && terminal.exists)
    }
  }

  @MainActor
  func testSessionTitleTerminalInsetsAndEdgeBack() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
    let title = "/Users/demo/Projects/octoboard/apps/ios/Packages/OctoboardKit/Sources"
    launchDetail(["-demoDevice", "0", "-demoChangeSessionTitle", title, "-demoChangeSessionStatus", "working"])
    let terminal = app.otherElements["Terminal input"].waitOrFail()
    let bar = app.navigationBars[title].waitOrFail()
    app.navigationBars.buttons["More"].waitOrFail()
    XCTAssertGreaterThanOrEqual(terminal.frame.minY, bar.frame.maxY)
    XCTAssertEqual(terminal.frame.minX, app.frame.minX + 8, accuracy: 1)
    XCTAssertEqual(terminal.frame.maxX, app.frame.maxX - 8, accuracy: 1)
    let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    screenshot.lifetime = .keepAlways
    add(screenshot)
    app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5))
      .press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.5)))
    assertSessionHeader()
    app.tabBars.firstMatch.waitOrFail()
  }

  @MainActor
  func testOnlyTheSessionListShowsConsoleActions() {
    launch(["-demoDevice", "0"])
    assertSessionHeader()
    XCTAssertEqual(app.navigationBars.buttons["New console session"].exists, !usesHomeColumns)
    XCTAssertEqual(app.navigationBars.buttons["Switch console"].exists, !usesHomeColumns)
    button(startingWith: "Review the iOS sidebar,").waitOrFail().tap()
    app.otherElements["Terminal input"].waitOrFail()
    XCTAssertFalse(button("Show sessions").exists)
    XCTAssertEqual(button("Switch console").exists, usesHomeColumns)
    backToSessions()
    assertSessionHeader()
  }

  @MainActor
  func testHeaderOpensProcessesBetweenNewSessionAndConsoleActions() {
    launch(["-demoDevice", "0"] + largeTextArguments)
    expectSessionList()
    assertSessionHeader()
    let more = button("Actions for console \(isolated("Octoboard"))").waitOrFail()
    let processes = button("Processes").waitOrFail()
    eventually("The Processes button does not announce the running process count") {
      (processes.value as? String)?.contains("9 processes are running") == true
    }
    XCTAssertFalse((more.value as? String)?.contains("processes are running") == true)
    XCTAssertLessThan(button("New console session").frame.midX, processes.frame.midX)
    XCTAssertLessThan(processes.frame.midX, more.frame.midX)
    XCTAssertTrue(processes.isHittable && more.isHittable)
    if usesHomeColumns {
      let bar = app.navigationBars["Sessions"].waitOrFail()
      let switcher = button("Switch console").waitOrFail()
      let add = button("New console session")
      let heading = app.staticTexts["Console sessions (1)"].waitOrFail()
      XCTAssertGreaterThanOrEqual(add.frame.minX - switcher.frame.maxX, 7)
      for action in [switcher, add, processes, more] {
        XCTAssertGreaterThanOrEqual(action.frame.width, 44)
        XCTAssertGreaterThanOrEqual(action.frame.height, 44)
        XCTAssertEqual(action.frame.midY, processes.frame.midY, accuracy: 1)
        XCTAssertGreaterThanOrEqual(action.frame.minY, bar.frame.maxY)
        XCTAssertLessThanOrEqual(action.frame.maxY, heading.frame.minY)
      }
      XCTAssertEqual(add.frame.maxX, processes.frame.minX, accuracy: 1)
      XCTAssertEqual(processes.frame.maxX, more.frame.minX, accuracy: 1)
    } else {
      XCTAssertTrue(app.navigationBars.buttons["Processes"].exists)
    }
    processes.tap()
    app.navigationBars["Processes"].waitOrFail()
    tap("Close")
  }

  @MainActor
  func testMissingAgentExplainsHostSetupInTheListAndAccounts() {
    launch(["-demoDevice", "1", "-demoEmptyServer", "YES"])
    let hostInstructions = "On the connected computer, open Octoboard Settings and go to Agent accounts."
    text(containing: hostInstructions).waitOrFail()
    XCTAssertFalse(button("Add agent").exists)
    let more = button("Actions for console \(isolated("Infrastructure"))").waitOrFail()
    XCTAssertFalse(button("Processes").exists)
    more.tap()
    button("Console settings").waitOrFail()
    XCTAssertFalse(
      app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "processes are running")).firstMatch.exists)
    tap("Console settings")
    app.navigationBars["Console settings"].waitOrFail()
    tap("Cancel")

    homeTab("Devices").waitOrFail().tap()
    button("device-actions-server").waitOrFail().tap()
    tap("Accounts")
    app.navigationBars["Accounts"].waitOrFail()
    text(containing: hostInstructions).waitOrFail()
    XCTAssertFalse(button("Add agent").exists)
    XCTAssertFalse(button("Manage accounts").exists)
  }

  @MainActor
  func testRepositoryIsOnlyInOpenIn() {
    launch(["-demoDevice", "0"])
    button("Actions for project \(isolated("octoboard"))").waitOrFail().tap()
    button("Open in").waitOrFail()
    XCTAssertFalse(button(startingWith: "GitHub").exists)
    tap("Open in")
    XCTAssertTrue(button("GitHub").waitOrFail().isEnabled)
  }

  @MainActor
  func testTheProjectMenuStillOpensItsArchive() {
    launch(["-demoDevice", "0", "-demoClipboard", "YES"])
    button("Actions for project \(isolated("octoboard"))").waitOrFail().tap()
    XCTAssertFalse(button("Focus mode").exists)
    XCTAssertTrue(button("Pin").waitOrFail().isEnabled)
    button("Open in").waitOrFail()
    tapMenuItem("Copy project name")
    // The menu's dismissal has already used part of the brief confirmation's lifetime.
    XCTAssertTrue(text("Project name copied").exists)
    button("Actions for project \(isolated("octoboard"))").tap()
    tapMenuItem("Copy absolute path")
    XCTAssertTrue(text("Path copied").exists || text("Path copied").waitForExistence(timeout: 2))
    button("Actions for project \(isolated("octoboard"))").tap()
    tapMenuItem("View archive")
    app.navigationBars["Archived sessions"].waitOrFail()
    XCTAssertEqual(button("Close").exists, usesHomeColumns)
    XCTAssertFalse(button("More").exists)
    button(startingWith: "Old investigation").waitOrFail()
  }

  @MainActor
  func testEmptyConsoleArchiveOpensDirectly() {
    launch(["-demoDevice", "0"])
    tap("Actions for console \(isolated("Octoboard"))")
    tapMenuItem("View archive")
    app.navigationBars["Archived console sessions"].waitOrFail()
    XCTAssertFalse(button("View all").exists)
    backToSessions()
    expectSessionList()
  }

  @MainActor
  func testTheConsoleArchiveOpensFromTheListAfterReturningFromDetail() {
    launch(["-demoDevice", "0", "-demoClipboard", "YES"])
    let row = button(startingWith: "Coordinate the iOS app,")
    menu(on: row)
    button("Archive").waitOrFail()
    XCTAssertFalse(button("View archive").exists)
    tapMenuItem("Archive")
    row.waitGone()

    tap("Actions for console \(isolated("Octoboard"))")
    tapMenuItem("View archive")
    app.navigationBars["Archived console sessions"].waitOrFail()
    button(startingWith: "Coordinate the iOS app").waitOrFail()
    XCTAssertFalse(button(startingWith: "Old investigation").exists)
    backToSessions()

    button(startingWith: "Review the iOS sidebar,").waitOrFail().tap()
    backToSessions()
    let selected = button(startingWith: "Review the iOS sidebar,")
    menu(on: selected)
    button("Change model").waitOrFail()
    XCTAssertFalse(button("View archive").exists)
    tapMenuItem("Copy session ID")
    tap("Actions for console \(isolated("Octoboard"))")
    let archive = button("View archive").waitOrFail()
    eventually("The console archive action is not hittable") { archive.isHittable }
    archive.coordinate(withNormalizedOffset: CGVector(dx: 0.72, dy: 0.75)).tap()
    app.navigationBars["Archived console sessions"].waitOrFail()
    let archived = button(startingWith: "Coordinate the iOS app").waitOrFail()
    archived.swipeLeft()
    let delete = button(startingWith: "Delete session").waitOrFail()
    XCTAssertTrue(delete.isEnabled)
    delete.tap()
    app.navigationBars["Delete session"].waitOrFail()
    tap("Cancel")
    archived.waitOrFail()
    backToSessions()
    expectSessionList()
  }

  @MainActor
  func testAnAccountRefusalKeepsAnEditableDraftAndOffersHostGuidance() {
    launch(["-demoDevice", "0", "-demoSheet", "newConsole", "-demoRefuse", "account_disabled"])
    let name = field("Name").waitOrFail()
    name.tap()
    name.typeText("Kept draft")
    tap("Create")
    let alert = app.alerts.firstMatch.waitOrFail()
    XCTAssertTrue(
      alert.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "connected computer")).firstMatch.exists)
    XCTAssertFalse(alert.buttons["Manage accounts"].exists)
    alert.buttons["OK"].tap()
    app.navigationBars["New console"].waitOrFail()
    XCTAssertEqual(field("Name").value as? String, "Kept draft")
  }

  @MainActor
  private func assertSessionHeader() {
    let console = button("Switch console").waitOrFail()
    let add = button("New console session").waitOrFail()
    XCTAssertTrue(console.isHittable && add.isHittable)
    XCTAssertFalse(button("Account usage").exists)
    XCTAssertFalse(app.buttons["device-settings"].exists)
    // The iPad's bar can expose the parts of a tab as buttons too, all within the tab.
    let tab = homeTab("Scheduled tasks").waitOrFail().frame.insetBy(dx: -1, dy: -1)
    let named = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Scheduled tasks"))
    XCTAssertTrue(
      named.allElementsBoundByIndex.allSatisfy { tab.contains($0.frame) }, "The header offers the scheduled tasks")
  }
}
