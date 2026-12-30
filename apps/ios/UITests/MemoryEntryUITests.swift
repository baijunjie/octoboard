import XCTest

final class MemoryEntryUITests: UITestCase {
  @MainActor
  func testCancelingDetailDeletionKeepsTheEntryAndConfirmingReturnsToTheList() {
    launch(["-demoDevice", "0", "-demoSheet", "workspaceMemory"])
    let row = button(startingWith: "How the user likes replies to be written").waitOrFail()
    row.tap()
    let content = text("Short sentences.").waitOrFail()

    tap("Delete")
    let confirmation = app.sheets["Delete entry"].waitOrFail()
    let cancel = button("Cancel")
    if cancel.exists {
      cancel.tap()
    } else {
      let dismissRegion = app.otherElements["PopoverDismissRegion"].waitOrFail()
      dismissRegion.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.1)).tap()
    }
    confirmation.waitGone()
    content.waitOrFail()

    tap("Delete")
    confirmation.waitOrFail()
    confirmation.buttons["Delete"].waitOrFail().tap()
    app.navigationBars["Workspace memory"].waitOrFail()
    content.waitGone()
    row.waitGone()
    text("1 of 200 entries").waitOrFail()
  }
}
