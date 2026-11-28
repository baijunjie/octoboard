import Charts
import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// `chart`: the page's ECharts option, shaped (`ReportChart`) and drawn with Swift Charts in the app's own colours. A
/// cartesian chart (line, bar, scatter, mixed), a pie or doughnut, a heatmap and a funnel are Swift Charts marks; a
/// radar and a gauge are drawn by hand. An option with nothing drawable says so in a box of the chart's height.
///
/// A tap shows the tooltip of what is under the finger until another tap, worded by `ReportChart.Tooltip` and exposed as
/// the chart's accessibility value. A tap on the place shown puts it away (`HeldSelection`), as does one where a chart
/// whose axis does not scroll draws nothing. A drag is the page's, or the axis's where that scrolls. With the option's
/// `trigger: axis` a cartesian chart lists every series at the place. A `dataZoom` on the axis the series run along
/// makes that axis scroll (and, for an `inside` one, pinch) from the window the option opens on. Not matched: a zoom's
/// slider handles, and a zoom on a value axis (see `ReportChart.Zoom`).
struct ReportChartView: View {
  var chart: ControlOutput.Component.Chart
  @Environment(\.localizer) private var l
  @State private var spoken: String?
  @State private var width = CGFloat.infinity

  var body: some View {
    let height = ReportChart.height(chart.height)
    let shaped = ReportChart(option: chart.option)
    VStack(alignment: .leading, spacing: 6) {
      if let title = shaped?.title {
        VStack(alignment: .leading, spacing: 0) {
          Text(verbatim: title).font(.subheadline.weight(.semibold))
          if let subtitle = shaped?.subtitle { Text(verbatim: subtitle).font(.caption).foregroundStyle(.secondary) }
        }
      }
      Group {
        if let shaped {
          ReportChartPlot(chart: shaped, spoken: $spoken)
        } else {
          Text(verbatim: l.shared("report.chart.failed"))
            .font(.footnote).foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 8))
        }
      }
      .frame(height: height)
      .onGeometryChange(for: CGFloat.self, of: \.size.width) { width = $0 }
      .environment(\.reportChartWidth, width)
      // A screen reader reads the chart as one image, named by its summary, else its title, else the word for a chart.
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(
        chart.summary.map(TextMarkdown.withoutMarks) ?? shaped?.title ?? l.shared("report.chart.name")
      )
      .accessibilityValue(spoken ?? "")
    }
  }
}

private struct ReportChartPlot: View {
  var chart: ReportChart
  @Binding var spoken: String?
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    let tooltip = chart.tooltip
    switch chart.plot {
    case .cartesian(let plot):
      ReportCartesian(plot: plot, legend: chart.legend, options: tooltip, scheme: scheme, spoken: $spoken)
    case .pie(let slices):
      ReportPie(slices: slices, legend: chart.legend, options: tooltip, scheme: scheme, spoken: $spoken)
    case .funnel(let slices): ReportFunnel(slices: slices, options: tooltip, scheme: scheme, spoken: $spoken)
    case .heatmap(let heat): ReportHeatmap(heat: heat, options: tooltip, scheme: scheme, spoken: $spoken)
    case .radar(let radar): ReportRadar(radar: radar, options: tooltip, scheme: scheme, spoken: $spoken)
    case .gauge(let gauge): ReportGauge(gauge: gauge, options: tooltip, scheme: scheme, spoken: $spoken)
    }
  }
}

/// `-demoChartSelect <n>` selects the n-th place, slice, stage, cell or shape of every chart at launch, for
/// screenshots.
private enum ReportChartDemo {
  static let selected: Int? =
    UserDefaults.standard.object(forKey: "demoChartSelect") != nil
    ? UserDefaults.standard.integer(forKey: "demoChartSelect") : nil
}

/// A selection that stays where the tap left it: Swift Charts can clear one when the touch ends, which would take the
/// tooltip away at once. Another tap moves it.
private func kept<Value>(_ selection: Binding<Value?>) -> Binding<Value?> {
  Binding(get: { selection.wrappedValue }, set: { if let value = $0 { selection.wrappedValue = value } })
}

