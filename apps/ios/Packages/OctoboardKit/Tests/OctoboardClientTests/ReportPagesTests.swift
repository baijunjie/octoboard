import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private func page(_ id: String, at: Int = 0, revision: Int = 0, submission: String? = nil) -> ControlOutput.Page {
  ControlOutput.Page(
    id: id, sessionId: "s", content: .init(body: [.unrecognized("x")]),
    submission: submission.map { ["k": .string($0)] }, submissionRevision: revision, createdAt: at)
}

@Suite struct ReportPagesTests {
  @Test func aReplacementSurvivesALateListAndKeepsTheNewerSubmission() {
    var pages = ReportPages()
    var update = page("a")
    update.contentRevision = 2
    update.content = .init(body: [.unrecognized("new")])
    pages.updated(update)
    pages.list([page("a", revision: 3, submission: "v"), page("b")])
    pages.updated(page("a"))
    pages.list([page("a"), page("b")])
    #expect(pages.pages[0].content == update.content)
    #expect(pages.pages[0].submission == ["k": .string("v")])
    #expect(pages.newest?.id == "b")
  }

  @Test func aListReplacesThePagesOldestFirstAndTheNewestIsLast() {
    var pages = ReportPages()
    #expect(!pages.isListed)
    pages.list([page("a"), page("b")])
    #expect(pages.isListed)
    #expect(pages.pages.map(\.id) == ["a", "b"])
    #expect(pages.newest?.id == "b")
    pages.list([page("b")])
    #expect(pages.pages.map(\.id) == ["b"])
  }

  @Test func aPageCreatedIsAppendedOnceEvenIfTheListCarriedItToo() {
    var pages = ReportPages()
    pages.list([page("a")])
    pages.created(page("b"))
    pages.created(page("b"))
    #expect(pages.pages.map(\.id) == ["a", "b"])
  }

  @Test func aDeletionDropsPagesAndMayNameOnesNotHeld() {
    var pages = ReportPages()
    pages.list([page("a"), page("b"), page("c")])
    pages.deleted(["b", "zzz"])
    #expect(pages.pages.map(\.id) == ["a", "c"])
    pages.deleted(["c"])
    #expect(pages.newest?.id == "a")
  }

  @Test func aSubmissionIsAppliedOnlyOverALowerRevision() {
    var pages = ReportPages()
    pages.list([page("a")])
    pages.submission(page: "a", ["k": .string("v")], revision: 1)
    #expect(pages.pages[0].submission == ["k": .string("v")])
    // A late clearing of an earlier mark does not undo the later one.
    pages.submission(page: "a", nil, revision: 1)
    #expect(pages.pages[0].submission != nil)
    // The delivery's failure clears it, as the newer revision.
    pages.submission(page: "a", nil, revision: 2)
    #expect(pages.pages[0].submission == nil)
  }

  @Test func aListComputedBeforeASubmissionDoesNotUndoIt() {
    var pages = ReportPages()
    pages.list([page("a")])
    pages.submission(page: "a", ["k": .string("v")], revision: 1)
    pages.list([page("a", revision: 0)])
    #expect(pages.pages[0].submission == ["k": .string("v")])
    #expect(pages.pages[0].submissionRevision == 1)
  }

  @Test func aSubmissionHeardBeforeItsPageIsKeptForThePage() {
    var pages = ReportPages()
    pages.submission(page: "a", ["k": .string("v")], revision: 3)
    pages.list([page("a")])
    #expect(pages.pages[0].submission == ["k": .string("v")])
    #expect(pages.pages[0].submissionRevision == 3)
  }

  @Test func followingTheNewestMovesWithANewPageButHistoryStaysPut() {
    let list = [page("a"), page("b"), page("c")]
    var position = ReportPosition()
    #expect(position.index(in: list) == 2)
    position.go(to: 0, in: list)
    #expect(position.index(in: list) == 0)
    #expect(position.isHistory(in: list))
    #expect(position.index(in: list + [page("d")]) == 0)
    position.go(to: 2, in: list)
    #expect(position.anchor == nil)
    #expect(position.index(in: list + [page("d")]) == 3)
    #expect(!position.isHistory(in: list))
  }

