import XCTest

final class ViewerQuoteUITests: UITestCase {
  @MainActor
  private func action(_ name: String) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", name)).firstMatch
  }

  @MainActor
  func testQuoteIntoDraft() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
    launchDetail(["-demoDevice", "0", "-demoOpenFile", ".editorconfig"])
    let draft = app.textViews["Message to the session"]
    draft.waitOrFail().tap()
    draft.typeText("Keep this draft")
    tap("More")
    choosePanel("Files")
    app.navigationBars[".editorconfig"].waitOrFail()
    let source = app.textViews.firstMatch.waitOrFail()
    source.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 42, dy: 16)).press(forDuration: 1)
    action("Quote").waitOrFail()
    source.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.65)).tap()
    action("Quote").waitGone()
    source.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 42, dy: 16)).press(forDuration: 1)
    action("Select all").waitOrFail().tap()
    if !action("Quote").waitForExistence(timeout: 1) {
      source.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 42, dy: 16)).tap()
    }
    action("Quote").waitOrFail().tap()
    draft.waitOrFail()
    app.keyboards.firstMatch.waitOrFail()
    XCTAssertEqual(
      draft.value as? String, "Keep this draft\n> root = true\n>\n> [*]\n> indent_style = space\n> indent_size = 2\n")
    eventually("The quoted draft is visible") {
      let hide = self.button("Hide keyboard")
      return draft.isHittable && hide.exists && hide.frame.maxY <= self.app.keyboards.firstMatch.frame.minY
    }
  }

  @MainActor
  func testNoTarget() {
    launch(["-demoDevice", "0", "-demoOpenFile", ".editorconfig"])
    let projectRow = button("project-fold-p-octoboard")
    scrollSidebar(to: projectRow)
    menu(on: projectRow)
    tapMenuItem("Open panel")
    tapMenuItem("Files")
    app.navigationBars[".editorconfig"].waitOrFail()
    let source = app.textViews.firstMatch.waitOrFail()
    source.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 42, dy: 16)).press(forDuration: 1)
    action("Copy").waitOrFail()
    // Copy is not tapped: it is the text view's own, which writes the system's clipboard, and the Simulator shares that
    // with the Mac it runs on.
    XCTAssertFalse(action("Quote").exists)
  }

  @MainActor
  func testMarkdown() {
    launchDetail([
      "-demoDevice", "0", "-demoPanel", "files", "-demoOpenFile", "docs/guide.md",
    ])
    let item = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Watch the agent work'"))
      .firstMatch
    item.waitOrFail().press(forDuration: 1)
    action("Quote").waitOrFail().tap()
    app.keyboards.firstMatch.waitOrFail()
  }

  @MainActor
  func testSearchPreview() {
    launchDetail(["-demoDevice", "0", "-demoPanel", "files"])
    tap("Find in files")
    let query = app.searchFields.firstMatch.exists ? app.searchFields.firstMatch : field("Search file contents")
    replaceText(in: query, with: "SidebarView")
    app.typeText("\n")
    app.buttons.matching(NSPredicate(format: "label CONTAINS ', line '")).firstMatch.waitOrFail().tap()
    let source = app.textViews.firstMatch.waitOrFail()
    source.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 50, dy: 16)).press(forDuration: 1)
    action("Quote").waitOrFail().tap()
    app.textViews["Message to the session"].waitOrFail()
    app.keyboards.firstMatch.waitOrFail()
  }

  @MainActor
  func testPatch() {
    launchDetail(["-demoDevice", "0", "-demoPanel", "files", "-demoFilesMode", "git"])
    tap("M, SidebarView.swift, \(isolated("Sources/Sidebar")), +2, −2")
    app.navigationBars["SidebarView.swift"].waitOrFail()
    let line = app.textViews.firstMatch.waitOrFail()
    line.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5)).press(forDuration: 1)
    action("Quote").waitOrFail().tap()
    app.textViews["Message to the session"].waitOrFail()
    app.keyboards.firstMatch.waitOrFail()
  }
}
