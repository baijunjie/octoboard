import Foundation

/// What a finger on a chart reads out of it: the tooltip of a point, a slice, a cell, and the window a `dataZoom`
/// opens on. Pure, so the words and the numbers can be tested on the host; the gestures are the view's.
extension ReportChart {
  /// A number as ECharts' default tooltip writes it: its digits as they are, with commas between thousands.
  public static func formatted(_ number: Double) -> String {
    let plain = ReportForm.plain(number)
    guard number.isFinite, !plain.contains("e") else { return plain }
    let sign = plain.hasPrefix("-") ? "-" : ""
    let unsigned = plain.dropFirst(sign.count)
    let parts = unsigned.split(separator: ".", maxSplits: 1, omittingEmptySubsequences: false)
    var whole = ""
    for (offset, digit) in parts[0].reversed().enumerated() {
      if offset > 0, offset % 3 == 0 { whole.append(",") }
      whole.append(digit)
    }
    return sign + String(whole.reversed()) + (parts.count > 1 ? "." + parts[1] : "")
  }

  /// A position as the tooltip's header or half of a pair: a category as it is, a time as `2026-11-20 12:00:00` (the
  /// form ECharts' time axis uses) in the time zone given.
  public static func label(_ position: Position, timeZone: TimeZone = .current) -> String {
    switch position {
    case .category(let name):
      return name
    case .number(let number):
      return formatted(number)
    case .time(let date):
      let formatter = DateFormatter()
      formatter.locale = Locale(identifier: "en_US_POSIX")
      formatter.timeZone = timeZone
      formatter.dateFormat = "yyyy-MM-dd HH:mm:ss"
      return formatter.string(from: date)
    }
  }
}

extension ReportChart.Cartesian {
  /// A series' name; one with none is numbered, so the legend, the colours and the tooltip can tell it apart.
  public var seriesNames: [String] {
    series.enumerated().map { $1.name.isEmpty ? "\($0 + 1)" : $1.name }
  }

  /// The place on the axis the series run along that a probe (where a finger is) points at: the category itself, or
  /// the nearest place a point lies at on an axis of numbers or times; `nil` where the probe names none.
  public func snapped(to probe: ReportChart.Position) -> ReportChart.Position? {
    let places = series.flatMap(\.points).map(\.position)
    switch probe {
    case .category:
      return places.contains(probe) ? probe : nil
    case .number(let target):
      let numbers = places.compactMap { place -> Double? in if case .number(let n) = place { n } else { nil } }
      return numbers.min { abs($0 - target) < abs($1 - target) }.map(ReportChart.Position.number)
    case .time(let target):
      let dates = places.compactMap { place -> Date? in if case .time(let d) = place { d } else { nil } }
      return dates.min { abs($0.timeIntervalSince(target)) < abs($1.timeIntervalSince(target)) }
        .map(ReportChart.Position.time)
    }
  }

  /// The tooltip of a place on the axis. With `byAxis` (`trigger: axis`) it lists every series that has a point
  /// there; otherwise just the one point whose drawn value is nearest `near` (the value under the finger on the other
  /// axis; the first where there is none). A scatter point is its pair, `x, y`.
  public func tooltip(
    at place: ReportChart.Position, near: Double? = nil, byAxis: Bool, timeZone: TimeZone = .current
  ) -> ReportChart.Tooltip? {
    let names = seriesNames
    var found: [(index: Int, point: ReportChart.Point)] = []
    for (index, item) in series.enumerated() {
      if let point = item.points.first(where: { $0.position == place }) { found.append((index, point)) }
    }
    if !byAxis, found.count > 1 {
      let target = near ?? found[0].point.value
      if let nearest = found.min(by: { abs($0.point.value - target) < abs($1.point.value - target) }) {
        found = [nearest]
      }
    }
    guard !found.isEmpty else { return nil }
    let rows = found.map { index, point -> ReportChart.Tooltip.Row in
      var value = ReportChart.formatted(point.shown)
      if series[index].mark == .scatter {
        let pair = [ReportChart.label(place, timeZone: timeZone), value]
        value = (horizontal ? pair.reversed() : pair).joined(separator: ", ")
      }
      return .init(name: names[index], value: value, colour: index)
    }
    let scattered = found.allSatisfy { series[$0.index].mark == .scatter }
    return ReportChart.Tooltip(header: scattered ? nil : ReportChart.label(place, timeZone: timeZone), rows: rows)
  }

  /// The part of the axis the chart opens on and scrolls over, in the terms Swift Charts takes.
  public enum Window: Equatable, Sendable {
    /// `length` categories visible, the first of them `first`.
    case categories(first: String, length: Int)
    /// A `length` of an axis of numbers, from `origin`, inside the data's `domain`.
    case numbers(origin: Double, length: Double, domain: ClosedRange<Double>)
    /// A `length` (seconds) of a time axis, from `origin`, inside the data's `domain`.
    case times(origin: Date, length: TimeInterval, domain: ClosedRange<Date>)
  }