/// A chart's selection binding over the place held (`HeldSelection`): `place` reads the value Swift Charts selects for a
/// tap as a place, and `value` a place back as the binding's value.
private func held<Value, Place: Equatable>(
  _ selection: Binding<HeldSelection<Place>>, place: @escaping (Value) -> Place?, value: @escaping (Place) -> Value?
) -> Binding<Value?> {
  Binding(
    get: { selection.wrappedValue.place.flatMap(value) },
    set: { reported in
      // A value that names no place (off the plot) changes nothing.
      if let place = reported.flatMap(place) { selection.wrappedValue.tap(place) }
    })
}

private extension View {
  /// A chart's taps, in place of Swift Charts' own selection gesture: that one takes no tap, and its drag keeps the page
  /// from scrolling. `select` gets a point of the plot; a tap elsewhere in the chart is on its blank.
  func chartTaps(blank: @escaping () -> Void, select: @escaping (ChartProxy, CGPoint) -> Void) -> some View {
    chartGesture { proxy in
      SpatialTapGesture().onEnded { tap in
        if CGRect(origin: .zero, size: proxy.plotSize).contains(tap.location) {
          select(proxy, tap.location)
        } else {
          blank()
        }
      }
    }
    .contentShape(Rectangle())
    .onTapGesture(perform: blank)
  }
}

/// Keeps a tooltip at its own width up to the chart's, where its text wraps, so that no value is cut.
private struct WithinChart: ViewModifier {
  @Environment(\.reportChartWidth) private var width

  func body(content: Content) -> some View { Fit(width: width) { content } }

  private struct Fit: Layout {
    var width: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
      guard let content = subviews.first else { return .zero }
      let own = content.sizeThatFits(.unspecified)
      return own.width <= width ? own : content.sizeThatFits(ProposedViewSize(width: width, height: nil))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
      subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
    }
  }
}

/// The tooltip as a small floating surface: a header, then a row per value with the series' marker.
private struct ReportTooltipBubble: View {
  var tooltip: ReportChart.Tooltip
  var scheme: ColorScheme

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      if let header = tooltip.header { Text(verbatim: header).fontWeight(.semibold) }
      ForEach(Array(tooltip.rows.enumerated()), id: \.offset) { _, row in
        HStack(spacing: 4) {
          if let colour = row.colour {
            Circle().fill(ReportPalette.colour(colour, scheme)).frame(width: 8, height: 8)
          }
          if let name = row.name {
            Text(verbatim: name).foregroundStyle(.secondary)
          }
          Text(verbatim: row.value).fontWeight(.semibold).monospacedDigit()
        }
      }
    }
    .font(.caption)
    .padding(.horizontal, 8)
    .padding(.vertical, 5)
    .background(.background, in: RoundedRectangle(cornerRadius: 8))
    .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(.separator))
    .shadow(color: .black.opacity(0.15), radius: 4, y: 1)
    .modifier(WithinChart())
    .allowsHitTesting(false)
  }
}

extension View {
  /// Mirrors the tooltip shown into the chart's accessibility value.
  fileprivate func reportSpoken(_ tooltip: ReportChart.Tooltip?, into spoken: Binding<String?>) -> some View {
    onChange(of: tooltip) { _, new in spoken.wrappedValue = new?.spoken }
      .onAppear { spoken.wrappedValue = tooltip?.spoken }
  }
}

private extension View {
  /// Charts scrolls only the plot. Erase the inverse of the shared mask inside its viewport,
  /// leaving the fixed axes, labels and legend intact.
  func plotEdgeFade(_ axes: Axis.Set) -> some View {
    chartOverlay { proxy in
      GeometryReader { geometry in
        if let plot = proxy.plotFrame, let viewport = proxy.plotContainerFrame {
          let bounds = geometry[viewport]
          let content = geometry[plot]
          let scroll = ScrollGeometry(
            contentOffset: CGPoint(x: bounds.minX - content.minX, y: bounds.minY - content.minY),
            contentSize: content.size, contentInsets: EdgeInsets(), containerSize: bounds.size)
          let edges = ScrollEdgeFade.edges(scroll, axes: axes)
          if !edges.isEmpty {
            Color.black
              .overlay {
                ScrollEdgeFadeMask(edges: edges)
                  .environment(\.layoutDirection, .leftToRight)
                  .blendMode(.destinationOut)
              }
              .compositingGroup()
              .blendMode(.destinationOut)
              .frame(width: bounds.width, height: bounds.height)
              .position(x: bounds.midX, y: bounds.midY)
          }
        }
      }
      .allowsHitTesting(false)
      .accessibilityHidden(true)
    }
    .compositingGroup()
  }
}

