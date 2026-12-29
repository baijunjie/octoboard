import XCTest
import notify

/// Composer input, attachments and queue layout beneath the session terminal.
final class ComposerUITests: UITestCase {
  @MainActor
  func testSessionWarningsShareTheTopBannerAndDismissTogether() {
    launchDetail(["-demoDevice", "0", "-demoSkippedItems", "single", "-demoComposerWarning", "YES"])
    let count = text("2 items to note").waitOrFail()
    let all = button("All").waitOrFail()
    let close = button("Dismiss all").waitOrFail()
    let field = app.textViews["Message to the session"].waitOrFail()
    let warning = app.descendants(matching: .any)
      .matching(NSPredicate(format: "label CONTAINS %@", "did not send a message")).firstMatch
    for action in [all, close] {
      XCTAssertGreaterThanOrEqual(action.frame.width, 44)
      XCTAssertGreaterThanOrEqual(action.frame.height, 44)
      XCTAssertTrue(action.isHittable)
    }
    XCTAssertEqual(all.frame.maxX, close.frame.minX, accuracy: 1)
    XCTAssertLessThanOrEqual(close.frame.maxY, field.frame.minY)
    XCTAssertFalse(warning.exists)
    capture("Session warning banner")

    all.tap()
    let list = app.descendants(matching: .any)
      .matching(NSPredicate(format: "label == %@", "Items to note in this session")).firstMatch
    list.waitOrFail()
    warning.waitOrFail()
    let skipped = text("1 skill was left out of this session.").waitOrFail()
    capture("Session warning list")

    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)).tap()
    list.waitGone()
    close.tap()
    count.waitGone()
    XCTAssertFalse(warning.exists)
    XCTAssertFalse(skipped.exists)
    XCTAssertFalse(button("Dismiss").exists, "A warning was left")
    XCTAssertTrue(field.isHittable)
  }

  /// The primary action stays below the field before and after a soft wrap. Neither changing the send mode
  /// nor hiding the keyboard submits the draft.
  @MainActor
  func testWrappedDraftKeepsItsWidthWhenTheKeyboardCloses() {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-lead"])
    let field = app.textViews["Message to the session"]
    field.waitOrFail()
    XCTAssertFalse(queuedCount.exists)
    XCTAssertFalse(button("Send").isEnabled)
    assertToolbarBelow(field, action: "Send")
    let width = field.frame.width
    capture("Empty")
    field.tap()
    let draft = String(repeating: "Keep this draft in the editor. ", count: 8) + "End"
    field.typeText(String(draft.prefix(4)))
    assertToolbarBelow(field, action: "Send")
    capture("Single line")
    field.typeText(String(draft.dropFirst(4)))
    assertToolbarBelow(field, action: "Send")
    XCTAssertEqual(field.frame.width, width, accuracy: 1)
    capture("Wrapped")
    tap("When to send")
    tap("Manual")
    button("Add to queue").waitOrFail()
    XCTAssertEqual(button("When to send").value as? String, "Manual")
    tap("Hide keyboard")
    app.keyboards.firstMatch.waitGone()
    assertToolbarBelow(field, action: "Add to queue")
    XCTAssertEqual(field.frame.width, width, accuracy: 1)
    XCTAssertEqual(field.value as? String, draft)
    XCTAssertFalse(button("Withdraw").exists)
    capture("Manual")
  }

  @MainActor
  func testLineBreakWhileWorkingKeepsStopSeparateFromSend() {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-sync"])
    let field = app.textViews["Message to the session"]
    field.waitOrFail()
    let stop = button("Stop").waitOrFail()
    XCTAssertTrue(stop.isHittable)
    let stopX = stop.frame.midX
    XCTAssertEqual(stop.frame.maxX, button("When to send").frame.minX, accuracy: 1)
    XCTAssertFalse(button("Send").isEnabled)
    field.tap()
    let draft = "First line\nSecond line"
    field.typeText(draft)
    assertToolbarBelow(field, action: "Send")
    XCTAssertEqual(stop.frame.midX, stopX, accuracy: 1)
    XCTAssertTrue(button("Send").isEnabled)
    tap("Hide keyboard")
    app.keyboards.firstMatch.waitGone()
    assertToolbarBelow(field, action: "Send")
    XCTAssertTrue(stop.isHittable)
    XCTAssertEqual(stop.frame.midX, stopX, accuracy: 1)
    XCTAssertEqual(field.value as? String, draft)
    capture("Working")
  }

  @MainActor
  func testWorkingDraftKeepsEveryActionAtAccessibilitySize() {
    launchDetail([
      "-demoDevice", "0", "-demoSession", "s-sync",
      "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
    ])
    let field = app.textViews["Message to the session"]
    field.waitOrFail().tap()
    field.typeText("Check")
    assertToolbarBelow(field, action: "Send")
    tap("When to send")
    tap("Manual")
    tap("Add to queue")
    button("1 queued message").waitOrFail()
    let stop = button("Stop")
    let stopX = stop.frame.midX
    XCTAssertEqual(stop.frame.maxX, queuedCount.frame.minX, accuracy: 1)
    XCTAssertFalse(button("Add to queue").isEnabled)
    assertQueueButton(before: "When to send")
    field.tap()
    field.typeText("Next")
    assertToolbarBelow(field, action: "Add to queue")
    XCTAssertEqual(stop.frame.midX, stopX, accuracy: 1)
    let toolLabels = [
      "Attach", "composer.pasteImage", "Terminal shortcuts", "Hide keyboard", "Stop", "1 queued message",
      "When to send", "Add to queue",
    ]
    let tools = toolLabels.map { button($0) }
    let leadingTools = app.scrollViews.containing(NSPredicate(format: "label == %@", "Terminal shortcuts")).firstMatch
    for (label, tool) in zip(toolLabels, tools) {
      if label == "Hide keyboard", leadingTools.exists,
        !tool.isHittable || tool.frame.maxX > leadingTools.frame.maxX + 0.5 || tool.frame.width < 44
      {
        leadingTools.swipeLeft()
      }
      XCTAssertTrue(tool.isHittable, "\(label) is out of reach")
      XCTAssertGreaterThanOrEqual(tool.frame.width, 44)
      XCTAssertGreaterThanOrEqual(tool.frame.height, 44)
      XCTAssertLessThanOrEqual(tool.frame.maxY, keyboardTop + 1)
    }
    for (left, right) in zip(tools, tools.dropFirst()) {
      XCTAssertLessThanOrEqual(left.frame.maxX, right.frame.minX)
    }
  }

  @MainActor
  func testQueuedSessionKeepsMultilineDraftAfterKeyboardDismissal() {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-coord"])
    let field = app.textViews["Message to the session"]
    field.waitOrFail().tap()
    let draft = "One\nTwo\nThree\nFour\nFive\nSix\nSeven"
    field.typeText(draft)
    assertToolbarBelow(field, action: "Add to queue")
    assertQueueButton(before: "When to send")
    XCTAssertEqual(queuedCount.value as? String, "1 not delivered")
    capture("Queued typing")
    field.swipeDown()
    capture("Scrolled to top")
    tap("Hide keyboard")
    app.keyboards.firstMatch.waitGone()
    assertToolbarBelow(field, action: "Add to queue")
    XCTAssertEqual(field.value as? String, draft)
    XCTAssertTrue(queuedCount.isHittable)
    XCTAssertFalse(button("Withdraw").exists)
    assertQueueButton(before: "When to send")
    capture("Queued")
  }

  @MainActor
  private func assertToolbarBelow(_ field: XCUIElement, action: String) {
    let primary = button(action)
    let attach = button("Attach")
    let mode = button("When to send")
    eventually("The primary action should share the toolbar below the full-width field") {
      primary.isHittable && attach.isHittable && mode.isHittable
        && field.frame.maxX > primary.frame.midX && field.frame.maxY <= primary.frame.minY
        && abs(primary.frame.midY - attach.frame.midY) <= 1 && attach.frame.maxX <= mode.frame.minX
        && abs(attach.frame.midY - mode.frame.midY) <= 1 && abs(mode.frame.maxX - primary.frame.minX) <= 1
    }
    XCTAssertEqual(app.buttons.matching(identifier: action).count, 1)
    XCTAssertGreaterThanOrEqual(primary.frame.width, 44)
    XCTAssertGreaterThanOrEqual(primary.frame.height, 44)
  }

  @MainActor
  private func capture(_ name: String) {
    let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }

  /// The image button follows clipboard changes while visible and attaches a single chip on tap.
  @MainActor
  func testAttachControlOffersAClipboardImage() {
    // A clipboard of the demo's own, which holds text until the notification puts an image on it.
    launchDetail(["-demoDevice", "0", "-demoClipboard", "YES"])
    button("Attach").waitOrFail()
    let paste = button("composer.pasteImage")
    paste.waitOrFail()
    let attach = button("Attach")
    let mode = button("When to send")
    for tool in [attach, paste, mode] {
      XCTAssertGreaterThanOrEqual(tool.frame.width, 44)
      XCTAssertGreaterThanOrEqual(tool.frame.height, 44)
      XCTAssertEqual(tool.frame.midY, attach.frame.midY, accuracy: 1)
    }
    let field = app.textViews["Message to the session"]
    // How many image chips the field's value names.
    let chips = { ((field.value as? String)?.components(separatedBy: "image-").count ?? 1) - 1 }
    XCTAssertFalse(paste.isEnabled)
    XCTAssertEqual(chips(), 0)

    notify_post("dev.octoboard.demo.clipboard.image")
    eventually("Paste did not enable for an image") { paste.isEnabled }
    paste.tap()
    eventually("The pasted image is not a chip in the field") { chips() > 0 }
    XCTAssertEqual(chips(), 1, "Text on the clipboard was attached as an image")
    XCTAssertFalse(app.alerts["Could not attach the file"].exists)
  }

  /// What the composer tests type: long enough to fill the field's five lines on any iPhone or iPad.
  private static let longMessage = String(
    repeating: "Check the width rule, then run the layout tests again and tell me which still fail and why. ", count: 6)

  /// Below the terminal, the composer's field grows a line at a time as its text wraps, up to
  /// five lines: the composer takes its own height and the terminal the rest. The session's queued messages are withdrawn
  /// first, so the field's five lines fit above the keyboard on any iPhone, its buttons under it. Sharing the height out between the two left
  /// the field squeezed between line heights, a layout that never settled and froze the app as the text wrapped (main
  /// thread busy, memory climbing).
  @MainActor
  func testTheComposerGrowsBelowTheTerminal() {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-coord"])
    queuedCount.waitOrFail().tap()
    let actions = button("Message actions")
    actions.waitOrFail()
    var withdrawn = 0
    while withdrawn < 10, actions.waitForExistence(timeout: 2) {
      actions.tap()
      tap("Withdraw")
      withdrawn += 1
    }
    actions.waitGone()
    let field = app.textViews["Message to the session"]
    field.waitOrFail().tap()
    let oneLine = field.frame.height
    // The last part typed as a person types, so the field relays itself out at several wraps.
    let text = Self.longMessage
    field.typeText(String(text.dropLast(100)))
    for character in text.suffix(100) { field.typeText(String(character)) }
    eventually("The field did not grow to five lines (\(field.frame.height) points, one line \(oneLine))") {
      field.frame.height >= oneLine * 4.5
    }
  }

  @MainActor
  func testQueuePreviewKeepsTheFullMessageForViewingAndEditing() {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-lead"])
    tap("When to send")
    tap("Manual")
    let field = app.textViews["Message to the session"]
    let original = "## dasdasd\n\nDa\n\n\n\n\nDads\n" + String(repeating: "Long message ", count: 10) + "end"
    field.waitOrFail().tap()
    field.typeText(original)
    tap("Add to queue")
    tap("1 queued message")
    let preview = button(startingWith: "## dasdasd Da Dads Long message").waitOrFail()
    XCTAssertLessThan(preview.frame.height, 55)
    preview.tap()
    app.staticTexts.matching(NSPredicate(format: "label == %@", original)).firstMatch.waitOrFail()
    app.navigationBars.buttons.firstMatch.tap()
    tap("Message actions")
    tap("Edit")
    button("Cancel").waitOrFail()
    XCTAssertEqual(app.textViews["Queued message"].value as? String, original)
    tap("Save")
    button("When to send").waitOrFail()
    tap("1 queued message")
    preview.waitOrFail()
  }

  @MainActor
  func testQueueDragPersistsAndActionsKeepTheDraft() {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-coord"])
    let field = app.textViews["Message to the session"]
    field.waitOrFail().tap()
    let draft = "Keep my draft"
    field.typeText(draft)
    XCTAssertFalse(button("Withdraw").exists)
    tap("3 queued messages")
    let command = button("/compact").waitOrFail()
    let first = button(startingWith: "Once the sidebar")
    first.waitOrFail()
    XCTAssertLessThan(first.frame.minY, command.frame.minY)
    capture("Queue sheet")
    let handles = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Reorder'"))
    let start = handles.element(boundBy: 0).waitOrFail()
    let end = handles.element(boundBy: 1)
    start.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(
      forDuration: 0.6, thenDragTo: end.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 1)))
    eventually("The command should precede the moved message") { command.frame.minY < first.frame.minY }
    tap("Close")
    XCTAssertEqual(field.value as? String, draft)
    tap("3 queued messages")
    command.waitOrFail()
    XCTAssertLessThan(command.frame.minY, first.frame.minY)
    tap("Message actions")
    tap("Edit")
    let cancel = button("Cancel").waitOrFail()
    let save = button("Save").waitOrFail()
    eventually("Save should replace the primary action beside Cancel") {
      abs(save.frame.midY - cancel.frame.midY) <= 1 && cancel.frame.maxX <= save.frame.minX && cancel.isHittable
        && save.isHittable
    }
    XCTAssertFalse(button("Add to queue").exists)
    XCTAssertFalse(button("When to send").exists)
    XCTAssertEqual(cancel.frame.width, 44, accuracy: 1)
    assertQueueButton(before: "Cancel")
    capture("Editing")
    tap("Cancel")
    eventually("Cancelling the edit should restore the draft") { field.value as? String == draft }
    tap("3 queued messages")
    tap("Send now")
    command.waitGone()
    tap("Message actions")
    tap("Withdraw")
    first.waitGone()
    tap("Close")
    tap("1 queued message")
    button("Message actions").waitOrFail()
    XCTAssertFalse(handles.firstMatch.exists)
    tap("Message actions")
    tap("Withdraw")
    button("Message actions").waitGone()
    XCTAssertFalse(queuedCount.exists)
    XCTAssertEqual(field.value as? String, draft)
  }

  @MainActor
  private func assertQueueButton(before label: String) {
    let queue = queuedCount.waitOrFail()
    let next = button(label).waitOrFail()
    XCTAssertTrue(queue.isHittable)
    XCTAssertEqual(queue.frame.width, 44, accuracy: 1)
    XCTAssertGreaterThanOrEqual(queue.frame.height, 44)
    XCTAssertEqual(queue.frame.maxX, next.frame.minX, accuracy: 1)
    XCTAssertEqual(queue.frame.midY, next.frame.midY, accuracy: 1)
  }

  @MainActor
  private var queuedCount: XCUIElement {
    app.buttons.matching(NSPredicate(format: "label MATCHES '[0-9]+ queued messages?'")).firstMatch
  }

  /// The top of what the keyboard leaves of the window.
  @MainActor
  private var keyboardTop: CGFloat {
    let keyboard = app.keyboards.firstMatch
    return keyboard.exists ? keyboard.frame.minY : app.windows.firstMatch.frame.maxY
  }

  /// Opens the session idle with its send mode When idle, its messages queued, on a phone on its side, and types a long
  /// message with the keyboard up.
  @MainActor
  private func typeOnAPhoneOnItsSide() throws -> XCUIElement {
    try XCTSkipIf(UIDevice.current.userInterfaceIdiom == .pad, "An iPad on its side leaves the composer room")
    XCUIDevice.shared.orientation = .landscapeLeft
    addTeardownBlock { @MainActor in XCUIDevice.shared.orientation = .portrait }
    launchDetail(["-demoDevice", "0", "-demoSession", "s-coord"])
    queuedCount.waitOrFail()
    let field = app.textViews["Message to the session"]
    field.waitOrFail().tap()
    field.typeText(Self.longMessage)
    return field
  }

  /// A phone on its side with the keyboard up leaves the composer little height: it shares it out so that it stays in
  /// the window above the keyboard, its button in reach, and the terminal keeps a strip above it; the queue
  /// button remains reachable.
  @MainActor
  func testTheComposerStaysOnScreenOnAPhoneOnItsSide() throws {
    let field = try typeOnAPhoneOnItsSide()
    assertToolbarBelow(field, action: "Add to queue")
    assertQueueButton(before: "When to send")
    capture("Landscape")
    let window = app.windows.firstMatch.frame
    eventually("The field runs off the window (\(field.frame) in \(window))") {
      window.contains(field.frame) && field.frame.maxY <= self.keyboardTop + 1
    }
    // The session queues what is sent while it is idle in its mode When idle.
    let send = button("Add to queue")
    XCTAssertTrue(send.isHittable, "The composer's send button is out of reach")
    XCTAssertLessThanOrEqual(send.frame.maxY, keyboardTop + 1, "The composer's send button is under the keyboard")
    XCTAssertTrue(queuedCount.isHittable)
    XCTAssertFalse(button("Send now").exists)
    let terminal = app.otherElements["Terminal input"].firstMatch
    XCTAssertLessThanOrEqual(terminal.frame.maxY, min(queuedCount.frame.minY, field.frame.minY))
  }

  @MainActor
  func testQueueOpensFromTheCompactToolbar() throws {
    _ = try typeOnAPhoneOnItsSide()
    queuedCount.waitOrFail().tap()
    button("Send now").waitOrFail()
    tap("Close")
    queuedCount.waitOrFail()
    XCTAssertFalse(button("Send now").exists)
  }

  /// An interrupted session on a phone on its side: its "Not running" card and the composer share the view. With the keyboard up the composer stays above the keyboard, its send
  /// button in reach, the card yielding where no form of it fits; lowering the keyboard brings the card's Resume back.
  @MainActor
  func testAnInterruptedSessionsCardLeavesTheComposerAboveTheKeyboard() throws {
    try XCTSkipIf(UIDevice.current.userInterfaceIdiom == .pad, "An iPad on its side leaves the composer room")
    XCUIDevice.shared.orientation = .landscapeLeft
    addTeardownBlock { @MainActor in XCUIDevice.shared.orientation = .portrait }
    launchDetail(["-demoDevice", "0", "-demoSession", "s-docs"])
    let resume = button("Resume")
    resume.waitOrFail()
    XCTAssertTrue(resume.isHittable, "The card's Resume is out of reach")
    let field = app.textViews["Message to the session"]
    field.waitOrFail().tap()
    app.keyboards.firstMatch.waitOrFail()
    let window = app.windows.firstMatch.frame
    eventually("The field runs under the keyboard (\(field.frame), keyboard at \(keyboardTop))") {
      window.contains(field.frame) && field.frame.maxY <= self.keyboardTop + 1
    }
    let send = app.buttons.matching(NSPredicate(format: "label IN {'Send', 'Add to queue'}")).firstMatch
    XCTAssertTrue(send.isHittable, "The composer's send button is out of reach")
    XCTAssertLessThanOrEqual(send.frame.maxY, keyboardTop + 1, "The composer's send button is under the keyboard")
    if resume.exists {
      XCTAssertTrue(resume.isHittable, "The card's Resume is shown out of reach")
      XCTAssertLessThanOrEqual(resume.frame.maxY, field.frame.minY, "The card overlaps the composer")
    }
    tap("Hide keyboard")
    app.keyboards.firstMatch.waitGone()
    resume.waitOrFail()
    XCTAssertTrue(resume.isHittable, "The card's Resume does not come back in reach")
  }
}
