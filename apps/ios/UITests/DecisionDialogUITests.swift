import XCTest

/// Questions of a sentence or two are the system's confirmation, one that asks for a word its alert, and those with
/// more to read or choose a form sheet that opens at half the screen with both answers in its navigation bar.
final class DecisionDialogUITests: UITestCase {
  private static let largestType = [
    "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
  ]
  /// Longer than `DialogActionsHold.duration`, which a UI test cannot import, with room for a slow machine.
  private static let actionsHold: TimeInterval = 1

  // MARK: Form sheets

  @MainActor
  func testAFolderTrustPromptIsAnsweredOnlyByItsButtons() {
    launch(["-demoDevice", "0", "-demoPrompt", "trust"])
    let bar = app.navigationBars["Trust this folder?"].waitOrFail()
    // VoiceOver reads the whole name of the button the bar shows as Trust.
    bar.buttons["Trust and continue"].waitOrFail()
    drag(bar)
    XCTAssertTrue(bar.exists)
    tapSheetAction("Not now", in: "Trust this folder?")
    bar.waitGone()
  }

  /// At the largest type the reason is below the fold, where a form has not created its rows yet.
  @MainActor
  func testAnApprovalThatHasToWaitIsHeldBeforeItsReasonIsScrolledTo() {
    launch(["-demoDevice", "0", "-demoPrompt", "handoff"] + Self.largestType)
    let bar = app.navigationBars["Hand off a session?"].waitOrFail()
    let refuse = bar.buttons["Refuse"].waitOrFail()
    eventually("The request cannot be refused") { refuse.isEnabled }
    XCTAssertFalse(text(containing: "still working or waiting").exists, "The reason shows without scrolling")
    XCTAssertFalse(bar.buttons["Hand off session"].isEnabled, "The handoff can be approved")
  }

  @MainActor
  func testAQuickSecondTapDoesNotAnswerTheNextRequest() {
    launch(["-demoDevice", "0", "-demoPrompt", "requests"])
    let bar = app.navigationBars["Start a session?"].waitOrFail()
    text(containing: isolated("website")).waitOrFail()
    let approve = bar.buttons["Start session"].waitOrFail()
    eventually("The request cannot be approved") { approve.isEnabled && approve.isHittable }
    // More taps than two: the second can fall while the first answer is still on its way.
    approve.tap(withNumberOfTaps: 4, numberOfTouches: 1)
    // The first is answered and the second is still waiting.
    text(containing: isolated("docs")).waitOrFail()
    holds("A tap for the first request answered the next", for: Self.actionsHold) { approve.exists }
    tapSheetAction("Start session", in: "Start a session?")
    bar.waitGone()
  }

  @MainActor
  func testAHostKeyQuestionRisesForItsDetailsAndIsSwipedAway() {
    launch(["-demoPrompt", "hostKey"])
    let bar = app.navigationBars["Confirm the host key"].waitOrFail()
    let half = bar.restingFrame()
    tap("Learn more")
    text(containing: "ssh-keygen -lf").waitOrFail()
    if app.frame.width < 600 { XCTAssertLessThan(bar.restingFrame().minY, half.minY - 100) }
    app.terminate()

    launch(["-demoPrompt", "hostKey"])
    drag(bar.waitOrFail())
    bar.waitGone()
  }

  @MainActor
  func testADeviceKeyOfferTakesItsNoOnlyFromTheButton() {
    launch(["-demoPrompt", "deviceKey"])
    let bar = app.navigationBars["Turn on quick sign-in?"].waitOrFail()
    bar.buttons["Add key"].waitOrFail()
    drag(bar)
    XCTAssertTrue(bar.exists)
    tapSheetAction("Do not add", in: "Turn on quick sign-in?")
    bar.waitGone()
  }

  @MainActor
  func testAConfirmationOpensAtHalfTheScreenAndPullsUp() throws {
    launch(["-demoDevice", "0", "-demoSheet", "removeProject"])
    try XCTSkipIf(app.frame.width >= 600, "An iPad shows the sheet at its full height.")
    let bar = app.navigationBars["Remove project"].waitOrFail()
    let half = bar.restingFrame()
    XCTAssertGreaterThan(half.minY, app.frame.height * 0.35)
    raiseSheet("Remove project")
    XCTAssertLessThan(bar.restingFrame().minY, app.frame.height * 0.2)
    XCTAssertTrue(bar.buttons["End and remove"].isHittable)
    tapSheetAction("Cancel", in: "Remove project")
    bar.waitGone()
  }

