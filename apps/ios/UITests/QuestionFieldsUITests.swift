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
  private func openQuestionWithImages(_ captions: [String], preview: String) throws {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.opaque = true
    let picture = UIGraphicsImageRenderer(size: CGSize(width: 1200, height: 600), format: format).pngData { context in
      let edges: [CGFloat] = [0, 92, 213, 351, 426, 569, 686, 855, 987, 1200]
      let grays: [CGFloat] = [0.08, 0.78, 0.18, 0.9, 0.3, 0.64, 0.42, 0.97, 0.50]
      for (index, gray) in grays.enumerated() {
        UIColor(white: gray, alpha: 1).setFill()
        context.fill(CGRect(x: edges[index], y: 0, width: edges[index + 1] - edges[index], height: 600))
      }
    }
    let url = "data:image/png;base64," + picture.base64EncodedString()
    try openQuestion(
      [
        [
          "type": "radio", "name": "review", "label": "Is the design ready?",
          "options": [["value": "yes", "label": "Yes"]],
        ]
      ],
      images: ["review": captions.map { ["url": url, "description": $0] }])
    tap(preview)
    app.images[preview].waitOrFail()
    app.navigationBars.staticTexts[preview].firstMatch.waitOrFail()
  }

  @MainActor
  func testQuestionImagePreviewPagesAtFitAndPansWhenZoomed() throws {
    try openQuestionWithImages(["First screenshot", "Second screenshot"], preview: "Second screenshot")
    let first = app.images["First screenshot"]
    let second = app.images["Second screenshot"]
    let previous = button("Previous page")
    let next = button("Next page")

    text("2 / 2").waitOrFail()
    XCTAssertTrue(previous.isEnabled)
    XCTAssertFalse(next.isEnabled)
    previous.tap()
    text("1 / 2").waitOrFail()
    app.navigationBars.staticTexts["First screenshot"].firstMatch.waitOrFail()
    XCTAssertFalse(previous.isEnabled)
    XCTAssertTrue(next.isEnabled)
    first.waitOrFail()
    let preview = XCTAttachment(screenshot: app.screenshot())
    preview.name = "Question image preview"
    preview.lifetime = .keepAlways
    add(preview)

    first.swipeLeft()
    text("2 / 2").waitOrFail()
    app.navigationBars.staticTexts["Second screenshot"].firstMatch.waitOrFail()
    second.waitOrFail().swipeRight()
    text("1 / 2").waitOrFail()

    let fittedSamples = try XCTUnwrap(stripeSamples(in: first.waitOrFail()))
    first.doubleTap()
    eventually("Double-tapping should zoom the first image") {
      self.stripesMoved(in: first, from: fittedSamples)
    }
    let zoomedSamples = try XCTUnwrap(stripeSamples(in: first))
    first.swipeLeft()
    eventually("Swiping while zoomed should pan within the first image") {
      self.stripesMoved(in: first, from: zoomedSamples)
    }
    XCTAssertTrue(text("1 / 2").exists)
    next.tap()
    text("2 / 2").waitOrFail()
    second.waitOrFail().swipeRight()
    text("1 / 2").waitOrFail()
    first.waitOrFail().swipeLeft()
    text("2 / 2").waitOrFail()

    tap("Close")
    second.waitGone()
    button("Second screenshot").waitOrFail()
  }

  /// Sample a strip through the image's interior so scroll indicators and sheet chrome cannot count as motion.
  @MainActor
  private func stripeSamples(in element: XCUIElement) -> [UInt8]? {
    guard element.exists, let screenshot = element.screenshot().image.cgImage else { return nil }
    let width = screenshot.width
    let height = screenshot.height
    let interior = CGRect(x: width / 5, y: height / 2, width: width * 3 / 5, height: 1)
    guard let strip = screenshot.cropping(to: interior) else { return nil }
    var samples = [UInt8](repeating: 0, count: 24)
    return samples.withUnsafeMutableBytes { buffer in
      guard
        let context = CGContext(
          data: buffer.baseAddress, width: buffer.count, height: 1, bitsPerComponent: 8, bytesPerRow: buffer.count,
          space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
      else { return nil }
      context.interpolationQuality = .none
      context.draw(strip, in: CGRect(x: 0, y: 0, width: buffer.count, height: 1))
      return Array(buffer)
    }
  }

  @MainActor
  private func stripesMoved(in element: XCUIElement, from oldSamples: [UInt8]) -> Bool {
    guard let samples = stripeSamples(in: element) else { return false }
    return zip(samples, oldSamples).contains { abs(Int($0) - Int($1)) > 24 }
  }

  @MainActor
  func testSingleQuestionImageHasNoPagination() throws {
    let caption = "Workspace overview showing active sessions, review status, and pending questions for the release"
    try openQuestionWithImages([caption], preview: caption)
    XCTAssertFalse(button("Previous page").exists)
    XCTAssertFalse(button("Next page").exists)
    XCTAssertFalse(text("1 / 1").exists)
    let preview = XCTAttachment(screenshot: app.screenshot())
    preview.name = "Single image preview with a long title"
    preview.lifetime = .keepAlways
    add(preview)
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
