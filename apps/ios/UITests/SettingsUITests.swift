import XCTest

/// Settings: a switch the daemon holds and a setting the app holds, written and read back; the raised hand's
/// notification and badge from a device that is not the one shown; the configuration import's review and result; the
/// daemon restart's confirmation.
final class SettingsUITests: UITestCase {
  @MainActor
  private func daemonSwitch(_ label: String) -> XCUIElement {
    app.switches.matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
  }

  /// The switch shows what the daemon holds after the write, and still does when Settings is opened again.
  @MainActor
  func testDaemonSwitchIsWrittenAndReadBack() {
    launch(["-demoDevice", "0", "-demoSheet", "settings:general"])
    let resume = daemonSwitch("Resume sessions on start")
    resume.waitOrFail()
    XCTAssertEqual(resume.value as? String, "0")
    resume.switches.firstMatch.exists ? resume.switches.firstMatch.tap() : resume.tap()
    eventually("The switch did not turn on") { resume.value as? String == "1" }
    text(containing: "The app resumes every interrupted session").waitOrFail()

    app.navigationBars.buttons["Settings"].tap()
    tap("Close")
    showSidebar()
    tap("Settings")
    tap("General")
    eventually("The switch did not read back on") {
      self.daemonSwitch("Resume sessions on start").value as? String == "1"
    }
  }

  /// A setting the app holds is kept across launches.
  @MainActor
  func testAppHeldSettingIsKeptAcrossLaunches() {
    launch(["-demoDevice", "0", "-demoSheet", "settings:appearance"])
    XCTAssertTrue(button("System").waitOrFail().isSelected)
    tap("Dark")
    eventually("The theme did not change") { self.button("Dark").isSelected }

    app.terminate()
    launch(["-demoDevice", "0", "-demoSheet", "settings:appearance"], reset: false)
    button("Dark").waitOrFail()
    XCTAssertTrue(button("Dark").isSelected, "The theme was not kept")
  }

  /// A session that starts waiting on a connected device other than the one shown raises a notification naming that
  /// device, tapping which shows the session, and the app icon's badge counts the waiting sessions across devices.
  @MainActor
  func testWaitingSessionOnAnotherDeviceNotifiesAndBadges() {
    // Permission is asked for only on the user's action: the Notifications row's Enable, which a simulator that
    // already answered does not offer. The wait comes once there has been time to allow it.
    launch(["-demoDevice", "1", "-demoSheet", "settings:notifications", "-demoWaitAfter", "20"])
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    if button("Enable").waitForExistence(timeout: 5) {
      button("Enable").tap()
      eventually("The system did not ask for permission") { self.allowSystemAlert() }
    }
    // Settings opened at the section: back to its list, whose bar has Close.
    app.navigationBars["Notifications"].buttons["Settings"].waitOrFail().tap()
    tap("Close")
    text("No session selected").waitOrFail()
    // The banner shows for a few seconds only.
    let banner = springboard.descendants(matching: .any)
      .matching(NSPredicate(format: "label CONTAINS 'Update the features page'")).firstMatch
    eventually("No notification was shown", timeout: 40) { banner.exists }
    XCTAssertTrue(banner.label.contains("MacBook Pro"), "The notification does not name the device: \(banner.label)")
    // Opening the notification shows the session on its device.
    banner.tap()
    // The banner goes as the app opens it, uncovering the bar under it.
    banner.waitGone(15)
    expectShown("Update the features page")

    XCUIDevice.shared.press(.home)
    // The first of its icons: the iPad shows the app in the Dock as well.
    let icon = springboard.icons["Octoboard"].firstMatch
    icon.waitOrFail()
    eventually("The badge does not count the two waiting sessions: \(icon.value ?? "")") {
      (icon.value as? String)?.contains("2") == true
    }
  }

