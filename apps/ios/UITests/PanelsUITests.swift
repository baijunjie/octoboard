import XCTest

/// The right-hand panels: the Files tree, find in files, the Git changes and their diffs, the file viewer, the Report
/// panel's form and charts, and the processes panel.
final class PanelsUITests: UITestCase {
  /// The launch arguments that open the panel `kind`: floating over the session in a narrow window (the phone), open
  /// beside it in a wide one (the iPad).
  private func opening(_ kind: String) -> [String] { ["-demoOverlay", kind, "-demoPanels", kind] }

  @MainActor
  private func openFiles(_ arguments: [String] = []) {
    launch(["-demoDevice", "0"] + opening("files") + arguments)
  }

  /// The top bar's panel toggles: on a phone folded into one More menu, so the title keeps its room, each item named as
  /// its toggle is and turning from Show to Hide while its panel is open; on an iPad, buttons of their own.
  @MainActor
  func testTopBarTogglesThePanels() {
    launch(["-demoDevice", "0"])
    if UIDevice.current.userInterfaceIdiom == .phone {
      if button("Hide sessions").exists { tap("Hide sessions") }
      button("More").waitOrFail()
      XCTAssertFalse(button("Show files panel").exists, "A panel toggle stands in the bar beside the More menu")
      tap("More")
      button("Show terminal panel").waitOrFail()
      tapMenuItem("Show files panel")
      tap("Sources")
      tap("More")
      button("Hide files panel").waitOrFail()
    } else {
      XCTAssertFalse(button("More").exists, "The wide layout folds its panel toggles")
      // The Files panel opens beside the session at first where the window is wide enough (an iPad on its side).
      if button("Hide files panel").exists { tap("Hide files panel") }
      tap("Show files panel")
      tap("Sources")
      button("Hide files panel").waitOrFail()
    }
  }

  /// Folders expand to show what they hold; a file opens in the viewer, which steps to the next and previous file.
  @MainActor
  func testFileTreeExpandsAndTheViewerSteps() {
    openFiles()
    tap("Sources")
    tap("Sidebar")
    tap("SessionRow.swift")
    app.navigationBars["SessionRow.swift"].waitOrFail()
    tap("Next file")
    app.navigationBars["SidebarView.swift"].waitOrFail()
    tap("Previous file")
    app.navigationBars["SessionRow.swift"].waitOrFail()
  }

  /// Find in files lists the matching lines, and a match opens its file.
  @MainActor
  func testFindsInFiles() {
    openFiles()
    tap("Find in files")
    let query = app.searchFields.firstMatch.exists ? app.searchFields.firstMatch : field("Search file contents")
    replaceText(in: query, with: "SidebarView")
    app.typeText("\n")
    let match = app.buttons.matching(NSPredicate(format: "label CONTAINS ', line '")).firstMatch
    match.waitOrFail()
    match.tap()
    app.navigationBars.matching(NSPredicate(format: "identifier ENDSWITH '.swift'")).firstMatch.waitOrFail()
  }

  /// The Git changes list by status, and grouped by folder on request.
  @MainActor
  func testGitChangesGroupByFolder() {
    openFiles(["-demoFilesMode", "git"])
    // The folder is a path, kept in its own direction inside the row's label.
    let flat = button("M, SidebarView.swift, \(isolated("Sources/Sidebar")), +1")
    flat.waitOrFail()
    tap("Group by folder")
    flat.waitGone()
    button(startingWith: "M, SidebarView.swift").waitOrFail()
    text("Sources/Sidebar").waitOrFail()
  }

  /// A diff's run of unmodified lines expands on request; the change screen steps between changes.
  @MainActor
  func testDiffExpandsUnmodifiedLinesAndStepsBetweenChanges() {
    openFiles(["-demoFilesMode", "git"])
    tap("M, SidebarView.swift, \(isolated("Sources/Sidebar")), +2, −2")
    let expand = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Show'")).firstMatch
    expand.waitOrFail()
    let before = app.staticTexts.count
    let label = expand.label
    expand.tap()
    eventually("The unmodified lines did not expand (\(label))") { self.app.staticTexts.count > before }

    // Named by the change's title: on a wide layout the conversation beside the panel has a navigation bar of its own.
    app.navigationBars["SidebarView.swift"].waitOrFail()
    tap("Next file")
    app.navigationBars["draft.md"].waitOrFail()
    tap("Previous file")
    app.navigationBars["SidebarView.swift"].waitOrFail()
  }