  @Test func aViewOnADeletedPageMovesToTheNewestButOneOnAHistoryPageStays() {
    var position = ReportPosition(anchor: "b")
    #expect(position.index(in: [page("a"), page("b"), page("c")]) == 1)
    #expect(position.index(in: [page("a"), page("c")]) == 1)
    #expect(position.index(in: []) == nil)
    position.go(to: 9, in: [page("a")])
    #expect(position.anchor == nil)
  }

  @Test func theHeaderTimeIsTheTimeAloneForToday() {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    let locale = Locale(identifier: "en_US")
    let now = Date(timeIntervalSince1970: 1_763_600_000)
    let today = ReportPageTime.text(
      createdAt: 1_763_600_000_000 - 1_800_000, now: now, locale: locale, calendar: calendar)
    let earlier = ReportPageTime.text(
      createdAt: 1_763_600_000_000 - 3 * 86_400_000, now: now, locale: locale, calendar: calendar)
    #expect(!today.contains("2025"))
    #expect(earlier.contains("2025") || earlier.contains("25"))
    #expect(earlier.count > today.count)
  }
}

@Suite struct ReportTableTests {
  private func table(_ json: String) throws -> ControlOutput.Component.Table {
    guard case .table(let table) = try reportComponent(json) else { throw CocoaError(.coderReadCorrupt) }
    return table
  }

  private let locale = Locale(identifier: "en_US")

  private func shown(
    _ table: ControlOutput.Component.Table, _ sorting: ReportTable.Sorting? = nil, _ query: String = ""
  )
    -> [Int]
  {
    ReportTable.shownRows(of: table, sorting: sorting, query: query, locale: locale, yes: "Yes", no: "No")
  }

