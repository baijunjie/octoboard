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
    tap("Add remote daemon")
    tap("Enter manually")
    replaceText(in: field("Same as the host"), with: "Scratch")
    replaceText(in: field("Host"), with: "127.0.0.1")
    replaceText(in: field("SSH port"), with: port)
    replaceText(in: field("User"), with: "dev")
    tap("Add")
    button(startingWith: "Scratch,").waitOrFail()

    // The password is asked first, as the desktop window asks it, but goes to the host only once its key is
    // confirmed; declining the key leaves the device unconnected, saying why.
    tap("Connect to \(isolated("Scratch"))")
    enterPassword()
    let hostKey = app.alerts["Confirm the host key"]
    hostKey.waitOrFail(20)
    XCTAssertTrue(
      hostKey.staticTexts.matching(NSPredicate(format: "label CONTAINS 'SHA256:'")).firstMatch.exists,
      "The host key prompt shows no fingerprint")
    hostKey.buttons["Cancel"].tap()
    text("The host key was not confirmed").waitOrFail()

    // Connecting again asks for the host key at once: the link holds the password given, for its reconnections.
    // Confirming the key signs in, finds no daemon running and offers to start one.
    tap("Connect to \(isolated("Scratch"))")
    let confirm = app.alerts["Confirm the host key"]
    confirm.waitOrFail(20)
    XCTAssertFalse(app.navigationBars["Enter password"].exists, "The password was asked again")
    confirm.buttons["Connect"].tap()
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
