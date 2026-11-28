import XCTest

final class SessionColourUITests: UITestCase {
  @MainActor
  func testReopeningColourShowsBothChangesAndCancelKeepsTheLastChoice() {
    launch(["-demoDevice", "0"])
    openPalette()
    let choices = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "session-colour-"))
    XCTAssertEqual(choices.count, 16)
    XCTAssertFalse(swatch("blue").label.isEmpty)
    XCTAssertTrue(swatch("blue").isSelected)

    tap("session-colour-red")
    swatch("red").waitGone()
    openPalette()
    XCTAssertTrue(swatch("red").isSelected)
    XCTAssertFalse(swatch("blue").isSelected)

    tap("session-colour-gray")
    swatch("gray").waitGone()
    openPalette()
    XCTAssertTrue(swatch("gray").isSelected)
    XCTAssertFalse(swatch("red").isSelected)

    tapSheetAction("Cancel", in: "Colour")
    swatch("gray").waitGone()
    openPalette()
    XCTAssertTrue(swatch("gray").isSelected)
    tap("session-colour-gray")
    swatch("gray").waitGone()

    let child = button(startingWith: "Implement state sync,")
    scrollSidebar(to: child)
    XCTAssertTrue(child.label.contains("Bound to"))
    XCTAssertTrue(child.label.contains("Lead the navigation milestone"))
  }

  @MainActor
  func testRefusedColourKeepsSelectionInDarkAppearance() {
    launch(["-demoDevice", "0", "-demoRefuse", "request_failed"] + largeTextArguments)
    homeTab("Settings").waitOrFail().tap()
    tap("Appearance")
    button(startingWith: "Theme").waitOrFail().tap()
    tap("Dark")
    if !usesHomeColumns { app.navigationBars["Appearance"].buttons["Settings"].waitOrFail().tap() }
    homeTab("Sessions").waitOrFail().tap()

    openPalette()
    XCTAssertTrue(swatch("blue").isSelected)
    tap("session-colour-red")

    let alert = app.alerts["Could not change the colour"].waitOrFail()
    alert.buttons["OK"].waitOrFail().tap()
    alert.waitGone()
    openPalette()
    XCTAssertTrue(swatch("blue").isSelected)
    XCTAssertFalse(swatch("red").isSelected)
  }

  @MainActor
  private func swatch(_ colour: String) -> XCUIElement {
    button("session-colour-\(colour)")
  }

  @MainActor
  private func openPalette() {
    expectSessionList()
    let row = button(startingWith: "Coordinate the iOS app,")
    scrollSidebar(to: row)
    menu(on: row)
    tapMenuItem("Colour")
    app.navigationBars["Colour"].waitOrFail()
    swatch("blue").waitOrFail()
  }
}
