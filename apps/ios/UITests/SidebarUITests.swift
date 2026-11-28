import XCTest

/// The sidebar's navigation and the forms that create, rename and delete consoles, projects and sessions, with their
/// confirmations. The demo daemon applies each change and broadcasts it (`DemoRecords`), so the sidebar shows what the
/// form did.
final class SidebarUITests: UITestCase {
  /// Choosing a session shows it; switching consoles shows that console's projects and sessions.
  @MainActor
  func testNavigatesSessionsAndConsoles() {
    launch(["-demoDevice", "0"])
    expectShown("Review the iOS sidebar")
    button(startingWith: "Update the features page,").waitOrFail().tap()
    // The phone's narrow layout closes the sidebar once a session is chosen; the iPad's wide one keeps it beside.
    if UIDevice.current.userInterfaceIdiom == .phone { button("Remote devices").waitGone() }
    expectShown("Update the features page")

    showSidebar()
    tap("Switch console")
    tap("Personal")
    eventually("The console did not switch") { self.shownConsole() == "Personal" }
    button(startingWith: "Tidy the reading list,").waitOrFail()
    button(startingWith: "Review the iOS sidebar,").waitGone()
  }

  /// No status glyph is named after the drawing it shows; the one beside the shown session's title in the top bar is
  /// named after the status.
  @MainActor
  func testStatusGlyphsAreNamedAfterTheStatus() {
    launch(["-demoDevice", "0"])
    showSidebar()
    let drawingNamed = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'StatusGlyph/'"))
    button(startingWith: "Review the iOS sidebar,").waitOrFail()
    XCTAssertEqual(drawingNamed.count, 0, "A status glyph in the sidebar is named after its drawing")
    button(startingWith: "Review the iOS sidebar,").tap()
    // A title too long for the phone's bar truncates, beside its glyph.
    app.images["Waiting for you"].waitOrFail()
    XCTAssertEqual(drawingNamed.count, 0, "The top bar's status glyph is named after its drawing")
  }

  /// The focus mode's session cards name no status glyph after the drawing it shows.
  @MainActor
  func testFocusCardsNameNoStatusGlyphAfterItsDrawing() {
    launch(["-demoDevice", "0", "-demoFocus", "project"])
    // The focus mode's sidebar, on the phone over the session.
    if button("Show sessions").exists { tap("Show sessions") }
    button(startingWith: "Waiting for you, Review the iOS sidebar,").waitOrFail()
    let drawingNamed = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'StatusGlyph/'"))
    XCTAssertEqual(drawingNamed.count, 0, "A session card's status glyph is named after its drawing")
  }

  /// At the largest text size the top bar still shows the shown session's glyph beside its truncated title.
  @MainActor
  func testTopBarKeepsTheStatusGlyphAtTheLargestTextSize() {
    launch([
      "-demoDevice", "0", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
    ])
    if button("Hide sessions").exists { tap("Hide sessions") }
    app.images["Waiting for you"].waitOrFail()
  }

  /// A console is created from the console switcher, renamed in its settings and deleted after typing the word.
  @MainActor
  func testCreatesRenamesAndDeletesAConsole() {
    launch(["-demoDevice", "0"])
    showSidebar()
    tap("Switch console")
    tap("New console")
    app.navigationBars["New console"].waitOrFail()
    replaceText(in: field("Ex. Work"), with: "Research")
    tap("Create")
    app.navigationBars["New console"].waitGone()
    eventually("The new console is not shown") { self.shownConsole() == "Research" }

    tap("Actions for console \(isolated("Research"))")
    tap("Console settings")
    let name = field("Ex. Work")
    name.waitOrFail()
    XCTAssertEqual(name.value as? String, "Research")
    replaceText(in: name, with: "Research lab")
    tap("Save")
    eventually("The console was not renamed") { self.shownConsole() == "Research lab" }

    tap("Actions for console \(isolated("Research lab"))")
    tap("Delete console")
    text("The console \(isolated("Research lab")) will be deleted.").waitOrFail()
    let delete = app.buttons.matching(NSPredicate(format: "label == 'Delete'")).firstMatch
    XCTAssertFalse(delete.isEnabled, "Delete works before the word is typed")
    replaceText(in: field("Type \(isolated("DELETE")) to confirm"), with: "DELETE")
    delete.tap()
    text("The console \(isolated("Research lab")) will be deleted.").waitGone()
    tap("Switch console")
    XCTAssertFalse(button("Research lab").exists)
  }

  /// A project is added from the console's actions, renamed and removed from its own menu.
  @MainActor
  func testAddsRenamesAndRemovesAProject() {
    launch(["-demoDevice", "0"])
    showSidebar()
    tap("Actions for console \(isolated("Octoboard"))")
    tap("Add project")
    app.navigationBars["Add project"].waitOrFail()
    replaceText(in: field("Ex. ~/code"), with: "/home/dev/lab")
    // The form's own Add, not the composer's attach menu behind the sheet.
    tapSheetAction("Add", in: "Add project")
    app.navigationBars["Add project"].waitGone()
    let project = button(startingWith: "lab")
    scrollSidebar(to: project)

    menu(on: project)
    tapMenuItem("Rename")
    app.navigationBars["Rename project"].waitOrFail()
    replaceText(in: field("Ex. Website"), with: "lab-notes")
    tap("Save")
    scrollSidebar(to: button(startingWith: "lab-notes"))

    menu(on: button(startingWith: "lab-notes"))
    tapMenuItem("Remove project")
    text("The project \(isolated("lab-notes")) will be removed.").waitOrFail()
    app.buttons.matching(NSPredicate(format: "label == 'Remove'")).allElementsBoundByIndex.last?.tap()
    button(startingWith: "lab-notes").waitGone()
  }

  /// A console session is opened from the sidebar, renamed and deleted from its menu; a used session is archived
  /// through its confirmation.
  @MainActor
  func testOpensRenamesDeletesAndArchivesSessions() {
    launch(["-demoDevice", "0"])
    showSidebar()
    tap("New console session")
    app.navigationBars["Open console session"].waitOrFail()
    replaceText(in: field("Octoboard session"), with: "Plan the release")
    tap("Open")
    app.navigationBars["Open console session"].waitGone()
    text("Plan the release").waitOrFail()

    showSidebar()
    menu(on: button(startingWith: "Plan the release,"))
    tapMenuItem("Rename")
    app.navigationBars["Rename session"].waitOrFail()
    replaceText(in: field("Ex. Review changes"), with: "Plan the 1.0 release")
    tap("Save")
    button(startingWith: "Plan the 1.0 release,").waitOrFail()

    // Never used, so it goes at once.
    menu(on: button(startingWith: "Plan the 1.0 release,"))
    tapMenuItem("Delete")
    button(startingWith: "Plan the 1.0 release,").waitGone()

    menu(on: button(startingWith: "Implement state sync,"))
    tapMenuItem("Archive")
    tapSheetAction("Archive", in: "Archive session")
    button(startingWith: "Implement state sync,").waitGone()
  }
}
