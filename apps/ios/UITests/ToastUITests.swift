import XCTest

final class ToastUITests: UITestCase {
  @MainActor
  private func openChanges(_ extra: [String] = []) {
    launchDetail(
      ["-demoDevice", "0", "-demoPanel", "files", "-demoFilesMode", "git"] + extra)
  }

  @MainActor
  func testCopyDoesNotBlockTheFilesSegment() {
    openChanges(["-demoClipboard", "YES"])
    let copy = button("Copy branch name").waitOrFail()
    let files = app.segmentedControls.buttons["Files"].firstMatch.waitOrFail()
    copy.doubleTap()
    let confirmation = text("Copied").waitOrFail()
    XCTAssertEqual(app.staticTexts.matching(identifier: "Copied").count, 1)
    XCTAssertGreaterThan(confirmation.frame.minY, copy.frame.maxY)
    files.tap()
    button("Sources").waitOrFail()
    confirmation.waitGone()
  }

  @MainActor
  func testClosingASessionNoticeLeavesTheBranchPickerAvailable() {
    let message = "Your changes have been kept in the working copy. Review them before switching branches."
    openChanges(["-demoNotice", message])
    let notice = text(message).waitOrFail()
    // Hold the material beside the message past the five-second timer without selecting its text, and long enough to
    // outlast the timer started over by a pause cut short.
    notice.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5)).withOffset(CGVector(dx: -6, dy: 0))
      .press(forDuration: 8)
    XCTAssertTrue(notice.exists)
    tap("Close")
    text(message).waitGone()
    XCTAssertTrue(button("Branch").waitOrFail().isHittable)
  }
}
