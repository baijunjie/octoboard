import XCTest

final class MemoryEmptyUITests: UITestCase {
  @MainActor
  func testDeletingAMemoryEntryOnlyRemovesThatRowAfterConfirmation() {
    launch(["-demoDevice", "0", "-demoSheet", "workspaceMemory"])
    let entry = button(startingWith: "How the user likes replies to be written").waitOrFail()
    entry.swipeLeft()
    tap("Delete")
    text("Delete entry").waitOrFail()
    text(containing: "How the user likes replies to be written").waitOrFail()
    text("2 of 200 entries").waitOrFail()
    frontButton("Delete").tap()
    entry.waitGone()
    text("1 of 200 entries").waitOrFail()
  }

  @MainActor
  func testWorkspaceMemoryAddsFirstEntryAfterCancel() {
    let title = "Workspace memory"
    launch(["-demoDevice", "0", "-demoSheet", "workspaceMemory", "-demoEmptyMemory", "YES"])
    expectEmptyMemory(title, name: "Octoboard")

    tap("Add entry")
    let form = app.navigationBars["Add memory entry"].waitOrFail()
    form.buttons["BackButton"].waitOrFail().tap()
    expectEmptyMemory(title, name: "Octoboard")

    tap("Add entry")
    form.waitOrFail()
    replaceText(in: field("Summary"), with: "Reply preferences")
    let content = app.textFields["Content"].exists ? app.textFields["Content"] : app.textViews["Content"]
    replaceText(in: content, with: "Use short sentences.")
    tapSheetAction("Add", in: "Add memory entry")

    app.navigationBars[title].waitOrFail()
    button(startingWith: "Reply preferences").waitOrFail()
    text("1 of 200 entries").waitOrFail()
    XCTAssertFalse(text("No memory yet").exists)
    XCTAssertFalse(button("Add entry").exists)
  }

  @MainActor
  func testProjectMemoryOpensAndCancelsAdd() {
    let title = "Project memory"
    launch(["-demoDevice", "0", "-demoSheet", "projectMemory", "-demoEmptyMemory", "YES"] + largeTextArguments)
    expectEmptyMemory(title, name: "octoboard")

    tap("Add entry")
    let form = app.navigationBars["Add memory entry"].waitOrFail()
    form.buttons["BackButton"].waitOrFail().tap()
    expectEmptyMemory(title, name: "octoboard")

    tap("Close")
    app.navigationBars[title].waitGone()
  }

  @MainActor
  private func expectEmptyMemory(_ title: String, name: String) {
    let nav = app.navigationBars[title].waitOrFail()
    let heading = text("No memory yet").waitOrFail()
    let description = text(containing: isolated(name)).waitOrFail()
    let add = button("Add entry").waitOrFail()
    XCTAssertTrue(heading.isHittable)
    XCTAssertTrue(description.isHittable)
    XCTAssertTrue(add.isHittable)
    XCTAssertTrue(add.isEnabled)
    XCTAssertLessThanOrEqual(heading.frame.maxY, description.frame.minY)
    XCTAssertLessThanOrEqual(description.frame.maxY, add.frame.minY)
    XCTAssertTrue(nav.buttons["More"].exists)
    XCTAssertTrue(nav.buttons["Close"].exists)
    XCTAssertFalse(text("0 of 200 entries").exists)
  }
}
