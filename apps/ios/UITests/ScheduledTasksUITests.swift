import XCTest

/// The Scheduled tasks page: a task's script step on its form, saved alongside another change without being lost, and
/// what each run's script came to in its run history, and the catch-up window of missed runs.
final class ScheduledTasksUITests: UITestCase {
  @MainActor
  private func openTask(startingWith title: String) {
    launch(["-demoDevice", "0"])
    homeTab("Scheduled tasks").waitOrFail().tap()
    button(startingWith: title).waitOrFail().tap()
  }

  @MainActor
  func testLandscapeEmptyScheduledTasksInChinese() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    let device = XCUIDevice.shared
    let original = device.orientation
    defer {
      if original.isPortrait || original.isLandscape { device.orientation = original }
    }
    launch(["-demoDevice", "1", "-demoLanguage", "zh-CN"])
    homeTab("定时任务").waitOrFail()
    turnWindow(to: .landscapeLeft)
    try XCTSkipUnless(usesHomeColumns)

    homeTab("定时任务").waitOrFail().tap()
    let title = text("还没有定时任务").waitOrFail()
    text("你可以手动创建定时任务，也可以让智能体帮你创建。任务会按时启动会话并发送提示词。").waitOrFail()
    _ = title.restingFrame()
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = "empty-scheduled-tasks-landscape-zh-CN"
    shot.lifetime = .keepAlways
    add(shot)
  }

  @MainActor
  func testRowsLeadWithTheirStateAndKeepLongTitlesOnOneLine() {
    launch(["-demoDevice", "0", "-demoTaskStates", "YES"])
    homeTab("Scheduled tasks").waitOrFail().tap()
    let enabled = button(startingWith: "Dependency updates").waitOrFail()
    let running = button(startingWith: "Fix a failing main").waitOrFail()
    let off = button(startingWith: "Quarterly dependency").waitOrFail()
    XCTAssertEqual(enabled.value as? String, "Enabled")
    XCTAssertEqual(running.value as? String, "Running")
    XCTAssertEqual(off.value as? String, "Off")
    // The value says it is off, so the label does not say it again.
    XCTAssertFalse(off.label.hasSuffix("Off"), off.label)
    XCTAssertEqual(off.frame.height, enabled.frame.height, accuracy: 1, "A long title takes one line")
    // The scroll view of a title that does not fit lets the row's tap through.
    off.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.3)).tap()
    if usesHomeColumns {
      eventually("The tap on a long title did not select its row") { off.isSelected }
    } else {
      let back = app.navigationBars.buttons["BackButton"].firstMatch
      back.waitOrFail()
      enabled.waitGone()
      // Both the title and the row could have opened it.
      back.tap()
      enabled.waitOrFail()
    }
  }

  @MainActor
  func testTaskMenuKeepsRunNowSeparateFromEnableAndDisable() {
    launch(["-demoDevice", "0", "-demoLanguage", "zh-CN", "-demoAccent", "purple"])
    homeTab("定时任务").waitOrFail().tap()
    let task = button(startingWith: "Dependency updates")
    task.waitOrFail().press(forDuration: 1)
    button("立即运行").waitOrFail()
    tapMenuItem("停用")
    button("停用").waitGone()
    task.waitOrFail().press(forDuration: 1)
    button("立即运行").waitOrFail()
    tapMenuItem("启用")
    button("启用").waitGone()
  }

  @MainActor
  func testDeletionFollowsTheTaskAndCanBeCancelled() {
    launch(["-demoDevice", "0"])
    homeTab("Scheduled tasks").waitOrFail().tap()
    let first = button(startingWith: "Dependency updates").waitOrFail()
    let second = button(startingWith: "Fix a failing main").waitOrFail()
    let distance = second.frame.midY - first.frame.midY
    first.swipeLeft()
    tap("Delete")
    let title = text("Delete scheduled task").waitOrFail()
    text(containing: "Dependency updates").waitOrFail()
    let firstY = title.frame.midY
    let popover = !button("Cancel").exists
    if popover {
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8)).tap()
    } else {
      tap("Cancel")
    }
    title.waitGone()
    first.waitOrFail()
    second.press(forDuration: 1)
    tap("Delete")
    title.waitOrFail()
    text(containing: "Fix a failing main").waitOrFail()
    if popover {
      XCTAssertGreaterThan((title.frame.midY - firstY) / distance, 0.5)
    }
    frontButton("Delete").tap()
    second.waitGone()
    first.waitOrFail()
    // Remove the two remaining demo tasks and check the transition to the empty page.
    for _ in 0..<2 {
      // Below the title, which scrolls by itself when it does not fit.
      let line = app.cells.firstMatch.waitOrFail().coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.72))
      line.press(forDuration: 0.05, thenDragTo: line.withOffset(CGVector(dx: -200, dy: 0)))
      tap("Delete")
      title.waitOrFail()
      frontButton("Delete").tap()
      title.waitGone()
    }
    text("No scheduled tasks yet").waitOrFail()
  }

  @MainActor
  func testNewTaskTabVisibilityOnCancelAndSave() {
    launch(["-demoDevice", "0"])
    homeTab("Scheduled tasks").waitOrFail().tap()

    let list = app.navigationBars["Scheduled tasks"]
    let newTask = app.navigationBars["New scheduled task"]
    list.buttons["New scheduled task"].waitOrFail().tap()
    newTask.waitOrFail()
    expectDetailTabs()
    newTask.buttons["Cancel"].waitOrFail().tap()
    expectHomeTabs()

    list.buttons["New scheduled task"].waitOrFail().tap()
    newTask.waitOrFail()
    expectDetailTabs()
    let nameHeading = app.staticTexts["Name"].waitOrFail()
    let name = app.textFields["Name"].firstMatch.waitOrFail()
    XCTAssertEqual(app.textFields.firstMatch.label, "Name")
    let description = app.staticTexts["Names the task and the sessions it starts."].waitOrFail()
    let session = app.staticTexts["Session"].waitOrFail()
    XCTAssertLessThanOrEqual(name.frame.maxY, description.frame.minY)
    XCTAssertLessThanOrEqual(description.frame.maxY, session.frame.minY)
    XCTAssertLessThanOrEqual(nameHeading.frame.maxY, name.frame.minY)
    XCTAssertEqual(nameHeading.frame.minX, name.frame.minX, accuracy: 1)
    let title = "Navigation regression task"
    replaceText(in: name, with: title)
    app.staticTexts["Name"].waitOrFail()
    let prompt = app.textFields["Prompt"].exists ? app.textFields["Prompt"] : app.textViews["Prompt"]
    XCTAssertEqual(prompt.firstMatch.waitOrFail().placeholderValue, "Describe what the agent should do")
    let promptHeading = app.staticTexts["Prompt"].waitOrFail()
    XCTAssertLessThanOrEqual(promptHeading.frame.maxY, prompt.firstMatch.frame.minY)
    XCTAssertEqual(promptHeading.frame.minX, prompt.firstMatch.frame.minX, accuracy: 1)
    replaceText(in: prompt.firstMatch, with: "Review the build")
    promptHeading.waitOrFail()
    newTask.buttons["Save"].waitOrFail().tap()

    let detail = app.navigationBars[title].waitOrFail()
    expectDetailTabs()
    if usesHomeColumns {
      XCTAssertTrue(button(startingWith: title).waitOrFail().isSelected)
    } else {
      detail.buttons["Scheduled tasks"].waitOrFail().tap()
    }
    expectHomeTabs()
    button(startingWith: title).waitOrFail()
  }

  @MainActor
  func testTaskNotificationOpensDetailInTheTasksTab() {
    launch(["-demoTaskNotification", "t-deps"])
    let detail = app.navigationBars["Dependency updates"].waitOrFail()
    expectDetailTabs()
    if usesHomeColumns {
      XCTAssertTrue(button(startingWith: "Dependency updates").waitOrFail().isSelected)
    } else {
      detail.buttons["Scheduled tasks"].waitOrFail().tap()
    }
    expectHomeTabs()
    XCTAssertTrue(homeTab("Scheduled tasks").isSelected)
  }

  @MainActor
  func testDirtyTaskAsksBeforeLeavingAndDeletionClearsSelection() {
    openTask(startingWith: "Dependency updates")
    let detail = app.navigationBars["Dependency updates"]
    detail.waitOrFail()
    expectDetailTabs()

    let form = taskPage
    let project = button(startingWith: "Project")
    reveal(project, in: form)
    project.tap()
    tapMenuItem("website")
    if usesHomeColumns {
      button(startingWith: "Fix a failing main").waitOrFail().tap()
    } else {
      detail.buttons["Back"].waitOrFail().tap()
    }
    let discard = button("Discard").waitOrFail()
    let keepEditing = button("Keep editing")
    if keepEditing.exists {
      keepEditing.tap()
    } else {
      // The popover presentation dismisses on a tap outside it.
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9)).tap()
    }
    discard.waitGone()
    XCTAssertTrue(project.label.contains("website"))
    if usesHomeColumns {
      XCTAssertTrue(button(startingWith: "Dependency updates").waitOrFail().isSelected)
      XCTAssertFalse(button(startingWith: "Fix a failing main").waitOrFail().isSelected)
    }
    expectDetailTabs()
    if usesHomeColumns {
      button(startingWith: "Fix a failing main").waitOrFail().tap()
    } else {
      detail.buttons["Back"].waitOrFail().tap()
    }
    tap("Discard")
    expectHomeTabs()

    button(startingWith: "Dependency updates").waitOrFail().tap()
    detail.waitOrFail()
    expectDetailTabs()
    let delete = button("Delete scheduled task")
    reveal(delete, in: taskPage)
    delete.tap()
    tap("Delete")
    detail.waitGone()
    expectHomeTabs()
    button(startingWith: "Dependency updates").waitGone()
  }

  /// The task's page: the scroll view that holds its header's Run now, found once and then held by its position.
  @MainActor
  private var taskPage: XCUIElement {
    let runNow = NSPredicate(
      format: "elementType == %d AND label BEGINSWITH %@", XCUIElement.ElementType.button.rawValue, "Run now")
    let lists = app.scrollViews
    _ = lists.containing(runNow).firstMatch.waitForExistence(timeout: 10)
    let index = lists.allElementsBoundByIndex.firstIndex {
      $0.descendants(matching: .button).matching(runNow).count > 0
    }
    return lists.element(boundBy: index ?? 0)
  }

  /// Swipes `form` up until `element` is loaded (a list's rows exist only once near the screen; the task page's all
  /// do), then scrolls it into view.
  @MainActor
  private func reveal(_ element: XCUIElement, in form: XCUIElement) {
    for _ in 0..<8 where !element.exists { form.swipeUp(velocity: .slow) }
    scroll(form, toShow: element)
  }

  @MainActor
  func testArchiveHelpPreservesTheSwitchAndUnsavedEdit() {
    openTask(startingWith: "Fix a failing main")
    let form = taskPage
    let archive = app.switches.matching(NSPredicate(format: "label BEGINSWITH %@", "Archive sessions automatically"))
      .firstMatch
    let help = button("About automatic session archiving")
    let detail = text(containing: "Stopping to wait for your approval")
    reveal(help, in: form)
    // A frame read back at a fractional position can fall short of its size by a rounding error.
    XCTAssertGreaterThanOrEqual(help.frame.width, 43.99)
    XCTAssertGreaterThanOrEqual(help.frame.height, 43.99)
    for expected in ["0", "1"] {
      reveal(help, in: form)
      XCTAssertFalse(detail.exists)
      help.tap()
      detail.waitOrFail()
      tap("Close")
      detail.waitGone()
      XCTAssertEqual(archive.waitOrFail().value as? String, expected)
      if expected == "0" {
        archive.switches.firstMatch.exists ? archive.switches.firstMatch.tap() : archive.tap()
        eventually("The switch did not turn on") { archive.value as? String == "1" }
        XCTAssertFalse(detail.exists)
      }
    }
    XCTAssertTrue(button("Save").isEnabled)
  }

  /// The demo's script task opens on its form with its script shown; turning automatic archiving on and saving leaves
  /// the script as saved. The demo daemon applies the update as the daemon does, so a save that cleared or changed the
  /// script would show on the form it reads back.
  @MainActor
  func testSavingAnotherPartLeavesTheScriptAsSaved() {
    openTask(startingWith: "Fix a failing main")
    let form = taskPage
    let archive = app.switches.matching(NSPredicate(format: "label BEGINSWITH %@", "Archive sessions automatically"))
      .firstMatch
    reveal(archive, in: form)
    XCTAssertEqual(archive.value as? String, "0")
    archive.switches.firstMatch.exists ? archive.switches.firstMatch.tap() : archive.tap()
    eventually("The switch did not turn on") { archive.value as? String == "1" }
    let path = app.textFields["File path"].firstMatch
    reveal(path, in: form)
    XCTAssertEqual(path.value as? String, "~/bin/main-failed")
    tap("Save")
    eventually("The save did not land") { !self.button("Save").isEnabled }
    XCTAssertEqual(archive.value as? String, "1")
    XCTAssertEqual(app.textFields["File path"].firstMatch.value as? String, "~/bin/main-failed")
    let condition = app.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS %@", "When the exit code is not 0")
    ).firstMatch
    reveal(condition, in: form)
    XCTAssertTrue(condition.exists, "The script's condition is not shown as saved")
  }

  /// The form follows the desktop's order: the prompt, then Archive sessions automatically, then the Advanced launch
  /// settings.
  @MainActor
  func testArchivingFollowsThePromptAndAdvancedComesAfterIt() {
    openTask(startingWith: "Dependency updates")
    let form = taskPage
    let archive = app.switches.matching(NSPredicate(format: "label BEGINSWITH %@", "Archive sessions automatically"))
      .firstMatch
    reveal(archive, in: form)
    let prompt = app.textViews["Prompt"].exists ? app.textViews["Prompt"] : app.textFields["Prompt"]
    let advanced = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Advanced")).firstMatch
    XCTAssertTrue(prompt.exists, "The prompt is not on the form")
    XCTAssertTrue(advanced.exists, "Advanced is not on the form")
    XCTAssertLessThan(prompt.frame.minY, archive.frame.minY, "Archive sessions automatically is not after the prompt")
    XCTAssertLessThan(archive.frame.minY, advanced.frame.minY, "Advanced is not after Archive sessions automatically")
  }

  /// The demo's weekly task catches up missed runs within 24 hours; picking 3 days from the menu and saving reads back
  /// as 3 days, and the picker offers the same windows the desktop window does.
  @MainActor
  func testThePickedCatchUpWindowIsSaved() {
    openTask(startingWith: "Dependency updates")
    expectDetailTabs()
    let form = taskPage
    let picker = button(startingWith: "Catch up missed runs")
    reveal(picker, in: form)
    XCTAssertTrue(picker.label.contains("24 hours"), "The saved window is not shown: \(picker.label)")
    picker.tap()
    for window in ["Off", "1 hour", "6 hours", "12 hours", "24 hours", "7 days"] {
      XCTAssertTrue(button(window).waitForExistence(timeout: 5), "\(window) is not offered")
    }
    tap("3 days")
    tap("Save")
    eventually("The save did not land") { !self.button("Save").isEnabled }
    XCTAssertTrue(button(startingWith: "Catch up missed runs").label.contains("3 days"))
    expectDetailTabs()
    if !usesHomeColumns { app.navigationBars["Dependency updates"].buttons["Scheduled tasks"].waitOrFail().tap() }
    expectHomeTabs()
  }

  /// A timeout typed into its field is saved by a Save pressed while the number pad is still up, and the field, beside
  /// its stepper, is reached by its name.
  @MainActor
  func testATypedTimeoutIsSavedWithTheKeyboardUp() {
    openTask(startingWith: "Fix a failing main")
    let form = taskPage
    let timeout = app.textFields["Timeout"].firstMatch
    reveal(timeout, in: form)
    XCTAssertEqual(timeout.value as? String, "5")
    // The stepper beside it, whose label is hidden, tells VoiceOver the timeout in its unit.
    XCTAssertEqual(app.steppers["Timeout"].firstMatch.value as? String, "5 minutes")
    // The number is right-aligned: a tap at its end puts the caret after it, which the deletes then clear.
    timeout.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
    timeout.typeText(XCUIKeyboardKey.delete.rawValue + "7")
    // The typed number reaches the form at once: Save is there to press with the number pad still up.
    let save = button("Save")
    eventually("Typing the timeout did not change the form") { save.isEnabled }
    save.tap()
    eventually("The save did not land") { !save.isEnabled }
    // Read back from the task the daemon saved: the page is left and the task opened again.
    if usesHomeColumns {
      button(startingWith: "Dependency updates").waitOrFail().tap()
    } else {
      app.navigationBars.buttons["Scheduled tasks"].firstMatch.waitOrFail().tap()
    }
    button(startingWith: "Fix a failing main").waitOrFail().tap()
    let reopened = app.textFields["Timeout"].firstMatch
    reveal(reopened, in: taskPage)
    XCTAssertEqual(reopened.value as? String, "7", "The typed timeout was not saved")
  }

  /// The timeout field takes focus from a tap anywhere in its 44 pt target, above and below the text it draws.
  @MainActor
  func testTheTimeoutFieldFocusesFromItsWholeTarget() {
    for dy in [0.5, -0.4, 1.4] {
      openTask(startingWith: "Fix a failing main")
      let timeout = app.textFields["Timeout"].firstMatch
      let page = taskPage
      reveal(timeout, in: page)
      // The point tapped stays well inside the page: on an iPad a tap below the sheet would close it.
      for _ in 0..<4 where timeout.frame.maxY + timeout.frame.height > page.frame.maxY - 60 {
        page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7)).press(
          forDuration: 0.05, thenDragTo: page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)),
          withVelocity: .slow, thenHoldForDuration: 0.2)
      }
      XCTAssertFalse(timeout.value(forKey: "hasKeyboardFocus") as? Bool ?? true)
      timeout.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: dy)).tap()
      eventually("A tap at \(dy) of the field's height did not focus it") {
        timeout.value(forKey: "hasKeyboardFocus") as? Bool == true
      }
      app.terminate()
    }
  }

  /// Run history says a run whose condition was not met started no session, how each script ended, and holds the
  /// script's output behind its disclosure.
  @MainActor
  func testRunHistoryShowsWhatEachScriptCameTo() {
    openTask(startingWith: "Fix a failing main")
    tap("Run history")
    text("Condition not met, no session started").waitOrFail()
    text("The script exited with code 0").waitOrFail()
    text("The script exited with code 1 · Condition met").waitOrFail()
    button(startingWith: "Script output").waitOrFail().tap()
    text(containing: "all 14 checks passed").waitOrFail()
    // The timed-out run, the last, says so, and its failure is worded with its timeout behind its Details.
    let list = taskPage
    reveal(text("The script timed out"), in: list)
    let details = button(startingWith: "Could not start a session")
    reveal(details, in: list)
    details.tap()
    let reason = text(containing: "did not finish within 5 minutes")
    reveal(reason, in: list)
    XCTAssertTrue(reason.exists)
    text("The script timed out").waitGone()
    details.tap()
    text("The script timed out").waitOrFail()
  }

  /// A failed run's two disclosures are as tall as their text, and each opens from around it without the other: Details
  /// from 44 pt that end just under it, Script output from the script's summary above it to the row's end. Open, the
  /// failure's text comes first: the output's line is right under it and takes only the taps on itself.
  @MainActor
  func testAFailedRunsDisclosuresTakeTapsAroundTheirTextWithoutSharingThem() {
    openTask(startingWith: "Fix a failing main")
    tap("Run history")
    let list = taskPage
    let summary = text("The script timed out")
    reveal(summary, in: list)
    let outputs = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Script output"))
    let output = outputs.element(boundBy: outputs.count - 1)
    reveal(output, in: list)
    let details = button(startingWith: "Could not start a session")
    let reason = text(containing: "did not finish within 5 minutes")
    let written = text(containing: "waiting for the status API")

    func tapAt(_ x: CGFloat, _ y: CGFloat) {
      app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y)).tap()
    }
    // The lines' own places on the screen, which hold while both are folded.
    let line = summary.restingFrame()
    let row = details.frame
    let detailsBottom = line.minY
    let outputBottom = line.maxY + 4 + line.height + 4

    // Across the line and at both ends of its 44 pt.
    for (x, y) in [
      (row.minX + 20, detailsBottom - 13), (row.midX, detailsBottom - 13), (row.maxX - 6, detailsBottom - 13),
      (row.midX, detailsBottom - 42), (row.midX, detailsBottom - 2),
    ] {
      tapAt(x, y)
      reason.waitOrFail()
      XCTAssertFalse(written.exists, "A tap on Details opened the script's output")
      XCTAssertEqual(details.value as? String, "Expanded")
      // The error's text is not under the button.
      reason.tap()
      XCTAssertEqual(details.value as? String, "Expanded")
      details.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
      reason.waitGone()
      XCTAssertEqual(details.value as? String, "Collapsed")
    }
    for y in [outputBottom - 13, line.midY, outputBottom + 4] {
      tapAt(row.midX, y)
      written.waitOrFail()
      XCTAssertFalse(reason.exists, "A tap on Script output opened the failure's details")
      tapAt(row.midX, outputBottom - 13)
      written.waitGone()
    }

    details.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    summary.waitGone()
    // Clear of the screen's edge, where the home indicator takes the taps.
    list.swipeUp(velocity: .slow)
    let words = reason.restingFrame()
    for y in [words.midY, words.maxY - 2] {
      tapAt(words.midX, y)
      XCTAssertEqual(output.value as? String, "Collapsed", "A tap on the failure's text opened the script's output")
      XCTAssertEqual(details.value as? String, "Expanded")
    }
    let outputLine = words.maxY + 4 + line.height / 2
    for x in [row.minX + 20, row.midX, row.maxX - 6] {
      tapAt(x, outputLine)
      written.waitOrFail()
      XCTAssertEqual(details.value as? String, "Expanded")
      tapAt(x, outputLine)
      written.waitGone()
    }
  }
}
