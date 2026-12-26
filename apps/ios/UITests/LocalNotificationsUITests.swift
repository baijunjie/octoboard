import XCTest

final class LocalNotificationsUITests: UITestCase {
  @MainActor
  private var notificationLink: XCUIElement { app.buttons["local-notifications"].firstMatch }

  @MainActor
  private var permissionAlert: XCUIElement {
    XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
  }

  @MainActor
  func testMenusLeaveNotificationControlsInSettings() {
    launch(["-demoDevice", "0"])
    checkWorkspaceMenu()

    app.terminate()
    launchDetail(["-demoDevice", "0"])
    backToSessions()
    checkWorkspaceMenu()
  }

  @MainActor
  func testSettingsLinksToNotificationsWithoutADevice() {
    launch(demo: false)
    openSettings()
    XCTAssertEqual(notificationLink.waitOrFail().label, "Notifications")
    XCTAssertFalse(permissionAlert.exists)
    XCTAssertFalse(app.switches["app-lock"].exists)
    XCTAssertFalse(app.switches["local-notifications"].exists)
    app.buttons["app-language"].waitOrFail()
  }

  @MainActor
  func testPermissionDenialSettingsReturnAndRelaunch() throws {
    try XCTSkipUnless(
      ProcessInfo.processInfo.environment["OCTOBOARD_FRESH_NOTIFICATION_PERMISSION"] == "1",
      "Run before the first notification permission decision."
    )
    launch(demo: false)
    openSettings()
    XCTAssertFalse(permissionAlert.exists)
    notificationLink.waitOrFail().tap()
    permissionAlert.waitOrFail().buttons.firstMatch.waitOrFail().tap()
    returnFromSystemSettings()
    app.terminate()
    launch(demo: false, reset: false)
    openSettings()
    notificationLink.waitOrFail().tap()
    returnFromSystemSettings()
    XCTAssertFalse(permissionAlert.exists)
  }

  @MainActor
  private func returnFromSystemSettings() {
    let settings = XCUIApplication(bundleIdentifier: "com.apple.Preferences")
    XCTAssertTrue(settings.wait(for: .runningForeground, timeout: 12))
    app.activate()
    notificationLink.waitOrFail()
  }

  @MainActor
  func testSystemDeliveryAndIconBadge() throws {
    try XCTSkipUnless(
      ProcessInfo.processInfo.environment["OCTOBOARD_CHECK_NOTIFICATION_DELIVERY"] == "1",
      "Run with permission granted or undecided on a dedicated simulator."
    )
    let demo = ["-demoDevice", "0", "-demoNotificationRun", "YES"]
    launch(demo)
    openSettings()
    notificationLink.waitOrFail().tap()
    if permissionAlert.waitForExistence(timeout: 4) {
      let alert = permissionAlert
      alert.buttons.element(boundBy: alert.buttons.count - 1).waitOrFail().tap()
    }
    returnFromSystemSettings()
    expectHomeBadge(1)

    app.terminate()
    launch(demo, reset: false)
    let banners = expectation(description: "The waiting session and failed run each present a system banner")
    banners.expectedFulfillmentCount = 2
    let monitor = addUIInterruptionMonitor(withDescription: "Local notification banners") { element in
      if element.identifier == "NotificationShortLookView" { banners.fulfill() }
      return false
    }
    defer { removeUIInterruptionMonitor(monitor) }
    runDemoTask()
    wait(for: [banners], timeout: 10)
    expectHomeBadge(2)
  }

  @MainActor
  private func runDemoTask() {
    homeTab("Scheduled tasks").waitOrFail().tap()
    button(startingWith: "Dependency updates").waitOrFail().tap()
    button(startingWith: "Run now").waitOrFail().tap()
    if !usesHomeColumns { app.navigationBars["Dependency updates"].buttons["Scheduled tasks"].waitOrFail().tap() }
  }

  @MainActor
  private func expectHomeBadge(_ count: Int?) {
    XCUIDevice.shared.press(.home)
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let icon = springboard.icons["Octoboard"].firstMatch
    for _ in 0..<2 where !icon.exists { springboard.swipeLeft() }
    icon.waitOrFail()
    eventually("The app icon badge did not show the expected count") {
      let words = icon.label + " " + (icon.value as? String ?? "")
      if let count { return words.contains("\(count)") }
      return words.rangeOfCharacter(from: .decimalDigits) == nil
    }
    app.activate()
  }

  @MainActor
  private func checkWorkspaceMenu() {
    button("Actions for workspace \(isolated("Octoboard"))").waitOrFail().tap()
    button("Workspace settings").waitOrFail()
    XCTAssertFalse(button("Turn on notifications").exists)
    XCTAssertFalse(permissionAlert.exists)
  }

  @MainActor
  private func openSettings() {
    homeTab("Settings").waitOrFail().tap()
    if !usesHomeColumns { tap("General") }
    app.navigationBars["General"].waitOrFail()
  }
}