private struct ReportCartesian: View {
  var plot: ReportChart.Cartesian
  var legend: Bool
  var options: ReportChart.TooltipOptions
  var scheme: ColorScheme
  @Binding var spoken: String?
  @Environment(\.localizer) private var l
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @Environment(\.legibilityWeight) private var weight
  // The place held along the axis the series run along, and where the finger is across it.
  @State private var along = HeldSelection<ReportChart.Position>()
  @State private var across: Double?
  /// The fraction of the axis a pinch has made visible, where it has changed it.
  @State private var span: Double?
  @State private var pinchStart: Double?
  @State private var demoPlace: ReportChart.Position?

  private var names: [String] { plot.seriesNames }

  /// The place on the axis under the finger (or the launch argument's), with the tooltip there.
  private var selection: (place: ReportChart.Position, tooltip: ReportChart.Tooltip)? {
    guard options.show else { return nil }
    guard let probe = demoPlace ?? along.place, let place = plot.snapped(to: probe),
      let tooltip = plot.tooltip(at: place, near: demoPlace == nil ? across : nil, byAxis: options.byAxis)
    else { return nil }
    return (place, tooltip)
  }

  private var grouped: Bool {
    plot.series.filter { $0.mark == .bar }.count > 1
      && plot.series.filter { $0.mark == .bar }.allSatisfy { $0.stack == nil }
  }

  var body: some View {
    let selection = selection
    pinchable(selectable(windowed(chart(selection))))
      .overlay(alignment: .top) {
        if let selection, tooltipOver { ReportTooltipBubble(tooltip: selection.tooltip, scheme: scheme) }
      }
      .reportSpoken(selection?.tooltip, into: $spoken)
      .onAppear {
        if let index = ReportChartDemo.selected, let points = plot.series.first?.points, !points.isEmpty {
          demoPlace = points[min(index, points.count - 1)].position
        }
      }
  }

  private func chart(_ selection: (place: ReportChart.Position, tooltip: ReportChart.Tooltip)?) -> some View {
    let names = names
    return Chart {
      ForEach(Array(plot.series.enumerated()), id: \.offset) { index, series in
        ForEach(Array(series.points.enumerated()), id: \.offset) { _, point in
          marks(series, name: names[index], point: point)
        }
      }
      if let selection { rule(selection.place, selection.tooltip) }
    }
    .chartForegroundStyleScale(domain: names, range: ReportPalette.colours(names.count, scheme))
    .chartLegend(legend || names.count > 1 ? .visible : .hidden)
    .chartXScale(type: plot.xAxis.kind == .log ? .log : nil)
    .chartYScale(type: plot.yAxis.kind == .log ? .log : nil)
    .chartXAxisLabel { if let name = plot.xAxis.name { axisName(name) } }
    .chartYAxisLabel { if let name = plot.yAxis.name { axisName(name) } }
    .modifier(ReportChartAxes(x: plotted(plot.xAxis), y: plotted(plot.yAxis), window: categoriesInView))
  }

  /// Whether the tooltip is drawn over the chart rather than on its guide line, whose plot cuts one as wide and tall as
  /// it is at a large text size.
  private var tooltipOver: Bool { ReportChartText(dynamicTypeSize).enlarged }

  /// The axis with only the categories that have a value, which are all that Swift Charts gives a place.
  private func plotted(_ axis: ReportChart.Axis) -> ReportChart.Axis {
    guard axis.kind == .category else { return axis }
    var seen = Set<String>()
    var axis = axis
    axis.categories = plot.series.flatMap(\.points).compactMap { point in
      guard case .category(let name) = point.position, seen.insert(name).inserted else { return nil }
      return name
    }
    return axis
  }