  /// A file too large to show is saved to Files through ranged reads.
  @MainActor
  func testSavesALargeFile() {
    openFiles()
    tap("\(isolated("logs")), ignored")
    button(startingWith: isolated("huge.log")).waitOrFail().tap()
    text("This file is too large to display").waitOrFail()
    tap("More")
    tap("Save to Files")
    // The system's document picker opens once the file is read, and saves it.
    let save = app.navigationBars["FullDocumentManagerViewControllerNavigationBar"].buttons["Save"]
    save.waitOrFail(30)
    save.tap()
    save.waitGone(30)
    XCTAssertFalse(app.alerts["Could not save the file"].exists)
  }

  /// The Report panel's form is submitted once: it is then shown as submitted and offers no second submission.
  @MainActor
  func testReportFormSubmitsOnce() {
    launch(["-demoDevice", "0", "-demoSession", "s-coord"] + opening("report") + ["-demoReportPage", "2"])
    text("What next?").waitOrFail()
    replaceText(in: field("Ada"), with: "Ada")
    // The options sit below what the form shows above the keyboard the name field raised.
    let fast = button("Fast")
    // The innermost scroll view holding the option: the form's own.
    let holding = app.scrollViews.containing(NSPredicate(format: "label == 'Fast'"))
    let form = holding.element(boundBy: holding.count - 1)
    scroll(form, toShow: fast)
    tap("Fast")
    let send = button("Send")
    for _ in 0..<6 where !send.isHittable { app.swipeUp() }
    send.tap()
    text("Submitted").waitOrFail()
    XCTAssertFalse(send.exists && send.isEnabled, "The form can be submitted again")
  }

  /// A Markdown file of a single piece opens as a document that draws its text.
  @MainActor
  func testShortMarkdownDocumentDraws() {
    openFiles(["-demoOpenFile", "docs/guide.md"])
    let item = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Watch the agent work'"))
      .firstMatch
    item.waitOrFail()
    XCTAssertTrue(item.isHittable, "The document is not drawn")
  }

  /// A Markdown file of many pieces, laid out as they come into view, draws its first text.
  @MainActor
  func testLongMarkdownDocumentDraws() {
    openFiles(["-demoOpenFile", "docs/history.md"])
    let item = app.descendants(matching: .any)
      .matching(NSPredicate(format: "label CONTAINS 'How the project came to be'")).firstMatch
    item.waitOrFail()
    XCTAssertTrue(item.isHittable, "The document is not drawn")
  }

  /// A section's Markdown, one block among the page's others, draws its text once scrolled to.
  @MainActor
  func testReportSectionMarkdownDraws() {
    launch(["-demoDevice", "0", "-demoSession", "s-coord"] + opening("report") + ["-demoReportPage", "0"])
    text("Release check").waitOrFail()
    let prose = app.descendants(matching: .any)
      .matching(NSPredicate(format: "label CONTAINS 'needs a second look'")).firstMatch
    for _ in 0..<6 where !prose.isHittable { app.swipeUp() }
    XCTAssertTrue(prose.isHittable, "The section's Markdown is not drawn")
    XCTAssertGreaterThan(prose.frame.height, 0)
  }

  /// A tap on a chart shows the tooltip of the place under the finger; dragging scrolls the window of its axis.
  @MainActor
  func testChartTooltipAndScrolling() {
    launch(["-demoDevice", "0", "-demoSession", "s-coord"] + opening("report") + ["-demoReportPage", "1"])
    let chart = app.otherElements["Requests per day, 14 days, the last 7 shown first"].firstMatch
    chart.waitOrFail()
    chart.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    eventually("The tap shows no tooltip") { !(chart.value as? String ?? "").isEmpty }
    let first = chart.value as? String ?? ""
    // The window opens on the latest days, so it moves back to earlier ones.
    chart.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.5))
      .press(
        forDuration: 0.05, thenDragTo: chart.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)),
        withVelocity: .fast, thenHoldForDuration: 0.1)
    chart.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    eventually("Dragging did not scroll the chart (\(first))") {
      let now = chart.value as? String ?? ""
      return !now.isEmpty && now != first
    }
  }

  /// A process is kept, and another stopped, after each one's confirmation.
  @MainActor
  func testProcessesStopAndKeep() {
    launch(["-demoDevice", "0"] + opening("processes"))
    let keep = button("Keep \(isolated("pnpm --filter @octoboard/ui dev --port 5173"))")
    keep.waitOrFail().tap()
    app.buttons.matching(NSPredicate(format: "label == 'Keep'")).allElementsBoundByIndex.last!.tap()
    keep.waitGone()

    let stop = button("Stop \(isolated("node scripts/watch-gallery.mjs"))")
    stop.tap()
    app.buttons.matching(NSPredicate(format: "label == 'Stop'")).allElementsBoundByIndex.last!.tap()
    text("node scripts/watch-gallery.mjs").waitGone()
  }
}
