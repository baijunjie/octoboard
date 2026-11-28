import Testing

@testable import OctoboardClient

/// The category labels of a chart's axis at a text size that may not leave room for all: none is cut, meets another or
/// runs past the plot.
@Suite struct ReportChartAxisLabelsTests {
  @Test func everyNameIsShownWhereAllFit() {
    let labels = ReportChartAxisLabels(
      whole: [30, 30, 30, 30], wrapped: [30, 30, 30, 30], slot: 50, gap: 8, window: 0..<4)

    #expect(labels.shown == [0, 1, 2, 3])
    #expect(labels.widths.allSatisfy { $0 >= 30 })
    expectApartAndWithin(labels, slot: 50, window: 0..<4, gap: 8)
  }

  /// A step of two would leave the names meeting; a step of three from the first place would cut the first one.
  @Test func theFewestNamesAreLeftOutThatKeepTheRestWholeOnOneLine() {
    let names = [Double](repeating: 40, count: 9)

    let labels = ReportChartAxisLabels(whole: names, wrapped: names, slot: 20, gap: 8, window: 0..<9)

    #expect(labels.shown == [1, 4, 7])
    #expect(labels.widths.allSatisfy { $0 >= 40 })
    expectApartAndWithin(labels, slot: 20, window: 0..<9, gap: 8)
  }

  @Test func namesWrapBetweenWordsWhereFewerThanTwoWouldShowOnOneLine() {
    let labels = ReportChartAxisLabels(whole: [100, 100, 100], wrapped: [30, 30, 30], slot: 50, gap: 8, window: 0..<3)

    #expect(labels.shown == [0, 1, 2])
    #expect(labels.widths.allSatisfy { $0 >= 30 && $0 < 100 })
    expectApartAndWithin(labels, slot: 50, window: 0..<3)
  }

  @Test func aNameWithALongWordDoesNotRunIntoItsNeighbors() {
    let labels = ReportChartAxisLabels(whole: [120, 120, 120], wrapped: [10, 70, 10], slot: 50, gap: 8, window: 0..<3)

    #expect(labels.shown.count >= 2)
    expectApartAndWithin(labels, slot: 50, window: 0..<3)
  }

  @Test func wrappedNamesAtTheEndsStayWithinThePlot() {
    let labels = ReportChartAxisLabels(
      whole: [Double](repeating: 200, count: 8), wrapped: [Double](repeating: 20, count: 8), slot: 20, gap: 8,
      window: 0..<8)

    #expect(labels.shown.count >= 2)
    expectApartAndWithin(labels, slot: 20, window: 0..<8)
  }

  @Test func aSingleNameHasTheWholeAxis() {
    let labels = ReportChartAxisLabels(
      whole: [200, 200, 200], wrapped: [180, 180, 180], slot: 40, gap: 8, window: 0..<3)

    #expect(labels.shown == [1])
    #expect(labels.widths == [120])
  }

  /// With an even count no category stands at the middle of the axis.
  @Test func aSingleNameStaysWithinAnAxisOfAnEvenCount() {
    let names = [Double](repeating: 200, count: 4)

    let labels = ReportChartAxisLabels(whole: names, wrapped: names, slot: 40, gap: 8, window: 0..<4)

    #expect(labels.shown.count == 1)
    expectApartAndWithin(labels, slot: 40, window: 0..<4)
  }

  @Test func aScrollingAxisFitsItsWindowAndKeepsTheStepOverAllOfIt() {
    let names = [Double](repeating: 40, count: 12)

    let labels = ReportChartAxisLabels(whole: names, wrapped: names, slot: 20, gap: 8, window: 3..<10)

    #expect(zip(labels.shown, labels.shown.dropFirst()).allSatisfy { $1 - $0 == 3 })
    #expect(labels.shown.first.map { $0 < 3 } == true)
    #expect(labels.shown.last.map { $0 >= 9 } == true)
    #expect(labels.shown.filter { (3..<10).contains($0) }.count >= 2)
    expectApartAndWithin(labels, slot: 20, window: 3..<10, gap: 8)
    expectApartAndWithin(labels, slot: 20, window: 0..<12, gap: 8)
  }

  @Test func longNamesOutOfViewDoNotMeetOnceScrolledTo() {
    let names: [Double] = [30, 30, 30, 30, 90, 90, 90, 90]

    let labels = ReportChartAxisLabels(whole: names, wrapped: names, slot: 40, gap: 8, window: 0..<4)

    #expect(labels.shown.filter { $0 < 4 }.count >= 2)
    expectApartAndWithin(labels, slot: 40, window: 0..<8, gap: 8)
  }

  @Test func aScrollingAxisHasANameInEveryViewWhereNoTwoFit() {
    let names = [Double](repeating: 300, count: 9)

    let labels = ReportChartAxisLabels(whole: names, wrapped: names, slot: 40, gap: 8, window: 3..<6)

    #expect(labels.shown == [1, 4, 7])
    expectApartAndWithin(labels, slot: 40, window: 0..<9)
  }

  @Test(arguments: [(1, 76.0), (2, 38.0), (3, 24.0), (9, 10.0)])
  func aNameNeedsTheWidthThatWrapsItIntoTheLines(lines: Int, width: Double) {
    let pieces = [10.0, 10, 10, 10, 10, 10]

    #expect(ReportChartAxisLabels.width(wrapping: pieces, spaces: [0, 4, 4, 4, 4, 0], lines: lines) == width)
  }

  @Test(arguments: [([Double](), 20.0), ([40.0, 40.0], 0.0)])
  func nothingIsShownWithoutNamesOrRoom(names: [Double], slot: Double) {
    let labels = ReportChartAxisLabels(whole: names, wrapped: names, slot: slot, gap: 8, window: names.indices)

    #expect(labels.shown.isEmpty)
    #expect(labels.widths.isEmpty)
  }

  /// The labels of `window`, each centered on its category: `gap` apart at least, and the outer ones inside it.
  private func expectApartAndWithin(
    _ labels: ReportChartAxisLabels, slot: Double, window: Range<Int>, gap: Double = 0,
    sourceLocation: SourceLocation = #_sourceLocation
  ) {
    let visible = zip(labels.shown, labels.widths).filter { window.contains($0.0) }
    for (one, next) in zip(visible, visible.dropFirst()) {
      #expect(
        (one.1 + next.1) / 2 + gap <= Double(next.0 - one.0) * slot, "\(one.0) meets \(next.0)",
        sourceLocation: sourceLocation)
    }
    for (place, width) in visible {
      let nearest = min(place - window.lowerBound, window.upperBound - 1 - place)
      #expect(width / 2 <= (Double(nearest) + 0.5) * slot, "\(place) runs out", sourceLocation: sourceLocation)
    }
  }
}