  private var categoriesInView: Range<Int>? {
    guard !plot.horizontal, case .categories(let first, let length)? = plot.window(span: span) else { return nil }
    let start = plotted(plot.xAxis).categories.firstIndex(of: first) ?? 0
    return start..<(start + length)
  }

  @ViewBuilder private func axisName(_ name: String) -> some View {
    let text = ReportChartText(dynamicTypeSize, weight: weight)
    if text.enlarged { Text(verbatim: name).font(text.font) } else { Text(verbatim: name) }
  }

  /// The selection's guide line across the plot, with the tooltip on it.
  @ChartContentBuilder
  private func rule(_ place: ReportChart.Position, _ tooltip: ReportChart.Tooltip) -> some ChartContent {
    switch place {
    case .category(let text): guide(.value("Category", text), tooltip)
    case .number(let number): guide(.value("Position", number), tooltip)
    case .time(let date): guide(.value("Time", date), tooltip)
    }
  }

  @ChartContentBuilder
  private func guide<P: Plottable>(_ along: PlottableValue<P>, _ tooltip: ReportChart.Tooltip) -> some ChartContent {
    if plot.horizontal {
      RuleMark(y: along)
        .foregroundStyle(.secondary.opacity(0.6)).lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
        .annotation(position: .top, spacing: 2, overflowResolution: .init(x: .fit(to: .chart), y: .fit(to: .chart))) {
          if !tooltipOver { ReportTooltipBubble(tooltip: tooltip, scheme: scheme) }
        }
    } else {
      RuleMark(x: along)
        .foregroundStyle(.secondary.opacity(0.6)).lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
        .annotation(position: .top, spacing: 2, overflowResolution: .init(x: .fit(to: .chart), y: .fit(to: .chart))) {
          if !tooltipOver { ReportTooltipBubble(tooltip: tooltip, scheme: scheme) }
        }
    }
  }

  /// Touch selection: a tap sets where the finger is along and across the axes.
  @ViewBuilder
  private func selectable<C: View>(_ chart: C) -> some View {
    let kind = (plot.horizontal ? plot.yAxis : plot.xAxis).kind
    switch (plot.horizontal, kind) {
    case (true, .category):
      tappable(chart.chartYSelection(value: alongCategory).chartXSelection(value: kept($across)))
    case (true, _): tappable(chart.chartYSelection(value: alongNumber).chartXSelection(value: kept($across)))
    case (false, .category):
      tappable(chart.chartXSelection(value: alongCategory).chartYSelection(value: kept($across)))
    case (false, .time): tappable(chart.chartXSelection(value: alongTime).chartYSelection(value: kept($across)))
    case (false, _): tappable(chart.chartXSelection(value: alongNumber).chartYSelection(value: kept($across)))
    }
  }

  // The place held, as each kind of axis selects it: snapped to the nearest place of the plot.
  private var alongCategory: Binding<String?> {
    held($along, place: { plot.snapped(to: .category($0)) }) { place in
      guard case .category(let value) = place else { return nil }
      return value
    }
  }

  private var alongNumber: Binding<Double?> {
    held($along, place: { plot.snapped(to: .number($0)) }) { place in
      guard case .number(let value) = place else { return nil }
      return value
    }
  }

  private var alongTime: Binding<Date?> {
    held($along, place: { plot.snapped(to: .time($0)) }) { place in
      guard case .time(let value) = place else { return nil }
      return value
    }
  }

  @ViewBuilder
  private func tappable<C: View>(_ chart: C) -> some View {
    if plot.window(span: span) != nil {
      chart.chartGesture { proxy in
        SpatialTapGesture().onEnded { tap in select(proxy, tap.location) }
      }
      // Its drag scrolls the axis, not the panes (`docs/product/touch-swipes.md`).
      .scrollsSideways()
    } else {
      chart.chartTaps(blank: { along = HeldSelection() }) { proxy, point in
        let shown = selection
        select(proxy, point)
        // At the place shown, a tap nearer another series shows that one's value instead of putting the tooltip away.
        if let shown, along.place == nil {
          along = HeldSelection(place: shown.place)
          if selection?.tooltip == shown.tooltip { along = HeldSelection() }
        }
      }
    }
  }

