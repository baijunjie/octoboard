import XCTest
import notify

/// An open menu stays where it was scrolled to and takes a tap while the demo's sessions change under it.
final class OpenMenuUITests: UITestCase {
  @MainActor
  func testAFormsMenuKeepsItsPlaceWhileSessionsChange() {
    launch(turning + largestText)
    homeTab("Scheduled tasks").waitOrFail().tap()
    button(startingWith: "Dependency updates").waitOrFail().tap()
    let project = button(startingWith: "Project").waitOrFail()
    project.tap()
    expectMenuToStay(at: "website")
    tap("website")
    eventually("The tap was dropped") { project.label.contains("website") || project.value as? String == "website" }
  }

  @MainActor
  func testASheetsMenuKeepsItsPlaceWhileSessionsChange() throws {
    try XCTSkipIf(isPad, menuFits)
    XCUIDevice.shared.orientation = .landscapeLeft
    addTeardownBlock { @MainActor in XCUIDevice.shared.orientation = .portrait }
    launch(turning + ["-demoSheet", "changeModel"] + largestText)
    let model = button(startingWith: "Model").waitOrFail()
    let sheet = app.collectionViews.containing(NSPredicate(format: "label BEGINSWITH %@", "Model")).firstMatch
    scroll(sheet, toShow: model)
    model.tap()
    expectMenuToStay(at: "Standard")
    tap("Standard")
    eventually("The tap was dropped") { model.label.contains("Standard") || model.value as? String == "Standard" }
  }

  /// The screen under the sheet is a session, whose composer declares sheets of its own.
  @MainActor
  func testASheetsMenuOverASessionKeepsItsPlaceWhileSessionsChange() throws {
    try XCTSkipIf(isPad, menuFits)
    XCUIDevice.shared.orientation = .landscapeLeft
    addTeardownBlock { @MainActor in XCUIDevice.shared.orientation = .portrait }
    launchDetail(turning + ["-demoSheet", "changeModel"] + largestText)
    let model = button(startingWith: "Model").waitOrFail()
    let sheet = app.collectionViews.containing(NSPredicate(format: "label BEGINSWITH %@", "Model")).firstMatch
    scroll(sheet, toShow: model)
    model.tap()
    expectMenuToStay(at: "Standard")
  }

  /// The list with the menu can be pulled to refresh, and is evaluated with the sessions.
  @MainActor
  func testTheBranchMenuKeepsItsPlaceWhileSessionsChange() {
    launchDetail(turning + ["-demoPanel", "files", "-demoFilesMode", "git"] + largestText)
    let branch = button("Branch").waitOrFail()
    eventually("The branches should be listed") { branch.isEnabled }
    branch.tap()
    let main = button(startingWith: "main").waitOrFail()
    expectMenuToStay(at: main.label)
    main.tap()
    eventually("The tap was dropped") { branch.value as? String == "main" }
  }

  @MainActor
  func testALongMenuKeepsItsPlaceAtTheDefaultTextSize() {
    launch(turning)
    homeTab("Settings").waitOrFail().tap()
    if !usesHomeColumns { tap("General") }
    button("app-language").waitOrFail().tap()
    expectMenuToStay(at: "繁體中文")
  }

  @MainActor
  func testTheSendModeMenuTakesATapAsTheSessionChanges() {
    launchDetail(changing)
    let menu = button("When to send")
    for round in 0..<4 {
      let mode = round.isMultiple(of: 2) ? "Manual" : "When idle"
      menu.waitOrFail().tap()
      tapAsTheSessionChanges(button(mode), round: round)
      eventually("The tap was dropped") { menu.value as? String == mode }
    }
  }

