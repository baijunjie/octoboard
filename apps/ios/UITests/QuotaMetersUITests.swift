import XCTest

final class QuotaMetersUITests: UITestCase {
  @MainActor
  func testPairedMetersAndModelHaveSeparateSpokenValues() {
    openUsage()
    let session = meter("Session", remaining: "82%")
    let weekly = meter("Weekly", remaining: "39%")
    let model = meter("\(isolated("Sonnet")) weekly", remaining: "66%")

    XCTAssertLessThanOrEqual(session.frame.maxY, weekly.frame.minY + 1)
    XCTAssertLessThanOrEqual(weekly.frame.maxY, model.frame.minY + 1)
    XCTAssertLessThan(weekly.frame.minY - session.frame.maxY, model.frame.minY - weekly.frame.maxY)
  }

  @MainActor
  func testAccessibilitySizeKeepsTheWeeklyMeterWithinTheScreen() throws {
    try requireLargeText()
    openUsage(largeTextArguments)
    let session = meter("Session", remaining: "82%")
    let weekly = meter("Weekly", remaining: "39%")
    XCTAssertGreaterThan(weekly.frame.height, 60)
    XCTAssertLessThanOrEqual(session.frame.maxY, weekly.frame.minY + 1)
    XCTAssertGreaterThanOrEqual(weekly.frame.minX, app.frame.minX)
    XCTAssertLessThanOrEqual(weekly.frame.maxX, app.frame.maxX)
  }

  @MainActor
  func testArabicMetersKeepTheirReadingOrder() {
    launch(["-demoDevice", "0", "-demoLanguage", "ar", "-AppleTextDirection", "YES"])
    homeTab("الأجهزة").waitOrFail().tap()
    button("device-actions-laptop").waitOrFail().tap()
    tap("الحسابات")
    app.navigationBars["الحسابات"].waitOrFail()
    let meters = app.descendants(matching: .any).matching(
      NSPredicate(format: "value CONTAINS %@", "يُعاد التعيين خلال"))
    let session = meters.matching(NSPredicate(format: "label == %@", "الجلسة")).firstMatch
    revealMeter(session)
    let weekly = meters.matching(NSPredicate(format: "label == %@", "أسبوعي")).firstMatch.waitOrFail()
    XCTAssertLessThanOrEqual(session.frame.maxY, weekly.frame.minY + 1)
    XCTAssertEqual(session.frame.maxX, weekly.frame.maxX, accuracy: 1)
  }

  @MainActor
  func testExhaustedAccountShowsUsageWithoutOfferingAReset() {
    openUsage()
    let tabs = app.segmentedControls["account-agents"]
    let target = tabs.buttons["Codex"].firstMatch.waitOrFail()
    target.tap()
    XCTAssertTrue(target.isSelected)
    _ = meter("Session", remaining: "0%")
    _ = meter("Weekly", remaining: "26%")
    XCTAssertFalse(button(startingWith: "Redeem reset").exists)
    XCTAssertFalse(button("Use reset").exists)
  }

  @MainActor
  private func openUsage(_ arguments: [String] = []) {
    launch(["-demoDevice", "0"] + arguments)
    homeTab("Devices").waitOrFail().tap()
    button("device-actions-laptop").waitOrFail().tap()
    tap("Accounts")
    app.navigationBars["Accounts"].waitOrFail()
  }

  @MainActor
  private func meter(_ label: String, remaining: String) -> XCUIElement {
    let matches = app.descendants(matching: .any).matching(
      NSPredicate(format: "label == %@ AND value BEGINSWITH %@", label, "\(remaining) remaining"))
    let meter = matches.firstMatch
    revealMeter(meter)
    XCTAssertEqual(matches.count, 1)
    XCTAssertTrue((meter.value as? String)?.contains("resets in") == true)
    return meter
  }

  @MainActor
  private func revealMeter(_ meter: XCUIElement) {
    let list = app.collectionViews.firstMatch.waitOrFail()
    for _ in 0..<8 where !meter.exists { list.swipeUp(velocity: .slow) }
    meter.waitOrFail()
    scroll(list, toShow: meter)
  }

}
