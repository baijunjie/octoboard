import XCTest

final class SidebarHeaderUITests: UITestCase {
  @MainActor
  func testCountedSidebarHeadingsKeepBothSectionsOpen() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    launchDetail(["-demoDevice", "0"])
    try XCTSkipUnless(usesHomeColumns)
    let workspace = button(startingWith: "Coordinate the iOS app,").waitOrFail()
    let project = button(startingWith: "Review the iOS sidebar,").waitOrFail()
    let terminal = app.otherElements["Terminal input"].waitOrFail()
    for (heading, row, other) in [("Projects (4)", project, workspace), ("Hub sessions (1)", workspace, project)] {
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
  func testOnlyTheSessionListShowsWorkspaceActions() {
    launch(["-demoDevice", "0"])
    assertSessionHeader()
    XCTAssertFalse(app.navigationBars.buttons["New hub session"].exists)
    XCTAssertFalse(app.navigationBars.buttons["Switch workspace"].exists)
    button(startingWith: "Review the iOS sidebar,").waitOrFail().tap()
    app.otherElements["Terminal input"].waitOrFail()
    XCTAssertFalse(button("Show sessions").exists)
    XCTAssertEqual(button("Switch workspace").exists, usesHomeColumns)
    backToSessions()
    assertSessionHeader()
  }

  @MainActor
  func testHeaderOpensDeviceProcessesBetweenTheWorkspaceControls() {
    launch(["-demoDevice", "0"] + largeTextArguments)
    if UIDevice.current.userInterfaceIdiom == .phone {
      turnWindow(to: .portrait)
    }
    expectSessionList()
    assertSessionHeader()
    let bar = app.navigationBars["Sessions"]
    let processes = button("Processes").waitOrFail()
    let switcher = button("Switch workspace").waitOrFail()
    let add = button("New hub session").waitOrFail()
    let more = button("Actions for workspace \(isolated("Octoboard"))").waitOrFail()
    let heading = app.staticTexts["Hub sessions (1)"].waitOrFail()
    eventually("The Processes button does not announce the running process count") {
      (processes.value as? String)?.contains("9 processes are running") == true
    }
    XCTAssertFalse((more.value as? String)?.contains("processes are running") == true)
    XCTAssertFalse(bar.buttons["Processes"].exists)
    if UIDevice.current.userInterfaceIdiom == .phone {
      XCTAssertTrue(bar.isOutOfReach)
    } else {
      XCTAssertLessThanOrEqual(bar.waitOrFail().frame.maxY, switcher.frame.minY)
    }
    XCTAssertGreaterThanOrEqual(processes.frame.minX - switcher.frame.maxX, 7)
    XCTAssertGreaterThanOrEqual(add.frame.minX - processes.frame.maxX, 7)
    for action in [switcher, processes, add, more] {
      XCTAssertTrue(action.isHittable)
      XCTAssertGreaterThanOrEqual(action.frame.width, 44)
      XCTAssertGreaterThanOrEqual(action.frame.height, 44)
      XCTAssertEqual(action.frame.midY, switcher.frame.midY, accuracy: 1)
      XCTAssertLessThanOrEqual(action.frame.maxY, heading.frame.minY)
    }
    XCTAssertEqual(add.frame.maxX, more.frame.minX, accuracy: 1)
    let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    screenshot.name = "Sessions header"
    screenshot.lifetime = .keepAlways
    self.add(screenshot)
    processes.tap()
    app.navigationBars["Processes"].waitOrFail()
    tap("Close")

    tap("Switch workspace")
    selectWorkspaceMenuOption("Personal")
    eventually("The process count should stay device-wide after switching workspaces") {
      self.shownWorkspace() == "Personal" && (processes.value as? String)?.contains("9 processes are running") == true
    }
  }

  @MainActor
  func testMissingAgentExplainsHostSetupInTheListAndAccounts() {
    launch(["-demoDevice", "1", "-demoEmptyServer", "YES"])
    let hostInstructions = "On the connected computer, open Octoboard Settings and go to Agent accounts."
    text(containing: hostInstructions).waitOrFail()
    XCTAssertFalse(button("Add agent").exists)
    let more = button("Actions for workspace \(isolated("Infrastructure"))").waitOrFail()
    XCTAssertFalse(button("Processes").exists)
    more.tap()
    button("Workspace settings").waitOrFail()
    XCTAssertFalse(
      app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "processes are running")).firstMatch.exists)
    tap("Workspace settings")
    app.navigationBars["Workspace settings"].waitOrFail()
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
  func testEmptyWorkspaceArchiveOpensDirectly() {
    launch(["-demoDevice", "0"])
    tap("Actions for workspace \(isolated("Octoboard"))")
    tapMenuItem("View archive")
    app.navigationBars["Archived hub sessions"].waitOrFail()
    XCTAssertFalse(button("View all").exists)
    backToSessions()
    expectSessionList()
  }

  @MainActor
  func testTheWorkspaceArchiveOpensFromTheListAfterReturningFromDetail() {
    launch(["-demoDevice", "0", "-demoClipboard", "YES"])
    let row = button(startingWith: "Coordinate the iOS app,")
    menu(on: row)
    button("Archive").waitOrFail()
    XCTAssertFalse(button("View archive").exists)
    tapMenuItem("Archive")
    row.waitGone()

    tap("Actions for workspace \(isolated("Octoboard"))")
    tapMenuItem("View archive")
    app.navigationBars["Archived hub sessions"].waitOrFail()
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
    tap("Actions for workspace \(isolated("Octoboard"))")
    let archive = button("View archive").waitOrFail()
    eventually("The workspace archive action is not hittable") { archive.isHittable }
    archive.coordinate(withNormalizedOffset: CGVector(dx: 0.72, dy: 0.75)).tap()
    app.navigationBars["Archived hub sessions"].waitOrFail()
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
    launch(["-demoDevice", "0", "-demoSheet", "newWorkspace", "-demoRefuse", "account_disabled"])
    let name = field("Name").waitOrFail()
    name.tap()
    name.typeText("Kept draft")
    tap("Create")
    let alert = app.alerts.firstMatch.waitOrFail()
    XCTAssertTrue(
      alert.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "connected computer")).firstMatch.exists)
    XCTAssertFalse(alert.buttons["Manage accounts"].exists)
    alert.buttons["OK"].tap()
    app.navigationBars["New workspace"].waitOrFail()
    XCTAssertEqual(field("Name").value as? String, "Kept draft")
  }

  @MainActor
  private func assertSessionHeader() {
    let workspace = button("Switch workspace").waitOrFail()
    let add = button("New hub session").waitOrFail()
    XCTAssertTrue(workspace.isHittable && add.isHittable)
    XCTAssertFalse(button("Account usage").exists)
    XCTAssertFalse(app.buttons["device-settings"].exists)
    // The iPad's bar can expose the parts of a tab as buttons too, all within the tab.
    let tab = homeTab("Scheduled tasks").waitOrFail().frame.insetBy(dx: -1, dy: -1)
    let named = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Scheduled tasks"))
    XCTAssertTrue(
      named.allElementsBoundByIndex.allSatisfy { tab.contains($0.frame) }, "The header offers the scheduled tasks")
  }
}
