import XCTest

/// The prompts of a first connection to a real SSH server: the password, the host key to confirm before the password is
/// sent, and the offer to start a daemon that is not running. They need a server on the Mac that the simulator reaches
/// at 127.0.0.1: an SSH endpoint that accepts the password `secret` for any user and runs commands under a scratch home
/// whose `.local/bin/octoboardd` has no daemon running. Its port comes from `OCTOBOARD_E2E_PORT` in the test runner's
/// environment (`TEST_RUNNER_OCTOBOARD_E2E_PORT` when running `test:ui`); without it the test is skipped.
final class RemoteDeviceUITests: UITestCase {
  @MainActor
  func testFirstConnectionConfirmsTheHostKeyAndOffersToStartTheDaemon() throws {
    guard let port = ProcessInfo.processInfo.environment["OCTOBOARD_E2E_PORT"], !port.isEmpty else {
      throw XCTSkip("Set TEST_RUNNER_OCTOBOARD_E2E_PORT to a scratch SSH server's port to run this test.")
    }
    launch(demo: false)
    tap("Add remote device")
    tap("SSH link")
    replaceText(in: field("Same as the host"), with: "Scratch")
    replaceText(in: field("Host"), with: "127.0.0.1")
    replaceText(in: field("SSH port"), with: port)
    replaceText(in: field("User"), with: "dev")
    tap("Add")
    let scratch = button(startingWith: "Scratch,")

    // The password is asked first, as the desktop window asks it, but goes to the host only once its key is
    // confirmed; declining the key leaves the device unconnected, saying why.
    enterPassword()
    let hostKey = app.navigationBars["Confirm the host key"]
    hostKey.waitOrFail(20)
    XCTAssertTrue(
      app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'SHA256:'")).firstMatch.exists,
      "The host key prompt shows no fingerprint")
    // Learn more opens the details in place and answers nothing.
    app.buttons["Learn more"].tap()
    app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'ssh-keygen -lf'")).firstMatch.waitOrFail()
    XCTAssertTrue(hostKey.exists, "Opening Learn more answered the host key question")
    tapSheetAction("Cancel", in: "Confirm the host key")
    text("The host key was not confirmed").waitOrFail()
    XCTAssertFalse(app.alerts.firstMatch.exists)
    XCTAssertTrue(homeTab("Devices").isSelected)

    // Connecting again asks for the host key at once: the link holds the password given, for its reconnections.
    // Confirming the key signs in, finds no daemon running and offers to start one.
    scratch.waitOrFail().tap()
    let confirm = app.navigationBars["Confirm the host key"]
    confirm.waitOrFail(20)
    XCTAssertFalse(app.navigationBars["Enter password"].exists, "The password was asked again")
    tapSheetAction("Connect", in: "Confirm the host key")
    let start = app.alerts["Start the daemon"]
    start.waitOrFail(30)
    XCTAssertTrue(
      start.staticTexts.matching(NSPredicate(format: "label CONTAINS 'No daemon is running on'")).firstMatch.exists)
    start.buttons["Cancel"].tap()
    start.waitGone()
  }

  @MainActor
  private func enterPassword() {
    app.navigationBars["Enter password"].waitOrFail(20)
    let password = app.secureTextFields.firstMatch
    password.waitOrFail().tap()
    password.typeText("secret")
    frontButton("Connect").tap()
  }
}
