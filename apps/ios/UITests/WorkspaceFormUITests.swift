import XCTest

final class WorkspaceFormUITests: UITestCase {
  @MainActor
  func testAvatarMenuAndPersistentName() {
    launch(["-demoDevice", "0", "-demoSheet", "editWorkspace", "-demoWorkspaceAvatar", "YES"])
    let name = field("Name").waitOrFail()
    XCTAssertEqual(name.value as? String, "Octoboard")
    app.staticTexts["Name"].waitOrFail()
    let avatar = button("Replace image").waitOrFail()
    XCTAssertGreaterThanOrEqual(avatar.frame.height, 44)
    XCTAssertFalse(button("Remove image").exists)
    avatar.tap()
    tapMenuItem("Remove image")
    XCTAssertGreaterThanOrEqual(button("Choose image").waitOrFail().frame.height, 44)
    XCTAssertEqual(name.value as? String, "Octoboard")
  }

  @MainActor
  func testNewWorkspaceShowsTheNameLabelWhileTyping() {
    launch(["-demoDevice", "0", "-demoSheet", "newWorkspace"])
    button("Choose image").waitOrFail()
    replaceText(in: field("Name"), with: "Research")
    app.staticTexts["Name"].waitOrFail()
  }
}
