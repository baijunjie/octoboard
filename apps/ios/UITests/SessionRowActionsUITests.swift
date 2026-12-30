import XCTest

final class SessionRowActionsUITests: UITestCase {
  @MainActor
  func testLeadingMarksOpenDetailsWithoutSelectingTheSession() {
    launch(["-demoDevice", "0", "-demoStill", "YES"])
    let row = button(startingWith: "Review the iOS sidebar,")
    scrollSidebar(to: row)
    let status = button("session-status-s-sidebar").waitOrFail()
    let agent = button("session-agent-s-sidebar").waitOrFail()
    for (leading, trailing) in [(status, agent), (agent, row)] {
      XCTAssertLessThan(leading.frame.intersection(trailing.frame).width, 0.5)
    }

    let details = app.popovers.firstMatch
    status.tap()
    details.staticTexts["Waiting for you"].waitOrFail()
    dismissSessionMarkDetails(details)
    XCTAssertFalse(row.waitOrFail().isSelected)

    agent.tap()
    details.staticTexts["Claude Code"].waitOrFail()
    for field in ["Account", "Model", "Effort"] {
      let label = NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", field, "Default")
      details.staticTexts.matching(label).firstMatch.waitOrFail()
    }
    dismissSessionMarkDetails(details)
    XCTAssertFalse(row.waitOrFail().isSelected)
    expectSessionList()
  }

  @MainActor
  func testLeadingMarkRetainsTheRowsLongPressMenu() {
    launch(["-demoDevice", "0", "-demoStill", "YES"])
    let mark = button("session-agent-s-sidebar")
    scrollSidebar(to: mark)
    menu(on: mark)
    button("Copy session ID").waitOrFail()
    XCTAssertFalse(app.popovers.firstMatch.exists)
  }

