import CoreGraphics
import SwiftUI
import Testing

@testable import OctoboardFeatures

/// A flow wraps its subviews by the space there is, centres each in its line by default, gives one that draws nothing
/// no place, and with `trailingLast` stands its last subview at the end of the first line only.
@MainActor
@Suite struct FlowLayoutTests {
  private func arrange(_ layout: FlowLayout, width: CGFloat, _ sizes: [CGSize]) -> [CGRect] {
    layout.arrange(width, count: sizes.count) { index, _ in sizes[index] }.frames
  }

  @Test func theLastSubviewStandsAtTheFirstLinesEndWithTrailingLast() {
    let frames = arrange(
      FlowLayout(spacing: 6, trailingLast: true), width: 300,
      [CGSize(width: 80, height: 16), CGSize(width: 100, height: 30)])
    #expect(frames[1].minX == 200)
    // Centred in the line the taller button makes.
    #expect(frames[0].minY == 7)
    #expect(frames[1].minY == 0)
  }

  @Test func aLastSubviewWrappedToTheNextLineStaysAtItsStart() {
    let frames = arrange(
      FlowLayout(spacing: 6, trailingLast: true), width: 150,
      [CGSize(width: 80, height: 16), CGSize(width: 100, height: 30)])
    #expect(frames[1].minX == 0)
    #expect(frames[1].minY == 22)
  }

  @Test func aSubviewThatDrawsNothingTakesNoPlaceNorTheLineEnd() {
    let frames = arrange(
      FlowLayout(spacing: 6, trailingLast: true), width: 300,
      [CGSize(width: 80, height: 16), .zero])
    #expect(frames[1].size == .zero)
    #expect(frames[1].minX == 86)
  }
}
