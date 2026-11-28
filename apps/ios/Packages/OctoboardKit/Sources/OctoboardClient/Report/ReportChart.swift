import Foundation
import OctoboardProtocol

/// A page's chart shaped for drawing: the part of an ECharts option the catalogue allows ("Charts" in
/// `docs/product/report-page-components.md`) read into typed series. The colours, fonts and layout are the app's, never
/// the option's, so only data and the shaping options that matter to it are kept. `nil` from `init(option:)` means
/// there is nothing drawable in it, which the panel says in the chart's box.
public struct ReportChart: Equatable, Sendable {
  /// A position on the axis a series runs along, or a value of a plotted pair.
  public enum Position: Hashable, Sendable {
    case category(String)
    case number(Double)
    case time(Date)
  }

  public enum AxisKind: Equatable, Sendable {
    case category
    case value
    case time
    case log
  }

  public struct Axis: Equatable, Sendable {
    public var kind: AxisKind
    public var name: String?
    /// The categories in order, for a category axis.
    public var categories: [String]

    public init(kind: AxisKind, name: String? = nil, categories: [String]) {
      self.kind = kind
      self.name = name
      self.categories = categories
    }
  }

  public enum Mark: Equatable, Sendable {
    case line
    case bar
    case scatter
  }

  public struct Point: Equatable, Sendable {
    /// Where on the axis the point lies (the category axis, when the chart has one).
    public var position: Position
    /// Where the point is drawn: the running sum, for a stacked line.
    public var value: Double
    /// The point's own value where `value` is a running sum (what a tooltip shows); `nil` where they are the same.
    public var own: Double?

    public init(position: Position, value: Double, own: Double? = nil) {
      self.position = position
      self.value = value
      self.own = own
    }

    /// The value as the data states it.
    public var shown: Double { own ?? value }
  }

  public struct Series: Equatable, Sendable {
    public var mark: Mark
    public var name: String
    public var stack: String?
    public var smooth: Bool
    public var area: Bool
    public var points: [Point]
  }

  public struct Cartesian: Equatable, Sendable {
    public var xAxis: Axis
    public var yAxis: Axis
    /// Bars run sideways: the category axis is the y axis and `Point.value` is read along x.
    public var horizontal: Bool
    public var series: [Series]
    /// The `dataZoom` that applies to the axis the series run along, if the option has one.
    public var zoom: Zoom?
  }

  /// A `dataZoom` on the axis the series run along (the x axis, or the y axis of sideways bars), as the part of the
  /// axis the chart opens on. Swift Charts has no zoom: the window is a scrollable axis showing `end - start` of it
  /// (see `Cartesian.window(span:)`), the `inside` kind also lets a pinch change that width, and a `slider` is only
  /// the window it opens on, since there are no handles to drag. A `dataZoom` on a value axis (the y axis of an
  /// upright chart, which ECharts uses to filter by value) has no counterpart: the axis keeps fitting the data.
  public struct Zoom: Equatable, Sendable {
    /// The window's start and end as fractions of the axis, `0 ... 1`.
    public var start: Double
    public var end: Double
    /// Whether the option has an `inside` zoom, which a pinch answers.
    public var inside: Bool
    /// The narrowest and widest the window may be, as fractions (`minSpan` and `maxSpan` over 100).
    public var minSpan: Double?
    public var maxSpan: Double?

    /// The part of the axis the window covers.
    public var span: Double { end - start }
  }

  /// What a tooltip says about the values under a finger, in the words of ECharts' default tooltip: a header (the
  /// category, a series, a slice) and a row per value, `name: value`.
  public struct Tooltip: Equatable, Sendable {
    public struct Row: Equatable, Sendable {
      /// What precedes the value: a series, a slice, an indicator, a cell's place.
      public var name: String?
      public var value: String
      /// The palette position of the marker the row carries, if it has one.
      public var colour: Int?
    }

    public var header: String?
    public var rows: [Row]

    /// The tooltip as one sentence for a screen reader.
    public var spoken: String {
      let lines = rows.map { row in row.name.map { "\($0): \(row.value)" } ?? row.value }
      return ([header].compactMap { $0 } + lines).joined(separator: ", ")
    }
  }

