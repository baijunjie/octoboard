import XCTest

final class ProjectRowsUITests: UITestCase {
  @MainActor
  func testDisclosureAndProjectActionsAreIndependent() {
    launch(["-demoDevice", "0"])
    expectSessionList()
    let project = button("project-fold-p-octoboard")
    let session = button(startingWith: "Review the iOS sidebar,")
    scrollSidebar(to: project)
    session.waitOrFail()
    let titleLeading = project.frame.minX

    // A drag in a direction with no action must not turn into a tap on release.
    project.swipeRight()
    XCTAssertTrue(session.exists)
    XCTAssertEqual(project.value as? String, "Expanded")

    project.tap()
    session.waitGone()
    XCTAssertEqual(project.frame.minX, titleLeading, accuracy: 1)
    XCTAssertTrue(project.label.contains("Waiting for you"))
    XCTAssertEqual(project.value as? String, "Collapsed")
    let actions = button("project-actions-p-octoboard").waitOrFail()
    assertSeparateTargets(project, actions)
    actions.tap()
    tap("New session")
    app.navigationBars["Open session"].waitOrFail()
    tapSheetAction("Cancel", in: "Open session")
    app.navigationBars["Open session"].waitGone()
    XCTAssertEqual(project.value as? String, "Collapsed")
    session.waitGone()

    actions.tap()
    tap("Rename")
    app.navigationBars["Rename project"].waitOrFail()
    tapSheetAction("Cancel", in: "Rename project")
    app.navigationBars["Rename project"].waitGone()
    XCTAssertEqual(project.value as? String, "Collapsed")
    session.waitGone()

    project.tap()
    session.waitOrFail()
    XCTAssertEqual(project.frame.minX, titleLeading, accuracy: 1)
  }

