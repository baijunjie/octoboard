import XCTest

/// A question's page: its fields' names above their cards, as VoiceOver and an unanswered field's reader find them.
final class QuestionFieldsUITests: UITestCase {
  @MainActor
  private func openQuestion(_ fields: [[String: Any]], images: [String: Any] = [:]) throws {
    let page: [String: Any] = ["type": "section", "heading": "Before merging", "children": fields]
    let content: [String: Any] = ["body": [page, ["type": "submit"]], "images": images]
    launchDetail(
      ["-demoDevice", "0", "-demoQuestions", "YES"] + largeTextArguments,
      environment: [
        "DEMO_QUESTION_CONTENT": String(decoding: try JSONSerialization.data(withJSONObject: content), as: UTF8.self)
      ])
    app.navigationBars["Questions"].waitOrFail()
  }

  /// XCTest names no traits, but its snapshot of an element holds them.
  @MainActor
  private func isHeading(_ element: XCUIElement) throws -> Bool {
    let snapshot = try XCTUnwrap(try element.waitOrFail().snapshot() as? NSObject)
    let traits = try XCTUnwrap(snapshot.value(forKey: "traits") as? NSNumber).uint64Value
    return UIAccessibilityTraits(rawValue: traits).contains(.header)
  }

  @MainActor
  func testOnlyThePagesTitleIsAHeading() throws {
    let options = [["value": "types", "label": "Type check"], ["value": "units", "label": "Unit tests"]]
    let picture = UIGraphicsImageRenderer(size: CGSize(width: 40, height: 30)).pngData { context in
      UIColor.systemTeal.setFill()
      context.fill(CGRect(x: 0, y: 0, width: 40, height: 30))
    }
    try openQuestion(
      [
        ["type": "markdown", "text": "The branch is **ready** to merge."],
        [
          "type": "checkboxes", "name": "checks", "label": "Which checks should run?",
          "description": "They run one after another.", "options": options,
        ],
        ["type": "radio", "name": "who", "label": "Who reviews it?", "options": options],
      ],
      images: [
        "checks": [["url": "data:image/png;base64," + picture.base64EncodedString(), "description": "The plan"]]
      ])
    XCTAssertTrue(try isHeading(text("Before merging")))
    for name in ["Which checks should run?", "They run one after another.", "Who reviews it?"] {
      XCTAssertFalse(try isHeading(text(name)), name)
    }
    XCTAssertFalse(try isHeading(text(containing: "The branch is")))
    XCTAssertFalse(try isHeading(button("The plan")))
  }

  @MainActor
  func testTheTitleAndNamesOpenTheMenuOfTheOptions() throws {
    try openQuestion([
      ["type": "markdown", "text": "The branch is **ready** to merge."],
      [
        "type": "radio", "name": "who", "label": "Who reviews it?",
        "options": [["value": "lead", "label": "The lead"]],
      ],
    ])
    for element in [text("Before merging"), text(containing: "The branch is"), text("Who reviews it?")] {
      // By place: XCTest takes the Markdown text for covered.
      element.waitOrFail().coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 1.2)
      tap("Select all")
      let selection = app.navigationBars["Select all"].waitOrFail()
      selection.buttons["Close"].waitOrFail().tap()
      selection.waitGone()
    }
  }

  /// A field whose description holds a heading, a table wider than the page and a link.
  private static var described: [String: Any] {
    [
      "type": "radio", "name": "who", "label": "Who reviews it?",
      "description": """
      ## Reviewers

      | Reviewer | Strongest area | Usual response time | Working hours | Reviews waiting |
      |---|---|---|---|---|
      | Lead | Architecture | Within one day | Morning | Seven |

      See [the guide](https://example.com/guide).
      """,
      "options": [["value": "lead", "label": "The lead"], ["value": "peer", "label": "A peer"]],
    ]
  }

  @MainActor
  func testADescriptionsTableScrollsAndIsSelectedWithTheRest() throws {
    try openQuestion([Self.described])
    for name in ["Reviewers", "Reviewer", "Lead"] { XCTAssertFalse(try isHeading(text(name)), name) }
    let first = text("Reviewer")
    let title = text("Before merging").frame
    let start = first.frame
    first.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5))
      .press(
        forDuration: 0.05,
        thenDragTo: first.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).withOffset(
          CGVector(dx: -160, dy: 0)))
    XCTAssertLessThan(first.frame.minX, start.minX - 60)
    XCTAssertEqual(text("Before merging").frame, title)
    text("Lead").press(forDuration: 1.2)
    tap("Select all")
    app.navigationBars["Select all"].waitOrFail()
    let selected = app.textViews.firstMatch.waitOrFail().value as? String
    XCTAssertTrue(selected?.contains("Lead\tArchitecture\tWithin one day\tMorning\tSeven") == true, selected ?? "")
    XCTAssertFalse(selected?.contains("|") == true)
  }

  @MainActor
  func testALinkInADescriptionOpens() throws {
    try openQuestion([Self.described])
    app.links["the guide"].firstMatch.waitOrFail().tap()
    let browser = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
    XCTAssertTrue(browser.wait(for: .runningForeground, timeout: 15))
    browser.terminate()
  }

  @MainActor
  func testAnUnansweredFieldIsShownFromItsName() throws {
    let tall: (String) -> [String: Any] = { ["type": "textarea", "name": $0, "label": "Notes \($0)", "rows": 14] }
    let sentence = "The reviewer is told once the checks have passed. "
    // The longer description alone is higher than half the screen, so its name would be behind the bar with the control
    // in the middle.
    for sentences in [1, 20] {
      let who: [String: Any] = [
        "type": "radio", "name": "who", "label": "Who reviews it?", "required": true,
        "description": String(repeating: sentence, count: sentences),
        "options": [["value": "lead", "label": "The lead"], ["value": "peer", "label": "A peer"]],
      ]
      try openQuestion([tall("a"), tall("b"), tall("c"), who, tall("d")])
      let name = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Who reviews it?'")).firstMatch
      XCTAssertFalse(name.exists && name.isHittable)
      tap("Submit")
      let hittable = expectation(for: NSPredicate(format: "isHittable == true"), evaluatedWith: name)
      wait(for: [hittable], timeout: 10)
      XCTAssertGreaterThanOrEqual(name.frame.minY, app.navigationBars["Questions"].frame.maxY)
      if sentences == 1 { XCTAssertTrue(button("The lead").isHittable) }
    }
  }
}