  /// The `tooltip` component of the option: shown unless `show` is false, and for a chart on axes either of the
  /// values under the finger (`item`, ECharts' default) or all the series at its place (`axis`).
  public struct TooltipOptions: Equatable, Sendable {
    public var show: Bool
    public var byAxis: Bool
  }

  public struct Slice: Equatable, Sendable {
    public var name: String
    public var value: Double
  }

  public struct Slices: Equatable, Sendable {
    public var slices: [Slice]
    /// The inner radius as a fraction of the outer one: 0 for a pie, above for a doughnut.
    public var hole: Double
  }

  public struct Indicator: Equatable, Sendable {
    public var name: String
    public var max: Double
  }

  public struct Shape: Equatable, Sendable {
    public var name: String
    public var values: [Double]
  }

  public struct Radar: Equatable, Sendable {
    public var indicators: [Indicator]
    public var shapes: [Shape]
  }

  public struct Cell: Equatable, Sendable {
    public var x: String
    public var y: String
    public var value: Double
  }

  public struct Heatmap: Equatable, Sendable {
    public var xCategories: [String]
    public var yCategories: [String]
    public var cells: [Cell]
    public var min: Double
    public var max: Double
  }

  public struct Gauge: Equatable, Sendable {
    public var name: String?
    public var value: Double
    public var min: Double
    public var max: Double
  }

  public enum Plot: Equatable, Sendable {
    case cartesian(Cartesian)
    case pie(Slices)
    case funnel(Slices)
    case radar(Radar)
    case heatmap(Heatmap)
    case gauge(Gauge)
  }

  public var title: String?
  public var subtitle: String?
  /// Whether the option asks for a legend.
  public var legend: Bool
  public var tooltip: TooltipOptions
  public var plot: Plot

  /// The height the chart is drawn at: the page's `height` within 160 to 720, 320 where it gives none.
  public static func height(_ requested: Int?) -> Double {
    Double(min(720, max(160, requested ?? 320)))
  }

  public init?(option: [String: JSONValue]) {
    // The chart is drawn with plain text, so every text loses its Markdown marks, alike wherever it stands.
    let root = JSONValue.object(option).withoutMarks
    title = root["title"]?.first?["text"]?.string
    subtitle = root["title"]?.first?["subtext"]?.string
    legend = root["legend"].map { $0.first?["show"]?.bool != false } ?? false
    let tooltip = root["tooltip"]?.first
    self.tooltip = TooltipOptions(show: tooltip?["show"]?.bool != false, byAxis: tooltip?["trigger"]?.string == "axis")

    let all = (root["series"]?.items ?? []).compactMap { $0.object == nil ? nil : $0 }
    func type(_ series: JSONValue) -> String { series["type"]?.string ?? "" }
    let cartesian = all.filter { ["line", "bar", "scatter"].contains(type($0)) }
    if !cartesian.isEmpty {
      guard let plot = Self.cartesian(cartesian, root) else { return nil }
      self.plot = .cartesian(plot)
      return
    }
    guard let first = all.first(where: { ["pie", "funnel", "radar", "heatmap", "gauge"].contains(type($0)) }) else {
      return nil
    }
    switch type(first) {
    case "pie":
      guard let slices = Self.slices(first), !slices.slices.isEmpty else { return nil }
      plot = .pie(slices)
    case "funnel":
      guard var slices = Self.slices(first), !slices.slices.isEmpty else { return nil }
      slices.hole = 0
      slices.slices.sort { $0.value > $1.value }
      plot = .funnel(slices)
    case "radar":
      guard let radar = Self.radar(first, root) else { return nil }
      plot = .radar(radar)
    case "heatmap":
      guard let heat = Self.heatmap(first, root) else { return nil }
      plot = .heatmap(heat)
    default:
      guard let gauge = Self.gauge(first) else { return nil }
      plot = .gauge(gauge)
    }
  }

  // MARK: - Cartesian

