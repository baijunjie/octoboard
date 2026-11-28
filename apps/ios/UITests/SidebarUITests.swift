import XCTest

/// The sidebar's navigation and the forms that create, rename and delete consoles, projects and sessions, with their
/// confirmations. The demo daemon applies each change and broadcasts it (`DemoRecords`), so the sidebar shows what the
/// form did.
final class SidebarUITests: UITestCase {
  /// Choosing a session shows it; switching consoles shows that console's projects and sessions.
  @MainActor
  func testNavigatesSessionsAndConsoles() {
    launch(["-demoDevice", "0"])
    expectSessionList()
    let row = button(startingWith: "Update the features page,")
    scrollSidebar(to: row)
    let rowPosition = row.frame.minY
    row.tap()
    app.otherElements["Terminal input"].waitOrFail()
    expectDetailTabs()
    backToSessions()
    expectSessionList()
    XCTAssertTrue(row.isSelected)
    XCTAssertTrue(row.isHittable)
    XCTAssertEqual(row.frame.minY, rowPosition, accuracy: 2)
    tap("Switch console")
    let octoboard = button(startingWith: "Octoboard").waitOrFail()
    let personal = button(startingWith: "Personal").waitOrFail()
    XCTAssertTrue(octoboard.isSelected)
    XCTAssertFalse(personal.isSelected)
    XCTAssertTrue(octoboard.label.contains("7"))
    XCTAssertTrue(octoboard.label.contains("Waiting for you"))
    XCTAssertTrue(personal.label.contains("1"))
    XCTAssertLessThan(octoboard.frame.minY, personal.frame.minY)
    XCTAssertLessThan(personal.frame.minY, button("New console").waitOrFail().frame.minY)
    selectConsoleMenuOption("Personal")
    eventually("The console did not switch") { self.shownConsole() == "Personal" }
    button(startingWith: "Tidy the reading list,").waitOrFail()
    button(startingWith: "Review the iOS sidebar,").waitGone()
    expectSessionList()
    tap("Switch console")
    XCTAssertTrue(button(startingWith: "Personal").waitOrFail().isSelected)
    XCTAssertFalse(button(startingWith: "Octoboard").waitOrFail().isSelected)
    XCTAssertTrue(octoboard.label.contains("Waiting for you"))
    selectConsoleMenuOption("Octoboard")
    eventually("The Octoboard console was not selected again") { self.shownConsole() == "Octoboard" }
    expectSessionList()
  }

  @MainActor
  func testEmptyConsoleMenuExposesTheFullNameAndZero() {
    launch(["-demoDevice", "0", "-demoLanguage", "ar", "-AppleTextDirection", "YES"] + largeTextArguments)
    let switcher = "تبديل وحدة التحكم"
    tap(switcher)
    tap("وحدة تحكم جديدة")
    let name = "A long console name for accessibility"
    replaceText(in: field("أدخل اسمًا لوحدة التحكم"), with: name)
    tap("إنشاء")
    eventually("The switcher does not announce the full console name") {
      (self.button(switcher).value as? String)?.contains(name) == true
    }
    XCTAssertTrue(
      (button(switcher).value as? String)?.contains("توجد جلسات في وحدات تحكم أخرى تنتظرك") == true)
    tap(switcher)
    let empty = app.buttons.matching(
      NSPredicate(format: "label BEGINSWITH %@ OR label BEGINSWITH %@", name, isolated(name))
    ).firstMatch.waitOrFail()
    XCTAssertTrue(empty.isSelected)
    XCTAssertTrue(empty.label.hasSuffix(0.formatted(.number.locale(Locale(identifier: "ar")))))
  }

  @MainActor
  func testSystemEdgeReturnsToTheFoldedList() {
    launch(["-demoDevice", "0"])
    expectSessionList()
    let project = button(startingWith: "octoboard")
    scrollSidebar(to: project)
    project.tap()
    button(startingWith: "Review the iOS sidebar,").waitGone()
    scrollSidebar(to: button(startingWith: "Coordinate the iOS app,"))
    button(startingWith: "Coordinate the iOS app,").tap()
    app.otherElements["Terminal input"].waitOrFail()
    expectDetailTabs()

    if !usesHomeColumns {
      let inside = app.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.42))
      let towardSidebar = app.coordinate(withNormalizedOffset: CGVector(dx: 0.75, dy: 0.42))
      inside.press(forDuration: 0.05, thenDragTo: towardSidebar)
      XCTAssertFalse(button("Hide sessions").exists)
      XCTAssertFalse(button("Switch console").exists)
      XCTAssertFalse(app.tabBars.firstMatch.exists)

