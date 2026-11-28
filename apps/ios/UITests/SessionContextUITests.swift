import XCTest

final class SessionContextUITests: UITestCase {
  @MainActor
  func testConsoleContextAboveNameAndLaunch() {
    launch(["-demoDevice", "0", "-demoSheet", "newSession"])
    assertContext("Console · \(isolated("Octoboard"))", above: field("Name prefix"))
    XCTAssertFalse(app.segmentedControls.firstMatch.exists)
    openSession(named: "Plan the release", in: "Open console session")
  }

  @MainActor
  func testProjectContextAboveSegmentsAndLaunchAfterSwitching() {
    launch(["-demoDevice", "0", "-demoSheet", "newProjectSession"])
    let segments = app.segmentedControls.firstMatch.waitOrFail()
    let heading = "Project · \(isolated("octoboard"))"
    assertContext(heading, above: segments)
    let prefix = field("Name prefix").waitOrFail()
    XCTAssertEqual(prefix.placeholderValue, "Enter a prefix")
    replaceText(in: prefix, with: "Review the release")
    segments.buttons["Resume conversation"].tap()
    field("Session ID").waitOrFail()
    assertContext(heading, above: segments)
    segments.buttons["New conversation"].tap()
    XCTAssertEqual(field("Name prefix").value as? String, "Review the release")
    assertContext(heading, above: segments)
    tapSheetAction("Open", in: "Open session")
    app.navigationBars["Open session"].waitGone()
    text("Review the release").waitOrFail()
  }

  @MainActor
  func testLongProjectContextAndFixedOwner() {
    let name = "Release Engineering 日本語 العربية and International Operations"
    launch(
      ["-demoDevice", "0", "-demoSheet", "newProjectWorker", "-demoSessionProjectName", name] + largeTextArguments)
    let header = assertContext("Project · \(isolated(name))", above: field("Name prefix"))
    if checksLargeText { XCTAssertGreaterThan(header.frame.height, 44) }
    XCTAssertFalse(app.segmentedControls.firstMatch.exists)
    let owner = text(containing: "Reports to")
    for _ in 0..<3 where !(owner.exists && owner.isHittable) { app.swipeUp() }
    owner.waitOrFail()
    XCTAssertTrue(owner.label.contains("Coordinate the iOS app"))
  }

  @MainActor
  func testProjectContextKeepsMixedDirectionNameInArabic() {
    let name = "Release QA مشروع 42"
    launch([
      "-demoDevice", "0", "-demoSheet", "newProjectSession", "-demoSessionProjectName", name,
      "-demoLanguage", "ar", "-AppleTextDirection", "YES",
    ])
    assertContext("مشروع · \(isolated(name))", above: app.segmentedControls.firstMatch)
  }

  @MainActor
  @discardableResult
  private func assertContext(_ label: String, above control: XCUIElement) -> XCUIElement {
    let headers = app.staticTexts.matching(identifier: "session.context")
    let header = headers.firstMatch.waitOrFail()
    control.waitOrFail()
    XCTAssertEqual(headers.count, 1)
    // The accessibility bridge can wrap an already isolated mixed-direction name in another pair of isolates.
    let spokenLabel = header.label
      .replacingOccurrences(of: "\u{2068}\u{2068}", with: "\u{2068}")
      .replacingOccurrences(of: "\u{2069}\u{2069}", with: "\u{2069}")
    XCTAssertEqual(spokenLabel, label)
    XCTAssertTrue(header.isHittable)
    let gap = control.frame.minY - header.frame.maxY
    XCTAssertGreaterThanOrEqual(gap, 0)
    XCTAssertLessThanOrEqual(gap, 24)
    XCTAssertFalse(app.buttons.matching(identifier: "session.context").firstMatch.exists)
    return header
  }

  @MainActor
  private func openSession(named name: String, in title: String) {
    replaceText(in: field("Name prefix"), with: name)
    tapSheetAction("Open", in: title)
    app.navigationBars[title].waitGone()
    text(name).waitOrFail()
  }
}
