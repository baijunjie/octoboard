import XCTest

/// The line of a question's answer being written and the tools below it stay in reach over the keyboard, clear of the
/// question's buttons.
final class AnswerToolsUITests: UITestCase {
  /// Two pages, each with choices above its written answer, so that the answer starts low on the screen.
  private static let questions = """
    {"body": [
      {"type": "section", "heading": "First page", "children": [
        {"type": "radio", "name": "a", "label": "Choice", "options": [
          {"value": "1", "label": "One"}, {"value": "2", "label": "Two"},
          {"value": "3", "label": "Three"}, {"value": "4", "label": "Four"}]},
        {"type": "textarea", "name": "first", "label": "First answer"}]},
      {"type": "section", "heading": "Second page", "children": [
        {"type": "radio", "name": "b", "label": "Choice", "options": [
          {"value": "1", "label": "One"}, {"value": "2", "label": "Two"},
          {"value": "3", "label": "Three"}, {"value": "4", "label": "Four"}]},
        {"type": "textarea", "name": "second", "label": "Second answer"}]},
      {"type": "submit"}]}
    """

  /// A tall answer that is required at the top, another below it, and the one to write in at the end.
  private static let required = """
    {"body": [
      {"type": "section", "heading": "Only page", "children": [
        {"type": "textarea", "name": "a", "label": "Required answer", "required": true, "rows": 14},
        {"type": "textarea", "name": "b", "label": "Middle answer", "rows": 14},
        {"type": "textarea", "name": "c", "label": "Last answer"}]},
      {"type": "submit"}]}
    """

  /// Two short answers on one page, so that the second one's text is in view over the keyboard before its tools are.
  private static let two = """
    {"body": [
      {"type": "section", "heading": "Only page", "children": [
        {"type": "textarea", "name": "a", "label": "Upper answer", "rows": 4},
        {"type": "textarea", "name": "b", "label": "Lower answer", "rows": 4}]},
      {"type": "submit"}]}
    """

  /// A field of one line above a written answer, and a second page.
  private static let mixed = """
    {"body": [
      {"type": "section", "heading": "First page", "children": [
        {"type": "text", "name": "short", "label": "Short answer"},
        {"type": "textarea", "name": "long", "label": "Long answer"}]},
      {"type": "section", "heading": "Second page", "children": [
        {"type": "toggle", "name": "on", "label": "Switch"}]},
      {"type": "submit"}]}
    """

  /// The size the text is shown at, for the height of a line.
  private var textSize = UIContentSizeCategory.large