  private func select(_ proxy: ChartProxy, _ point: CGPoint) {
    proxy.selectXValue(at: point.x)
    proxy.selectYValue(at: point.y)
  }

  /// A `dataZoom`: the axis scrolls over a window of it, opening on the option's.
  @ViewBuilder
  private func windowed<C: View>(_ chart: C) -> some View {
    switch plot.window(span: span) {
    case .categories(let first, let length)?:
      if plot.horizontal {
        chart.chartScrollableAxes(.vertical).chartYVisibleDomain(length: length).chartScrollPosition(initialY: first)
          .plotEdgeFade(.vertical)
      } else {
        chart.chartScrollableAxes(.horizontal).chartXVisibleDomain(length: length).chartScrollPosition(initialX: first)
          .plotEdgeFade(.horizontal)
      }
    case .numbers(let origin, let length, let domain)?:
      chart.chartXScale(domain: domain).chartScrollableAxes(.horizontal).chartXVisibleDomain(length: length)
        .chartScrollPosition(initialX: origin)
        .plotEdgeFade(.horizontal)
    case .times(let origin, let length, let domain)?:
      chart.chartXScale(domain: domain).chartScrollableAxes(.horizontal).chartXVisibleDomain(length: length)
        .chartScrollPosition(initialX: origin)
        .plotEdgeFade(.horizontal)
    case nil:
      chart
    }
  }

  /// An `inside` zoom also answers a pinch, which narrows or widens the window.
  @ViewBuilder
  private func pinchable<C: View>(_ chart: C) -> some View {
    if let zoom = plot.zoom, zoom.inside {
      let along = plot.horizontal ? plot.yAxis : plot.xAxis
      chart.simultaneousGesture(
        MagnifyGesture()
          .onChanged { value in
            let start = pinchStart ?? span ?? zoom.span
            pinchStart = start
            span = zoom.clamped(
              start / max(value.magnification, 0.01), categories: along.kind == .category ? along.categories.count : nil
            )
          }
          .onEnded { _ in pinchStart = nil })
    } else {
      chart
    }
  }

  @ChartContentBuilder
  private func marks(_ series: ReportChart.Series, name: String, point: ReportChart.Point) -> some ChartContent {
    switch point.position {
    case .category(let text): mark(series, name, .value("Category", text), point.value)
    case .number(let number): mark(series, name, .value("Position", number), point.value)
    case .time(let date): mark(series, name, .value("Time", date), point.value)
    }
  }

  @ChartContentBuilder
  private func mark<P: Plottable>(
    _ series: ReportChart.Series, _ name: String, _ along: PlottableValue<P>, _ amount: Double
  ) -> some ChartContent {
    let value = PlottableValue.value("Value", amount)
    let seriesKey = PlottableValue.value("Series", name)
    switch series.mark {
    case .bar:
      if plot.horizontal {
        if grouped {
          BarMark(x: value, y: along).foregroundStyle(by: seriesKey).position(by: seriesKey)
        } else {
          BarMark(x: value, y: along).foregroundStyle(by: seriesKey)
        }
      } else if grouped {
        BarMark(x: along, y: value).foregroundStyle(by: seriesKey).position(by: seriesKey)
      } else {
        BarMark(x: along, y: value).foregroundStyle(by: seriesKey)
      }
    case .line:
      if series.area {
        AreaMark(x: along, y: value, series: seriesKey).foregroundStyle(by: seriesKey).opacity(0.2)
      }
      LineMark(x: along, y: value, series: seriesKey)
        .foregroundStyle(by: seriesKey)
        .interpolationMethod(series.smooth ? .catmullRom : .linear)
    case .scatter:
      PointMark(x: along, y: value).foregroundStyle(by: seriesKey)
    }
  }
}

private struct ReportPie: View {
  var slices: ReportChart.Slices
  var legend: Bool
  var options: ReportChart.TooltipOptions
  var scheme: ColorScheme
  @Binding var spoken: String?
  /// The slice held, from the running total at the finger, which `Slices.index(atTotal:)` turns into a slice.
  @State private var slice = HeldSelection<Int>()
  @State private var demoIndex: Int?

  private var selected: Int? {
    guard options.show else { return nil }
    return demoIndex ?? slice.place
  }

