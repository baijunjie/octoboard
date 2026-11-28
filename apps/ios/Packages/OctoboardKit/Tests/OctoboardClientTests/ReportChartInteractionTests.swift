import Foundation
import Testing

@testable import OctoboardClient
@testable import OctoboardProtocol

@Suite struct ReportChartInteractionTests {
  private func chart(_ option: String) -> ReportChart {
    let value = try! JSONDecoder().decode([String: JSONValue].self, from: Data(option.utf8))
    return ReportChart(option: value)!
  }

  private func cartesian(_ option: String) -> ReportChart.Cartesian {
    guard case .cartesian(let plot) = chart(option).plot else { fatalError("not cartesian") }
    return plot
  }

  private let days = """
    "xAxis":{"type":"category","data":["a","b","c","d","e","f","g","h","i","j"]},"yAxis":{"type":"value"},
    "series":[{"type":"line","name":"Calls","data":[1,2,3,4,5,6,7,8,9,1234.5]},
              {"type":"bar","name":"Errors","data":[9,8,7,6,5,4,3,2,1,0]}]
    """

  @Test func numbersGetCommasBetweenThousands() {
    #expect(ReportChart.formatted(1048) == "1,048")
    #expect(ReportChart.formatted(1234567.25) == "1,234,567.25")
    #expect(ReportChart.formatted(-4200) == "-4,200")
    #expect(ReportChart.formatted(12) == "12")
    #expect(ReportChart.formatted(0.5) == "0.5")
  }

  @Test func theTooltipReadsTriggerAndShow() {
    #expect(chart(#"{"series":[{"type":"pie","data":[1]}]}"#).tooltip == .init(show: true, byAxis: false))
    #expect(
      chart(#"{"tooltip":{"trigger":"axis"},"series":[{"type":"pie","data":[1]}]}"#).tooltip
        == .init(show: true, byAxis: true))
    #expect(!chart(#"{"tooltip":{"show":false},"series":[{"type":"pie","data":[1]}]}"#).tooltip.show)
  }

  @Test func anAxisTooltipListsEverySeriesAtThePlace() throws {
    let plot = cartesian("{\(days)}")
    let place = try #require(plot.snapped(to: .category("j")))
    let tip = try #require(plot.tooltip(at: place, byAxis: true))
    #expect(tip.header == "j")
    #expect(tip.rows.map(\.name) == ["Calls", "Errors"])
    #expect(tip.rows.map(\.value) == ["1,234.5", "0"])
    #expect(tip.rows.map(\.colour) == [0, 1])
    #expect(tip.spoken == "j, Calls: 1,234.5, Errors: 0")
    #expect(plot.snapped(to: .category("zz")) == nil)
  }

  @Test func anItemTooltipPicksTheValueNearestTheFinger() throws {
    let plot = cartesian("{\(days)}")
    let near = try #require(plot.tooltip(at: .category("a"), near: 8, byAxis: false))
    #expect(near.rows.map(\.name) == ["Errors"])
    let low = try #require(plot.tooltip(at: .category("a"), near: 0, byAxis: false))
    #expect(low.rows.map(\.name) == ["Calls"])
  }

  @Test func aStackedLineShowsItsOwnValue() throws {
    let plot = cartesian(
      """
      {"xAxis":{"type":"category","data":["a"]},"yAxis":{"type":"value"},
       "series":[{"type":"line","stack":"t","name":"x","data":[1]},{"type":"line","stack":"t","name":"y","data":[10]}]}
      """)
    #expect(plot.series[1].points[0].value == 11)
    let tip = try #require(plot.tooltip(at: .category("a"), byAxis: true))
    #expect(tip.rows.map(\.value) == ["1", "10"])
  }

  @Test func aNumberAxisSnapsToTheNearestPointAndScatterShowsItsPair() throws {
    let plot = cartesian(
      #"{"xAxis":{"type":"value"},"yAxis":{"type":"value"},"series":[{"type":"scatter","name":"b","data":[[1,2],[3000,5]]}]}"#
    )
    let place = try #require(plot.snapped(to: .number(2500)))
    #expect(place == .number(3000))
    let tip = try #require(plot.tooltip(at: place, byAxis: false))
    #expect(tip.header == nil)
    #expect(tip.rows.first?.value == "3,000, 5")
  }

  @Test func aTimeIsWrittenAsEChartsWritesIt() {
    let date = Date(timeIntervalSince1970: 1_763_600_000)
    #expect(ReportChart.label(.time(date), timeZone: TimeZone(identifier: "UTC")!) == "2025-11-20 00:53:20")
  }