      let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.45))
      let target = app.coordinate(withNormalizedOffset: CGVector(dx: 0.80, dy: 0.45))
      start.press(forDuration: 0.05, thenDragTo: target)
    }
    expectSessionList()
    scrollSidebar(to: project)
    XCTAssertFalse(button(startingWith: "Review the iOS sidebar,").exists)
  }

  /// No status glyph is named after the drawing it shows; the one beside the shown session's title in the top bar is
  /// named after the status.
  @MainActor
  func testStatusGlyphsAreNamedAfterTheStatus() {
    launch(["-demoDevice", "0"])
    expectSessionList()
    let drawingNamed = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'StatusGlyph/'"))
    button(startingWith: "Review the iOS sidebar,").waitOrFail()
    XCTAssertEqual(drawingNamed.count, 0, "A status glyph in the sidebar is named after its drawing")
    button(startingWith: "Review the iOS sidebar,").tap()
    // A title too long for the phone's bar truncates, beside its glyph.
    app.images["Waiting for you"].waitOrFail()
    XCTAssertEqual(drawingNamed.count, 0, "The top bar's status glyph is named after its drawing")
  }

  /// At the largest text size the top bar still shows the shown session's glyph beside its truncated title.
  @MainActor
  func testTopBarKeepsTheStatusGlyphAtTheLargestTextSize() throws {
    try requireLargeText()
    launchDetail(["-demoDevice", "0"] + largeTextArguments)
    app.images["Waiting for you"].waitOrFail()
  }

  /// A console is created from the console switcher, renamed in its settings and deleted after typing the word.
  @MainActor
  func testCreatesRenamesAndDeletesAConsole() {
    launch(["-demoDevice", "0"])
    expectSessionList()
    tap("Switch console")
    tap("New console")
    app.navigationBars["New console"].waitOrFail()
    replaceText(in: field("Name this console"), with: "Research")
    tap("Create")
    app.navigationBars["New console"].waitGone()
    eventually("The new console is not shown") { self.shownConsole() == "Research" }

    tap("Actions for console \(isolated("Research"))")
    tap("Console settings")
    let name = field("Name this console")
    name.waitOrFail()
    XCTAssertEqual(name.value as? String, "Research")
    replaceText(in: name, with: "Research lab")
    tap("Save")
    eventually("The console was not renamed") { self.shownConsole() == "Research lab" }

    tap("Actions for console \(isolated("Research lab"))")
    tap("Delete console")
    let question = app.alerts["Delete console"].waitOrFail()
    text(containing: "The console \(isolated("Research lab")) will be deleted.").waitOrFail()
    let delete = question.buttons["Delete"].waitOrFail()
    XCTAssertFalse(delete.isEnabled, "Delete works before the word is typed")
    replaceText(in: question.textFields.firstMatch, with: "DELETE")
    delete.tap()
    question.waitGone()
    tap("Switch console")
    XCTAssertFalse(button(startingWith: "Research lab").exists)
  }

  /// A project is added from the console's actions, renamed and removed from its own menu.
  @MainActor
  func testAddsRenamesAndRemovesAProject() {
    launch(["-demoDevice", "0"])
    expectSessionList()
    tap("Actions for console \(isolated("Octoboard"))")
    tap("Add project")
    app.navigationBars["Add project"].waitOrFail()
    let name = field("Name").waitOrFail()
    XCTAssertEqual(name.placeholderValue, "Directory name")
    replaceText(in: field("Ex. ~/code"), with: "/home/dev/lab")
    let emptyProjectHint = text("An empty project will be created in this directory.").waitOrFail()
    XCTAssertGreaterThan(emptyProjectHint.frame.minY, field("Ex. ~/code").frame.maxY)
    XCTAssertLessThan(emptyProjectHint.frame.maxY, name.frame.minY)
    XCTAssertEqual(name.placeholderValue, "lab")
    // The form's own Add, not the composer's attach menu behind the sheet.
    tapSheetAction("Add", in: "Add project")
    app.navigationBars["Add project"].waitGone()
    let project = button(startingWith: "lab")
    scrollSidebar(to: project)

    menu(on: project)
    tapMenuItem("Rename")
    app.navigationBars["Rename project"].waitOrFail()
    replaceText(in: field("Name"), with: "lab-notes")
    tap("Save")
    scrollSidebar(to: button(startingWith: "lab-notes"))

    menu(on: button(startingWith: "lab-notes"))
    tapMenuItem("Remove project")
    text("The project \(isolated("lab-notes")) will be removed.").waitOrFail()
    tapSheetAction("Remove", in: "Remove project")
    button(startingWith: "lab-notes").waitGone()
  }

  /// A console session is opened from the sidebar, renamed and deleted from its menu; a used session is archived
  /// through its confirmation.
  @MainActor
  func testOpensRenamesDeletesAndArchivesSessions() {
    launch(["-demoDevice", "0"])
    expectSessionList()
    tap("New console session")
    app.navigationBars["Open console session"].waitOrFail()
    replaceText(in: field("Name prefix"), with: "Plan the release")
    tap("Open")
    app.navigationBars["Open console session"].waitGone()
    text("Plan the release").waitOrFail()
    expectDetailTabs()
    backToSessions()

    expectSessionList()
    menu(on: button(startingWith: "Plan the release,"))
    tapMenuItem("Rename")
    app.navigationBars["Rename session"].waitOrFail()
    replaceText(in: field("Name prefix"), with: "Plan the 1.0 release")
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
