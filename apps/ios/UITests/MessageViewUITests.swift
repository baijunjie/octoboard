import XCTest

/// What a session's view switch, its composer, its prompt cards and its rows do: the message view and the conversation
/// view in turn, a clipboard image offered for pasting, a composer that grows under a long conversation, a permission
/// prompt answered from its card, and a short reply appended while the list is shown taking its place in it.
final class MessageViewUITests: UITestCase {
  /// The top bar switches the session between its message view and its conversation view, and the composer stays in
  /// both.
  @MainActor
  func testSwitchesBetweenTheMessageViewAndTheConversationView() {
    launch(["-demoDevice", "0", "-demoView", "messages"])
    tap("Show conversation view")
    app.otherElements["Terminal input"].waitOrFail()
    app.textViews["Message to the session"].waitOrFail()
    tap("Show message view")
    app.otherElements["Terminal input"].waitGone()
    app.textViews["Message to the session"].waitOrFail()
    button("Show conversation view").waitOrFail()
  }

  /// The attach control offers its menu, and the system's paste button, which pastes only an image, even one copied
  /// while the control was shown; pasting it attaches it without a prompt or a failure. The system draws the button
  /// out of the app's process, and XCUITest reads it as enabled whatever the clipboard holds, so what is checked is
  /// that a tap with no image on the clipboard attaches nothing: the image pasted next is the only attachment. An
  /// attachment is a chip in the field, which the field's value reads by its name ("image-…"), its Remove among the
  /// field's VoiceOver actions.
  @MainActor
  func testAttachControlOffersAClipboardImage() {
    UIPasteboard.general.string = "no image"
    launch(["-demoDevice", "0", "-demoView", "messages"])
    button("Attach").waitOrFail()
    let paste = button("Paste")
    paste.waitOrFail()
    paste.tap()

    UIGraphicsBeginImageContext(CGSize(width: 8, height: 8))
    UIColor.systemTeal.setFill()
    UIRectFill(CGRect(x: 0, y: 0, width: 8, height: 8))
    UIPasteboard.general.image = UIGraphicsGetImageFromCurrentImageContext()
    UIGraphicsEndImageContext()
    paste.tap()
    let field = app.textViews["Message to the session"]
    // How many image chips the field's value names.
    let chips = { ((field.value as? String)?.components(separatedBy: "image-").count ?? 1) - 1 }
    eventually("The pasted image is not a chip in the field") { chips() > 0 }
    XCTAssertEqual(chips(), 1, "Text on the clipboard was attached as an image")
    XCTAssertFalse(app.alerts["Could not attach the file"].exists)
  }

  /// A reply that arrives whole while the list is shown, as Claude Code's, Codex's and Grok Build's do, takes its
  /// place in the list, however short: a one-word reply laid out before its text was filled in once took no height.
  @MainActor
  func testAShortReplyAppendedWhileShownIsDrawn() {
    launch(["-demoDevice", "0", "-demoView", "messages", "-demoDirectReplies", "YES"])
    text("Thanks.").waitOrFail(30)
    for reply in ["queued-ok", "Blue"] {
      let row = text(reply)
      eventually("\(reply) is not drawn in the list") { row.exists && row.frame.height > 10 }
    }
  }

  /// The prompt the waiting session's agent shows is a card in its message view; choosing an answer sends it, and the
  /// card goes once the daemon withdraws the prompt.
  @MainActor
  func testAPermissionPromptIsAnsweredFromItsCard() {
    launch(["-demoDevice", "0", "-demoView", "messages"])
    text("Permission needed").waitOrFail()
    tap("Yes")
    text("Permission needed").waitGone()
  }

  /// What the composer tests type: long enough to fill the field's five lines on any iPhone or iPad.
  private static let longMessage = String(
    repeating: "Check the width rule, then run the layout tests again and tell me which still fail and why. ", count: 6)