  @MainActor
  func testAQueuedMessagesMenuTakesATapAsASessionChanges() {
    launchDetail(changing + ["-demoSession", "s-coord"])
    button(startingWith: "3 queued messages").waitOrFail().tap()
    // The message's page has the list's title, so the list is told by its rows.
    let menu = button("Message actions")
    for round in 0..<4 {
      menu.waitOrFail().tap()
      tapAsTheSessionChanges(button("View"), round: round)
      menu.waitGone()
      app.navigationBars.buttons.firstMatch.tap()
    }
  }

  /// The changes leave what the switcher shows of its workspaces as it was.
  @MainActor
  func testTheWorkspaceSwitcherKeepsItsPlaceAsASessionChanges() throws {
    try XCTSkipIf(isPad, menuFits)
    XCUIDevice.shared.orientation = .landscapeLeft
    addTeardownBlock { @MainActor in XCUIDevice.shared.orientation = .portrait }
    launch(changing + largestText)
    tap("Switch workspace")
    // The menu makes its last item only once scrolled to it, and drops it again back at its top.
    let item = button("New workspace")
    let list = app.collectionViews.containing(NSPredicate(format: "label == %@", "Personal, 1")).firstMatch
    _ = button("Personal, 1").waitOrFail().restingFrame()
    XCTAssertFalse(item.exists, "The menu is too short to scroll")
    list.swipeUp()
    _ = item.waitOrFail().restingFrame()
    for event in ["clear", "grow"] {
      notify_post("dev.octoboard.demo.context.\(event)")
      holds("The menu went back to its top", for: 2) { item.exists }
    }
  }

  @MainActor
  func testAProjectsMenuTakesATapAsASessionChanges() {
    launch(changing)
    let project = button("project-fold-p-octoboard")
    scrollSidebar(to: project)
    for round in 0..<4 {
      menu(on: project)
      tapAsTheSessionChanges(showMenuItem("Rename"), round: round)
      let dialog = app.navigationBars["Rename project"].waitOrFail()
      dialog.buttons["Cancel"].tap()
      dialog.waitGone()
    }
  }

  @MainActor
  func testTheFilesMenuTakesATapAsASessionChanges() {
    launchDetail(changing + ["-demoPanel", "files", "-demoFilesMode", "git"])
    button("Branch").waitOrFail()
    let folder = button("Sources/Sidebar")
    for round in 0..<4 {
      let byFolder = round.isMultiple(of: 2)
      tap("More actions")
      tapAsTheSessionChanges(button(byFolder ? "Group by folder" : "Show as flat list"), round: round)
      eventually("The tap was dropped") { folder.exists == byFolder }
    }
  }

  private var changing: [String] { ["-demoDevice", "0", "-demoStill", "YES", "-demoContextEvents", "YES"] }

  @MainActor private var isPad: Bool { UIDevice.current.userInterfaceIdiom == .pad }
  private let menuFits = "An iPad shows the whole menu, which has nowhere to scroll back from"

  private var largestText: [String] {
    ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
  }

  private var turning: [String] { ["-demoDevice", "0", "-demoStill", "YES", "-demoSessionTurns", "YES"] }

  /// Scrolls the open menu to `item`, which must then stay in place as sessions change, the last waiting one stops
  /// waiting and one waits again.
  @MainActor
  private func expectMenuToStay(at item: String, file: StaticString = #filePath, line: UInt = #line) {
    let opened = button(item).waitOrFail(file: file, line: line).restingFrame(file: file, line: line)
    let place = showMenuItem(item, file: file, line: line).restingFrame(file: file, line: line)
    XCTAssertNotEqual(place, opened, "The menu is too short to scroll", file: file, line: line)
    for turn in 1...2 {
      let turned = XCTDarwinNotificationExpectation(notificationName: "dev.octoboard.demo.sessions.turned")
      notify_post("dev.octoboard.demo.sessions.turn")
      wait(for: [turned], timeout: 10)
      let kept = button(item).restingFrame(file: file, line: line)
      XCTAssertEqual(kept, place, "The menu went back to its top at change \(turn)", file: file, line: line)
    }
  }
}