  private static func axis(_ value: JSONValue?) -> Axis {
    let axis = value?.first
    let kind: AxisKind =
      switch axis?["type"]?.string {
      case "category": .category
      case "time": .time
      case "log": .log
      default: .value
      }
    return Axis(
      kind: kind, name: axis?["name"]?.string,
      categories: (axis?["data"]?.items ?? []).compactMap(\.label))
  }

  private static func position(_ value: JSONValue?, kind: AxisKind) -> Position? {
    guard let value else { return nil }
    switch kind {
    case .category:
      return value.label.map(Position.category)
    case .time:
      if let number = value.number { return .time(Date(timeIntervalSince1970: number / 1000)) }
      if let text = value.string, let date = parseDate(text) { return .time(date) }
      return nil
    case .value, .log:
      return value.number.map(Position.number)
    }
  }

  private static func parseDate(_ text: String) -> Date? {
    let full = ISO8601DateFormatter()
    if let date = full.date(from: text) { return date }
    for format in ["yyyy-MM-dd'T'HH:mm", "yyyy-MM-dd HH:mm", "yyyy-MM-dd"] {
      let formatter = DateFormatter()
      formatter.locale = Locale(identifier: "en_US_POSIX")
      formatter.dateFormat = format
      if let date = formatter.date(from: text) { return date }
    }
    return nil
  }

  private static func cartesian(_ list: [JSONValue], _ root: JSONValue) -> Cartesian? {
    var x = axis(root["xAxis"])
    var y = axis(root["yAxis"])
    // Bars on a category y axis run sideways.
    let horizontal = y.kind == .category && x.kind != .category
    var series: [Series] = []
    for item in list {
      let mark: Mark = item["type"]?.string == "bar" ? .bar : item["type"]?.string == "scatter" ? .scatter : .line
      let along = horizontal ? y : x
      let across = horizontal ? x : y
      var points: [Point] = []
      for (index, datum) in (item["data"]?.items ?? []).enumerated() {
        let raw = datum.object != nil ? datum["value"] : datum
        guard let raw, raw != .null else { continue }
        if let pair = raw.array, pair.count >= 2 {
          // [along, across] (for scatter and axes of values), or [across, along] when sideways.
          let first = horizontal ? pair[1] : pair[0]
          let second = horizontal ? pair[0] : pair[1]
          guard let position = position(first, kind: along.kind), let value = second.number else { continue }
          points.append(Point(position: position, value: value))
        } else if let value = raw.number {
          // A bare number takes the next place on the category axis, else its own index.
          let place: Position =
            along.kind == .category && along.categories.indices.contains(index)
            ? .category(along.categories[index])
            : (along.kind == .category ? .category(String(index)) : .number(Double(index)))
          points.append(Point(position: place, value: value))
        }
        _ = across
      }
      series.append(
        Series(
          mark: mark, name: item["name"]?.string ?? "", stack: item["stack"]?.string,
          smooth: item["smooth"]?.bool == true, area: item["areaStyle"] != nil, points: points))
    }
    // A category axis without its own list takes the categories its points name, in order.
    for sideways in [false, true] {
      var axis = sideways ? y : x
      guard axis.kind == .category, axis.categories.isEmpty, horizontal == sideways else { continue }
      var seen: [String] = []
      for point in series.flatMap(\.points) {
        if case .category(let name) = point.position, !seen.contains(name) { seen.append(name) }
      }
      axis.categories = seen
      if sideways { y = axis } else { x = axis }
    }
    guard series.contains(where: { !$0.points.isEmpty }) else { return nil }
    series = stacked(series)
    let zoom = zoom(root["dataZoom"], horizontal: horizontal, along: horizontal ? y : x, series: series)
    return Cartesian(xAxis: x, yAxis: y, horizontal: horizontal, series: series, zoom: zoom)
  }