  @MainActor
  func testAConfirmationTakesTheFullHeightAtTheLargestType() throws {
    launch(["-demoDevice", "0", "-demoSheet", "removeProject"] + Self.largestType)
    try XCTSkipIf(app.frame.width >= 600, "An iPad shows the sheet at its full height.")
    let bar = app.navigationBars["Remove project"].waitOrFail()
    XCTAssertLessThan(bar.restingFrame().minY, app.frame.height * 0.2)
  }

  @MainActor
  func testAnIPadShowsAConfirmationAtItsFullHeight() throws {
    launch(["-demoDevice", "0", "-demoSheet", "removeProject"])
    try XCTSkipUnless(usesHomeColumns, "Only an iPad with room for its columns")
    let bar = app.navigationBars["Remove project"].waitOrFail()
    XCTAssertLessThan(bar.restingFrame().minY, app.frame.height * 0.35)
    XCTAssertTrue(app.switches.firstMatch.waitOrFail().isHittable, "The last choice is below the fold")
  }

  /// The system leaves the destructive role uncolored in a bar.
  @MainActor
  func testOnlyADestructiveConfirmingButtonIsRed() throws {
    launch(["-demoDevice", "0", "-demoSheet", "removeProject"])
    let remove = app.navigationBars["Remove project"].waitOrFail().buttons["End and remove"].waitOrFail()
    _ = remove.restingFrame()
    eventually("The button that removes is not red") { self.shows(.red, in: remove) }
    app.terminate()

    launch(["-demoDevice", "0"])
    let row = button(startingWith: "Lead the navigation milestone")
    scrollSidebar(to: row)
    menu(on: row)
    tapMenuItem("Archive")
    let archive = app.navigationBars["Archive session"].waitOrFail().buttons["Archive"].waitOrFail()
    _ = archive.restingFrame()
    eventually("Archiving is not in the accent color") { self.shows(.accent, in: archive) }
    XCTAssertFalse(shows(.red, in: archive), "A button that destroys nothing is red")
  }

  private enum Tone { case red, accent }