  @MainActor
  private func dismissSessionMarkDetails(_ details: XCUIElement) {
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.97)).tap()
    details.waitGone()
  }

  @MainActor
  func testBindPickerAsksBeforeChangingAProjectSessionOwner() {
    launch(["-demoDevice", "0", "-demoStill", "YES"])
    let title = "Review the iOS sidebar"
    let row = button(startingWith: "\(title),")
    scrollSidebar(to: row)
    menu(on: row)
    tapMenuItem("Bind to")

    let picker = app.navigationBars["Bind session"].waitOrFail()
    let search = app.searchFields.firstMatch
    search.waitOrFail()
    text("Hub sessions").waitOrFail()
    text("Project sessions").waitOrFail()
    let ownerTitle = "Lead the navigation milestone"
    let owner = button(startingWith: "\u{2068}\(ownerTitle)")
    owner.waitOrFail()
    attachBindScreen("Bind session picker")

    owner.tap()
    let question = text(containing: "will take instructions from").waitOrFail()
    XCTAssertTrue(question.label.contains(title))
    XCTAssertTrue(question.label.contains(ownerTitle))
    XCTAssertTrue(question.label.contains("report pages will be withdrawn"))
    button("Bind").waitOrFail()
    attachBindScreen("Bind session confirmation")

    let popover = app.popovers.containing(.button, identifier: "Bind").firstMatch
    if popover.exists {
      // Tap the wider margin beside the popover. Its frame can overlap the navigation bar.
      let bounds = popover.frame
      let sheet = picker.frame
      let left = (sheet.minX + bounds.minX) / 2
      let right = (bounds.maxX + sheet.maxX) / 2
      let x = bounds.minX - sheet.minX >= sheet.maxX - bounds.maxX ? left : right
      let origin = app.frame.origin
      app.coordinate(withNormalizedOffset: .zero)
        .withOffset(CGVector(dx: x - origin.x, dy: bounds.midY - origin.y))
        .tap()
    } else {
      frontButton("Cancel").waitOrFail().tap()
    }
    question.waitGone()
    owner.waitOrFail()
    tap("Cancel")
    picker.waitGone()
    XCTAssertFalse(row.waitOrFail().label.contains("Bound to"))
  }

  @MainActor
  private func attachBindScreen(_ name: String) {
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }

  @MainActor
  func testFullSwipeRightDeletesTheOnlySelectedUnusedHubSession() {
    launch(["-demoDevice", "0", "-demoHubSession", "unused", "-demoEmptyQueue", "YES", "-demoSession", "s-coord"])
    let title = "Coordinate the iOS app"
    let row = button(startingWith: "\(title),").waitOrFail()
    XCTAssertTrue(row.isSelected)
    swipe(row, right: true, full: true)
    row.waitGone()
    expectSessionList()
  }

  @MainActor
  func testLeadingDeleteOnUnselectedHubSessionRespectsLock() {
    launch(["-demoDevice", "0", "-demoHubSession", "unused", "-demoSession", "s-sidebar"])
    let title = "Coordinate the iOS app"
    let row = button(startingWith: "\(title),").waitOrFail()
    XCTAssertFalse(row.isSelected)
    let delete = action("Delete session", for: title)
    swipe(row, right: true)
    delete.waitOrFail()
    delete.tap()
    text(containing: "discarded without being sent").waitOrFail()
    tap("Cancel")
    delete.waitGone()
    menu(on: row)
    tapMenuItem("Lock")
    expectMarks("Locked", on: row)
    row.swipeRight()
    XCTAssertFalse(delete.exists)
    row.swipeLeft()
    XCTAssertFalse(delete.exists)
    XCTAssertFalse(row.isSelected)
  }

  @MainActor
  private func swipe(_ row: XCUIElement, right: Bool, full: Bool = false) {
    let cell = app.cells.containing(.button, identifier: row.label).firstMatch.waitOrFail()
    let markPrefix = right ? "session-status-" : "session-context-"
    let mark = cell.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", markPrefix)).firstMatch
    // An overflowing title scrolls horizontally. Start on the mark when that edge has one.
    let start =
      mark.exists
      ? mark.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
      : row.coordinate(withNormalizedOffset: CGVector(dx: right ? 0.08 : 0.92, dy: 0.5))
    let finish =
      full
      ? cell.coordinate(withNormalizedOffset: CGVector(dx: right ? 0.97 : 0.03, dy: 0.5))
      : start.withOffset(CGVector(dx: right ? 80 : -80, dy: 0))
    start.press(forDuration: 0.05, thenDragTo: finish, withVelocity: 420, thenHoldForDuration: 0)
  }

  @MainActor
  private func closeLeadingSwipe(_ row: XCUIElement) {
    let middle = row.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    middle.press(forDuration: 0.05, thenDragTo: middle.withOffset(CGVector(dx: -150, dy: 0)))
  }

  @MainActor
  func testNestedProjectSessionKeepsMenuMarksAfterFolding() {
    // The rows are pressed by their position, so none may move by itself.
    launch(["-demoDevice", "0", "-demoStill", "YES"])
    let project = button("project-fold-p-octoboard")
    let parent = button(startingWith: "Lead the navigation milestone,")
    let child = button(startingWith: "Implement state sync,")
    scrollSidebar(to: project)
    project.tap()
    child.waitGone()
    project.tap()
    scrollSidebar(to: child)
    XCTAssertGreaterThan(child.frame.minY, parent.waitOrFail().frame.minY)

    swipe(child, right: true)
    let archive = action("Archive session", for: "Implement state sync").waitOrFail()
    XCTAssertFalse(button("Pin").exists)
    XCTAssertFalse(button("Lock").exists)
    closeLeadingSwipe(child)
    archive.waitGone()
    pressNestedRow(child, below: parent)
    XCTAssertTrue(button("Unbind").waitOrFail().isEnabled)
    tapMenuItem("Pin")
    expectMarks("Pinned", on: child)
    expectMarks("", on: parent)

    scrollSidebar(to: project)
    project.tap()
    child.waitGone()
    project.tap()
    scrollSidebar(to: child)
    expectMarks("Pinned", on: child)
    pressNestedRow(child, below: parent)
    XCTAssertTrue(button("Unbind").waitOrFail().isEnabled)
    tapMenuItem("Unpin")
    expectMarks("", on: child)
    expectMarks("", on: parent)
    expectSessionList()
  }

  @MainActor
  private func pressNestedRow(_ row: XCUIElement, below parent: XCUIElement) {
    var settledFrame: CGRect?
    eventually("The nested row did not settle below its parent") {
      guard row.exists, row.isHittable, parent.exists else {
        settledFrame = nil
        return false
      }
      let frame = row.frame
      guard !frame.isEmpty, frame.minY >= parent.frame.maxY else {
        settledFrame = nil
        return false
      }
      let unchanged = frame == settledFrame
      settledFrame = frame
      return unchanged
    }
    guard let frame = settledFrame else { return }
    // Press below the center, away from the boundary with the parent row.
    app.coordinate(withNormalizedOffset: .zero)
      .withOffset(CGVector(dx: frame.midX, dy: frame.minY + frame.height * 0.65))
      .press(forDuration: 1.2)
  }

  @MainActor
  func testSessionMarksChangeOnlyThroughTheMenu() {
    launch(["-demoDevice", "0"])
    let title = "Coordinate the iOS app"
    let row = button(startingWith: "\(title),").waitOrFail()
    row.swipeRight()
    XCTAssertFalse(button("Pin").exists)
    XCTAssertFalse(button("Lock").exists)
    action("Archive session", for: title).waitOrFail()
    closeLeadingSwipe(row)
    action("Archive session", for: title).waitGone()
    expectMarks("", on: row)

    menu(on: row)
    tapMenuItem("Pin")
    expectMarks("Pinned", on: row)
    menu(on: row)
    tapMenuItem("Lock")
    expectMarks("Locked, Pinned", on: row)

    row.swipeRight()
    XCTAssertFalse(button("Unpin").exists)
    XCTAssertFalse(button("Unlock").exists)
    XCTAssertFalse(action("Unpin", for: title).exists)
    XCTAssertFalse(action("Unlock", for: title).exists)
    let trailingEdge = row.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 0.5))
    trailingEdge.withOffset(CGVector(dx: 9, dy: 0)).tap()
    trailingEdge.withOffset(CGVector(dx: 25, dy: 0)).tap()
    expectMarks("Locked, Pinned", on: row)
    expectSessionList()

    row.tap()
    app.otherElements["Terminal input"].waitOrFail()
    backToSessions()
    XCTAssertTrue(row.waitOrFail().isSelected)
    expectMarks("Locked, Pinned", on: row)
    menu(on: row)
    tapMenuItem("Unpin")
    expectMarks("Locked", on: row)
    menu(on: row)
    tapMenuItem("Unlock")
    expectMarks("", on: row)
  }

  @MainActor
  private func expectMarks(
    _ expected: String, on row: XCUIElement, file: StaticString = #filePath, line: UInt = #line
  ) {
    eventually("Expected session marks: \(expected)", file: file, line: line) {
      row.exists && (row.value as? String ?? "") == expected
    }
  }

  @MainActor
  func testFullSwipeLeftArchivesTheOnlySelectedCompletedHubSession() {
    launch(["-demoDevice", "0", "-demoHubSession", "used", "-demoEmptyQueue", "YES", "-demoSession", "s-coord"])
    let title = "Coordinate the iOS app"
    let row = button(startingWith: "\(title), Codex, Done").waitOrFail()
    XCTAssertTrue(row.isSelected)
    swipe(row, right: false, full: true)
    row.waitGone()
    expectSessionList()
  }

  @MainActor
  func testLockedRowHidesRemovalSwipeAndKeepsTheContextMenu() {
    launch(["-demoDevice", "0"])
    let row = button(startingWith: "Coordinate the iOS app,").waitOrFail()
    let archive = action("Archive session", for: "Coordinate the iOS app")

    menu(on: row)
    tapMenuItem("Lock")
    expectMarks("Locked", on: row)
    row.swipeRight()
    XCTAssertFalse(archive.exists)
    row.swipeLeft()
    XCTAssertFalse(archive.exists)
    XCTAssertTrue(row.exists)

    menu(on: row)
    XCTAssertFalse(button("Archive, The session is locked, so it cannot be archived.").waitOrFail().isEnabled)
    tapMenuItem("Unlock")
    expectMarks("", on: row)
    row.swipeLeft()
    archive.waitOrFail()
    XCTAssertTrue(row.exists, "A swipe should reveal Archive without running it")
    archive.tap()
    text(containing: "discarded without being sent").waitOrFail()
    tap("Archive")
    row.waitGone()
    expectSessionList()
  }

  @MainActor
  func testTrailingDeleteTargetsOnlyTheUnusedSessionAndWorkingSessionsKeepConfirmation() {
    launch(["-demoDevice", "0", "-demoStill", "YES"])
    let unused = button(startingWith: "Update the features page,")
    scrollSidebar(to: unused)
    let delete = action("Delete session", for: "Update the features page")
    swipe(unused, right: true)
    delete.waitOrFail()
    closeLeadingSwipe(unused)
    delete.waitGone()
    menu(on: unused)
    tapMenuItem("Lock")
    expectMarks("Locked", on: unused)
    unused.swipeLeft()
    XCTAssertFalse(delete.exists)
    menu(on: unused)
    XCTAssertFalse(button("Delete, The session is locked, so it cannot be deleted.").waitOrFail().isEnabled)
    tapMenuItem("Unlock")
    expectMarks("", on: unused)
    swipe(unused, right: false)
    delete.waitOrFail()
    XCTAssertTrue(unused.exists, "A swipe should reveal Delete without running it")
    delete.tap()
    unused.waitGone()

    let working = button(startingWith: "Implement state sync,")
    scrollSidebar(to: working)
    swipe(working, right: false, full: true)
    let archive = action("Archive session", for: "Implement state sync").waitOrFail()
    XCTAssertFalse(action("Delete session", for: "Implement state sync").exists)

    archive.tap()
    app.navigationBars["Archive session"].waitOrFail()
    text(containing: "Implement state sync").waitOrFail()
    tap("Cancel")
    working.waitOrFail()
    expectSessionList()

    menu(on: working)
    tapMenuItem("Archive")
    app.navigationBars["Archive session"].waitOrFail()
    tap("Archive")
    working.waitGone()
    expectSessionList()
  }

  @MainActor
  func testTrailingArchiveIncludesBoundSessionsBeforeConfirming() {
    // The drag starts from a position, which another row takes when a session's change reorders the list.
    launch(["-demoDevice", "0", "-demoStill", "YES"])
    let title = "Lead the navigation milestone"
    let parent = button(startingWith: "\(title),")
    scrollSidebar(to: parent)
    // From the ring at the row's end: a title too long for the iPad's sidebar scrolls under a drag of its own.
    let ring = button("session-context-s-lead").waitOrFail()
      .coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    ring.press(forDuration: 0.05, thenDragTo: ring.withOffset(CGVector(dx: -150, dy: 0)))
    action("Archive session", for: title).waitOrFail().tap()
    app.navigationBars["Archive session"].waitOrFail()
    text(containing: "Implement state sync").waitOrFail()
    tap("Cancel")
    parent.waitOrFail()
    button(startingWith: "Implement state sync,").waitOrFail()
    expectSessionList()
  }

  @MainActor
  func testWorkingWorkspaceArchiveConfirmsFromEitherEdge() {
    launch(["-demoDevice", "0", "-demoHubSession", "working", "-demoSession", "s-coord"])
    let title = "Coordinate the iOS app"
    let row = button(startingWith: "\(title),").waitOrFail()
    let archive = action("Archive session", for: title)
    row.swipeRight()
    archive.waitOrFail().tap()
    app.navigationBars["Archive session"].waitOrFail()
    tap("Cancel")
    XCTAssertTrue(row.waitOrFail().isSelected)

    // From the color dot at the row's end: a title with too little room scrolls sideways itself (`SidebarText`).
    let start = row.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 0.5)).withOffset(CGVector(dx: -11, dy: 0))
    start.press(
      forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: -72, dy: 2)), withVelocity: 420,
      thenHoldForDuration: 0)
    // The first action belonged to the opposite edge and can retain its old hit point.
    let trailing = action("Archive session", for: title).waitOrFail()
    trailing.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    app.navigationBars["Archive session"].waitOrFail()
    text(containing: title).waitOrFail()
    tap("Archive")
    row.waitGone()
    expectSessionList()
  }

  @MainActor
  func testArchivedLockDisablesRemovalAndKeepsReopenAvailable() {
    launch(["-demoDevice", "0", "-demoArchive", "project"])
    let title = "Old investigation"
    let row = button(startingWith: title).waitOrFail()
    XCTAssertFalse(action("Unlock", for: title).exists)
    row.swipeLeft()
    XCTAssertFalse(action("Delete session", for: title).exists)
    XCTAssertFalse(button("Delete all").waitOrFail().isEnabled)
    row.swipeRight()
    XCTAssertTrue(action("Reopen session", for: title).waitOrFail().isEnabled)
    row.swipeLeft()

    menu(on: row)
    XCTAssertFalse(button("Lock").exists)
    XCTAssertFalse(button("Unlock").exists)
    XCTAssertFalse(button("Delete, The session is locked, so it cannot be deleted.").waitOrFail().isEnabled)
    tapMenuItem("Reopen")
    app.otherElements["Terminal input"].waitOrFail()
  }

  @MainActor
  private func action(_ action: String, for title: String) -> XCUIElement {
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@ AND label CONTAINS %@", action, title)).firstMatch
  }
}