  /// The import's review lists what the file holds; importing shows the result.
  @MainActor
  func testConfigurationImportReviewAndResult() {
    launch(["-demoDevice", "0", "-demoSheet", "settings:configuration", "-demoImport", "YES"])
    text(containing: "These are the contents of").waitOrFail()
    // The review's own Import, at the foot of the review, under the section's button of the same label.
    let imports = app.buttons.matching(NSPredicate(format: "label == 'Import'"))
    for _ in 0..<12 where imports.count < 2 { app.swipeUp() }
    imports.allElementsBoundByIndex.last?.tap()
    // The demo daemon's import creates everything it is given.
    text("Totals for consoles and projects").waitOrFail(20)
    XCTAssertTrue(text("Nothing failed").exists, "The import reports a failure")
  }

  /// Restarting the installed daemon asks first, naming what the restart interrupts.
  @MainActor
  func testDaemonRestartIsConfirmed() {
    launch(["-demoDevice", "0", "-demoSheet", "settings:updates", "-demoUpdate", "installed"])
    tap("Restart now", timeout: 15)
    let alert = app.alerts.firstMatch
    alert.waitOrFail()
    XCTAssertTrue(
      alert.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Implement state sync'")).firstMatch.exists,
      "The confirmation does not name the session the restart interrupts")
    alert.buttons["Restart"].tap()
    alert.waitGone()
  }
}

/// A failure whose remedy is Settings opens one Settings, as the desktop does: drawn over a dialog that stays open, so
/// closing Settings returns to the dialog with what was typed in it; in the place of a dialog with nothing left to try
/// (an account switch batch with failures); and, for a failure inside Settings, by steering that Settings to Agent
/// accounts (with Add agent in front where the remedy asks for it), from a sheet or straight from a page, with what the
/// page still queued said once, over Settings, after Add agent closes.
final class DialogRemedyUITests: UITestCase {
  @MainActor
  func testSettingsOpensOverTheDialogAndKeepsItsInput() {
    launch(["-demoDevice", "0", "-demoSheet", "newConsole", "-demoRefuse", "account_disabled"])
    let name = field("Name").waitOrFail()
    name.tap()
    name.typeText("Kept draft")
    tap("Create")
    // The refusal's alert offers Settings at Agent accounts.
    tap("Manage accounts")
    let accounts = app.navigationBars["Agent accounts"].waitOrFail()
    accounts.buttons["Settings"].tap()
    tap("Close")
    // Back on the dialog, its input intact.
    app.navigationBars["New console"].waitOrFail()
    XCTAssertEqual(field("Name").waitOrFail().value as? String, "Kept draft")
  }

  @MainActor
  func testSettingsTakesThePlaceOfADialogWithNothingLeftToTry() {
    launch(["-demoDevice", "0", "-demoSheet", "switchAccount", "-demoRefuse", "account_disabled"])
    app.navigationBars["Switch account"].waitOrFail()
    tap("Switch")
    // The batch is done with a failure: the alert's remedy closes the dialog and opens Settings in its place.
    tap("Manage accounts")
    let accounts = app.navigationBars["Agent accounts"].waitOrFail()
    accounts.buttons["Settings"].tap()
    tap("Close")
    app.navigationBars["Settings"].waitGone()
    XCTAssertFalse(app.navigationBars["Switch account"].exists)
  }

  /// A refusal inside Settings whose remedy is Settings at Agent accounts steers the one Settings there, closing the
  /// dialog and the page it was opened from, so Close leaves the device's screen with no other Settings under it.
  @MainActor
  func testAFailureInsideSettingsSteersTheOneSettings() {
    addAccountRefused("unknown_account", remedy: "Manage accounts")
    app.navigationBars["Agent accounts"].waitOrFail()
    XCTAssertFalse(app.navigationBars["Add account"].exists)
    closeSettingsToTheDevice()
  }

  @MainActor
  func testAnAddAgentRemedyInsideSettingsOpensAddAgentInTheOneSettings() {
    addAccountRefused("agent_not_added", remedy: "Add agent")
    app.navigationBars["Add agent"].waitOrFail().buttons["Close"].tap()
    app.navigationBars["Agent accounts"].waitOrFail()
    closeSettingsToTheDevice()
  }

