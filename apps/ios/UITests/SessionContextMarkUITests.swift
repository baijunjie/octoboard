import XCTest
import notify

/// The context ring of a session row, an archived row and a history's heading, and the details its tap opens.
final class SessionContextMarkUITests: UITestCase {
  @MainActor
  func testRingAndRowEachTakeTheirOwnTap() {
    launch(["-demoDevice", "0", "-demoSession", "s-sidebar"])
    let row = button(startingWith: "Coordinate the iOS app,").waitOrFail()
    let ring = ring("s-coord").waitOrFail()
    XCTAssertEqual(ring.label, "Context 248,000 tokens, Limit: 1,000,000, 25% used, 752,000 left")
    XCTAssertFalse(row.label.contains("Context"), "The size is read twice")
    assertTarget(ring, beside: row)

    // Both ends of the target, the margin after the column included.
    for x in [0.08, 0.92] {
      ring.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.5)).tap()
      text("25% used").waitOrFail()
      text("752K left").waitOrFail()
      assertBubble(around: text("25% used"))
      closeDetails(containing: "25% used")
      XCTAssertFalse(row.waitOrFail().isSelected, "A tap on the ring selected the session")
    }

    row.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
    expectOpened(row)
    XCTAssertFalse(text("25% used").exists)
  }

  @MainActor
  func testRingKeepsTheRowsMenuAndSwipes() {
    launch(["-demoDevice", "0"])
    let ring = ring("s-coord").waitOrFail()
    ring.press(forDuration: 1.2)
    button("Rename").waitOrFail()
    XCTAssertFalse(text("25% used").exists)
    tapMenuItem("Pin")
    let row = button(startingWith: "Coordinate the iOS app,")
    eventually("The session was not pinned") { row.exists && row.value as? String == "Pinned" }

    drag(ring, by: -160)
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Archive session'")).firstMatch.waitOrFail()
    XCTAssertFalse(text("25% used").exists)
  }

  @MainActor
  func testRingStaysLastBesideTheOtherMarks() {
    launch(["-demoDevice", "0"])
    let row = button(startingWith: "Coordinate the iOS app,").waitOrFail()
    let ring = ring("s-coord").waitOrFail()
    let trailing = ring.frame.maxX
    let rowHeight = row.frame.height
    for (action, state) in [("Pin", "Pinned"), ("Lock", "Locked")] {
      menu(on: row)
      tapMenuItem(action)
      eventually("\(action) did not apply") { (row.value as? String)?.contains(state) == true }
    }
    XCTAssertEqual(ring.frame.maxX, trailing, accuracy: 1)
    XCTAssertEqual(row.frame.height, rowHeight, accuracy: 1)
    assertTarget(ring, beside: row, minimumWidth: 44)
    ring.tap()
    text("25% used").waitOrFail()
  }

  @MainActor
  func testOnlyAKnownSizeHasARing() {
    launch(["-demoDevice", "0"])
    scrollSidebar(to: ring("s-lead"))
    XCTAssertEqual(ring("s-lead").label, "Context 57,300 tokens")
    ring("s-lead").tap()
    text(containing: "57.3K").waitOrFail()
    XCTAssertFalse(text(containing: "used").exists)
    closeDetails(containing: "57.3K")

    scrollSidebar(to: button(startingWith: "Fix the release workflow,"))
    XCTAssertFalse(ring("s-release").exists, "An unknown size has a ring")
    scrollSidebar(to: button(startingWith: "Update the features page,"))
    XCTAssertFalse(ring("s-site").exists, "A zero size has a ring")
  }

  @MainActor
  func testOpenDetailsFollowTheSessionAndLeaveWithIt() {
    launch(["-demoDevice", "0", "-demoContextEvents", "YES"])
    let ring = ring("s-sidebar")
    scrollSidebar(to: ring)
    ring.tap()
    text("66% used").waitOrFail()

    notify_post("dev.octoboard.demo.context.grow")
    text("85% used").waitOrFail()
    text("30K left").waitOrFail()
    XCTAssertFalse(text("66% used").exists)

    notify_post("dev.octoboard.demo.context.delete")
    text("85% used").waitGone()
    ring.waitGone()
    expectSessionList()
  }

  @MainActor
  func testOpenDetailsCloseWhenTheSizeBecomesUnknown() {
    launch(["-demoDevice", "0", "-demoContextEvents", "YES"])
    let ring = ring("s-sidebar")
    scrollSidebar(to: ring)
    ring.tap()
    text("66% used").waitOrFail()

    notify_post("dev.octoboard.demo.context.clear")
    text("66% used").waitGone()
    ring.waitGone()
    expectSessionList()

    let other = self.ring("s-sync")
    scrollSidebar(to: other)
    other.tap()
    text("89% used").waitOrFail()
  }

  /// The largest text leaves the title no room beside the marks, which take a line of their own below it.
  @MainActor
  func testMarksGoBelowTheTitleInTheLargestText() {
    launch([
      "-demoDevice", "0", "-demoSession", "s-sidebar", "-UIPreferredContentSizeCategoryName",
      "UICTContentSizeCategoryAccessibilityXXXL",
    ])
    let row = button(startingWith: "Coordinate the iOS app,").waitOrFail()
    let ring = ring("s-coord").waitOrFail()
    for (action, state) in [("Pin", "Pinned"), ("Lock", "Locked")] {
      menu(on: row)
      tapMenuItem(action)
      eventually("\(action) did not apply") { (row.value as? String)?.contains(state) == true }
    }
    XCTAssertGreaterThanOrEqual(ring.frame.minY, row.frame.maxY - 0.5)
    XCTAssertGreaterThan(row.frame.maxX, ring.frame.midX)
    XCTAssertGreaterThan(ring.frame.maxX, row.frame.maxX - 1)

    ring.tap()
    text("25% used").waitOrFail()
    closeDetails(containing: "25% used")
    XCTAssertFalse(row.waitOrFail().isSelected, "A tap on the ring selected the session")

    // The blank start of the marks' line belongs to the row.
    app.coordinate(withNormalizedOffset: .zero)
      .withOffset(CGVector(dx: row.frame.minX + 12, dy: ring.frame.midY)).tap()
    expectOpened(row)
  }

  @MainActor
  func testRingMirrorsInARightToLeftLanguage() {
    launch(["-demoDevice", "0", "-demoLanguage", "ar", "-AppleTextDirection", "YES"] + largeTextArguments)
    let ring = ring("s-coord").waitOrFail()
    let row = button(startingWith: "Coordinate the iOS app,").waitOrFail()
    if checksLargeText {
      assertMirroredBelow(ring, row)
    } else {
      XCTAssertLessThan(ring.frame.maxX, row.frame.minX + 0.5)
    }
    ring.tap()
    text(containing: "المتبقي").waitOrFail()
  }

  @MainActor
  func testMarksGoBelowTheTitleInARightToLeftLanguage() {
    launch([
      "-demoDevice", "0", "-demoLanguage", "ar", "-AppleTextDirection", "YES",
      "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
    ])
    let ring = ring("s-coord").waitOrFail()
    assertMirroredBelow(ring, button(startingWith: "Coordinate the iOS app,").waitOrFail())
    ring.tap()
    text(containing: "المتبقي").waitOrFail()
  }

  /// The largest text leaves an archived title no room beside its lock, ring and arrow either.
  @MainActor
  func testArchivedMarksGoBelowTheTextInTheLargestText() {
    launch([
      "-demoDevice", "0", "-demoArchive", "project", "-demoArchivedContexts", "YES",
      "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
    ])
    let row = button(startingWith: "Old investigation").waitOrFail()
    let ring = ring("s-old").waitOrFail()
    // The row's button holds the marks' line too, so the ring lies at its lower trailing corner.
    XCTAssertGreaterThan(ring.frame.minY, row.frame.midY)
    XCTAssertLessThan(ring.frame.maxY, row.frame.maxY + 0.5)
    XCTAssertEqual(ring.frame.maxX, row.frame.maxX, accuracy: 1)
    XCTAssertFalse(row.label.contains("Context"), "The size is read twice")

    ring.tap()
    text("81% used").waitOrFail()
    closeDetails(containing: "81% used")
    XCTAssertTrue(app.navigationBars["Archived sessions"].exists, "A tap on the ring opened its session")

    // The blank start of the marks' line belongs to the row.
    app.coordinate(withNormalizedOffset: .zero)
      .withOffset(CGVector(dx: row.frame.minX + 12, dy: ring.frame.midY)).tap()
    text("Session history").waitOrFail()
  }

  @MainActor
  func testArchivedRingsLeaveTheirRowsAlone() {
    launch(["-demoDevice", "0", "-demoArchive", "project", "-demoArchivedContexts", "YES"])
    let locked = button(startingWith: "Old investigation").waitOrFail()
    let nested = button(startingWith: "Compare every sidebar layout").waitOrFail()
    button(startingWith: "Check the icons").waitOrFail()
    let ring = ring("s-old").waitOrFail()
    XCTAssertFalse(self.ring("s-old-unknown").exists, "An unknown size has a ring")
    XCTAssertFalse(locked.label.contains("Context"), "The size is read twice")
    XCTAssertEqual(ring.frame.midX, self.ring("s-old-child").waitOrFail().frame.midX, accuracy: 1)

    for (session, content) in [("s-old", "81% used"), ("s-old-child", "57.3K")] {
      for x in [0.08, 0.92] {
        self.ring(session).coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.5)).tap()
        text(containing: content).waitOrFail()
        closeDetails(containing: content)
      }
    }
    XCTAssertTrue(app.navigationBars["Archived sessions"].exists, "A tap on a ring opened its session")

    // A locked row still offers only Reopen, from the ring as from the rest of the row.
    drag(ring, by: -160)
    XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Delete session'")).firstMatch.exists)
    drag(ring, by: 160)
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Reopen session'")).firstMatch.waitOrFail()
    drag(ring, by: -160)
    self.ring("s-old-child").press(forDuration: 1.2)
    button("Copy session ID").waitOrFail()
    closeMenu()

    // The arrow after the ring still belongs to the row.
    nested.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 0.5)).withOffset(CGVector(dx: -4, dy: 0)).tap()
    text("Session history").waitOrFail()
  }

  @MainActor
  func testHistoryRingFollowsTheHeadingAndStaysClearOfTheOwner() {
    launch(["-demoDevice", "0", "-demoArchive", "project", "-demoArchivedContexts", "YES"])
    button(startingWith: "Compare every sidebar layout").waitOrFail().tap()
    let heading = text("Session history").waitOrFail()
    let ring = ring("s-old-child").waitOrFail()
    XCTAssertEqual(ring.label, "Context 57,300 tokens")
    XCTAssertEqual(ring.frame.midY, heading.frame.midY, accuracy: 1)
    XCTAssertGreaterThan(ring.frame.midX, heading.frame.maxX)
    XCTAssertLessThan(ring.frame.midX - heading.frame.maxX, 30)
    let owner = button(startingWith: "Reports to").waitOrFail()
    XCTAssertFalse(ring.frame.intersects(owner.frame))

    for y in [0.1, 0.9] {
      ring.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: y)).tap()
      text(containing: "57.3K").waitOrFail()
      closeDetails(containing: "57.3K")
    }
    XCTAssertTrue(heading.exists)
    owner.tap()
    self.ring("s-old").waitOrFail().tap()
    text("81% used").waitOrFail()
  }

  /// The smallest text leaves the least room between the heading's line and the owner's.
  @MainActor
  func testHistoryRingStaysClearOfTheOwnerInTheSmallestText() {
    launch([
      "-demoDevice", "0", "-demoArchive", "project", "-demoArchivedContexts", "YES",
      "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryXS",
    ])
    button(startingWith: "Compare every sidebar layout").waitOrFail().tap()
    let ring = ring("s-old-child").waitOrFail()
    let owner = button(startingWith: "Reports to").waitOrFail()
    XCTAssertGreaterThanOrEqual(owner.frame.midY - ring.frame.midY, 43.5)
    ring.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.96)).tap()
    text(containing: "57.3K").waitOrFail()
    closeDetails(containing: "57.3K")
    ring.waitOrFail()
    owner.tap()
    self.ring("s-old").waitOrFail()
  }

  @MainActor
  func testHistoryOfAnUnknownSizeHasNoRing() {
    launch(["-demoDevice", "0", "-demoArchive", "project", "-demoArchivedContexts", "YES"])
    button(startingWith: "Check the icons").waitOrFail().tap()
    text("Session history").waitOrFail()
    XCTAssertFalse(ring("s-old-unknown").exists)
  }

  /// The iPad's columns show the session beside its selected row, the iPhone in place of the list.
  @MainActor
  private func expectOpened(_ row: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
    if usesHomeColumns {
      eventually("The row did not select its session", file: file, line: line) { row.isSelected }
    } else {
      app.otherElements["Terminal input"].waitOrFail(file: file, line: line)
    }
  }

  @MainActor
  private func drag(_ element: XCUIElement, by distance: CGFloat) {
    let start = element.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: distance, dy: 0)))
  }

  @MainActor
  private func closeMenu() {
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.97)).tap()
    button("Copy session ID").waitGone()
  }

  @MainActor
  private func ring(_ session: String) -> XCUIElement { app.buttons["session-context-\(session)"].firstMatch }

  @MainActor
  private func assertMirroredBelow(
    _ ring: XCUIElement, _ row: XCUIElement, file: StaticString = #filePath, line: UInt = #line
  ) {
    XCTAssertGreaterThanOrEqual(ring.frame.minY, row.frame.maxY - 0.5, file: file, line: line)
    XCTAssertEqual(ring.frame.minX, row.frame.minX, accuracy: 1, file: file, line: line)
  }

  @MainActor
  private func assertTarget(_ ring: XCUIElement, beside row: XCUIElement, minimumWidth: CGFloat = 33) {
    // XCTest rounds the edges of each frame separately to the simulator's pixel grid.
    XCTAssertGreaterThanOrEqual(ring.frame.width, minimumWidth - 0.5)
    XCTAssertGreaterThanOrEqual(ring.frame.height, 43.5)
    XCTAssertLessThan(ring.frame.intersection(row.frame).width, 0.5, "The ring reaches into the row's own target")
  }

  /// The details stay a bubble on every device, never a sheet across the window.
  @MainActor
  private func assertBubble(around content: XCUIElement) {
    let bubble = app.popovers.firstMatch.waitOrFail().frame
    XCTAssertTrue(bubble.contains(content.frame))
    XCTAssertLessThan(bubble.width, 340)
    XCTAssertLessThan(bubble.height, 200)
  }

  @MainActor
  private func closeDetails(containing part: String) {
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.97)).tap()
    text(containing: part).waitGone()
  }
}