  @Test func numbersSortByValueTextByNumericOrderAndBooleansFalseFirst() throws {
    let numbers = try table(#"{"type":"table","columns":[{"label":"n"}],"rows":[[10],[9],[100]]}"#)
    #expect(shown(numbers, .init(column: 0)) == [1, 0, 2])
    let text = try table(#"{"type":"table","columns":[{"label":"t"}],"rows":[["file10"],["file9"],["file100"]]}"#)
    #expect(shown(text, .init(column: 0)) == [1, 0, 2])
    let flags = try table(#"{"type":"table","columns":[{"label":"b"}],"rows":[[true],[false]]}"#)
    #expect(shown(flags, .init(column: 0)) == [1, 0])
  }

  @Test func mixedColumnsKeepTypesTogetherAndEmptyCellsStayLast() throws {
    let mixed = try table(#"{"type":"table","columns":[{"label":"m"}],"rows":[[true],["b"],[null],[2],["a"]]}"#)
    #expect(shown(mixed, .init(column: 0)) == [3, 4, 1, 0, 2])
    #expect(shown(mixed, .init(column: 0, descending: true)) == [0, 1, 4, 3, 2])
  }

  @Test func rowsThatTieKeepTheirGivenOrderAndNoSortingKeepsThemAll() throws {
    let tie = try table(#"{"type":"table","columns":[{"label":"k"}],"rows":[[1],[1],[0]]}"#)
    #expect(shown(tie, .init(column: 0)) == [2, 0, 1])
    #expect(shown(tie) == [0, 1, 2])
    let fixed = try table(#"{"type":"table","sortable":false,"columns":[{"label":"k"}],"rows":[[2],[1]]}"#)
    #expect(shown(fixed, .init(column: 0)) == [0, 1])
  }

  @Test func pressingAHeaderSortsAscendingThenReverses() {
    let first = ReportTable.pressing(column: 1, current: nil)
    #expect(first == .init(column: 1, descending: false))
    let second = ReportTable.pressing(column: 1, current: first)
    #expect(second.descending)
    #expect(ReportTable.pressing(column: 0, current: second) == .init(column: 0, descending: false))
  }

  @Test func theFilterMatchesTextAsShownOrAsGivenWhateverTheCase() throws {
    let rows = try table(
      #"{"type":"table","columns":[{"label":"a"},{"label":"b"}],"rows":[["Alpha",1234.5],["beta",true],["gamma",null]]}"#
    )
    #expect(shown(rows, nil, "ALPHA") == [0])
    #expect(shown(rows, nil, "1,234") == [0])
    #expect(shown(rows, nil, "1234.5") == [0])
    #expect(shown(rows, nil, "yes") == [1])
    #expect(shown(rows, nil, "nothing").isEmpty)
    let unfilterable = try table(#"{"type":"table","filterable":false,"columns":[{"label":"a"}],"rows":[["x"],["y"]]}"#)
    #expect(shown(unfilterable, nil, "x") == [0, 1])
  }

  @Test func aColumnOfNumbersSitsAtTheEndUnlessThePageSaysOtherwise() throws {
    let table = try table(
      #"{"type":"table","columns":[{"label":"a"},{"label":"b"},{"label":"c","align":"start"},{"label":"d","align":"end"}],"rows":[[1,"x",2,"y"],[null,"y",3,"z"]]}"#
    )
    #expect(ReportTable.alignsAtEnd(table) == [true, false, false, true])
  }

  @Test func cellsReadInTheLanguageOfTheUI() {
    #expect(
      ReportTable.text(of: .number(1234.5), locale: Locale(identifier: "en_US"), yes: "Yes", no: "No") == "1,234.5")
    #expect(ReportTable.text(of: .number(0.1), locale: Locale(identifier: "en_US"), yes: "Yes", no: "No") == "0.1")
    #expect(
      ReportTable.text(of: .number(1234.5), locale: Locale(identifier: "de_DE"), yes: "Ja", no: "Nein") == "1.234,5")
    #expect(ReportTable.text(of: .bool(false), locale: Locale(identifier: "de_DE"), yes: "Ja", no: "Nein") == "Nein")
  }
}

@Suite struct ReportChartTests {
  private func chart(_ option: String) -> ReportChart? {
    let value = try! JSONDecoder().decode([String: JSONValue].self, from: Data(option.utf8))
    return ReportChart(option: value)
  }

  @Test func aLineOnACategoryAxisTakesItsPositionsFromTheAxis() throws {
    let built = try #require(
      chart(
        """
        {"title":{"text":"T","subtext":"S"},"legend":{},
         "xAxis":{"type":"category","data":["Mon","Tue","Wed"]},"yAxis":{"type":"value","name":"ms"},
         "series":[{"type":"line","name":"p50","smooth":true,"areaStyle":{},"data":[1,2,null]}]}
        """))
    #expect(built.title == "T")
    #expect(built.subtitle == "S")
    #expect(built.legend)
    guard case .cartesian(let plot) = built.plot else { Issue.record("not cartesian"); return }
    #expect(plot.xAxis.categories == ["Mon", "Tue", "Wed"])
    #expect(plot.yAxis.name == "ms")
    #expect(!plot.horizontal)
    #expect(plot.series.count == 1)
    #expect(plot.series[0].smooth && plot.series[0].area)
    // A gap stays a gap.
    #expect(
      plot.series[0].points == [
        .init(position: .category("Mon"), value: 1), .init(position: .category("Tue"), value: 2),
      ])
  }

  @Test func barsOnACategoryYAxisRunSideways() throws {
    let built = try #require(
      chart(
        """
        {"xAxis":{"type":"value"},"yAxis":{"type":"category","data":["a","b"]},
         "series":[{"type":"bar","data":[3,5]}]}
        """))
    guard case .cartesian(let plot) = built.plot else { Issue.record("not cartesian"); return }
    #expect(plot.horizontal)
    #expect(plot.series[0].points.map(\.position) == [.category("a"), .category("b")])
    #expect(plot.series[0].points.map(\.value) == [3, 5])
  }

  @Test func stackedLinesAddUpWhileScatterPointsKeepTheirPairs() throws {
    let stacked = try #require(
      chart(
        """
        {"xAxis":{"type":"category","data":["a","b"]},"yAxis":{"type":"value"},
         "series":[{"type":"line","stack":"t","data":[1,2]},{"type":"line","stack":"t","data":[10,20]}]}
        """))
    guard case .cartesian(let plot) = stacked.plot else { Issue.record("not cartesian"); return }
    #expect(plot.series[1].points.map(\.value) == [11, 22])

    let scatter = try #require(
      chart(#"{"xAxis":{"type":"value"},"yAxis":{"type":"value"},"series":[{"type":"scatter","data":[[1,2],[3,4]]}]}"#))
    guard case .cartesian(let dots) = scatter.plot else { Issue.record("not cartesian"); return }
    #expect(dots.series[0].points == [.init(position: .number(1), value: 2), .init(position: .number(3), value: 4)])
  }

  @Test func aTimeAxisReadsMillisecondsAndDates() throws {
    let built = try #require(
      chart(
        """
        {"xAxis":{"type":"time"},"yAxis":{"type":"value"},
         "series":[{"type":"line","data":[[1700000000000,1],["2026-01-02",2]]}]}
        """))
    guard case .cartesian(let plot) = built.plot else { Issue.record("not cartesian"); return }
    #expect(plot.series[0].points.count == 2)
    #expect(plot.series[0].points[0].position == .time(Date(timeIntervalSince1970: 1_700_000_000)))
  }

  @Test func aPieKeepsItsSlicesAndADoughnutItsHole() throws {
    let built = try #require(
      chart(
        #"{"series":[{"type":"pie","radius":["40%","80%"],"data":[{"name":"a","value":3},{"name":"b","value":1}]}]}"#))
    guard case .pie(let pie) = built.plot else { Issue.record("not a pie"); return }
    #expect(pie.slices == [.init(name: "a", value: 3), .init(name: "b", value: 1)])
    #expect(pie.hole == 0.5)
  }

  @Test func aFunnelIsSortedLargestFirst() throws {
    let built = try #require(
      chart(#"{"series":[{"type":"funnel","data":[{"name":"b","value":1},{"name":"a","value":9}]}]}"#))
    guard case .funnel(let funnel) = built.plot else { Issue.record("not a funnel"); return }
    #expect(funnel.slices.map(\.name) == ["a", "b"])
  }

  @Test func aRadarFillsInTheMaximumItsIndicatorLeftOut() throws {
    let built = try #require(
      chart(
        """
        {"radar":{"indicator":[{"name":"x","max":10},{"name":"y"},{"name":"z","max":5}]},
         "series":[{"type":"radar","data":[{"name":"s","value":[4,7,2]}]}]}
        """))
    guard case .radar(let radar) = built.plot else { Issue.record("not a radar"); return }
    #expect(radar.indicators.map(\.max) == [10, 7, 5])
    #expect(radar.shapes == [.init(name: "s", values: [4, 7, 2])])
  }

  @Test func aHeatmapNamesItsCellsByIndexAndTakesTheVisualMapRange() throws {
    let built = try #require(
      chart(
        """
        {"xAxis":{"type":"category","data":["a","b"]},"yAxis":{"type":"category","data":["p","q"]},
         "visualMap":{"min":0,"max":10},"series":[{"type":"heatmap","data":[[0,1,3],[1,0,8]]}]}
        """))
    guard case .heatmap(let heat) = built.plot else { Issue.record("not a heatmap"); return }
    #expect(heat.cells == [.init(x: "a", y: "q", value: 3), .init(x: "b", y: "p", value: 8)])
    #expect(heat.min == 0 && heat.max == 10)
  }

  @Test func aGaugeTakesItsRange() throws {
    let built = try #require(chart(#"{"series":[{"type":"gauge","max":200,"data":[{"value":50,"name":"load"}]}]}"#))
    guard case .gauge(let gauge) = built.plot else { Issue.record("not a gauge"); return }
    #expect(gauge == .init(name: "load", value: 50, min: 0, max: 200))
  }

  @Test func anOptionWithNothingDrawableIsNil() {
    #expect(chart(#"{"series":[]}"#) == nil)
    #expect(chart(#"{"series":[{"type":"sankey","data":[]}]}"#) == nil)
    #expect(
      chart(#"{"xAxis":{"type":"category"},"yAxis":{"type":"value"},"series":[{"type":"line","data":[]}]}"#) == nil)
    #expect(chart("{}") == nil)
  }

  @Test func theHeightIsKeptWithinItsBounds() {
    #expect(ReportChart.height(nil) == 320)
    #expect(ReportChart.height(50) == 160)
    #expect(ReportChart.height(5000) == 720)
    #expect(ReportChart.height(400) == 400)
  }
}
