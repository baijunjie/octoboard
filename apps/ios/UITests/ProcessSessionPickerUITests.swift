import XCTest

final class ProcessSessionPickerUITests: UITestCase {
  private let panel = ["-demoDevice", "0", "-demoPanel", "processes"]

  @MainActor
  func testLongSessionNameAndRowEdges() {
    let title = "oneqr-parking-pre-payment-integration-and-checkout-regression"
    launchDetail(panel + ["-demoChangeSessionTitle", title])
    let picker = button("Filter by session").waitOrFail()
    text("node scripts/watch-gallery.mjs").waitOrFail()
    XCTAssertEqual(picker.value as? String, title)
    let longHeight = picker.frame.height
    XCTAssertGreaterThanOrEqual(longHeight, 44)
    let row = app.cells.containing(.button, identifier: "Filter by session").firstMatch.waitOrFail()
    XCTAssertEqual(picker.frame.width, row.frame.width, accuracy: 1)
    picker.coordinate(withNormalizedOffset: CGVector(dx: 0.03, dy: 0.5)).tap()
    tapMenuItem("Lead the navigation milestone")
    text("No processes").waitOrFail()
    XCTAssertEqual(picker.value as? String, "Lead the navigation milestone")
    picker.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
    tapMenuItem("All sessions")
    text("node scripts/watch-gallery.mjs").waitOrFail()
    XCTAssertEqual(picker.value as? String, "All sessions")
    XCTAssertEqual(picker.frame.height, longHeight, accuracy: 0.5)
  }

  @MainActor
  func testWorkspaceHasNoSessionFilter() {
    launchDetail(panel + ["-demoSession", "s-coord"])
    text("tail -f /var/log/octoboard/daemon.log").waitOrFail()
    XCTAssertFalse(button("Filter by session").exists)
  }
}
