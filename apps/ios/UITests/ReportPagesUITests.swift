import XCTest

/// Paging through the history of a session's Report panel by its own buttons, over the demo coordinator's five pages,
/// and the taps on a table's headers and on the charts of one of them. Pages that arrive or are withdrawn while the
/// panel shows are in `ReportPanelTests`: the demo's pages never change.
final class ReportPagesUITests: UITestCase {
  /// The demo's pages, oldest first.
  private static let titles = [
    "Release check", "Performance", "Release review", "Release review", "Release results",
  ]
  /// The page of the submitted form, the one page with the Submitted badge.
  private static let submitted = 3

  @MainActor
  func testTheHistoryIsPagedBackToTheOldestPageAndForwardToTheNewest() {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-coord", "-demoPanel", "report"])
    let newest = Self.titles.count - 1
    var times: [String] = []
    for index in stride(from: newest, through: 0, by: -1) {
      if index < newest { tap("Previous page") }
      expectPage(index)
      times.append(time(ofPage: index))
    }
    XCTAssertEqual(Set(times).count, Self.titles.count, "Pages pushed at different times show the same one: \(times)")
    for index in 1...newest {
      tap("Next page")
      expectPage(index)
      XCTAssertEqual(time(ofPage: index), times[newest - index])
    }
  }

  @MainActor
  func testReportHasItsOwnButtonBetweenTerminalSizeAndMore() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
    launchDetail(["-demoDevice", "0", "-demoSession", "s-coord"])
    let size = button("Terminal size").waitOrFail().restingFrame()
    let report = button("Show report panel").waitOrFail().restingFrame()
    let more = button("More").waitOrFail()
    XCTAssertLessThan(size.midX, report.midX)
    XCTAssertLessThan(report.midX, more.restingFrame().midX)