  /// The window of the `dataZoom` entries aimed at the axis the series run along: an entry that names `yAxisIndex`
  /// (and no `xAxisIndex`) is aimed at the y axis, any other at the x axis. `start` and `end` are percents; where an
  /// entry gives `startValue` or `endValue` instead, they are a category's index or name, or a value on the axis.
  private static func zoom(_ value: JSONValue?, horizontal: Bool, along: Axis, series: [Series]) -> Zoom? {
    let entries = (value.map { $0.array ?? [$0] } ?? []).filter { entry in
      let onY = entry["yAxisIndex"] != nil && entry["xAxisIndex"] == nil
      return onY == horizontal
    }
    guard !entries.isEmpty, along.kind != .log else { return nil }
    let positions = series.flatMap(\.points).map(\.position)
    func fraction(_ raw: JSONValue?, end: Bool) -> Double? {
      guard let raw else { return nil }
      switch along.kind {
      case .category:
        let count = Double(along.categories.count)
        guard count > 0 else { return nil }
        let index = raw.number ?? raw.string.flatMap { along.categories.firstIndex(of: $0).map(Double.init) }
        guard let index else { return nil }
        return (index + (end ? 1 : 0)) / count
      case .value:
        guard let number = raw.number else { return nil }
        let numbers = positions.compactMap { if case .number(let n) = $0 { n } else { nil } }
        guard let low = numbers.min(), let high = numbers.max(), high > low else { return nil }
        return (number - low) / (high - low)
      case .time:
        guard case .time(let date)? = position(raw, kind: .time) else { return nil }
        let dates = positions.compactMap { if case .time(let d) = $0 { d } else { nil } }
        guard let low = dates.min(), let high = dates.max(), high > low else { return nil }
        return date.timeIntervalSince(low) / high.timeIntervalSince(low)
      case .log:
        return nil
      }
    }
    func percent(_ entry: JSONValue, _ key: String, _ fallback: Double) -> Double {
      (entry[key]?.number ?? fallback) / 100
    }
    var start = 0.0
    var end = 1.0
    if let entry = entries.first(where: { $0["start"] != nil || $0["startValue"] != nil }) {
      start = fraction(entry["startValue"], end: false) ?? percent(entry, "start", 0)
    }
    if let entry = entries.first(where: { $0["end"] != nil || $0["endValue"] != nil }) {
      end = fraction(entry["endValue"], end: true) ?? percent(entry, "end", 100)
    }
    start = min(1, max(0, start))
    end = min(1, max(0, end))
    guard end > start else { return nil }
    let narrowest = entries.compactMap { $0["minSpan"]?.number }.max().map { $0 / 100 }
    let widest = entries.compactMap { $0["maxSpan"]?.number }.min().map { $0 / 100 }
    return Zoom(
      start: start, end: end, inside: entries.contains { $0["type"]?.string == "inside" }, minSpan: narrowest,
      maxSpan: widest)
  }

  /// Lines (and areas) that share a `stack` are drawn on top of one another: each takes the running sum of the series
  /// before it at the same position. Bars stack by themselves where they are drawn.
  private static func stacked(_ series: [Series]) -> [Series] {
    var sums: [String: [Position: Double]] = [:]
    return series.map { item in
      guard item.mark == .line, let stack = item.stack else { return item }
      var item = item
      item.points = item.points.map { point in
        let total = (sums[stack]?[point.position] ?? 0) + point.value
        sums[stack, default: [:]][point.position] = total
        return Point(position: point.position, value: total, own: point.value)
      }
      return item
    }
  }

  // MARK: - The other kinds

  private static func slices(_ series: JSONValue) -> Slices? {
    var slices: [Slice] = []
    for (index, datum) in (series["data"]?.items ?? []).enumerated() {
      if let value = datum.number {
        slices.append(Slice(name: String(index + 1), value: value))
      } else if let value = datum["value"]?.number {
        slices.append(Slice(name: datum["name"]?.string ?? String(index + 1), value: value))
      }
    }
    // `radius`: "60%" or ["40%", "70%"].
    var hole = 0.0
    if let radius = series["radius"]?.array, radius.count == 2, let inner = percent(radius[0]),
      let outer = percent(radius[1]), outer > 0
    {
      hole = min(0.9, max(0, inner / outer))
    }
    return Slices(slices: slices.filter { $0.value >= 0 }, hole: hole)
  }

  private static func percent(_ value: JSONValue) -> Double? {
    if let number = value.number { return number }
    guard let text = value.string, text.hasSuffix("%") else { return nil }
    return Double(text.dropLast())
  }

