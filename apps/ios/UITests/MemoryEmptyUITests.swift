import XCTest

final class MemoryEmptyUITests: UITestCase {
  @MainActor
  func testDeletingAMemoryEntryOnlyRemovesThatRowAfterConfirmation() {
    launch(["-demoDevice", "0", "-demoSheet", "consoleMemory"])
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
  func testConsoleMemoryAddsFirstEntryAfterCancel() {
    let title = "Console memory"
    let message = "Save information for future console sessions in \(isolated("Octoboard"))."
    launch(["-demoDevice", "0", "-demoSheet", "consoleMemory", "-demoEmptyMemory", "YES"])
    expectEmptyMemory(title, message: message)
    XCTAssertFalse(text(containing: "read the list of entries when they start.").exists)

    tap("Add entry")
    let form = app.navigationBars["Add memory entry"].waitOrFail()
    form.buttons["BackButton"].waitOrFail().tap()
    expectEmptyMemory(title, message: message)

    tap("Add entry")
    form.waitOrFail()
    expectPrompts(content: "Write what console sessions should remember")
    replaceText(in: field("Summary"), with: "Reply preferences")
    let content = app.textFields["Content"].exists ? app.textFields["Content"] : app.textViews["Content"]
    replaceText(in: content, with: "Use short sentences.")
    tapSheetAction("Add", in: "Add memory entry")

    app.navigationBars[title].waitOrFail()
    button(startingWith: "Reply preferences").waitOrFail()
    text("1 of 200 entries").waitOrFail()
    XCTAssertFalse(text("No memory yet").exists)
    XCTAssertFalse(text(message).exists)
    XCTAssertFalse(button("Add entry").exists)
  }

  @MainActor
  func testProjectMemoryOpensAndCancelsAdd() {
    let title = "Project memory"
    let message = "Save what you want sessions in \(isolated("octoboard")) to remember."
    launch(["-demoDevice", "0", "-demoSheet", "projectMemory", "-demoEmptyMemory", "YES"] + largeTextArguments)
    expectEmptyMemory(title, message: message)
    XCTAssertFalse(text(containing: "share this memory.").exists)

    tap("Add entry")
    let form = app.navigationBars["Add memory entry"].waitOrFail()
    form.buttons["BackButton"].waitOrFail().tap()
    expectEmptyMemory(title, message: message)

    tap("Close")
    app.navigationBars[title].waitGone()
  }

  @MainActor
  func testProjectEntryShowsProjectMemoryPrompts() {
    launch(["-demoDevice", "0", "-demoSheet", "projectMemory", "-demoEmptyMemory", "YES"])
    tap("Add entry")
    app.navigationBars["Add memory entry"].waitOrFail()
    expectPrompts(content: "Write what you want project sessions to remember")
  }

  @MainActor
  private func expectPrompts(content: String) {
    XCTAssertEqual(field("Summary").waitOrFail().placeholderValue, "Summarize the entry in one sentence")
    let editor = app.textFields["Content"].exists ? app.textFields["Content"] : app.textViews["Content"]
    XCTAssertEqual(editor.waitOrFail().placeholderValue, content)
    text("Sessions use the summary to decide whether to read the full entry.").waitOrFail()
  }

  @MainActor
  private func expectEmptyMemory(_ title: String, message: String) {
    let nav = app.navigationBars[title].waitOrFail()
    let heading = text("No memory yet").waitOrFail()
    let description = text(message).waitOrFail()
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
