import SwiftUI
import Testing

@testable import OctoboardFeatures

/// The text on a chart's axes and fills as the text size grows.
@MainActor
@Suite struct ReportChartAxesTests {
  @Test func theAxesStayTheSystemsUpToTheDefaultTextSize() {
    #expect(!ReportChartText(.large).enlarged)
    #expect(ReportChartText(.xLarge).enlarged)
  }

  @Test func chartTextStopsGrowingAtTheFirstAccessibilitySize() {
    let limit = ReportChartText(.accessibility1)
    let beyond = ReportChartText(.accessibility5)

    #expect(limit.line > ReportChartText(.large).line)
    #expect(beyond.line == limit.line)
    #expect(beyond.width("December") == limit.width("December"))
  }
}