  private static func radar(_ series: JSONValue, _ root: JSONValue) -> Radar? {
    let indicators = (root["radar"]?.first?["indicator"]?.items ?? []).compactMap { item -> Indicator? in
      guard let name = item["name"]?.string else { return nil }
      return Indicator(name: name, max: item["max"]?.number ?? 0)
    }
    guard indicators.count >= 3 else { return nil }
    var shapes: [Shape] = []
    for (index, datum) in (series["data"]?.items ?? []).enumerated() {
      guard let values = datum["value"]?.array?.map({ $0.number ?? 0 }) else { continue }
      shapes.append(Shape(name: datum["name"]?.string ?? String(index + 1), values: values))
    }
    guard !shapes.isEmpty else { return nil }
    // An indicator with no maximum takes the largest value drawn on it.
    let completed = indicators.enumerated().map { index, indicator in
      let largest = shapes.compactMap { $0.values.indices.contains(index) ? $0.values[index] : nil }.max() ?? 1
      return Indicator(name: indicator.name, max: indicator.max > 0 ? indicator.max : max(largest, 1))
    }
    return Radar(indicators: completed, shapes: shapes)
  }

  private static func heatmap(_ series: JSONValue, _ root: JSONValue) -> Heatmap? {
    let xs = axis(root["xAxis"]).categories
    let ys = axis(root["yAxis"]).categories
    func name(_ value: JSONValue, in list: [String]) -> String? {
      if let index = value.number.map(Int.init), list.indices.contains(index) { return list[index] }
      return value.string
    }
    var cells: [Cell] = []
    for datum in series["data"]?.items ?? [] {
      let raw = datum.object != nil ? datum["value"] : datum
      guard let triple = raw?.array, triple.count >= 3, let x = name(triple[0], in: xs),
        let y = name(triple[1], in: ys), let value = triple[2].number
      else { continue }
      cells.append(Cell(x: x, y: y, value: value))
    }
    guard !cells.isEmpty else { return nil }
    let visualMap = root["visualMap"]?.first
    let values = cells.map(\.value)
    return Heatmap(
      xCategories: xs, yCategories: ys, cells: cells, min: visualMap?["min"]?.number ?? values.min()!,
      max: visualMap?["max"]?.number ?? values.max()!)
  }

  private static func gauge(_ series: JSONValue) -> Gauge? {
    guard let datum = series["data"]?.items.first else { return nil }
    guard let value = datum["value"]?.number ?? datum.number else { return nil }
    return Gauge(
      name: datum["name"]?.string, value: value, min: series["min"]?.number ?? 0, max: series["max"]?.number ?? 100)
  }
}

/// Reading a JSON option: a missing key or a value of another shape is `nil`, never a failure.
extension JSONValue {
  fileprivate subscript(key: String) -> JSONValue? {
    if case .object(let object) = self { return object[key] }
    return nil
  }

  fileprivate var object: [String: JSONValue]? { if case .object(let object) = self { object } else { nil } }
  fileprivate var array: [JSONValue]? { if case .array(let list) = self { list } else { nil } }
  fileprivate var string: String? { if case .string(let text) = self { text } else { nil } }
  fileprivate var number: Double? { if case .number(let number) = self { number } else { nil } }
  fileprivate var bool: Bool? { if case .bool(let flag) = self { flag } else { nil } }

  /// A string or a number as the text a category shows.
  fileprivate var label: String? {
    switch self {
    case .string(let text): text
    case .number(let number): ReportForm.plain(number)
    default: nil
    }
  }

  /// The elements of an array.
  fileprivate var items: [JSONValue] { array ?? [] }

  /// A component that ECharts takes as one object or a list of them: the first.
  fileprivate var first: JSONValue? {
    if case .array(let list) = self { list.first } else { self }
  }
}

extension JSONValue {
  /// This value with every text's Markdown marks taken off, at any depth.
  fileprivate var withoutMarks: JSONValue {
    switch self {
    case .string(let text): .string(TextMarkdown.linesWithoutInlineMarks(text))
    case .array(let items): .array(items.map(\.withoutMarks))
    case .object(let fields): .object(fields.mapValues(\.withoutMarks))
    default: self
    }
  }
}
