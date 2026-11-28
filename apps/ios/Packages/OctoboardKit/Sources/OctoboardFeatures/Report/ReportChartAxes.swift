import Charts
import OctoboardClient
import SwiftUI

extension EnvironmentValues {
  /// The width of the chart, for what is drawn over it or sized by it.
  @Entry var reportChartWidth: CGFloat = .infinity
}

/// The axes of a chart at a text size above the default: fewer marks where their labels would meet, and names wrapped
/// rather than cut.
struct ReportChartAxes: ViewModifier {
  var x: ReportChart.Axis
  var y: ReportChart.Axis
  /// The categories in view, where the x axis scrolls over them.
  var window: Range<Int>?
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @Environment(\.legibilityWeight) private var weight
  @Environment(\.reportChartWidth) private var width
  /// The whole plot, the part of a scrolling one out of view included.
  @State private var plot = CGSize.zero

  private static let gap: CGFloat = 8
  private static let lines = 3

  func body(content: Content) -> some View {
    let text = ReportChartText(dynamicTypeSize, weight: weight)
    if text.enlarged {
      content
        .chartXAxis { across(text) }
        .chartYAxis { up(text) }
        .chartPlotStyle { $0.onGeometryChange(for: CGSize.self, of: \.size) { plot = $0 } }
    } else {
      content
    }
  }

  @AxisContentBuilder
  private func across(_ text: ReportChartText) -> some AxisContent {
    if x.kind == .category {
      let names = x.categories
      let labels = ReportChartAxisLabels(
        whole: names.map { text.width($0) }, wrapped: names.map { Self.wrapped($0, text, lines: Self.lines) },
        slot: plot.width / CGFloat(max(1, names.count)), gap: Self.gap, window: window ?? names.indices)
      let widths = Dictionary(
        zip(labels.shown.map { names[$0] }, labels.widths.map { CGFloat($0) }), uniquingKeysWith: { first, _ in first })
      AxisMarks(values: names) { _ in AxisGridLine() }
      AxisMarks(values: labels.shown.map { names[$0] }) { mark in
        if let name = mark.as(String.self) {
          AxisValueLabel(centered: true, collisionResolution: .disabled) {
            Text(verbatim: name).font(text.font).multilineTextAlignment(.center)
              .frame(width: widths[name]).fixedSize(horizontal: false, vertical: true)
          }
        }
      }
    } else {
      // Room for a label as long as a grouped number or a short date. Each starts at its mark, as the system's do, and
      // one that would run past the plot is left out rather than cut.
      let most = width > 0 && width.isFinite ? max(5, Int(5 * plot.width / width)) : 5
      AxisMarks(
        values: .automatic(desiredCount: count(plot.width, text.width("000,000") + Self.gap, most: most))
      ) { _ in
        AxisGridLine()
        AxisValueLabel(anchor: .topLeading, collisionResolution: .greedy).font(text.font)
      }
    }
  }

  @AxisContentBuilder
  private func up(_ text: ReportChartText) -> some AxisContent {
    if y.kind == .category {
      // The names stand in the plot, above their marks, which a name pushes down by its height: one too long for the
      // plot wraps only into the lines its row has room for.
      let names = plot.width > Self.gap ? y.categories : []
      let room = plot.width - Self.gap
      let slot = plot.height / CGFloat(max(1, names.count))
      let wraps = names.contains { text.width($0) > room }
      let lines = wraps ? max(1, Int(slot * 0.6 / text.line)) : 1
      let step = slot > 0 ? max(1, Int((text.line * 1.3 / slot).rounded(.up))) : 1
      AxisMarks(values: names) { _ in AxisGridLine() }
      AxisMarks(values: stride(from: 0, to: names.count, by: step).map { names[$0] }) { mark in
        if wraps, let name = mark.as(String.self) {
          AxisValueLabel {
            Text(verbatim: name).font(text.font).lineLimit(lines)
              .frame(width: min(room, text.width(name)), alignment: .leading).fixedSize(
                horizontal: false, vertical: true)
          }
        } else {
          AxisValueLabel().font(text.font)
        }
      }
    } else {
      AxisMarks(values: .automatic(desiredCount: count(plot.height, text.line * 2, most: 5))) { _ in
        AxisGridLine()
        AxisValueLabel(collisionResolution: .greedy).font(text.font)
      }
    }
  }

  /// How many marks `room` apart fit in `length`: two at least, and no more than the system's own axis has.
  private func count(_ length: CGFloat, _ room: CGFloat, most: Int) -> Int { min(most, max(2, Int(length / room))) }

  /// The width a name needs to wrap into a few lines, between words or around an ideograph.
  private static func wrapped(_ name: String, _ text: ReportChartText, lines: Int) -> Double {
    var pieces: [String] = []
    var spaces: [Double] = []
    let space = Double(text.width("n n") - text.width("nn"))
    for word in name.split(separator: " ") {
      var opens = true
      for character in word {
        let ideograph = character.unicodeScalars.first.map {
          $0.properties.isIdeographic || (0x3040...0x30FF).contains($0.value)
        }
        if opens || ideograph == true {
          pieces.append(String(character))
          spaces.append(opens ? space : 0)
        } else {
          pieces[pieces.count - 1].append(character)
        }
        opens = false
      }
    }
    return ReportChartAxisLabels.width(wrapping: pieces.map { text.width($0) }, spaces: spaces, lines: lines)
  }
}