  /// The window the `dataZoom` opens on, or one `span` wide (the fraction of the axis a pinch has made visible) from
  /// the same start. `nil` where there is no zoom, or the window is the whole axis and no pinch can change it.
  public func window(span: Double? = nil) -> Window? {
    guard let zoom else { return nil }
    let along = horizontal ? yAxis : xAxis
    let places = series.flatMap(\.points).map(\.position)
    let count = along.kind == .category ? along.categories.count : nil
    let width = zoom.clamped(span ?? zoom.span, categories: count)
    guard width < 1 || zoom.inside else { return nil }
    let origin = min(zoom.start, 1 - width)
    switch along.kind {
    case .category:
      guard let count, count > 0 else { return nil }
      let length = min(count, max(1, Int((width * Double(count)).rounded())))
      let first = min(count - length, max(0, Int((origin * Double(count)).rounded())))
      return .categories(first: along.categories[first], length: length)
    case .value:
      let numbers = places.compactMap { place -> Double? in if case .number(let n) = place { n } else { nil } }
      guard let low = numbers.min(), let high = numbers.max(), high > low else { return nil }
      let size = high - low
      return .numbers(origin: low + origin * size, length: width * size, domain: low...high)
    case .time:
      let dates = places.compactMap { place -> Date? in if case .time(let d) = place { d } else { nil } }
      guard let low = dates.min(), let high = dates.max(), high > low else { return nil }
      let size = high.timeIntervalSince(low)
      return .times(origin: low.addingTimeInterval(origin * size), length: width * size, domain: low...high)
    case .log:
      return nil
    }
  }
}

extension ReportChart.Zoom {
  /// A window width kept between what the option allows (`minSpan`, `maxSpan`) and what can be shown: at least one
  /// category, never more than the whole axis.
  public func clamped(_ width: Double, categories: Int?) -> Double {
    let floor = max(minSpan ?? 0.01, categories.map { 1 / Double(max($0, 1)) } ?? 0)
    let ceiling = min(1, max(maxSpan ?? 1, floor))
    return min(ceiling, max(floor, width))
  }
}

extension ReportChart.Slices {
  /// The slice an angle (the running total of the values, as Swift Charts' angle selection gives it) falls in.
  public func index(atTotal total: Double) -> Int? {
    var running = 0.0
    for (index, slice) in slices.enumerated() {
      running += slice.value
      if total <= running, slice.value > 0 { return index }
    }
    return nil
  }

  /// The tooltip of one slice: its name and value.
  public func tooltip(at index: Int) -> ReportChart.Tooltip? {
    guard slices.indices.contains(index) else { return nil }
    let slice = slices[index]
    return ReportChart.Tooltip(
      header: nil, rows: [.init(name: slice.name, value: ReportChart.formatted(slice.value), colour: index)])
  }

  /// The tooltip of a funnel's stage, by the name Swift Charts' selection gives.
  public func tooltip(named name: String) -> ReportChart.Tooltip? {
    slices.firstIndex { $0.name == name }.flatMap { tooltip(at: $0) }
  }
}

extension ReportChart.Radar {
  /// The shape with the corner nearest a point, where `unit` is the point's offset from the centre over the radius
  /// (y growing downwards) and the corners run clockwise from the top. `nil` where no corner is within `reach` (a
  /// fraction of the radius).
  public func shape(nearUnit unit: (x: Double, y: Double), reach: Double = 0.35) -> Int? {
    var best: (index: Int, distance: Double)?
    for (shapeIndex, shape) in shapes.enumerated() {
      for (corner, indicator) in indicators.enumerated() {
        let angle = -Double.pi / 2 + 2 * Double.pi * Double(corner) / Double(indicators.count)
        let value = shape.values.indices.contains(corner) ? shape.values[corner] : 0
        let fraction = min(1, max(0, value / indicator.max))
        let distance = hypot(cos(angle) * fraction - unit.x, sin(angle) * fraction - unit.y)
        if distance < (best?.distance ?? .infinity) { best = (shapeIndex, distance) }
      }
    }
    guard let best, best.distance <= reach else { return nil }
    return best.index
  }

  /// The tooltip of a shape: its name, then each indicator's value.
  public func tooltip(at index: Int) -> ReportChart.Tooltip? {
    guard shapes.indices.contains(index) else { return nil }
    let shape = shapes[index]
    let rows = indicators.enumerated().map { corner, indicator in
      let value = shape.values.indices.contains(corner) ? shape.values[corner] : 0
      return ReportChart.Tooltip.Row(name: indicator.name, value: ReportChart.formatted(value), colour: index)
    }
    return ReportChart.Tooltip(header: shape.name, rows: rows)
  }
}

extension ReportChart.Heatmap {
  /// The tooltip of the cell at a place: `x, y` and its value.
  public func tooltip(x: String, y: String) -> ReportChart.Tooltip? {
    guard let cell = cells.first(where: { $0.x == x && $0.y == y }) else { return nil }
    return ReportChart.Tooltip(
      header: nil, rows: [.init(name: "\(x), \(y)", value: ReportChart.formatted(cell.value), colour: nil)])
  }
}

extension ReportChart.Gauge {
  /// The tooltip of the gauge: its name and value.
  public var tooltip: ReportChart.Tooltip {
    ReportChart.Tooltip(header: nil, rows: [.init(name: name, value: ReportChart.formatted(value), colour: 0)])
  }
}