  @MainActor
  func testProjectPinChangesOnlyThroughTheMenu() {
    launch(["-demoDevice", "0"])
    let project = button("project-fold-p-docs")
    let actions = button("project-actions-p-docs")
    scrollSidebar(to: project)
    XCTAssertTrue(project.waitOrFail().label.contains("pinned"))
    XCTAssertFalse(button("Unpin \(isolated("docs"))").exists)
    assertSeparateTargets(project, actions)
    let indicator = project.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 0.5))
    indicator.withOffset(CGVector(dx: (actions.frame.minX - project.frame.maxX) / 2, dy: 0)).tap()
    XCTAssertTrue(project.label.contains("pinned"))

    let foldState = project.value as? String
    actions.tap()
    tapMenuItem("Unpin")
    eventually("The project is still pinned") { project.exists && !project.label.contains("pinned") }
    XCTAssertEqual(project.value as? String, foldState)

    scrollSidebar(to: project)
    menu(on: project)
    tapMenuItem("Pin")
    eventually("The project was not pinned") { project.exists && project.label.contains("pinned") }
    XCTAssertEqual(project.value as? String, foldState)
  }

  @MainActor
  func testEmptyProjectRowCreatesInThatProject() {
    launch(["-demoDevice", "0"])
    expectSessionList()
    let project = button("project-fold-p-daemon")
    scrollSidebar(to: project)
    project.tap()
    let empty = visibleEmptyProjectCell("No sessions yet")
    let emptyHeight = empty.frame.height
    XCTAssertGreaterThanOrEqual(emptyHeight, 44)
    // The blank space past the message is part of the same button.
    empty.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.75)).tap()
    openSession(titled: "Check daemon tools", dialog: "Open session")
    backToSessions()
    let created = button(startingWith: "Check daemon tools,")
    scrollSidebar(to: project)
    scrollSidebar(to: created)
    XCTAssertEqual(emptyHeight, cell(containing: created).frame.height, accuracy: 0.5)
    project.tap()
    created.waitGone()
    project.tap()
    created.waitOrFail()
  }

  @MainActor
  func testEmptyProjectRowUsesTheMirroredTrailingTargetInRTL() {
    launch(["-demoDevice", "0", "-demoLanguage", "ar", "-AppleTextDirection", "YES"])
    let project = button("project-fold-p-daemon")
    scrollSidebar(to: project)
    project.tap()
    let empty = visibleEmptyProjectCell("لا توجد جلسات بعد")
    empty.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.75)).tap()
    app.navigationBars["فتح جلسة"].waitOrFail()
  }

  /// The row of an unfolded project without sessions. It can start below the list's end, and does not exist until the
  /// list is scrolled there.
  @MainActor
  private func emptyProjectRow(_ label: String) -> XCUIElement {
    let row = button(label)
    if !row.waitForExistence(timeout: 2) { app.collectionViews.firstMatch.swipeUp(velocity: .slow) }
    return row.waitOrFail()
  }

  @MainActor
  private func visibleEmptyProjectCell(_ label: String) -> XCUIElement {
    let empty = cell(containing: emptyProjectRow(label))
    // Only a bottom tab bar can intercept a tap on a partial last row.
    let bottom = usesHomeColumns ? app.frame.maxY : app.tabBars.firstMatch.frame.minY
    for _ in 0..<4 where empty.frame.maxY > bottom {
      app.collectionViews.firstMatch.swipeUp(velocity: .slow)
    }
    XCTAssertLessThanOrEqual(empty.frame.maxY, bottom)
    return empty
  }

  @MainActor
  func testEmptyWorkspaceRowCreatesInTheShownWorkspace() {
    launch(["-demoDevice", "0"])
    expectSessionList()
    tap("Switch workspace")
    selectWorkspaceMenuOption("Personal")
    eventually("The Personal workspace was not selected") { self.shownWorkspace() == "Personal" }
    let empty = button("No hub sessions yet")
    let emptyCell = cell(containing: empty)
    let emptyHeight = emptyCell.frame.height
    XCTAssertGreaterThanOrEqual(emptyHeight, 44)
    emptyCell.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.75)).tap()
    openSession(titled: "Plan the reading list", dialog: "Open hub session")
    backToSessions()

    XCTAssertEqual(shownWorkspace(), "Personal")
    let created = button(startingWith: "Plan the reading list,")
    XCTAssertEqual(emptyHeight, cell(containing: created).frame.height, accuracy: 0.5)
    XCTAssertFalse(empty.exists)
    tap("Switch workspace")
    selectWorkspaceMenuOption("Octoboard")
    eventually("The Octoboard workspace was not selected") { self.shownWorkspace() == "Octoboard" }
    created.waitGone()
  }

  @MainActor
  private func cell(containing button: XCUIElement) -> XCUIElement {
    app.cells.containing(.button, identifier: button.waitOrFail().label).firstMatch.waitOrFail()
  }

  @MainActor
  func testCompactProjectHeightAndBranchDisclosureTarget() {
    launch(["-demoDevice", "0", "-demoProjectRows", "YES"])
    expectSessionList()
    let project = button("project-fold-p-octoboard")
    scrollSidebar(to: project)
    XCTAssertTrue(project.label.contains("main"))
    let row = app.cells.containing(.button, identifier: "project-fold-p-octoboard").firstMatch
    let height = row.waitOrFail().frame.height
    XCTAssertGreaterThanOrEqual(height, 60)
    XCTAssertLessThanOrEqual(height, 72)
    let leading = project.frame.minX
    let session = button(startingWith: "Review the iOS sidebar,").waitOrFail()

    project.coordinate(withNormalizedOffset: CGVector(dx: 0.22, dy: 0.75)).tap()
    session.waitGone()
    XCTAssertEqual(project.value as? String, "Collapsed")
    XCTAssertEqual(project.frame.minX, leading, accuracy: 1)
    XCTAssertEqual(row.frame.height, height, accuracy: 1)

    let noBranch = button("project-fold-p-daemon")
    scrollSidebar(to: noBranch)
    let noBranchRow = app.cells.containing(.button, identifier: "project-fold-p-daemon").firstMatch
    XCTAssertLessThan(noBranchRow.waitOrFail().frame.height, height)
  }

  @MainActor
  func testProjectLongPressCreatesInCollapsedProject() {
    launch(["-demoDevice", "0"])
    expectSessionList()
    let project = button("project-fold-p-daemon")
    scrollSidebar(to: project)
    XCTAssertEqual(project.value as? String, "Collapsed")
    project.press(forDuration: 1)
    tap("New session")
    openSession(titled: "Work in daemon tools", dialog: "Open session")
    backToSessions()

    scrollSidebar(to: project)
    let created = button(startingWith: "Work in daemon tools,")
    if project.value as? String == "Collapsed" { project.tap() }
    scrollSidebar(to: created)
    project.tap()
    created.waitGone()
    project.tap()
    created.waitOrFail()
  }

  @MainActor
  func testGitRetryDoesNotFoldProject() {
    launch(["-demoDevice", "0", "-demoProjectRows", "YES"])
    expectSessionList()
    let project = button("project-fold-p-website")
    let failure = app.buttons.matching(NSPredicate(format: "label ENDSWITH %@", "check failed")).firstMatch
    scrollSidebar(to: project)
    scrollSidebar(to: failure)
    let previousState = project.value as? String
    assertSeparateTargets(project, failure, button("project-actions-p-website"), minimumActionWidth: 33)

    failure.tap()
    tap("Try again")
    failure.waitGone()
    eventually("Retry did not refresh the project branch") { project.label.contains("main") }
    XCTAssertEqual(project.value as? String, previousState)
  }

  @MainActor
  func testProjectCreationStaysDisabledWithoutAgents() {
    launch(["-demoDevice", "0", "-demoNoAgents", "YES"])
    expectSessionList()
    let project = button("project-fold-p-daemon")
    scrollSidebar(to: project)
    button("project-actions-p-daemon").waitOrFail().tap()
    XCTAssertFalse(button("New session").waitOrFail().isEnabled)
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)).tap()
    button("New session").waitGone()

    project.tap()
    let empty = emptyProjectRow("No sessions yet")
    XCTAssertFalse(empty.isEnabled)
  }

  @MainActor
  func testSessionListKeepsProjectTitleAlignedInRTL() {
    launch(
      ["-demoDevice", "0", "-demoProjectRows", "YES", "-demoLanguage", "ar", "-AppleTextDirection", "YES"]
        + largeTextArguments)
    let project = button("project-fold-p-docs")
    scrollSidebar(to: project)
    let actions = button("project-actions-p-docs").waitOrFail()
    let leading = project.frame.maxX
    XCTAssertLessThan(actions.frame.midX, project.frame.midX)
    if checksLargeText { XCTAssertGreaterThan(project.frame.height, 72) }
    XCTAssertTrue(project.label.contains("docs/accessibility-and-localization/contributor-guide"))
    assertSeparateTargets(project, actions)
    let previousState = project.value as? String
    project.tap()
    eventually("The project did not fold") { project.value as? String != previousState }
    XCTAssertEqual(project.frame.maxX, leading, accuracy: 1)
    assertSeparateTargets(project, actions)
  }

  @MainActor
  private func assertSeparateTargets(_ targets: XCUIElement..., minimumActionWidth: CGFloat = 44) {
    for (index, target) in targets.enumerated() {
      let frame = target.waitOrFail().frame
      // XCTest rounds the edges of each frame separately to the simulator's pixel grid.
      XCTAssertGreaterThanOrEqual(frame.width, (index == 0 ? 44 : minimumActionWidth) - 0.5)
      XCTAssertGreaterThanOrEqual(frame.height, 43.5)
      for neighbor in targets.dropFirst(index + 1) {
        XCTAssertFalse(frame.intersects(neighbor.waitOrFail().frame))
      }
    }
  }

  @MainActor
  private func openSession(titled title: String, dialog: String) {
    app.navigationBars[dialog].waitOrFail()
    replaceText(in: field("Name prefix"), with: title)
    tapSheetAction("Open", in: dialog)
    app.navigationBars[dialog].waitGone()
    app.otherElements["Terminal input"].waitOrFail()
  }
}
