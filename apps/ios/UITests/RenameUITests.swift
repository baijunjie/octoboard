import XCTest

final class RenameUITests: UITestCase {
  @MainActor
  func testProjectNameCountAppearsAtNinetyCharacters() {
    launch(["-demoDevice", "0"])
    scrollSidebar(to: button("project-fold-p-octoboard"))
    button("project-actions-p-octoboard").tap()
    tapMenuItem("Rename")
    let name = field("Name").waitOrFail()
    name.typeText(String(repeating: "a", count: 80))
    XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "/ 100")).firstMatch.exists)
    name.typeText("a")
    app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "90 / 100")).firstMatch.waitOrFail()
  }

  @MainActor
  func testProjectRenameRequiresANameAndKeepsTheSavedValueOnCancel() {
    launch(["-demoDevice", "0"])
    let dialog = "Rename project"
    let project = button("project-fold-p-octoboard")
    let actions = button("project-actions-p-octoboard")
    scrollSidebar(to: project)

    actions.tap()
    tapMenuItem("Rename")
    app.navigationBars[dialog].waitOrFail()
    let name = field("Name").waitOrFail()
    text("Name").waitOrFail()
    XCTAssertEqual(name.value as? String, "octoboard")
    clearFocusedField(name, value: "octoboard", placeholder: "Name this project")
    name.typeText("\n")
    text("Name is required.").waitOrFail()
    app.navigationBars[dialog].waitOrFail()
    name.tap()
    name.typeText("New project name\n")
    app.navigationBars[dialog].waitGone()
    eventually("The project name was not saved") { project.label.contains("New project name") }

    actions.tap()
    tapMenuItem("Rename")
    XCTAssertEqual(name.waitOrFail().value as? String, "New project name")
    name.typeText(" draft")
    tapSheetAction("Cancel", in: dialog)
    app.navigationBars[dialog].waitGone()
    XCTAssertTrue(project.label.contains("New project name"))
    XCTAssertFalse(project.label.contains("draft"))
  }

  @MainActor
  func testSessionRenameCanSaveAndClearAPrefix() {
    launch(["-demoDevice", "0"])
    let dialog = "Rename session"
    let original = button(startingWith: "Coordinate the iOS app,")
    let renamed = button(startingWith: "\(isolated("New session prefix"))｜")
    let prefix = field("Name prefix")

    menu(on: original)
    tapMenuItem("Rename")
    app.navigationBars[dialog].waitOrFail()
    text("Name prefix").waitOrFail()
    expectEmpty(prefix.waitOrFail(), placeholder: "Enter a prefix for the session name")
    prefix.typeText("New session prefix\n")
    app.navigationBars[dialog].waitGone()

    menu(on: renamed)
    tapMenuItem("Rename")
    XCTAssertEqual(prefix.waitOrFail().value as? String, "New session prefix")
    clearFocusedField(prefix, value: "New session prefix", placeholder: "Enter a prefix for the session name")
    tapSheetAction("Cancel", in: dialog)
    app.navigationBars[dialog].waitGone()

    menu(on: renamed)
    tapMenuItem("Rename")
    XCTAssertEqual(prefix.waitOrFail().value as? String, "New session prefix")
    clearFocusedField(prefix, value: "New session prefix", placeholder: "Enter a prefix for the session name")
    prefix.typeText("\n")
    app.navigationBars[dialog].waitGone()
    original.waitOrFail()
  }

  @MainActor
  private func clearFocusedField(_ field: XCUIElement, value: String, placeholder: String) {
    // Type without tapping the field. One deletion leaves the rest of the value in place.
    let delete = XCUIKeyboardKey.delete.rawValue
    field.typeText(delete)
    XCTAssertEqual(field.value as? String, String(value.dropLast()))
    field.typeText(String(repeating: delete, count: value.count - 1))
    expectEmpty(field, placeholder: placeholder)
  }

  @MainActor
  private func expectEmpty(_ field: XCUIElement, placeholder: String) {
    XCTAssertEqual(field.placeholderValue, placeholder)
    let value = field.value as? String ?? ""
    XCTAssertTrue(value.isEmpty || value == placeholder)
  }
}
