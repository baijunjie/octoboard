import XCTest

final class FormHintsUITests: UITestCase {
  @MainActor
  func testDetectionHelpOnlyAppearsForParentDirectories() {
    launch(["-demoDevice", "0", "-demoSheet", "addProject"])
    let source = button(startingWith: "Source").waitOrFail()
    let help = button("About detecting the agent")
    XCTAssertFalse(help.exists)
    source.tap()
    button(startingWith: "A parent directory").waitOrFail().tap()
    help.waitOrFail().tap()
    let detail = text(containing: "CLAUDE.md").waitOrFail()
    XCTAssertEqual(detail.label.components(separatedBy: "AGENTS.md").count, 2)
    tap("Close")
    detail.waitGone()
    text("An agent chosen here applies to every repository.").waitOrFail()
  }

  @MainActor
  func testCompatibilityHelpLeavesThePickerAlone() {
    launch(["-demoDevice", "0", "-demoSheet", "newProjectSession"])
    tap("Advanced")
    let picker = button(startingWith: "Codex compatibility").waitOrFail()
    let before = picker.label
    tap("About Codex compatibility")
    let detail = text(containing: "AGENTS.md").waitOrFail()
    XCTAssertFalse(detail.label.contains("%@"))
    tap("Close")
    detail.waitGone()
    XCTAssertEqual(picker.label, before)
    picker.tap()
    button("On").waitOrFail()
  }

  @MainActor
  func testWorkspaceMemoryListExplanationCountAndEntry() {
    let intro = "Sessions in \(isolated("Octoboard")) read the list of entries when they start."
    openMemory(sheet: "workspaceMemory", title: "Workspace memory", intro: intro)
  }

  @MainActor
  func testProjectMemoryListExplanationCountAndEntry() {
    let intro = "All sessions in \(isolated("octoboard")) share this memory."
    openMemory(
      sheet: "projectMemory", title: "Project memory", intro: intro,
      arguments: largeTextArguments)
  }

  @MainActor
  func testChangeModelShowsFlatPickersAndTheWaitingPromptConsequence() {
    launch(["-demoDevice", "0", "-demoSheet", "changeModel"])
    let title = "Change model"
    let confirm = app.navigationBars[title].buttons[title].waitOrFail()
    let model = button(startingWith: "Model").waitOrFail()
    eventually("The models did not load") { model.isEnabled }
    assertSessionHeader(above: model)
    XCTAssertFalse(confirm.isEnabled)
    XCTAssertFalse(button("Advanced").exists)
    XCTAssertTrue(button(startingWith: "Reasoning effort").waitOrFail().isHittable)
    XCTAssertTrue(button(startingWith: "Codex compatibility").waitOrFail().isHittable)
    let restart = text(containing: "A turn in progress is interrupted").waitOrFail()
    XCTAssertGreaterThan(restart.frame.minY, model.frame.maxY)
    text(containing: "restarting ends the prompt").waitOrFail()

    model.tap()
    tapMenuItem("Extended")
    tapSheetAction(title, in: title)
    app.navigationBars[title].waitGone()
  }

  @MainActor
  func testChangeModelShowsTheSessionNameAndExplainsTheNextResume() {
    let name = "Review the iOS sidebar for International Operations 日本語 العربية"
    launch(
      [
        "-demoDevice", "0", "-demoSheet", "changeModel", "-demoChangeSessionTitle", name,
        "-demoChangeSessionStatus", "interrupted",
      ] + largeTextArguments)
    let header = app.staticTexts["session.change.context"].waitOrFail()
    XCTAssertTrue(header.label.contains(name))
    if checksLargeText { XCTAssertGreaterThan(header.frame.height, 44) }
    let footer = text(containing: "These settings take effect the next time it resumes")
    for _ in 0..<5 where !(footer.exists && footer.isHittable) { app.swipeUp() }
    XCTAssertTrue(footer.waitOrFail().isHittable)
    XCTAssertFalse(text(containing: "restarting ends the prompt").exists)
  }

  @MainActor
  func testSwitchAccountShowsTheConsequenceForTheSelectedScope() {
    launch(["-demoDevice", "0", "-demoSheet", "switchAccount"])
    let account = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Claude Code")).firstMatch
    account.waitOrFail()
    assertSessionHeader(above: account)
    text(containing: "A copy of the conversation stays").waitOrFail()
    text(containing: "Every session in this workspace").waitOrFail().tap()
    text(containing: "Existing conversations continue there").waitOrFail()
  }

  @MainActor
  func testHandoffKeepsItsConsequenceAndAdvancedDisclosure() {
    launch(["-demoDevice", "0", "-demoSheet", "handoff"])
    let agent = button(startingWith: "Hand off to").waitOrFail()
    assertSessionHeader(above: agent)
    let consequence = text(containing: "The conversation does not carry over").waitOrFail()
    XCTAssertGreaterThan(consequence.frame.minY, agent.frame.maxY)
    let advanced = button(startingWith: "Advanced")
    for _ in 0..<3 where !(advanced.exists && advanced.isHittable) { app.swipeUp() }
    XCTAssertFalse(button(startingWith: "Model").exists)
    advanced.waitOrFail().tap()
    button(startingWith: "Model").waitOrFail()
  }

  @MainActor
  private func assertSessionHeader(above control: XCUIElement) {
    let headings = app.staticTexts.matching(identifier: "session.change.context")
    let heading = headings.firstMatch.waitOrFail()
    XCTAssertEqual(headings.count, 1)
    XCTAssertTrue(heading.label.contains("Review the iOS sidebar"))
    XCTAssertLessThanOrEqual(heading.frame.maxY, control.frame.minY)
    XCTAssertLessThanOrEqual(control.frame.minY - heading.frame.maxY, 24)
  }

  @MainActor
  private func openMemory(sheet: String, title: String, intro: String, arguments: [String] = []) {
    launch(["-demoDevice", "0", "-demoSheet", sheet] + arguments)
    let nav = app.navigationBars[title].waitOrFail()
    let hint = app.staticTexts.matching(NSPredicate(format: "label == %@", intro)).firstMatch
    assertReadableHint(hint)
    if !arguments.isEmpty { XCTAssertGreaterThan(hint.frame.height, 44) }
    XCTAssertFalse(text("No memory yet").exists)
    XCTAssertTrue(nav.exists)
    let entry = button(startingWith: "How the user likes replies to be written")
    for _ in 0..<4 where !(entry.exists && entry.isHittable) { app.swipeUp() }
    entry.waitOrFail()
    let count = text("2 of 200 entries")
    for _ in 0..<4 where !(count.exists && count.isHittable) { app.swipeUp() }
    count.waitOrFail()
    for _ in 0..<4 where !entry.isHittable { app.swipeDown() }
    entry.tap()
    app.navigationBars["Memory entry"].waitOrFail()
    text("Short sentences.").waitOrFail()
    tapSheetAction("Edit", in: "Memory entry")
    app.navigationBars["Edit memory entry"].buttons["Save"].waitOrFail()
    text("Sessions use the summary to decide whether to read the full entry.").waitOrFail()
  }

  @MainActor
  private func assertReadableHint(_ hint: XCUIElement) {
    hint.waitOrFail()
    XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label == %@", hint.label)).firstMatch.exists)
    hint.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    XCTAssertTrue(hint.exists)
    XCTAssertFalse(app.keyboards.firstMatch.exists)
  }
}
