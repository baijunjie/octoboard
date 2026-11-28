import XCTest

final class ConsoleAgentTabsUITests: UITestCase {
  @MainActor
  func testAgentTabsPreserveBothKindsOfLaunchSettingsThroughCreateAndEdit() {
    launch(["-demoDevice", "0", "-demoSheet", "newConsole"])
    openAdvanced()
    expectSelected("Claude Code")
    pickModel("Standard", for: .console)
    pickModel("Extended", for: .project)

    selectTab("Codex")
    expectSelected("Codex")
    pickModel("Extended", for: .console)
    pickModel("Standard", for: .project)
    selectTab("Claude Code")
    expectModels(console: "Standard", project: "Extended")
    selectTab("Codex")
    expectModels(console: "Extended", project: "Standard")

    let name = field("Name")
    reveal(name, towardTop: true)
    replaceText(in: name, with: "Agent launch settings")
    tapSheetAction("Create", in: "New console")
    openSavedConsole()
    expectSelected("Claude Code")
    expectModels(console: "Standard", project: "Extended")
    selectTab("Codex")
    expectModels(console: "Extended", project: "Standard")
    pickModel("Standard", for: .console)

    tapSheetAction("Save", in: "Console settings")
    openSavedConsole()
    expectSelected("Claude Code")
    expectModels(console: "Standard", project: "Extended")
    selectTab("Codex")
    expectModels(console: "Standard", project: "Standard")
  }

  @MainActor
  func testAdvancedRowsKeepTheFormAlignmentAndCollapseTogether() {
    launch(["-demoDevice", "0", "-demoSheet", "editConsole"])
    openAdvanced()
    let advanced = button("Advanced")
    let strip = agentStrip.waitOrFail()
    let modelLabel = model(.console).staticTexts["Model"].waitOrFail()
    XCTAssertEqual(modelLabel.frame.minX, strip.frame.minX, accuracy: 1)
    XCTAssertEqual(model(.console).frame.minX, advanced.frame.minX, accuracy: 1)
    XCTAssertGreaterThanOrEqual(advanced.frame.height, 44)
    reveal(advanced, towardTop: true)
    advanced.tap()
    eventually("The advanced fields should collapse together") {
      !strip.exists && !self.model(.console).exists
    }
  }

  @MainActor
  func testArabicMenuSelectsAnAgentWithStoredSettings() {
    launch(
      ["-demoDevice", "0", "-demoSheet", "editConsole", "-demoLanguage", "ar", "-demoStoredConsoleAgent", "YES"]
        + largeTextArguments)
    let advanced = button("متقدم")
    reveal(advanced)
    advanced.tap()
    let menu = app.buttons["console-launch-agents"].firstMatch
    reveal(menu)
    let forms = app.collectionViews
    scroll(forms.element(boundBy: forms.count - 1), toShow: menu)
    menu.tap()
    let held = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "غير مضاف")).firstMatch
    held.waitOrFail().tap()
    eventually("The stored agent should be selected") {
      menu.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "غير مضاف")).firstMatch.exists
    }
  }

  @MainActor
  func testNewSessionAgentValueKeepsEightPointsBetweenBrandMarkAndName() {
    launch(["-demoDevice", "0", "-demoSheet", "newSession"])
    let agent = button(startingWith: "Agent").waitOrFail()
    expectMarkSpacing(in: agent, mark: "AgentMark/claude", name: "Claude Code")
    agent.tap()
    tap("Codex")
    expectMarkSpacing(in: agent, mark: "AgentMark/codex", name: "Codex")
  }

  @MainActor
  func testProjectAgentMenuKeepsSelectionAndInheritance() {
    launch(["-demoDevice", "0", "-demoSheet", "newConsole", "-demoAccent", "purple", "-demoLanguage", "zh-CN"])
    let picker = button(startingWith: "项目会话").waitOrFail()
    picker.tap()
    tapMenuItem("Codex")
    picker.tap()
    let selected = button("Codex").waitOrFail()
    XCTAssertTrue(selected.isSelected)
    let menu = XCTAttachment(screenshot: app.screenshot())
    menu.lifetime = .keepAlways
    add(menu)
    let inherited = button(startingWith: "与控制台会话相同").waitOrFail()
    XCTAssertTrue(inherited.label.contains("Claude Code"))
    inherited.tap()
    eventually("Project sessions did not inherit the console agent") {
      self.button(startingWith: "项目会话").label.contains("与控制台会话相同")
    }
  }

  private enum Kind: Int { case console, project }

  @MainActor
  private func model(_ kind: Kind) -> XCUIElement {
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Model")).element(boundBy: kind.rawValue)
  }

  @MainActor
  private func pickModel(_ name: String, for kind: Kind) {
    let row = model(kind)
    reveal(row)
    eventually("The model picker did not load") { row.isEnabled }
    row.tap()
    tapMenuItem(name)
  }

  @MainActor
  private func expectModels(console: String, project: String) {
    let first = model(.console)
    let second = model(.project)
    eventually("The console and project models did not retain their own values") {
      first.label.contains(console) && second.label.contains(project)
    }
  }

  @MainActor
  private func expectSelected(_ name: String) {
    let selected = agentStrip.buttons[name].waitOrFail()
    eventually("The \(name) tab did not become selected") { selected.isSelected }
  }

  @MainActor
  private func openSavedConsole() {
    expectSessionList()
    tap("Actions for console \(isolated("Agent launch settings"))")
    let settings = button("Console settings").waitOrFail()
    eventually("Console settings should be available") { settings.isHittable }
    // A short press at the centre selects the native menu row even when XCTest's tap leaves it open.
    settings.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.15)
    app.navigationBars["Console settings"].waitOrFail()
    openAdvanced()
  }

  @MainActor
  private var agentStrip: XCUIElement { app.segmentedControls["console-launch-agents"] }

  @MainActor
  private func openAdvanced(_ title: String = "Advanced") {
    let advanced = button(title)
    reveal(advanced)
    advanced.tap()
    reveal(agentStrip)
    // The compact picker can be visible while both model rows are still offscreen and unloaded.
    let forms = app.collectionViews
    let form = forms.element(boundBy: forms.count - 1)
    if agentStrip.frame.midY > form.frame.midY {
      form.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.78))
        .press(
          forDuration: 0.05, thenDragTo: form.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.32)),
          withVelocity: .slow, thenHoldForDuration: 0.2)
    }
  }

  @MainActor
  private func selectTab(_ name: String) {
    reveal(agentStrip, towardTop: true)
    agentStrip.buttons[name].waitOrFail().tap()
  }

  @MainActor
  private func reveal(
    _ element: XCUIElement, towardTop: Bool = false, file: StaticString = #filePath, line: UInt = #line
  ) {
    let forms = app.collectionViews
    forms.firstMatch.waitOrFail()
    let form = forms.element(boundBy: forms.count - 1)
    for _ in 0..<9 where !element.isHittable {
      if towardTop {
        form.swipeDown(velocity: .slow)
      } else {
        form.swipeUp(velocity: .slow)
      }
    }
    XCTAssertTrue(element.isHittable, "Could not reveal \(element)", file: file, line: line)
  }

  @MainActor
  private func expectMarkSpacing(in row: XCUIElement, mark: String, name: String) {
    let image = row.images[mark].waitOrFail()
    let title = row.staticTexts[name].waitOrFail()
    XCTAssertEqual(image.frame.width, 16, accuracy: 0.5)
    XCTAssertEqual(title.frame.minX - image.frame.maxX, 8, accuracy: 0.5)
  }
}
