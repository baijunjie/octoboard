import XCTest

final class ProjectFormUITests: UITestCase {
  @MainActor
  func testRemovalExplainsFolderChoice() {
    launch(["-demoDevice", "0", "-demoSheet", "removeProject"])
    let kept = text(containing: "Files on disk are kept")
    let moved = text(containing: "its folder is moved to the Trash")
    let toggle = app.switches["Also move the project folder to the host's trash"].firstMatch
    kept.waitOrFail()
    text("The project \(isolated("octoboard")) will be removed.").waitOrFail()
    app.navigationBars["Remove project"].buttons["End and remove"].waitOrFail()
    raiseSheet("Remove project")
    let rows = app.descendants(matching: .any).matching(
      NSPredicate(format: "elementType != %d", XCUIElement.ElementType.button.rawValue))
    let waiting = rows["Review the iOS sidebar, Claude Code, Waiting for you"].firstMatch.waitOrFail()
    let working = rows["Implement state sync, Codex, Working"].firstMatch.waitOrFail()
    XCTAssertLessThan(waiting.frame.maxY, working.frame.minY)
    toggle.waitOrFail()
    var control: XCUICoordinate { toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)) }
    control.tap()
    moved.waitOrFail()
    XCTAssertFalse(kept.exists)
    text(containing: "including anything not committed to Git").waitOrFail()
    control.tap()
    kept.waitOrFail()
    XCTAssertFalse(moved.exists)
    tapSheetAction("Cancel", in: "Remove project")
    kept.waitGone()
  }

  @MainActor
  func testEditingAProjectDescriptionCanReachTheLastLine() {
    launch(["-demoDevice", "0", "-demoSheet", "editProject"])
    let dialog = "Project settings"
    let editor = app.descendants(matching: .any)
      .matching(
        NSPredicate(
          format: "label == %@ AND (elementType == %d OR elementType == %d)",
          "Description", XCUIElement.ElementType.textView.rawValue, XCUIElement.ElementType.textField.rawValue)
      )
      .firstMatch
    let footer = text("Agent sessions read this description.")
    app.navigationBars[dialog].waitOrFail()
    text("Name").waitOrFail()
    text("Description").waitOrFail()
    XCTAssertEqual(editor.waitOrFail().value as? String, "Describe the project")
    XCTAssertEqual(editor.placeholderValue, "Describe the project")
    let compactHeight = editor.frame.height
    let description = (1...10).map { "Line \($0)" }.joined(separator: "\n")
    editor.tap()
    editor.typeText(description)
    XCTAssertEqual(editor.value as? String, description)
    XCTAssertGreaterThan(editor.frame.height, compactHeight * 4)

    let form = app.collectionViews.containing(.staticText, identifier: "Description").firstMatch
    scroll(form, toShow: footer)
    XCTAssertLessThanOrEqual(editor.frame.maxY, footer.waitOrFail().frame.minY)
    let lastLine = app.coordinate(withNormalizedOffset: .zero).withOffset(
      CGVector(dx: editor.frame.midX, dy: editor.frame.maxY - 10))
    lastLine.tap()
    editor.typeText(" ends here")
    XCTAssertEqual(editor.value as? String, description + " ends here")
    tapSheetAction("Save", in: dialog)
    app.navigationBars[dialog].waitGone()
  }
}
