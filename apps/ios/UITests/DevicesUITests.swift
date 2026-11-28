import XCTest

/// The device list and the screens of one device's connection.
final class DevicesUITests: UITestCase {
  /// Each device keeps where it was left, and the sidebar's Remote devices button leads back to the list.
  @MainActor
  func testSwitchesBetweenDevicesWithTheAppsOwnControls() {
    launch()
    button(startingWith: "MacBook Pro,").waitOrFail().tap()
    expectShown("Review the iOS sidebar")
    tap("Remote devices")
    button(startingWith: "Build server,").waitOrFail().tap()
    text("No session selected").waitOrFail()
    showSidebar()
    XCTAssertEqual(shownConsole(), "Infrastructure")
    tap("Remote devices")
    button(startingWith: "MacBook Pro,").waitOrFail().tap()
    expectShown("Review the iOS sidebar")
  }

  /// A device entered by hand is saved, edited and removed from the list's own form, swipe actions and confirmation.
  @MainActor
  func testAddsEditsAndRemovesADevice() {
    launch(demo: false)
    tap("Add remote daemon")
    tap("Enter manually")
    app.navigationBars["Add remote daemon"].waitOrFail()
    // Saving with nothing entered names what is missing.
    tap("Add")
    text("Enter the host.").waitOrFail()
    text("Enter the user.").waitOrFail()
    replaceText(in: field("Same as the host"), with: "Studio")
    replaceText(in: field("Host"), with: "studio.local")
    replaceText(in: field("User"), with: "dev")
    tap("Add")
    let row = button(startingWith: "Studio,")
    row.waitOrFail()
    text("dev@studio.local").waitOrFail()

    row.swipeLeft()
    tap("Edit")
    app.navigationBars["Edit remote daemon"].waitOrFail()
    XCTAssertEqual(field("Host").value as? String, "studio.local")
    replaceText(in: field("Same as the host"), with: "Studio Mac")
    replaceText(in: field("SSH port"), with: "2222")
    tap("Save")
    button(startingWith: "Studio Mac,").waitOrFail()

    button(startingWith: "Studio Mac,").swipeLeft()
    tap("Remove")
    text(containing: "Studio Mac").waitOrFail()
    // The confirmation's own Remove, not the swipe action's.
    app.buttons.matching(NSPredicate(format: "label == 'Remove'")).allElementsBoundByIndex.last?.tap()
    button(startingWith: "Studio Mac,").waitGone()
  }

  /// The system's Paste button fills the details from the clipboard, with no paste prompt, and they fill the form.
  @MainActor
  func testPastesConnectionDetailsFromTheClipboard() {
    UIPasteboard.general.string = "octoboard+ssh://ops@build.example:2200?name=Build"
    launch(demo: false)
    // The empty list's own button.
    tap("Paste connection details")
    app.navigationBars["Paste connection details"].waitOrFail()
    let details = app.textFields.firstMatch
    let paste = button("Paste")
    paste.waitOrFail()
    eventually("The Paste button stays disabled with details on the clipboard") { paste.isEnabled }
    paste.tap()
    eventually("The clipboard's details were not pasted") {
      (details.value as? String)?.hasPrefix("octoboard+ssh://ops@") == true
    }
    tap("Continue")
    app.navigationBars["Add remote daemon"].waitOrFail()
    XCTAssertEqual(field("Host").value as? String, "build.example")
    XCTAssertEqual(field("SSH port").value as? String, "2200")
  }

  /// Without a camera the scanner offers pasting the details or entering them by hand; pasted details fill the form,
  /// and text that is not a connection link is refused with a message.
  @MainActor
  func testScannerFallsBackToPasteAndManualEntry() {
    launch(demo: false)
    tap("Add remote daemon")
    tap("Scan QR code")
    text("QR scanning is not available").waitOrFail()
    // The scanner's own button, over the empty list's of the same label.
    frontButton("Paste connection details").tap()
    app.navigationBars["Paste connection details"].waitOrFail()
    // The details field, found by its placeholder only while it is empty.
    let details = app.textFields.firstMatch
    replaceText(in: details, with: "not a link")
    tap("Continue")
    text(containing: "These are not connection details.").waitOrFail()
    replaceText(in: details, with: "octoboard+ssh://dev@studio.local:2222?name=Studio")
    tap("Continue")
    app.navigationBars["Add remote daemon"].waitOrFail()
    XCTAssertEqual(field("Host").value as? String, "studio.local")
    XCTAssertEqual(field("SSH port").value as? String, "2222")
    XCTAssertEqual(field("User").value as? String, "dev")
    tap("Cancel")

    // The empty list's own button this time.
    tap("Scan QR code")
    text("QR scanning is not available").waitOrFail()
    frontButton("Enter manually").tap()
    app.navigationBars["Add remote daemon"].waitOrFail()
    XCTAssertEqual(field("SSH port").value as? String, "22")
    tap("Cancel")
  }

  /// Clean up before uninstalling, from the Remote devices list: the row counts what is in effect, Remove all asks first
  /// with the count and the word to type, the result takes the confirmation's place, and the row then has nothing left.
  /// The item is a private key of a device no longer saved, which the clean-up removes from the keychain alone.
  @MainActor
  func testCleansUpBeforeUninstalling() {
    launch(["-strayDeviceKey", "YES"], demo: false)
    tap("Clean up before uninstalling")
    app.navigationBars["Clean up before uninstalling"].waitOrFail()
    text(containing: "1 item in effect").waitOrFail()
    tap("Remove all")
    app.navigationBars["Remove all before uninstalling"].waitOrFail()
    text(containing: "1 item will be removed").waitOrFail()
    let confirm = app.navigationBars["Remove all before uninstalling"].buttons["Remove all"]
    XCTAssertFalse(confirm.isEnabled, "Remove all works before the word is typed")
    replaceText(in: field("Type \(isolated("REMOVE")) to confirm"), with: "REMOVE")
    tapSheetAction("Remove all", in: "Remove all before uninstalling")
    let result = app.navigationBars["Result of the cleanup"]
    result.waitOrFail(20)
    app.navigationBars["Remove all before uninstalling"].waitGone()
    text(containing: "Everything was removed.").waitOrFail()
    result.buttons["Close"].tap()
    result.waitGone()
    text(containing: "Nothing to remove.").waitOrFail()
  }

  /// A device that failed to connect says why in its row, and Details shows the whole message.
  @MainActor
  func testDetailsShowTheConnectionFailure() {
    launch(["-demoConnection", "disconnected"])
    text("Could not sign in").waitOrFail()
    tap("Details")
    let alert = app.alerts["Could not sign in"]
    alert.waitOrFail()
    XCTAssertTrue(
      alert.staticTexts.matching(NSPredicate(format: "label CONTAINS 'did not accept the sign-in'")).firstMatch.exists)
    alert.buttons["OK"].tap()
    alert.waitGone()
  }

  /// A daemon of another protocol generation is named in the row and explained when opened.
  @MainActor
  func testGenerationMismatchIsShown() {
    launch(["-demoConnection", "incompatible"])
    text("Versions do not match").waitOrFail()
    button(startingWith: "MacBook Pro,").tap()
    text("The app and its daemon are different versions").waitOrFail()
    text(containing: "Daemon version: \(isolated("0.9.0"))").waitOrFail()
    tap("Remote devices")
    app.navigationBars["Remote devices"].waitOrFail()
  }
}
