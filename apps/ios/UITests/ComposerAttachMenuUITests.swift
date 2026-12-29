import XCTest

/// The composer's attach menu on a phone on its side, where the keyboard leaves the composer its compact toolbar and
/// lowering it brings the full one back; and the same tools under a question's answer, which share the composer's card.
final class ComposerAttachMenuUITests: UITestCase {
  private static let draft = "Look at this"

  @MainActor
  private var field: XCUIElement { app.textViews["Message to the session"] }

  /// Opens the session on a phone on its side and types a draft, leaving the keyboard up.
  @MainActor
  private func typeOnAPhoneOnItsSide() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone, "A phone in landscape")
    XCUIDevice.shared.orientation = .landscapeLeft
    addTeardownBlock { @MainActor in XCUIDevice.shared.orientation = .portrait }
    launchDetail(["-demoDevice", "0"])
    replaceText(in: field, with: Self.draft)
    app.keyboards.firstMatch.waitOrFail()
    XCTAssertEqual(field.value as? String, Self.draft)
  }

  @MainActor
  private func capture(_ name: String) {
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }

  /// The menu opens with the keyboard up and again with it down, its items in reach each time, and leaves the draft and
  /// the composer's tools as they were.
  @MainActor
  func testOpensWithTheKeyboardUpAndDown() throws {
    try typeOnAPhoneOnItsSide()
    let keyboard = app.keyboards.firstMatch
    // Without the compact layout nothing changes as the keyboard goes, and the test would pass without reaching what it
    // is for.
    _ = button("Attach").restingFrame()
    capture("toolbar with keyboard up")
    try XCTSkipUnless(compact, "The phone leaves the composer its full layout over the keyboard")
    openAndCloseTheMenu("keyboard up")
    // The menu lowers the keyboard, whose element stays in the tree off screen: the tool tells whether it came back
    // with the menu closed. A tap on a field that still has it could open the edit menu instead.
    let hide = button("Hide keyboard")
    if !hide.waitForExistence(timeout: 3) { field.tap() }
    hide.waitOrFail()
    XCTAssertEqual(field.value as? String, Self.draft)

    tap("Hide keyboard")
    keyboard.waitGone()
    eventually("The full layout is not back") { !self.compact }
    openAndCloseTheMenu("keyboard down")
    XCTAssertEqual(field.value as? String, Self.draft)
    XCTAssertTrue(button("Attach").isHittable)
    XCTAssertTrue(button("Send").isHittable)
  }

  /// Whether the composer has its compact layout, whose tools (four at most) take their own width where those of the
  /// full one scroll in all the width the actions leave.
  @MainActor
  private var compact: Bool {
    let tools = app.scrollViews.containing(NSPredicate(format: "label == 'Attach'")).firstMatch
    return !tools.exists || tools.frame.width < 5 * 44
  }

  /// Opens the menu, checks its items and closes it by a tap beside it.
  @MainActor
  private func openAndCloseTheMenu(_ name: String) {
    let shortcuts = app.buttons.matching(NSPredicate(format: "label == %@", "Terminal shortcuts"))
    shortcuts.firstMatch.waitOrFail()
    tap("Attach")
    let photos = button("Photo library").waitOrFail()
    eventually("The menu's items are out of reach") {
      photos.isHittable && self.button("Choose files").isHittable
    }
    XCTAssertLessThanOrEqual(shortcuts.count, 1)
    if shortcuts.firstMatch.exists {
      XCTAssertEqual(shortcuts.firstMatch.frame.midY, button("Attach").frame.midY, accuracy: 1)
    }
    capture(name)
    // At the top of the window, past the menu, which opens over the leading tools.
    app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.05)).tap()
    photos.waitGone()
    XCTAssertEqual(app.state, .runningForeground)
  }

  /// The session's own record changes as a finger comes down on an item, and the item still takes the tap.
  @MainActor
  func testAnItemTakesATapAsTheSessionChanges() {
    launchDetail(["-demoDevice", "0", "-demoStill", "YES", "-demoContextEvents", "YES"])
    for round in 0..<4 {
      tap("Attach")
      tapAsTheSessionChanges(button("Photo library"), round: round)
      let photos = app.navigationBars["Photos"].waitOrFail()
      photos.buttons["Cancel"].waitOrFail().tap()
      photos.waitGone()
    }
  }

  /// A photo picked from the menu opened over the keyboard joins the draft as a chip.
  @MainActor
  func testAttachesAPhotoFromOverTheKeyboard() throws {
    try typeOnAPhoneOnItsSide()
    tap("Attach")
    tapMenuItem("Photo library")
    let photo = app.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo'")).firstMatch
    tapCentre(of: photo.waitOrFail(30))
    let done = app.navigationBars["Photos"].buttons["Done"]
    eventually("The photo was not picked") { done.isEnabled }
    tapCentre(of: done)
    eventually("The photo did not join the draft") {
      let value = self.field.value as? String ?? ""
      return value.contains(Self.draft) && value.contains("image-")
    }
    capture("attached")
  }

  /// The tools under a question's answer can be scrolled into reach over the keyboard, stand apart, and let a drag that
  /// starts on them scroll the form.
  @MainActor
  func testAnswerToolsComeIntoReachAndLetTheFormScroll() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
    launchDetail(["-demoDevice", "0", "-demoQuestions", "YES"])
    let bar = app.navigationBars["Questions"].waitOrFail()
    let answer = app.textViews["Additional instructions (optional)"]
    replaceText(in: answer, with: Self.draft)
    app.keyboards.firstMatch.waitOrFail()
    capture("answer focused")
    // The session's composer, with an Attach of its own, is still in the tree behind the questions.
    let form = app.collectionViews.containing(NSPredicate(format: "label == %@", answer.label)).firstMatch
    let attach = form.buttons["Attach"].firstMatch.waitOrFail()
    let hide = form.buttons["Hide keyboard"].firstMatch.waitOrFail()
    let next = button("Next").waitOrFail()
    scroll(form, toShow: attach) {
      CGRect(x: 0, y: bar.frame.maxY, width: form.frame.width, height: next.frame.minY - bar.frame.maxY)
    }
    for tool in [attach, hide] {
      let frame = tool.restingFrame()
      XCTAssertTrue(tool.isHittable, "\(tool) out of reach")
      XCTAssertGreaterThanOrEqual(frame.width, 43.9)
      XCTAssertGreaterThanOrEqual(frame.height, 43.9)
    }
    XCTAssertLessThanOrEqual(attach.frame.maxX, hide.frame.minX + 0.5)
    XCTAssertFalse(form.buttons["Terminal shortcuts"].exists)
    capture("answer tools")

    // Where the form rests depends on the keyboard, so one of the two directions has room to scroll.
    let scrolled = [CGFloat(120), -120].contains { distance in
      let before = answer.restingFrame().minY
      let start = attach.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
      start.press(
        forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: distance)), withVelocity: .slow,
        thenHoldForDuration: 0.2)
      return abs(answer.restingFrame().minY - before) > 20
    }
    XCTAssertTrue(scrolled, "A drag from the tools does not scroll the form")
    XCTAssertEqual(answer.value as? String, Self.draft)
  }
}