  /// A refusal straight on a page of Settings (a trusted folder's removal) replaces the page at once, and Add agent
  /// opens over Agent accounts, not lost to the alert still closing.
  @MainActor
  func testAnAddAgentRemedyOnAPageOfSettingsOpensAddAgent() {
    launch(["-demoDevice", "0", "-demoSheet", "settings:trustedFolders", "-demoRefuse", "agent_not_added"])
    app.navigationBars["Trusted folders"].waitOrFail()
    tap("Remove trusted folder \(isolated("/Users/demo/Code/octoboard"))")
    tap("Remove")
    tap("Add agent")
    app.navigationBars["Add agent"].waitOrFail().buttons["Close"].tap()
    app.navigationBars["Agent accounts"].waitOrFail()
    XCTAssertFalse(app.navigationBars["Trusted folders"].exists)
    closeSettingsToTheDevice()
  }

  /// Two failures queued over Extensions, the first steering to Add agent: the second is not said over the page on its
  /// way out, nor over Settings before Add agent opens, but once, over Settings, after Add agent closes.
  @MainActor
  func testTheFailureAfterASteerIsSaidOnceOverSettings() {
    queuedFailuresThenSteer("page")
  }

  @MainActor
  func testTheFailureAfterASteerFromASheetIsSaidOnceOverSettings() {
    queuedFailuresThenSteer("sheet")
  }

  /// Three failures queued over Extensions, the first two steering to Add agent: the second, handed up to Settings, is
  /// pressed over Settings' own alert, and the third is still said once, after the second Add agent closes.
  @MainActor
  func testTheFailureAfterTwoSteersIsSaidOnceOverSettings() {
    queuedFailuresThenSteer("twice")
  }

  @MainActor
  private func queuedFailuresThenSteer(_ place: String) {
    launch(["-demoDevice", "0", "-demoSheet", "settings:extensions", "-demoQueuedFailures", place])
    let first = app.alerts["Could not update the plugin"]
    let again = app.alerts["Could not update the skill"]
    let last = app.alerts["Could not test the connection"]
    let addAgent = app.navigationBars["Add agent"]
    first.waitOrFail()
    XCTAssertEqual(
      app.navigationBars["Import"].exists, place == "sheet", "the first failure is not where it was queued")
    first.buttons["Add agent"].tap()
    // The failure queued next is the one that could be said over the page on its way out.
    let next = place == "twice" ? again : last
    next.staysAbsent(until: addAgent, "the next failure was said before Add agent opened")
    XCTAssertFalse(next.exists, "the next failure was said over Add agent")
    addAgent.buttons["Close"].tap()
    if place == "twice" {
      again.waitOrFail()
      again.buttons["Add agent"].tap()
      last.staysAbsent(until: addAgent, "the last failure was said before the second Add agent opened")
      XCTAssertFalse(last.exists, "the last failure was said over the second Add agent")
      addAgent.buttons["Close"].tap()
    }
    last.waitOrFail()
    XCTAssertTrue(app.navigationBars["Agent accounts"].exists)
    last.buttons["OK"].tap()
    last.waitGone()
    last.staysAbsent("the last failure was said again")
    XCTAssertFalse(first.exists, "the failure whose remedy was pressed was said again")
    XCTAssertFalse(again.exists, "the failure whose remedy was pressed was said again")
    closeSettingsToTheDevice()
  }

  /// Opens Claude's page in Settings, asks for a new account and presses the refusal's remedy.
  @MainActor
  private func addAccountRefused(_ code: String, remedy: String) {
    launch(["-demoDevice", "0", "-demoSheet", "settings:accounts", "-demoAccounts", "agent", "-demoRefuse", code])
    app.navigationBars["Claude Code"].waitOrFail()
    tap("Add account")
    let form = app.navigationBars["Add account"].waitOrFail()
    let name = field("Name").waitOrFail()
    name.tap()
    name.typeText("Spare")
    let directory = field("Config directory")
    directory.tap()
    directory.typeText("~/.claude-spare")
    form.buttons["Add"].tap()
    tap(remedy)
  }

  @MainActor
  private func closeSettingsToTheDevice() {
    app.navigationBars["Agent accounts"].buttons["Settings"].tap()
    tap("Close")
    app.navigationBars["Settings"].waitGone()
    XCTAssertFalse(app.navigationBars["Agent accounts"].exists)
  }
}
