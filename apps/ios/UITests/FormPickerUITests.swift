import XCTest

final class FormPickerUITests: UITestCase {
  @MainActor
  func testAppearancePickerOpensFromBothEndsOfTheRow() {
    launch(demo: false)
    homeTab("Settings").waitOrFail().tap()
    tap("Appearance")
    app.navigationBars["Appearance"].waitOrFail()
    expectDetailTabs()

    tap("Red")
    XCTAssertTrue(button("Red").isSelected)
    let theme = button(startingWith: "Theme").waitOrFail()
    expectValue("System", in: theme)
    XCTAssertGreaterThanOrEqual(theme.frame.height, 44)
    theme.coordinate(withNormalizedOffset: CGVector(dx: 0.06, dy: 0.5)).tap()
    tapMenuItem("Dark")
    expectValue("Dark", in: theme)
    tap("Purple")
    XCTAssertTrue(button("Purple").isSelected)
    theme.coordinate(withNormalizedOffset: CGVector(dx: 0.94, dy: 0.5)).tap()
    tapMenuItem("Light")
    expectValue("Light", in: theme)
    if !usesHomeColumns { app.navigationBars["Appearance"].buttons["Settings"].waitOrFail().tap() }
    expectHomeTabs()
  }

  @MainActor
  func testGroupedPickerCanClearAndSelectAnOptionalProject() {
    openDependencyTask()

    let project = button(startingWith: "Project").waitOrFail()
    expectValue("octoboard", in: project)
    project.tap()
    tapMenuItem("None (console session)")
    expectValue("None (console session)", in: project)
    project.tap()
    tapMenuItem("website")
    expectValue("website", in: project)
  }

  @MainActor
  func testNewProjectSessionCanChooseAndClearItsReportingSession() {
    launch(["-demoDevice", "0", "-demoSheet", "newProjectSession"])

    let reportTo = button(startingWith: "Report to").waitOrFail()
    expectValue("Me", in: reportTo)
    reportTo.tap()
    tapMenuItem("Coordinate the iOS app")
    expectValue("Coordinate the iOS app", in: reportTo)
    reportTo.tap()
    tapMenuItem("Me")
    expectValue("Me", in: reportTo)
  }

  @MainActor
  func testAnUnknownScheduleDisplaysAPlaceholderAndStillOffersRealChoices() {
    openDependencyTask(["-demoUnknownTaskSchedule", "YES"])

    let schedule = button(startingWith: "Runs").waitOrFail()
    let form = app.scrollViews.containing(NSPredicate(format: "label BEGINSWITH %@", "Runs")).firstMatch
    scroll(form, toShow: schedule)
    expectValue("Choose an option", in: schedule)
    schedule.tap()
    tapMenuItem("Every week")
    expectValue("Every week", in: schedule)
  }

  @MainActor
  func testGroupedPickerInArabic() {
    openDependencyTask(["-demoLanguage", "ar"] + largeTextArguments, tab: "المهام المجدولة")

    let project = button(startingWith: "المشروع").waitOrFail()
    expectValue("octoboard", in: project)
    if checksLargeText { XCTAssertGreaterThan(project.frame.height, 44) }
    project.tap()
    tapMenuItem("website")
    expectValue("website", in: project)
  }

  @MainActor
  func testChangingAgentUpdatesTheAccountPickerAndKeepsBlockedOptions() {
    launch(["-demoDevice", "0", "-demoSheet", "newSession"])

    let agent = button(startingWith: "Agent").waitOrFail()
    expectValue("Claude Code", in: agent)
    agent.tap()
    tapMenuItem("Codex")
    expectValue("Codex", in: agent)

    let account = app.buttons.matching(
      NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "Codex", " account")
    ).firstMatch.waitOrFail()
    expectValue("Main", in: account)
    account.tap()
    let main = app.buttons.matching(
      NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "Main", "Reached session limit")
    ).firstMatch.waitOrFail()
    XCTAssertTrue(main.isSelected)

    // Switching accounts still shows a signed-out option and its explanation while blocking selection.
    app.terminate()
    launch(["-demoDevice", "0", "-demoSheet", "switchAccount"])
    let switchAccount = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", " account")).firstMatch
    switchAccount.waitOrFail().tap()
    let personal = app.buttons.matching(
      NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "Personal", "Not logged in")
    ).firstMatch.waitOrFail()
    XCTAssertFalse(personal.isEnabled)
    let work = button(startingWith: "Work").waitOrFail()
    XCTAssertTrue(work.isSelected)
    // The usage bar is an image, so the option says what remains.
    XCTAssertTrue(work.label.contains("remaining"), work.label)
  }

  @MainActor
  private func openDependencyTask(_ arguments: [String] = [], tab: String = "Scheduled tasks") {
    launch(["-demoDevice", "0"] + arguments)
    homeTab(tab).waitOrFail().tap()
    button(startingWith: "Dependency updates").waitOrFail().tap()
  }

  @MainActor
  private func expectValue(
    _ value: String, in row: XCUIElement, file: StaticString = #filePath, line: UInt = #line
  ) {
    eventually("The picker did not show \(value)", file: file, line: line) {
      row.label.contains(value) || (row.value as? String) == value
    }
  }
}
