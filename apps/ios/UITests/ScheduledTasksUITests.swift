import XCTest

/// The Scheduled tasks page: a task's script step on its form, saved alongside another change without being lost, and
/// what each run's script came to in its run history; the catch-up window of missed runs; and the notification
/// switches the daemon holds.
final class ScheduledTasksUITests: UITestCase {
  /// The task's page: the scroll view that holds its header's Run now, not the device's sidebar behind the sheet, which
  /// an iPad also shows. Found once and then held by its position.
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

  /// The demo's script task opens on its form with its script shown; turning automatic archiving on and saving leaves
  /// the script as saved. The demo daemon applies the update as the daemon does, so a save that cleared or changed the
  /// script would show on the form it reads back.
  @MainActor
  func testSavingAnotherPartLeavesTheScriptAsSaved() {
    launch(["-demoDevice", "0", "-demoSheet", "scheduledTaskScript"])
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
    launch(["-demoDevice", "0", "-demoSheet", "scheduledTaskScript"])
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
    launch(["-demoDevice", "0", "-demoSheet", "scheduledTask"])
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
  }

  /// A timeout typed into its field is saved by a Save pressed while the number pad is still up, and the field, beside
  /// its stepper, is reached by its name.
  @MainActor
  func testATypedTimeoutIsSavedWithTheKeyboardUp() {
    launch(["-demoDevice", "0", "-demoSheet", "scheduledTaskScript"])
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
    app.navigationBars.buttons["Scheduled tasks"].firstMatch.waitOrFail().tap()
    button(startingWith: "Fix a failing main").waitOrFail().tap()
    let reopened = app.textFields["Timeout"].firstMatch
    reveal(reopened, in: taskPage)
    XCTAssertEqual(reopened.value as? String, "7", "The typed timeout was not saved")
  }

  /// The timeout field takes focus from a tap anywhere in its 44 pt target, above and below the text it draws.
  @MainActor
  func testTheTimeoutFieldFocusesFromItsWholeTarget() {
    for dy in [0.5, -0.4, 1.4] {
      launch(["-demoDevice", "0", "-demoSheet", "scheduledTaskScript"])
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
    launch(["-demoDevice", "0", "-demoSheet", "scheduledTaskScript"])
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
  }

  /// Settings' Notifications section shows the daemon's switches in their groups; one written reads back.
  @MainActor
  func testNotificationSwitchesAreTheDaemons() {
    launch(["-demoDevice", "0", "-demoSheet", "settings:notifications"])
    let waiting = app.switches.matching(
      NSPredicate(format: "label BEGINSWITH %@", "Notify when a session is waiting for you")
    ).firstMatch
    waiting.waitOrFail()
    XCTAssertEqual(waiting.value as? String, "1")
    let started = app.switches.matching(
      NSPredicate(format: "label BEGINSWITH %@", "Notify when a run starts a session")
    )
    .firstMatch
    reveal(started, in: app.collectionViews.firstMatch)
    XCTAssertEqual(started.value as? String, "0")
    started.switches.firstMatch.exists ? started.switches.firstMatch.tap() : started.tap()
    eventually("The switch did not turn on") { started.value as? String == "1" }
    text(containing: "You are notified each time a scheduled task run starts its session").waitOrFail()
  }
}