  @Test func otherKindsHaveTheirTooltips() throws {
    guard
      case .pie(let slices) = chart(
        #"{"series":[{"type":"pie","data":[{"name":"A","value":3},{"name":"B","value":1000}]}]}"#
      ).plot
    else { Issue.record("not a pie"); return }
    #expect(slices.index(atTotal: 2) == 0)
    #expect(slices.index(atTotal: 500) == 1)
    #expect(slices.index(atTotal: 2000) == nil)
    #expect(slices.tooltip(at: 1)?.spoken == "B: 1,000")
    #expect(slices.tooltip(named: "A")?.rows.first?.colour == 0)

    guard case .gauge(let gauge) = chart(#"{"series":[{"type":"gauge","data":[{"name":"Disk","value":68}]}]}"#).plot
    else { Issue.record("not a gauge"); return }
    #expect(gauge.tooltip.spoken == "Disk: 68")

    guard
      case .heatmap(let heat) = chart(
        """
        {"xAxis":{"type":"category","data":["Mon"]},"yAxis":{"type":"category","data":["AM"]},
         "visualMap":{"min":0,"max":10},"series":[{"type":"heatmap","data":[[0,0,3]]}]}
        """
      ).plot
    else { Issue.record("not a heatmap"); return }
    #expect(heat.tooltip(x: "Mon", y: "AM")?.spoken == "Mon, AM: 3")
    #expect(heat.tooltip(x: "Tue", y: "AM") == nil)

    guard
      case .radar(let radar) = chart(
        """
        {"radar":{"indicator":[{"name":"S","max":10},{"name":"T","max":10},{"name":"U","max":10}]},
         "series":[{"type":"radar","data":[{"name":"Now","value":[10,0,0]}]}]}
        """
      ).plot
    else { Issue.record("not a radar"); return }
    #expect(radar.shape(nearUnit: (0, -1)) == 0)
    #expect(radar.shape(nearUnit: (0.9, 0.9)) == nil)
    #expect(radar.tooltip(at: 0)?.spoken == "Now, S: 10, T: 0, U: 0")
  }

  // MARK: - dataZoom

  @Test func aZoomOpensOnItsPercentWindow() throws {
    let plot = cartesian(
      "{\"dataZoom\":[{\"type\":\"inside\",\"start\":50,\"end\":100},{\"type\":\"slider\"}],\(days)}")
    let zoom = try #require(plot.zoom)
    #expect(zoom.start == 0.5 && zoom.end == 1 && zoom.inside)
    #expect(plot.window() == .categories(first: "f", length: 5))
    // A pinch to a fifth of the axis keeps the start.
    #expect(plot.window(span: 0.2) == .categories(first: "f", length: 2))
    // A window cannot run past the end.
    #expect(plot.window(span: 0.9) == .categories(first: "b", length: 9))
  }

  @Test func aSliderWindowIsOnlyWhereItOpensAndNeverPinches() throws {
    let plot = cartesian("{\"dataZoom\":{\"type\":\"slider\",\"start\":0,\"end\":100},\(days)}")
    #expect(plot.zoom?.inside == false)
    #expect(plot.window() == nil)
  }

  @Test func startAndEndValuesNameCategoriesAndValues() throws {
    let byName = cartesian("{\"dataZoom\":[{\"type\":\"inside\",\"startValue\":\"c\",\"endValue\":3}],\(days)}")
    #expect(byName.window() == .categories(first: "c", length: 2))

    let numbers = cartesian(
      #"{"dataZoom":[{"type":"inside","startValue":2,"endValue":6}],"xAxis":{"type":"value"},"yAxis":{"type":"value"},"series":[{"type":"line","data":[[0,1],[10,2]]}]}"#
    )
    guard case .numbers(let origin, let length, let domain)? = numbers.window() else {
      Issue.record("no window"); return
    }
    #expect(origin == 2 && abs(length - 4) < 1e-9 && domain == 0...10)
  }

  @Test func theWidthStaysWithinWhatTheOptionAllows() throws {
    let plot = cartesian(
      "{\"dataZoom\":[{\"type\":\"inside\",\"start\":0,\"end\":50,\"minSpan\":20,\"maxSpan\":60}],\(days)}")
    let zoom = try #require(plot.zoom)
    #expect(zoom.clamped(0.05, categories: 10) == 0.2)
    #expect(zoom.clamped(0.9, categories: 10) == 0.6)
    #expect(Zoom0.oneCategory.clamped(0.001, categories: 4) == 0.25)
  }

  @Test func aZoomOnTheValueAxisOfAnUprightChartIsNotMatched() {
    let plot = cartesian("{\"dataZoom\":[{\"type\":\"inside\",\"yAxisIndex\":0,\"start\":0,\"end\":50}],\(days)}")
    #expect(plot.zoom == nil)
  }

  @Test func sidewaysBarsTakeAZoomOnTheirYAxis() throws {
    let plot = cartesian(
      #"{"dataZoom":[{"type":"inside","yAxisIndex":0,"start":0,"end":50}],"xAxis":{"type":"value"},"yAxis":{"type":"category","data":["a","b","c","d"]},"series":[{"type":"bar","data":[1,2,3,4]}]}"#
    )
    #expect(plot.horizontal)
    #expect(plot.window() == .categories(first: "a", length: 2))
  }
}

private enum Zoom0 {
  static let oneCategory = ReportChart.Zoom(start: 0, end: 1, inside: true, minSpan: nil, maxSpan: nil)
}