  @MainActor
  private func open(
    _ arguments: [String] = [], questions: String = AnswerToolsUITests.questions,
    on device: UIUserInterfaceIdiom = .phone
  ) throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == device, "Another device's layout")
    launchDetail(
      ["-demoDevice", "0", "-demoQuestions", "YES"] + arguments,
      environment: ["DEMO_QUESTION_CONTENT": questions])
    app.navigationBars["Questions"].waitOrFail()
  }

  /// The form that holds `answer`: the session's composer, with an Attach of its own, is still in the tree behind it.
  @MainActor
  private func form(of answer: String) -> XCUIElement {
    app.collectionViews.containing(NSPredicate(format: "label == %@", answer)).firstMatch
  }

  /// Whether a tap at the middle of `field` reaches it. The bar of the page's buttons takes the taps beside them, yet
  /// what shows through it counts as hittable.
  @MainActor
  private func takesATap(_ field: XCUIElement) -> Bool {
    guard field.isHittable else { return false }
    let buttons = ["Next", "Submit"].map { app.buttons[$0].firstMatch }.filter { $0.exists && $0.isHittable }
    return buttons.allSatisfy { field.frame.midY < $0.frame.minY }
  }

  /// Scrolls to `answer`, puts the keyboard in it and types `text`.
  @MainActor
  private func write(_ text: String, in answer: String) {
    let field = app.textViews[answer]
    for _ in 0..<10 where !takesATap(field) { scrollOn() }
    field.waitOrFail().tap()
    button("Hide keyboard").waitOrFail()
    field.typeText(text)
  }

  /// Scrolls the questions on, wherever they are on the screen: an answer that has yet to come into view is not in the
  /// tree to find its form by.
  @MainActor
  private func scrollOn() {
    let bar = app.navigationBars["Questions"].frame
    let start = app.windows.firstMatch.coordinate(withNormalizedOffset: .zero)
      .withOffset(CGVector(dx: bar.midX, dy: bar.maxY + (app.frame.maxY - bar.maxY) * 0.6))
    start.press(
      forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: (bar.maxY - app.frame.maxY) * 0.4)),
      withVelocity: .slow, thenHoldForDuration: 0.2)
  }

  /// Scrolls back a little, slowly, and ends well above the keyboard, which a drag that reaches it would lower.
  @MainActor
  private func scrollBack(_ form: XCUIElement) {
    let bar = app.navigationBars["Questions"].frame.maxY
    let start = form.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 200, dy: bar + 40))
    start.press(
      forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 120)), withVelocity: .slow,
      thenHoldForDuration: 0.2)
  }

  /// The tool named `name` under `answer`: each written answer of a page has tools of its own.
  @MainActor
  private func tool(_ name: String, of answer: String) -> XCUIElement? {
    let end = app.textViews[answer].frame.maxY - 8
    return form(of: answer).buttons.matching(identifier: name).allElementsBoundByIndex
      .filter { $0.exists && $0.frame.minY >= end }.min { $0.frame.minY < $1.frame.minY }
  }

  /// Where the keyboard begins with its row of predictions, which the frame of `keyboards` leaves out.
  @MainActor
  private var keyboardTop: CGFloat { app.otherElements["inputView"].firstMatch.frame.minY }

  /// Whether the last line of `answer`, where the caret is, and its tools are in reach above `action`, or above the
  /// keyboard where the question's buttons have made way (nil). A phone on its side lacks a few points for the line and
  /// the whole of the tools, whose icons are all in view then.
  @MainActor
  private func inReach(_ answer: String, above action: String?) -> Bool {
    let end = action.map { button($0).frame.minY } ?? keyboardTop
    // An icon of 24 points lies in the middle of its button.
    let iconInset = { (tool: XCUIElement) in action == nil ? (tool.frame.height - 24) / 2 : 0 }
    let font = UIFont.preferredFont(
      forTextStyle: .body, compatibleWith: UITraitCollection(preferredContentSizeCategory: textSize))
    let lastLine = app.textViews[answer].frame.maxY - font.lineHeight
    return lastLine >= app.navigationBars["Questions"].frame.maxY - 1
      && ["Attach", "Hide keyboard"].allSatisfy {
        guard let tool = tool($0, of: answer) else { return false }
        return tool.isHittable && tool.frame.maxY - iconInset(tool) <= end + 1
      }
  }

  @MainActor
  private func expectInReach(
    _ answer: String, above action: String?, file: StaticString = #filePath, line: UInt = #line
  ) {
    // One look at them takes seconds on a busy machine.
    eventually("The answer's line and tools are not in reach", timeout: 30, file: file, line: line) {
      self.inReach(answer, above: action)
    }
  }

  @MainActor
  private func capture(_ name: String) {
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }

  @MainActor
  func testFollowsFocusNewLinesAndTheNextPage() throws {
    try open()
    write("One", in: "First answer")
    expectInReach("First answer", above: "Next")
    // The system has its own scroll to the caret.
    holds("The tools were covered again") { self.inReach("First answer", above: "Next") }
    capture("focused")
    app.textViews["First answer"].typeText("\nTwo\nThree\nFour\nFive")
    expectInReach("First answer", above: "Next")
    capture("lines")
    tap("Next")
    write("One\nTwo", in: "Second answer")
    expectInReach("Second answer", above: "Submit")
    capture("next page")
  }

  /// What the user scrolled to stays, until they type.
  @MainActor
  func testLeavesTheFormWhereTheUserScrolledIt() throws {
    try open()
    write("One\nTwo\nThree", in: "First answer")
    expectInReach("First answer", above: "Next")
    let form = form(of: "First answer")
    let field = app.textViews["First answer"]
    let before = field.restingFrame().minY
    scrollBack(form)
    let after = field.restingFrame().minY
    XCTAssertGreaterThan(after, before + 40, "The form did not scroll")
    holds("The form was pulled back") { abs(field.frame.minY - after) < 1 }
    field.typeText("x")
    expectInReach("First answer", above: "Next")
  }

  /// Quotes the page from its title's menu.
  @MainActor
  private func quotePage(_ title: String) {
    text(title).waitOrFail().coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 1.2)
    tap("Quote")
    button("Quote").waitGone()
  }

  /// Quoting scrolls to the answer's label, and the end of the quote is far below it.
  @MainActor
  func testFollowsAQuoteIntoTheAnswer() throws {
    try open()
    quotePage("First page")
    let field = app.textViews["First answer"]
    eventually("The page is not quoted") { (field.value as? String ?? "").contains("> Four") }
    button("Hide keyboard").waitOrFail()
    expectInReach("First answer", above: "Next")
    capture("quoted")
  }

  /// The same with the answer already being written, where neither the focus nor the keyboard changes.
  @MainActor
  func testFollowsAQuoteIntoTheAnswerBeingWritten() throws {
    try open()
    write("Before", in: "First answer")
    expectInReach("First answer", above: "Next")
    let title = text("First page")
    for _ in 0..<5 where !title.isHittable { scrollBack(form(of: "First answer")) }
    quotePage("First page")
    let field = app.textViews["First answer"]
    eventually("The page is not quoted") {
      let text = field.value as? String ?? ""
      return text.hasPrefix("Before") && text.contains("> Four")
    }
    expectInReach("First answer", above: "Next")
    capture("quoted while writing")
  }

  /// A tap beside the text gives the answer the focus a moment later, with the keyboard up all along.
  @MainActor
  func testFollowsTheFocusToAnotherAnswerOfThePage() throws {
    try open(questions: Self.two)
    write("One", in: "Upper answer")
    expectInReach("Upper answer", above: "Submit")
    let end = button("Submit").frame.minY
    if let attach = tool("Attach", of: "Lower answer") {
      XCTAssertGreaterThan(attach.frame.maxY, end, "The tools are in view before the tap")
    }
    let lower = app.textViews["Lower answer"].waitOrFail()
    let blank = lower.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
    XCTAssertLessThan(blank.screenPoint.y, end, "The answer is not in view")
    blank.tap()
    expectInReach("Lower answer", above: "Submit")
    capture("another answer")
  }

  /// An answer that left with its page no longer counts as the one being written.
  @MainActor
  func testTheButtonsStayForAFieldOfOneLineAfterAnAnswerLeft() throws {
    addTeardownBlock { @MainActor in XCUIDevice.shared.orientation = .portrait }
    try open(questions: Self.mixed)
    write("One", in: "Long answer")
    tap("Next")
    tap("Back")
    app.textFields["Short answer"].waitOrFail().tap()
    app.keyboards.firstMatch.waitOrFail()
    XCUIDevice.shared.orientation = .landscapeLeft
    eventually("The phone did not turn") { self.app.frame.width > self.app.frame.height }
    app.keyboards.firstMatch.waitOrFail()
    holds("The question's buttons made way") { self.button("Next").exists && self.button("Next").isHittable }
    capture("field of one line in landscape")
  }

  /// Submitting shows the field that lacks an answer, and the one that was being written does not take the form back as
  /// the cards on the way come into view.
  @MainActor
  func testSubmittingLeavesTheFieldToCorrectInView() throws {
    try open(questions: Self.required)
    write("One", in: "Last answer")
    expectInReach("Last answer", above: "Submit")
    tap("Submit")
    let field = app.textViews.matching(NSPredicate(format: "label BEGINSWITH 'Required answer'")).firstMatch
    let bar = app.navigationBars["Questions"].frame.maxY
    let shown = { @MainActor in
      field.exists && field.frame.minY >= bar && field.frame.minY < self.button("Submit").frame.minY
    }
    eventually("The field to correct is not shown", shown)
    holds("The form was taken back", shown)
    capture("field to correct")
  }

  /// The question's buttons make way for the answer on a phone on its side, and are back once the keyboard goes.
  @MainActor
  func testStaysInReachOnAPhoneTurnedOnItsSide() throws {
    addTeardownBlock { @MainActor in XCUIDevice.shared.orientation = .portrait }
    try open()
    write("One\nTwo", in: "First answer")
    expectInReach("First answer", above: "Next")
    XCUIDevice.shared.orientation = .landscapeLeft
    button("Next").waitGone()
    expectInReach("First answer", above: nil)
    capture("landscape")
    form(of: "First answer").buttons["Hide keyboard"].firstMatch.tap()
    XCTAssertTrue(button("Next").waitOrFail().isHittable)
    XCUIDevice.shared.orientation = .portrait
    XCTAssertEqual(app.textViews["First answer"].waitOrFail().value as? String, "One\nTwo")
  }

  /// The attach menu lowers the keyboard, which brings the question's buttons back behind it for as long as it is open.
  @MainActor
  func testAttachMenuLeavesTheToolsInReachOnAPhoneOnItsSide() throws {
    addTeardownBlock { @MainActor in XCUIDevice.shared.orientation = .portrait }
    try open()
    XCUIDevice.shared.orientation = .landscapeLeft
    write("One\nTwo", in: "First answer")
    button("Next").waitGone()
    expectInReach("First answer", above: nil)
    form(of: "First answer").buttons["Attach"].firstMatch.tap()
    let photos = button("Photo library").waitOrFail()
    eventually("The menu's items are out of reach") { photos.isHittable }
    capture("attach menu in landscape")
    // At the top of the window, past the menu, which opens over the leading tools.
    app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.05)).tap()
    photos.waitGone()
    XCTAssertEqual(app.state, .runningForeground)
    // The menu lowered the keyboard, which does not always come back by itself.
    if !button("Next").waitForNonExistence(timeout: 3) { app.textViews["First answer"].tap() }
    button("Next").waitGone()
    expectInReach("First answer", above: nil)
    XCTAssertEqual(app.textViews["First answer"].value as? String, "One\nTwo")
    capture("attach menu closed in landscape")
  }

  /// An iPad on its side keeps the question's buttons beside the answer and the keyboard.
  @MainActor
  func testAnIPadOnItsSideKeepsTheButtonsOverTheKeyboard() throws {
    addTeardownBlock { @MainActor in XCUIDevice.shared.orientation = .portrait }
    try open(questions: Self.required, on: .pad)
    XCUIDevice.shared.orientation = .landscapeLeft
    write("One", in: "Last answer")
    app.keyboards.firstMatch.waitOrFail()
    expectInReach("Last answer", above: "Submit")
    XCTAssertTrue(button("Submit").isHittable)
    capture("iPad landscape")
  }

  @MainActor
  func testStaysInReachAtTheLargestText() throws {
    textSize = .accessibilityExtraExtraExtraLarge
    try open(["-UIPreferredContentSizeCategoryName", textSize.rawValue])
    write("One", in: "First answer")
    expectInReach("First answer", above: "Next")
    capture("largest text")
  }
}
