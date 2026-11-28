import XCTest

/// A notice's surface keeps the touches on it, between and beside its words and its close button, from the page behind.
final class NoticeTouchUITests: UITestCase {
  /// A notice goes by itself after five seconds, which each tap starts over, so the first comes at once.
  @MainActor
  func testATapOnANoticesSurfaceLeavesTheListBehindAlone() throws {
    try XCTSkipIf(usesHomeColumns, "The panel's list need not lie behind the notice in the iPad's columns.")
    let message = "Your changes have been kept in the working copy. Review them before switching branches."
    launchDetail(["-demoDevice", "0", "-demoPanel", "files", "-demoFilesMode", "git", "-demoNotice", message])
    // The list fills in after the notice is up.
    button(startingWith: "Untracked, ").waitOrFail()
    let notice = text(message)
    let words = notice.frame
    let close = button("Close").frame
    let list = app.collectionViews.containing(NSPredicate(format: "label == %@", "Branch")).firstMatch
    let controls = buttons(in: try list.snapshot())

    for (place, x) in [("beside the message", words.minX - 6), ("below Close", close.midX)] {
      let heights = stride(from: words.maxY - 2, to: close.maxY, by: -2)
      let (y, covered) = try XCTUnwrap(
        heights.lazy.compactMap { y in
          controls.first { $0.frame.insetBy(dx: 0, dy: 2).contains(CGPoint(x: x, y: y)) }.map { (y, $0) }
        }.first, "No control of the list lies behind the notice \(place)")
      let control = button(covered.label)
      let value = covered.value as? String
      app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y)).tap()
      holds("The tap \(place) did not stay on the notice, over \(covered.label)", for: 1) {
        notice.exists && control.exists && control.value as? String == value
      }
      XCTAssertTrue(button("Branch").isHittable)
    }
  }

  /// The words can be selected, which must not keep a hold on them from pausing the timer. A pause cut short starts the
  /// five seconds over, so the hold outlasts them by enough to show it.
  @MainActor
  func testHoldingANoticesWordsPastItsTimeKeepsIt() {
    let message = "Your changes have been kept in the working copy. Review them before switching branches."
    launchDetail(["-demoDevice", "0", "-demoNotice", message])
    let notice = text(message).waitOrFail()
    notice.press(forDuration: 8)
    XCTAssertTrue(notice.exists)
    notice.waitGone()
  }

  @MainActor
  private func buttons(in element: any XCUIElementSnapshot) -> [any XCUIElementSnapshot] {
    (element.elementType == .button ? [element] : []) + element.children.flatMap { buttons(in: $0) }
  }
}
