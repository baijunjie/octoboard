import XCTest

final class GitBranchPickerUITests: UITestCase {
  @MainActor
  func testBranchRowSelectsAndCopiesIndependently() {
    let branch = "feature/ios/improve-the-project-panel-layout-and-sidebar-navigation"
    let panel = ["-demoDevice", "0", "-demoPanel", "files", "-demoFilesMode", "git", "-demoClipboard", "YES"]
    launchDetail(panel + ["-demoSidebarBranch", branch])
    let picker = button("Branch").waitOrFail()
    eventually("The current branch should be selected") { picker.value as? String == branch }
    let copy = button("Copy branch name").waitOrFail()
    let pickerFrame = picker.frame
    let copyFrame = copy.frame
    XCTAssertFalse(picker.frame.intersects(copy.frame))
    picker.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.5)).tap()
    let current = button(startingWith: branch).waitOrFail()
    XCTAssertTrue(current.label.contains("9e8d7c6"))
    XCTAssertTrue(current.isSelected)
    let main = button(startingWith: "main").waitOrFail()
    XCTAssertTrue(main.label.contains("2b4d6f8"))
    XCTAssertFalse(main.isSelected)
    main.tap()
    eventually("The selected branch did not change") { picker.value as? String == "main" }
    copy.tap()
    text("Copied").waitOrFail()
    XCTAssertFalse(button(startingWith: branch).exists)
    XCTAssertEqual(picker.value as? String, "main")
    XCTAssertEqual(picker.frame.height, pickerFrame.height, accuracy: 0.5)

    launchDetail(panel + ["-demoUnborn", "YES", "-demoSidebarBranch", branch])
    let unborn = button("Branch").waitOrFail()
    eventually("The unborn branch should be visible") { unborn.value as? String == branch }
    XCTAssertFalse(unborn.isEnabled)
    // The row stays where it was: the panel lays it out itself while there is nothing to list.
    let unbornCopy = button("Copy branch name").waitOrFail()
    assertSame(unborn.frame, pickerFrame)
    assertSame(unbornCopy.frame, copyFrame)
    XCTAssertTrue(unbornCopy.isHittable)
  }

  private func assertSame(_ frame: CGRect, _ expected: CGRect, line: UInt = #line) {
    XCTAssertEqual(frame.minX, expected.minX, accuracy: 0.5, line: line)
    XCTAssertEqual(frame.minY, expected.minY, accuracy: 0.5, line: line)
    XCTAssertEqual(frame.width, expected.width, accuracy: 0.5, line: line)
    XCTAssertEqual(frame.height, expected.height, accuracy: 0.5, line: line)
  }
}