    more.tap()
    button("Processes").waitOrFail()
    XCTAssertFalse(button("Report").exists)
  }

  /// The place paged to is not kept: the panel opened again shows the newest page.
  @MainActor
  func testThePanelOpenedAgainShowsTheNewestPage() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
    launchDetail(["-demoDevice", "0", "-demoSession", "s-coord"])
    let newest = Self.titles.count - 1
    openReport()
    expectPage(newest)
    tap("Previous page")
    tap("Previous page")
    expectPage(newest - 2)
    app.navigationBars.buttons["BackButton"].firstMatch.waitOrFail().tap()
    app.otherElements["Terminal input"].waitOrFail()
    openReport()
    expectPage(newest)
  }

  /// A stored form's controls take no press, submitted or not, and each page keeps its own values as the user pages
  /// between the two.
  @MainActor
  func testAStoredFormsControlsTakeNoPress() {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-coord", "-demoPanel", "report"])
    let blank = FormValues(fast: false, careful: false, rust: false, swift: false, notify: "0")
    let sent = FormValues(fast: false, careful: true, rust: false, swift: true, notify: "1")
    expectPage(Self.titles.count - 1)
    tap("Previous page")
    expectPage(Self.submitted)
    expectForm(sent, name: "Alex")
    tap("Previous page")
    expectPage(Self.submitted - 1)
    expectForm(blank, name: "Sam")
    tap("Next page")
    expectPage(Self.submitted)
    eventually("The submitted form lost its values") { self.formValues() == sent }
  }

  /// A header is tapped past what is drawn of it: over the gap under the search field, and over the first row's inset.
  @MainActor
  func testAColumnSortsFromJustAboveAndJustBelowItsHeader() {
    openSlowestRequests()
    let route = header("Route")
    tapAt(x: route.frame.midX, y: aboveTheHeaders(by: 1.5))
    eventually("A tap above Route did not sort by it") { route.isSelected }
    XCTAssertFalse(searchField.hasKeyboardFocus, "The tap above Route was the search field's")
    let calls = header("Calls")
    // The first row by route, 7 points under the headers.
    tapAt(x: calls.frame.midX, y: text("/api/changes").frame.minY - 3)
    eventually("A tap below Calls did not sort by it") { calls.isSelected }
  }

  /// A link at the top of the first row, right under the headers' area, and the lower edge of the search field over it.
  @MainActor
  func testAFirstRowsLinkAndTheSearchFieldKeepTheirTaps() {
    openSlowestRequests()
    let note = header("Note")
    tapAt(x: note.frame.midX, y: searchField.restingFrame().maxY - 2)
    eventually("A tap on the search field's lower edge did not focus it") { self.searchField.hasKeyboardFocus }
    XCTAssertFalse(note.isSelected, "The tap on the search field sorted")
    app.links["Paged reads"].firstMatch.waitOrFail().coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.05)).tap()
    XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10), "The tap on the link did not open it")
  }

  /// At a text size at which the four columns are wider than a phone's page, and the headers still under 44 points.
  @MainActor
  func testATableScrollingSidewaysSortsFromJustAboveAHeader() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
    openSlowestRequests(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryXL"])
    let start = header("Route").restingFrame().minX
    let row = text("/api/sessions").frame.midY
    let origin = app.coordinate(withNormalizedOffset: .zero)
    origin.withOffset(CGVector(dx: app.frame.width * 0.8, dy: row))
      .press(forDuration: 0.05, thenDragTo: origin.withOffset(CGVector(dx: app.frame.width * 0.2, dy: row)))
    eventually("The table did not scroll sideways") { self.header("Route").frame.minX < start - 1 }
    let note = header("Note")
    tapAt(x: min(note.restingFrame().midX, app.frame.width - 30), y: aboveTheHeaders(by: 0.5))
    eventually("A tap above Note did not sort by it") { note.isSelected }
  }

  /// Every kind drawn with Swift Charts: a tap on a place shows its values, another there or on the chart's blank puts
  /// them away.
  @MainActor
  func testATapOnAChartShowsItsValuesAndAnotherPutsThemAway() {
    openCharts()
    let blank = CGVector(dx: 0.5, dy: 0.99)
    for (name, place, values, blank) in [
      ("Requests per day, 14 days, the last 7 shown first", CGVector(dx: 0.46, dy: 0.4), "11 Nov", nil),
      ("Latency by weekday", CGVector(dx: 0.27, dy: 0.5), "Tue", blank),
      ("Traffic by source", CGVector(dx: 0.84, dy: 0.5), "Search", CGVector(dx: 0.02, dy: 0.02)),
      ("Conversion", CGVector(dx: 0.5, dy: 0.5), "Sign up", nil),
      ("Activity", CGVector(dx: 0.5, dy: 0.25), "Tue", blank),
      ("Size against time", CGVector(dx: 0.55, dy: 0.5), "builds", blank),
      ("Files by folder", CGVector(dx: 0.2, dy: 0.25), "apps, tests", blank),
    ] {
      let chart = bringUp(name)
      func tapped(_ point: CGVector, _ message: String, shows: String?) {
        chart.coordinate(withNormalizedOffset: point).tap()
        eventually("\(name): \(message), its value being \(chart.value ?? "none")") {
          let value = chart.value as? String ?? ""
          return shows.map(value.contains) ?? value.isEmpty
        }
      }
      tapped(place, "a tap showed no \(values)", shows: values)
      tapped(place, "a second tap left the values", shows: nil)
      if let blank {
        tapped(place, "a third tap showed no \(values)", shows: values)
        tapped(blank, "a tap on the blank left the values", shows: nil)
      }
    }
    // Two series at one place, each with a tooltip of its own.
    let files = bringUp("Files by folder")
    for (x, series) in [(0.2, "apps, tests"), (0.7, "apps, files")] {
      files.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.25)).tap()
      eventually("A tap near \(series) showed \(files.value ?? "none")") {
        (files.value as? String)?.contains(series) == true
      }
    }
  }

  /// A drag starting on a chart scrolls the page up and down, a sideways one goes on to the next panel, and one
  /// from the screen's edge goes back.
  @MainActor
  func testAChartLeavesScrollingAndSwipesToThePage() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
    openCharts()
    for name in ["Latency by weekday", "Traffic by source", "Activity"] {
      let chart = bringUp(name)
      let start = chart.frame.minY
      drag(from: chart.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.6)), by: CGVector(dx: 0, dy: -120))
      XCTAssertLessThan(chart.frame.minY, start - 40, "\(name) kept the page from scrolling")
      XCTAssertEqual(chart.value as? String ?? "", "", "\(name) took the scroll for a tap")
    }
    var chart = bringUp("Latency by weekday", upwards: false)
    drag(from: chart.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)), by: CGVector(dx: -200, dy: 0))
    chart.waitGone()
    // The system's swipe back, from the screen's edge beside the chart.
    openCharts()
    chart = bringUp("Latency by weekday")
    let edge = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 1, dy: chart.frame.midY))
    drag(from: edge, by: CGVector(dx: app.frame.width * 0.8, dy: 0))
    app.otherElements["Terminal input"].waitOrFail()
  }

  // MARK: Support

  @MainActor private var searchField: XCUIElement { field("Filter rows: \(isolated("Slowest requests"))") }

  @MainActor
  private func header(_ column: String) -> XCUIElement {
    button("\(isolated(column)), \(isolated("Slowest requests"))")
  }

  @MainActor
  private func openCharts() {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-coord", "-demoPanel", "report", "-demoReportPage", "1"])
    text("Performance").waitOrFail()
  }

  /// The chart `name`, scrolled whole into view by the page's edge, where no chart is under the finger.
  @MainActor
  private func bringUp(_ name: String, upwards: Bool = true) -> XCUIElement {
    // A chart is one element, whose name a title over it can share.
    let chart = app.descendants(matching: .any).matching(
      NSPredicate(format: "label == %@ AND elementType != %d", name, XCUIElement.ElementType.staticText.rawValue)
    ).firstMatch
    let (top, bottom) = (app.frame.height * 0.16, app.frame.height * 0.95)
    for _ in 0..<14 where !(chart.exists && chart.frame.minY > top && chart.frame.maxY < bottom) {
      let up = chart.exists ? chart.frame.maxY >= bottom : upwards
      drag(
        from: app.coordinate(withNormalizedOffset: CGVector(dx: 0.985, dy: up ? 0.8 : 0.4)),
        by: CGVector(dx: 0, dy: up ? -180 : 180))
    }
    return chart.waitOrFail()
  }

  /// A drag held at its end, so that nothing is left moving.
  @MainActor
  private func drag(from start: XCUICoordinate, by offset: CGVector) {
    start.press(
      forDuration: 0.05, thenDragTo: start.withOffset(offset), withVelocity: .default, thenHoldForDuration: 0.1)
  }

  /// Opens the table of the Performance page's second tab and brings it up from the foot of the screen.
  @MainActor
  private func openSlowestRequests(_ arguments: [String] = []) {
    launchDetail(
      ["-demoDevice", "0", "-demoSession", "s-coord", "-demoPanel", "report", "-demoReportPage", "1"] + arguments)
    let tab = button("Table")
    for _ in 0..<10 where !(tab.exists && tab.isHittable) { app.swipeUp() }
    tab.tap()
    let cell = text("/api/sessions").waitOrFail()
    let origin = app.coordinate(withNormalizedOffset: .zero)
    let x = tab.frame.midX
    // Held at the end of the drag, so that nothing is left moving.
    for _ in 0..<6 where cell.frame.maxY > app.frame.height * 0.6 {
      origin.withOffset(CGVector(dx: x, dy: app.frame.height * 0.6))
        .press(
          forDuration: 0.05, thenDragTo: origin.withOffset(CGVector(dx: x, dy: app.frame.height * 0.45)),
          withVelocity: .default, thenHoldForDuration: 0.1)
    }
    searchField.waitOrFail()
  }

  /// The height of a point `distance` above the headers, which stand 6 below the search field. Their area reaches up
  /// only by what 44 points still need past the 7 below: about 3 points at the default text size, about 1 at XL.
  @MainActor
  private func aboveTheHeaders(by distance: CGFloat) -> CGFloat { searchField.restingFrame().maxY + 6 - distance }

  @MainActor
  private func tapAt(x: CGFloat, y: CGFloat) {
    app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y)).tap()
  }

  private struct FormValues: Equatable {
    var fast: Bool
    var careful: Bool
    var rust: Bool
    var swift: Bool
    var notify: String?
  }

  @MainActor
  private func formValues() -> FormValues {
    FormValues(
      fast: button("Fast").isSelected, careful: button("Careful").isSelected, rust: button("rust").isSelected,
      swift: button("swift").isSelected, notify: notify.value as? String)
  }

  @MainActor private var notify: XCUIElement { app.switches["Tell me when it is done"].firstMatch }

  /// Checks that the form shows `values`, then presses its controls from the top down and checks that it still does.
  @MainActor
  private func expectForm(_ values: FormValues, name: String, file: StaticString = #filePath, line: UInt = #line) {
    let shown = text(name).waitOrFail(file: file, line: line)
    notify.waitOrFail(file: file, line: line)
    XCTAssertEqual(formValues(), values, file: file, line: line)
    shown.tap()
    app.keyboards.firstMatch.staysAbsent(for: 1, "\(name) can be edited", file: file, line: line)
    for control in [button("Fast"), button("rust"), notify] {
      for _ in 0..<10 where !control.isHittable { app.swipeUp(velocity: .slow) }
      XCTAssertTrue(control.isHittable, "Not reached: \(control)", file: file, line: line)
      XCTAssertFalse(control.isEnabled, "\(control) is enabled", file: file, line: line)
      // Towards the trailing edge, where a switch is in its row.
      control.coordinate(withNormalizedOffset: CGVector(dx: 0.94, dy: 0.5)).tap()
    }
    holds("A press changed the form", for: 1, file: file, line: line) { self.formValues() == values }
  }

  @MainActor
  private func openReport() {
    tap("Show report panel")
  }

  @MainActor
  private func position(ofPage index: Int) -> XCUIElement { text("\(index + 1) / \(Self.titles.count)") }

  /// Checks the page shown and what its header says and offers.
  @MainActor
  private func expectPage(_ index: Int, file: StaticString = #filePath, line: UInt = #line) {
    position(ofPage: index).waitOrFail(file: file, line: line)
    text(Self.titles[index]).waitOrFail(file: file, line: line)
    for other in Set(Self.titles) where other != Self.titles[index] {
      text(other).waitGone(file: file, line: line)
    }
    XCTAssertEqual(button("Previous page").isEnabled, index > 0, file: file, line: line)
    XCTAssertEqual(button("Next page").isEnabled, index < Self.titles.count - 1, file: file, line: line)
    XCTAssertEqual(text("Submitted").exists, index == Self.submitted, file: file, line: line)
  }

  /// The time in the page's header, beside its position. The demo's pages are from 2025, so it holds the date.
  @MainActor
  private func time(ofPage index: Int, file: StaticString = #filePath, line: UInt = #line) -> String {
    let row = position(ofPage: index).frame
    let dated = app.staticTexts.matching(NSPredicate(format: "label CONTAINS '2025'")).allElementsBoundByIndex
    guard let time = dated.first(where: { abs($0.frame.midY - row.midY) < row.height }) else {
      XCTFail("Page \(index + 1) shows no time", file: file, line: line)
      return ""
    }
    return time.label
  }
}