  /// Under a conversation longer than the screen, the composer's field grows a line at a time as its text wraps, up to
  /// five lines: the composer takes its own height and the list the rest. The session's queued messages are withdrawn
  /// first, so the field's five lines fit above the keyboard on any iPhone, its buttons under it. Sharing the height out between the two left
  /// the field squeezed between line heights, a layout that never settled and froze the app as the text wrapped (main
  /// thread busy, memory climbing).
  @MainActor
  func testTheComposerGrowsUnderALongConversation() {
    launch(["-demoDevice", "0", "-demoView", "messages", "-demoSession", "s-coord"])
    let withdraw = button("Withdraw")
    withdraw.waitOrFail()
    var withdrawn = 0
    while withdrawn < 10, withdraw.waitForExistence(timeout: 2) {
      withdraw.tap()
      withdrawn += 1
    }
    withdraw.waitGone()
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

  /// A tap over a list item's mark puts the caret at the start of the item's text, also with the caret already there,
  /// where a caret one unit back in the mark reads as a step back and goes on to the line before.
  @MainActor
  func testATapOnAListItemsMarkPutsTheCaretAtItsText() {
    launch(["-demoDevice", "0", "-demoView", "messages", "-demoSession", "s-coord"])
    let withdraw = button("Withdraw")
    withdraw.waitOrFail()
    var withdrawn = 0
    while withdrawn < 10, withdraw.waitForExistence(timeout: 2) {
      withdraw.tap()
      withdrawn += 1
    }
    withdraw.waitGone()
    let field = app.textViews["Message to the session"]
    field.waitOrFail().tap()
    // Return continues the list: "- a", then "- b".
    field.typeText("- a\nb")
    eventually("The list was not continued (\(String(describing: field.value)))") {
      field.value as? String == "- a\n- b"
    }
    // Over the second line's bullet, then over the space after it, a unit before its text. A test cannot read where
    // the field lays out a character, so the points assume the simulator's default text size, at which the tests run:
    // the field, fitting its two lines, has the second's middle at three quarters of its height, and its inset and
    // the bullet's width put x 2 over the bullet and x 7.5 over the space after it.
    let line = field.frame.height * 0.75
    field.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 2, dy: line)).tap()
    field.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 7.5, dy: line)).tap()
    field.typeText("x")
    eventually("The caret left the item's text (\(String(describing: field.value)))") {
      field.value as? String == "- a\n- xb"
    }
  }

  /// The line counting the queued messages where there is no room to list them.
  @MainActor
  private var queuedCount: XCUIElement {
    app.staticTexts.matching(NSPredicate(format: "label MATCHES '[0-9]+ queued messages?'")).firstMatch
  }

  /// The conversation's own list.
  @MainActor
  private var conversationList: XCUIElement { app.scrollViews["Messages of this session"].firstMatch }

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
    launch(["-demoDevice", "0", "-demoView", "messages", "-demoSession", "s-coord"])
    // With the keyboard down, the queued messages are listed.
    button("Send now").waitOrFail()
    let field = app.textViews["Message to the session"]
    field.waitOrFail().tap()
    field.typeText(Self.longMessage)
    return field
  }

  /// A phone on its side with the keyboard up leaves the composer little height: it shares it out so that it stays in
  /// the window above the keyboard, its button in reach, and the conversation keeps a strip above it; the queued
  /// messages are listed where a row of them fits, else counted.
  @MainActor
  func testTheComposerStaysOnScreenOnAPhoneOnItsSide() throws {
    let field = try typeOnAPhoneOnItsSide()
    let window = app.windows.firstMatch.frame
    eventually("The field runs off the window (\(field.frame) in \(window))") {
      window.contains(field.frame) && field.frame.maxY <= self.keyboardTop + 1
    }
    // The session queues what is sent while it is idle in its mode When idle.
    let send = button("Add to queue")
    XCTAssertTrue(send.isHittable, "The composer's send button is out of reach")
    XCTAssertLessThanOrEqual(send.frame.maxY, keyboardTop + 1, "The composer's send button is under the keyboard")
    let sendNow = button("Send now")
    XCTAssertTrue(sendNow.exists || queuedCount.exists, "The queued messages are neither listed nor counted")
    // A listed row shows whole, its buttons within the list and their touch target: where no whole row fits, the
    // queue is counted instead.
    let queue = app.scrollViews["Queued messages"].firstMatch
    if sendNow.exists {
      XCTAssertGreaterThanOrEqual(sendNow.frame.height, 44, "Send now is smaller than a touch target")
      XCTAssertTrue(
        queue.frame.insetBy(dx: -1, dy: -1).contains(sendNow.frame),
        "The queue list cuts its first row (\(sendNow.frame) in \(queue.frame))")
    }
    // The conversation's own list fills what the composer leaves, down to the composer, below the floating top bar;
    // that is at least a row unless the composer at its least (a line of the field, the count line) leaves less, as
    // the keyboard of a phone on its side may.
    let list = conversationList.frame
    let top = sendNow.exists ? queue.frame.minY : queuedCount.exists ? queuedCount.frame.minY : field.frame.minY
    XCTAssertLessThanOrEqual(list.maxY, top, "The conversation runs under the composer")
    XCTAssertGreaterThanOrEqual(list.maxY, top - 30, "The conversation leaves a gap above the composer")
    if !queuedCount.exists {
      XCTAssertGreaterThanOrEqual(
        min(list.maxY, top) - max(list.minY, app.navigationBars.firstMatch.frame.maxY), 44,
        "The composer leaves the conversation no row")
    }
  }

  /// Where the keyboard leaves no room to list them, the queued messages are counted; dragging the conversation lowers
  /// the keyboard, and the list comes back.
  @MainActor
  func testDraggingTheConversationLowersTheKeyboardAndListsTheQueue() throws {
    _ = try typeOnAPhoneOnItsSide()
    try XCTSkipUnless(queuedCount.waitForExistence(timeout: 5), "This phone lists the queue beside the keyboard")
    XCTAssertFalse(button("Send now").exists, "The queued messages are both listed and counted")
    // Dragged from the bottom of the list in sight, below the floating top bar, down into the keyboard, which follows
    // the finger and goes.
    let list = conversationList.frame
    let origin = app.coordinate(withNormalizedOffset: .zero)
    let start = origin.withOffset(
      CGVector(dx: list.midX, dy: max(list.minY, app.navigationBars.firstMatch.frame.maxY, list.maxY - 4)))
    let intoKeyboard = app.keyboards.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9))
    start
      .press(forDuration: 0.05, thenDragTo: intoKeyboard, withVelocity: .slow, thenHoldForDuration: 0.1)
    app.keyboards.firstMatch.waitGone()
    button("Send now").waitOrFail()
    queuedCount.waitGone()
  }

  /// Dragging the conversation down into the keyboard lowers it, on any device.
  @MainActor
  func testDraggingTheConversationLowersTheKeyboard() {
    launch(["-demoDevice", "0", "-demoView", "messages", "-demoSession", "s-coord"])
    app.textViews["Message to the session"].waitOrFail().tap()
    app.keyboards.firstMatch.waitOrFail()
    let intoKeyboard = app.keyboards.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9))
    conversationList.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8))
      .press(forDuration: 0.05, thenDragTo: intoKeyboard, withVelocity: .slow, thenHoldForDuration: 0.1)
    app.keyboards.firstMatch.waitGone()
  }

  /// Hide keyboard among the composer's buttons lowers it without a drag, so the queued messages counted beside it are listed
  /// again for VoiceOver and Switch Control too.
  @MainActor
  func testHideKeyboardLowersTheKeyboardAndListsTheQueue() throws {
    _ = try typeOnAPhoneOnItsSide()
    try XCTSkipUnless(queuedCount.waitForExistence(timeout: 5), "This phone lists the queue beside the keyboard")
    tap("Hide keyboard")
    app.keyboards.firstMatch.waitGone()
    button("Send now").waitOrFail()
    queuedCount.waitGone()
  }

  /// While the composer's field has the keyboard, the composer offers Hide keyboard once, on any device, which lowers it.
  @MainActor
  func testTheComposerFieldHidesTheKeyboard() {
    launch(["-demoDevice", "0", "-demoView", "messages"])
    app.textViews["Message to the session"].waitOrFail().tap()
    app.keyboards.firstMatch.waitOrFail()
    button("Hide keyboard").waitOrFail()
    let hide = buttonsOutsideTheKeyboard("Hide keyboard")
    XCTAssertEqual(hide.count, 1, "Hide keyboard is offered more than once")
    hide.first?.tap()
    app.keyboards.firstMatch.waitGone()
  }

  /// An interrupted session on a phone on its side: its "Not running" card and the composer share the view, in the
  /// message view and the conversation view alike. With the keyboard up the composer stays above the keyboard, its send
  /// button in reach, the card yielding where no form of it fits; lowering the keyboard brings the card's Resume back.
  @MainActor
  func testAnInterruptedSessionsCardLeavesTheComposerAboveTheKeyboard() throws {
    try checkTheCardLeavesTheComposerAboveTheKeyboard(view: "messages")
  }

  @MainActor
  func testAnInterruptedSessionsCardLeavesTheComposerAboveTheKeyboardInTheConversationView() throws {
    try checkTheCardLeavesTheComposerAboveTheKeyboard(view: "terminal")
  }

  @MainActor
  private func checkTheCardLeavesTheComposerAboveTheKeyboard(view: String) throws {
    try XCTSkipIf(UIDevice.current.userInterfaceIdiom == .pad, "An iPad on its side leaves the composer room")
    XCUIDevice.shared.orientation = .landscapeLeft
    addTeardownBlock { @MainActor in XCUIDevice.shared.orientation = .portrait }
    launch(["-demoDevice", "0", "-demoView", view, "-demoSession", "s-docs"])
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