  var body: some View {
    let names = slices.slices.map(\.name)
    let selected = selected
    let tooltip = selected.flatMap { slices.tooltip(at: $0) }
    Chart(Array(slices.slices.enumerated()), id: \.offset) { index, slice in
      SectorMark(
        angle: .value("Value", slice.value), innerRadius: .ratio(slices.hole), angularInset: 1
      )
      .foregroundStyle(by: .value("Name", slice.name))
      .opacity(selected == nil || selected == index ? 1 : 0.4)
    }
    .chartForegroundStyleScale(domain: names, range: ReportPalette.colours(names.count, scheme))
    .chartLegend(legend ? .visible : .hidden)
    .chartAngleSelection(
      value: held(
        $slice, place: { slices.index(atTotal: $0) },
        // The running total at the slice's end, which reads back as that slice.
        value: { index in slices.slices.prefix(index + 1).reduce(0) { total, slice in total + slice.value } })
    )
    .chartTaps(blank: { slice = HeldSelection() }) { proxy, point in
      let radius = min(proxy.plotSize.width, proxy.plotSize.height) / 2
      let distance = hypot(point.x - proxy.plotSize.width / 2, point.y - proxy.plotSize.height / 2)
      if distance <= radius, distance >= radius * slices.hole {
        proxy.selectAngleValue(at: proxy.angle(at: point))
      } else {
        slice = HeldSelection()
      }
    }
    .overlay(alignment: slices.hole > 0.2 ? .center : .top) {
      if let tooltip { ReportTooltipBubble(tooltip: tooltip, scheme: scheme) }
    }
    .reportSpoken(tooltip, into: $spoken)
    .onAppear { demoIndex = ReportChartDemo.selected.map { min($0, max(0, slices.slices.count - 1)) } }
  }
}

/// A funnel: one centred bar per stage, the largest on top.
private struct ReportFunnel: View {
  var slices: ReportChart.Slices
  var options: ReportChart.TooltipOptions
  var scheme: ColorScheme
  @Binding var spoken: String?
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @Environment(\.legibilityWeight) private var weight
  @State private var width = CGFloat.zero
  @State private var stage = HeldSelection<String>()
  @State private var demoStage: String?

  var body: some View {
    let names = slices.slices.map(\.name)
    let tooltip = options.show ? (demoStage ?? stage.place).flatMap { slices.tooltip(named: $0) } : nil
    Chart(Array(slices.slices.enumerated()), id: \.offset) { index, slice in
      BarMark(
        xStart: .value("Start", -slice.value / 2), xEnd: .value("End", slice.value / 2),
        y: .value("Stage", slice.name)
      )
      .foregroundStyle(by: .value("Name", slice.name))
      .annotation(position: .overlay) {
        Text(verbatim: ReportForm.plain(slice.value)).font(ReportChartText(dynamicTypeSize, weight: weight).font)
          .foregroundStyle(
            ink(slice.value, on: ReportPalette.colour(index, scheme), widest: slices.slices.map(\.value).max()))
      }
      // The value fades with its bar, which it is the ink for at full strength only.
      .opacity(tooltip == nil || (demoStage ?? stage.place) == slice.name ? 1 : 0.4)
    }
    .chartForegroundStyleScale(domain: names, range: ReportPalette.colours(names.count, scheme))
    .chartYScale(domain: names)
    .modifier(ReportChartAxes(x: .init(kind: .value, categories: []), y: .init(kind: .category, categories: names)))
    .chartXAxis(.hidden)
    .chartLegend(.hidden)
    .chartYSelection(value: held($stage, place: { $0 }, value: { $0 }))
    .chartTaps(blank: { stage = HeldSelection() }) { proxy, point in proxy.selectYValue(at: point.y) }
    .overlay(alignment: .topTrailing) {
      if let tooltip { ReportTooltipBubble(tooltip: tooltip, scheme: scheme) }
    }
    .onGeometryChange(for: CGFloat.self, of: \.size.width) { width = $0 }
    .reportSpoken(tooltip, into: $spoken)
    .onAppear { demoStage = ReportChartDemo.selected.map { names[min($0, max(0, names.count - 1))] } }
  }