  /// Whether anything in `element` is drawn in a clear red, or in a clear blue, the accent at first.
  @MainActor
  private func shows(_ tone: Tone, in element: XCUIElement) -> Bool {
    guard element.exists, !element.frame.isEmpty, let image = element.screenshot().image.cgImage else { return false }
    var bytes = [UInt8](repeating: 0, count: image.width * image.height * 4)
    let drawn = bytes.withUnsafeMutableBytes { buffer in
      guard
        let context = CGContext(
          data: buffer.baseAddress, width: image.width, height: image.height, bitsPerComponent: 8,
          bytesPerRow: image.width * 4, space: CGColorSpaceCreateDeviceRGB(),
          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
      else { return false }
      context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
      return true
    }
    guard drawn else { return false }
    return stride(from: 0, to: bytes.count, by: 4).contains {
      let (red, green, blue) = (Int(bytes[$0]), Int(bytes[$0 + 1]), Int(bytes[$0 + 2]))
      return tone == .red ? red > 180 && green < 110 && blue < 110 : blue > 180 && red < 80
    }
  }

  // MARK: System confirmations and alerts

  /// The demo's projects with a git status, and answers to a pull and a restore that come this many seconds later.
  private func git(delay: Int, _ more: [String] = []) -> [String] {
    ["-demoDevice", "0", "-demoProjectRows", "YES", "-demoPull", "needsMerge", "-demoGitDelay", "\(delay)"] + more
  }

  @MainActor private var restoreQuestion: XCUIElement {
    text(containing: "The file changes in \(isolated("octoboard"))")
  }
  @MainActor private var mergeQuestion: XCUIElement { app.alerts["Pull and merge"] }

  /// Opens the Git menu of the project octoboard.
  @MainActor
  private func openGitMenu() {
    let project = button(startingWith: "octoboard")
    scrollSidebar(to: project)
    menu(on: project)
    tapMenuItem("Git")
  }

  @MainActor
  func testRestoringChangesIsAskedInAConfirmationAndRunsOnce() {
    launch(git(delay: 20))
    openGitMenu()
    tapMenuItem("Restore file changes")
    restoreQuestion.waitOrFail()
    XCTAssertFalse(app.navigationBars["Restore file changes"].exists, "The question is a sheet")
    dismissConfirmation()
    restoreQuestion.waitGone()

    openGitMenu()
    tapMenuItem("Restore file changes")
    restoreQuestion.waitOrFail()
    frontButton("Restore file changes").tap()
    restoreQuestion.waitGone()
    openGitMenu()
    XCTAssertFalse(button("Restore file changes").waitOrFail().isEnabled, "A restore under way can be asked again")
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.95)).tap()
    text(containing: "File changes restored").waitOrFail(30)
  }

  @MainActor
  func testARefusedRestoreSaysSoAndCanBeAskedAgain() {
    launch(git(delay: 0, ["-demoRefuse", "restore_not_on_branch"]))
    openGitMenu()
    tapMenuItem("Restore file changes")
    restoreQuestion.waitOrFail()
    frontButton("Restore file changes").tap()
    let alert = app.alerts["Could not restore the file changes"].waitOrFail()
    XCTAssertTrue(
      alert.staticTexts.matching(NSPredicate(format: "label CONTAINS 'This project is not on a branch.'"))
        .firstMatch.exists)
    alert.buttons.firstMatch.tap()
    alert.waitGone()
    openGitMenu()
    XCTAssertTrue(button("Restore file changes").waitOrFail().isEnabled)
  }

  /// The answer to a pull takes as long as a fetch does, and its row can be scrolled away by then.
  @MainActor
  func testAPullAsksToMergeAfterItsRowIsScrolledAway() throws {
    // Large rows, so the list is longer than the screen.
    launch(git(delay: 20, ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"]))
    try XCTSkipIf(usesHomeColumns, "An iPad's screen is too tall for the row to leave it.")
    openGitMenu()
    tapMenuItem("Pull current branch")
    let project = button(startingWith: "octoboard")
    let x: CGFloat = 0.35
    for _ in 0..<4 where project.exists && project.isHittable {
      app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.8)).press(
        forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.2)))
    }
    XCTAssertFalse(project.exists && project.isHittable, "The row is still on screen")
    XCTAssertFalse(mergeQuestion.exists, "The answer came before the row was gone")
    mergeQuestion.waitOrFail(30).buttons["Pull and merge"].tap()
    mergeQuestion.waitGone()
    holds("The question came back") { !self.mergeQuestion.exists }
  }

  @MainActor
  func testAPullWaitsForTheQuestionThatIsOpen() {
    launch(git(delay: 10))
    openGitMenu()
    tapMenuItem("Pull current branch")
    openGitMenu()
    tapMenuItem("Restore file changes")
    restoreQuestion.waitOrFail()
    XCTAssertFalse(mergeQuestion.exists, "The answer came before the other question was open")
    holds("The pull took the place of the question open", for: 12) {
      self.restoreQuestion.exists && !self.mergeQuestion.exists
    }
    dismissConfirmation()
    mergeQuestion.waitOrFail()
    XCTAssertFalse(restoreQuestion.exists)
    mergeQuestion.buttons["Cancel"].tap()
    mergeQuestion.waitGone()
  }

  @MainActor
  func testClosingABusyTerminalIsAlwaysAsked() {
    launch(["-demoDevice", "0", "-demoBusyTerminal", "YES"])
    let projectRow = button("project-fold-p-octoboard")
    scrollSidebar(to: projectRow)
    menu(on: projectRow)
    tapMenuItem("Open panel")
    tapMenuItem("Terminal")
    let terminal = button(startingWith: "Actions for terminal")
    terminal.waitOrFail().tap()
    tapMenuItem("Close terminal")
    let question = text(containing: "Closing it ends what runs there.").waitOrFail()
    dismissConfirmation()
    question.waitGone()
    XCTAssertTrue(terminal.exists)
    terminal.tap()
    tapMenuItem("Close terminal")
    question.waitOrFail()
    frontButton("Close terminal").tap()
    terminal.waitGone()
  }

  // MARK: A request that arrives while a question is open

  /// Starts with a session's request on its way, `delay` seconds after the start, asks a question with `ask`, and checks
  /// that it stays while the request arrives, which then comes up once `dismiss` has closed the question.
  @MainActor
  private func expectRequestToWait(
    after delay: Int = 14, _ arguments: [String] = [], ask: @MainActor () -> XCUIElement, dismiss: @MainActor () -> Void
  ) {
    launch(
      ["-demoDevice", "0", "-demoPrompt", "request", "-demoPromptDelay", "\(delay)"] + arguments)
    let request = app.navigationBars["Start a session?"]
    let question = ask().waitOrFail()
    XCTAssertFalse(request.exists, "The request came before the question was open")
    holds("The request took the place of the question", for: TimeInterval(delay + 1)) {
      question.exists && !request.exists
    }
    dismiss()
    request.waitOrFail()
    tapSheetAction("Refuse", in: "Start a session?")
    request.waitGone()
  }

  @MainActor
  func testARequestWaitsForAConfirmation() {
    expectRequestToWait(after: 30, ["-demoProjectRows", "YES"]) {
      openGitMenu()
      tapMenuItem("Restore file changes")
      return restoreQuestion
    } dismiss: {
      dismissConfirmation()
    }
  }

  @MainActor
  func testARequestWaitsForAWordBeingTyped() {
    var typed: XCUIElement?
    expectRequestToWait {
      tap("Actions for workspace \(isolated("Octoboard"))")
      tapMenuItem("Delete workspace")
      let alert = app.alerts["Delete workspace"].waitOrFail()
      let word = wordField(in: alert)
      word.typeText("DEL")
      typed = word
      return alert
    } dismiss: {
      XCTAssertEqual(typed?.value as? String, "DEL")
      app.alerts["Delete workspace"].buttons["Cancel"].tap()
    }
  }

  @MainActor
  func testDeletingAWorkspaceAsksForTheWordInAnAlert() {
    launch(["-demoDevice", "0"])
    tap("Actions for workspace \(isolated("Octoboard"))")
    tapMenuItem("Delete workspace")
    let alert = app.alerts["Delete workspace"].waitOrFail()
    let delete = alert.buttons["Delete"].waitOrFail()
    XCTAssertFalse(delete.isEnabled, "Delete works before the word is typed")
    let word = wordField(in: alert)
    word.typeText("DELETE")
    eventually("Delete does not work with the word typed") { delete.isEnabled }
    XCTAssertEqual(wordField(in: alert).value as? String, "DELETE")
    alert.buttons["Cancel"].tap()
    alert.waitGone()

    // Opened again, the field has its name before anything is tapped, and none of what was typed.
    tap("Actions for workspace \(isolated("Octoboard"))")
    tapMenuItem("Delete workspace")
    XCTAssertEqual(wordField(in: alert).value as? String ?? "", "")
    XCTAssertFalse(delete.isEnabled)
    alert.buttons["Cancel"].tap()
    alert.waitGone()
    XCTAssertTrue(button("Actions for workspace \(isolated("Octoboard"))").exists)
  }

  @MainActor
  func testDeletingAllMemoriesNamesTheFieldForTheWord() {
    launch(["-demoDevice", "0", "-demoSheet", "workspaceMemory"])
    app.navigationBars["Workspace memory"].buttons["More"].waitOrFail().tap()
    tapMenuItem("Delete all")
    let alert = app.alerts["Delete all entries"].waitOrFail()
    let word = wordField(in: alert)
    // The word is asked for in the message, so the field shows no placeholder.
    XCTAssertEqual(word.placeholderValue ?? "", "")
    alert.buttons["Cancel"].tap()
    alert.waitGone()
  }

  /// The field of `alert` by the name VoiceOver reads.
  @MainActor
  private func wordField(in alert: XCUIElement, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
    alert.textFields["Type \(isolated("DELETE")) to confirm"].waitOrFail(file: file, line: line)
  }

  /// Leaves a confirmation unanswered: its Cancel, or a tap beside the popover an iPad shows without one.
  @MainActor
  private func dismissConfirmation() {
    let cancel = button("Cancel")
    if cancel.exists && cancel.isHittable {
      cancel.tap()
    } else {
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.95)).tap()
    }
  }

  /// Pulls the sheet down by its bar.
  @MainActor
  private func drag(_ bar: XCUIElement) {
    let top = bar.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    top.press(forDuration: 0.05, thenDragTo: top.withOffset(CGVector(dx: 0, dy: app.frame.height * 0.7)))
  }
}