  /// The ink for a stage's value: by its bar, unless the value is wider than it and stands on the page.
  private func ink(_ value: Double, on fill: Color, widest: Double?) -> AnyShapeStyle {
    let bar = width * value / max(widest ?? 0, .leastNonzeroMagnitude)
    let text = ReportChartText(dynamicTypeSize, weight: weight).width(ReportForm.plain(value))
    return text <= bar ? AnyShapeStyle(.ink(on: fill)) : AnyShapeStyle(.primary)
  }
}

private struct ReportHeatmap: View {
  var heat: ReportChart.Heatmap
  var options: ReportChart.TooltipOptions
  var scheme: ColorScheme
  @Binding var spoken: String?
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @Environment(\.legibilityWeight) private var weight
  /// The cell held, as its column and row.
  @State private var cell = HeldSelection<[String]>()
  @State private var demoCell: ReportChart.Cell?

  var body: some View {
    let span = max(heat.max - heat.min, .leastNonzeroMagnitude)
    let place = demoCell.map { ($0.x, $0.y) } ?? cell.place.map { ($0[0], $0[1]) }
    let tooltip = options.show ? place.flatMap { heat.tooltip(x: $0.0, y: $0.1) } : nil
    Chart(Array(heat.cells.enumerated()), id: \.offset) { _, cell in
      let fill = ReportPalette.ramp((cell.value - heat.min) / span, scheme)
      RectangleMark(x: .value("X", cell.x), y: .value("Y", cell.y))
        .foregroundStyle(fill)
        .annotation(position: .overlay) {
          Text(verbatim: ReportForm.plain(cell.value)).font(ReportChartText(dynamicTypeSize, weight: weight).font)
            .foregroundStyle(.ink(on: fill))
        }
        .opacity(tooltip == nil || (cell.x == place?.0 && cell.y == place?.1) ? 1 : 0.5)
    }
    .chartXScale(domain: heat.xCategories)
    .chartYScale(domain: heat.yCategories)
    .modifier(
      ReportChartAxes(
        x: .init(kind: .category, categories: heat.xCategories), y: .init(kind: .category, categories: heat.yCategories)
      )
    )
    .chartTaps(blank: { cell = HeldSelection() }) { proxy, point in
      if let x: String = proxy.value(atX: point.x), let y: String = proxy.value(atY: point.y) { cell.tap([x, y]) }
    }
    .overlay(alignment: .topTrailing) {
      if let tooltip { ReportTooltipBubble(tooltip: tooltip, scheme: scheme) }
    }
    .reportSpoken(tooltip, into: $spoken)
    .onAppear { demoCell = ReportChartDemo.selected.map { heat.cells[min($0, heat.cells.count - 1)] } }
  }
}

/// A radar: a ring grid and a spoke per indicator, each shape a translucent polygon in the next palette colour. A tap
/// near a corner of a shape shows that shape's values.
private struct ReportRadar: View {
  var radar: ReportChart.Radar
  var options: ReportChart.TooltipOptions
  var scheme: ColorScheme
  @Binding var spoken: String?
  @State private var size = CGSize.zero
  @State private var tapped: Int?
  @State private var demoShape: Int?

  private var selected: Int? { options.show ? demoShape ?? tapped : nil }

  var body: some View {
    let selected = selected
    let tooltip = selected.flatMap { radar.tooltip(at: $0) }
    VStack(spacing: 6) {
      Canvas { context, size in
        let count = radar.indicators.count
        let centre = CGPoint(x: size.width / 2, y: size.height / 2)
        let radius = min(size.width, size.height) / 2 - 28
        func point(_ index: Int, _ fraction: Double) -> CGPoint {
          let angle = -Double.pi / 2 + 2 * Double.pi * Double(index) / Double(count)
          return CGPoint(x: centre.x + cos(angle) * radius * fraction, y: centre.y + sin(angle) * radius * fraction)
        }
        for ring in 1...4 {
          var path = Path()
          for index in 0..<count {
            let p = point(index, Double(ring) / 4)
            if index == 0 { path.move(to: p) } else { path.addLine(to: p) }
          }
          path.closeSubpath()
          context.stroke(path, with: .color(.secondary.opacity(0.3)), lineWidth: 0.5)
        }
        for (index, indicator) in radar.indicators.enumerated() {
          var spoke = Path()
          spoke.move(to: centre)
          spoke.addLine(to: point(index, 1))
          context.stroke(spoke, with: .color(.secondary.opacity(0.3)), lineWidth: 0.5)
          context.draw(
            Text(verbatim: indicator.name).font(.caption2).foregroundStyle(.secondary), at: point(index, 1.16))
        }
        for (shapeIndex, shape) in radar.shapes.enumerated() {
          var path = Path()
          for index in 0..<count {
            let value = shape.values.indices.contains(index) ? shape.values[index] : 0
            let p = point(index, min(1, max(0, value / radar.indicators[index].max)))
            if index == 0 { path.move(to: p) } else { path.addLine(to: p) }
          }
          path.closeSubpath()
          let colour = ReportPalette.colour(shapeIndex, scheme)
          let chosen = selected == shapeIndex
          context.fill(path, with: .color(colour.opacity(chosen ? 0.4 : 0.25)))
          context.stroke(
            path, with: .color(colour.opacity(selected == nil || chosen ? 1 : 0.5)), lineWidth: chosen ? 3 : 2)
        }
      }
      .onGeometryChange(for: CGSize.self, of: \.size) { size = $0 }
      .contentShape(Rectangle())
      .onTapGesture { location in
        let radius = min(size.width, size.height) / 2 - 28
        guard radius > 0 else { return }
        let shape = radar.shape(
          nearUnit: ((location.x - size.width / 2) / radius, (location.y - size.height / 2) / radius))
        // A tap on the shape shown puts its tooltip away, as on the other charts.
        tapped = shape == selected ? nil : shape
        demoShape = nil
      }
      .overlay(alignment: .topTrailing) {
        if let tooltip { ReportTooltipBubble(tooltip: tooltip, scheme: scheme) }
      }
      if radar.shapes.count > 1 {
        FlowLayout(spacing: 12, alignment: .top) {
          ForEach(Array(radar.shapes.enumerated()), id: \.offset) { index, shape in
            HStack(spacing: 4) {
              Circle().fill(ReportPalette.colour(index, scheme)).frame(width: 8, height: 8)
              Text(verbatim: shape.name).font(.caption2)
            }
          }
        }
      }
    }
    .reportSpoken(tooltip, into: $spoken)
    .onAppear { demoShape = ReportChartDemo.selected.map { min($0, radar.shapes.count - 1) } }
  }
}

/// A gauge: a 270 degree ring filled to the value, the value and its name inside. A tap shows its tooltip.
private struct ReportGauge: View {
  var gauge: ReportChart.Gauge
  var options: ReportChart.TooltipOptions
  var scheme: ColorScheme
  @Binding var spoken: String?
  @State private var shown = false

  var body: some View {
    let span = max(gauge.max - gauge.min, .leastNonzeroMagnitude)
    let fraction = min(1, max(0, (gauge.value - gauge.min) / span))
    let tooltip = options.show && shown ? gauge.tooltip : nil
    ZStack {
      Circle().trim(from: 0, to: 0.75)
        .stroke(.quaternary, style: StrokeStyle(lineWidth: 16, lineCap: .round))
      Circle().trim(from: 0, to: 0.75 * fraction)
        .stroke(ReportPalette.colour(0, scheme), style: StrokeStyle(lineWidth: 16, lineCap: .round))
    }
    .rotationEffect(.degrees(135))
    .overlay {
      VStack(spacing: 0) {
        Text(verbatim: ReportForm.plain(gauge.value)).font(.title.weight(.semibold)).monospacedDigit()
        if let name = gauge.name { Text(verbatim: name).font(.caption).foregroundStyle(.secondary) }
      }
    }
    .padding(20)
    .contentShape(Rectangle())
    .onTapGesture { shown.toggle() }
    .overlay(alignment: .top) {
      if let tooltip { ReportTooltipBubble(tooltip: tooltip, scheme: scheme) }
    }
    .reportSpoken(tooltip, into: $spoken)
    .onAppear { shown = ReportChartDemo.selected != nil }
  }
}
