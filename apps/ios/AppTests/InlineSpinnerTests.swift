import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// The arc that stands in an icon's place while something is under way.
@MainActor
struct InlineSpinnerTests {
  @Test func theArcFadesFromItsHeadToItsTail() throws {
    let arc = try Drawing(InlineSpinnerArc())
    // Clockwise from the top: the gap behind the head, then the tail, up to the head.
    #expect(arc.alpha(turn: 0.05) < 0.05)
    let tail = arc.alpha(turn: 0.2), middle = arc.alpha(turn: 0.5), head = arc.alpha(turn: 0.9)
    #expect(tail > 0.02)
    #expect(tail < middle - 0.2)
    #expect(middle < head - 0.2)
    #expect(head > 0.95)
  }

  @Test func theArcIsTheSameInARightToLeftLanguage() throws {
    let arc = try Drawing(InlineSpinnerArc().environment(\.layoutDirection, .rightToLeft))
    #expect(arc.alpha(turn: 0.9) > 0.95)
    #expect(arc.alpha(turn: 0.2) < 0.4)
  }

  @Test func itTakesTheTintOrTheForegroundAroundIt() async throws {
    let blue = Color(red: 0, green: 0, blue: 1)
    for view in [
      AnyView(LoadingIndicator.inline(size: 160, tint: blue)),
      AnyView(LoadingIndicator.inlineOnFill(size: 160).foregroundStyle(blue)),
    ] {
      // It turns, so any strong pixel on its line will do.
      let host = HostedView(view.dynamicTypeSize(.large), side: 160)
      let drawing = try Drawing(#require(await drawn(host.window).cgImage))
      let strongest = try #require((0..<100).map { drawing.color(turn: Double($0) / 100) }.min { $0[0] < $1[0] })
      #expect(strongest[2] > 230 && strongest[0] < 40)
    }
  }

  @Test(arguments: [DynamicTypeSize.large, .accessibility3])
  func itTakesTheBoxOfAnIconOfItsSize(_ size: DynamicTypeSize) {
    func box(_ view: some View) -> CGSize {
      UIHostingController(rootView: view.dynamicTypeSize(size)).sizeThatFits(in: CGSize(width: 500, height: 500))
    }
    #expect(box(LoadingIndicator.inline()) == box(LucideIcon.alarmClock.view()))
    #expect(box(LoadingIndicator.inline(size: 12)) == box(LucideIcon.alarmClock.view(size: 12)))
  }

  @Test func itTurnsClockwise() {
    #expect(abs(InlineSpinner.turn.pose(at: 750_000 + 0.1875).rotate - 90) < 0.1)
  }

  /// A view drawn 160 pixels wide, read along the arc's line.
  private struct Drawing {
    private static let side = 160
    private var pixels = [UInt8](repeating: 0, count: side * side * 4)

    @MainActor init(_ view: some View) throws {
      let side = CGFloat(Self.side)
      try self.init(#require(ImageRenderer(content: view.frame(width: side, height: side)).cgImage))
    }

    init(_ image: CGImage) throws {
      let side = CGFloat(Self.side)
      let context = try #require(
        CGContext(
          data: &pixels, width: Self.side, height: Self.side, bitsPerComponent: 8, bytesPerRow: Self.side * 4,
          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
      context.draw(image, in: CGRect(x: 0, y: 0, width: side, height: side))
    }

    /// The color on the line at `turn`, clockwise from the top.
    func color(turn: Double) -> [UInt8] {
      let angle = turn * 2 * .pi, side = Double(Self.side), radius = side * 9 / 24
      let x = Int(side / 2 + radius * sin(angle)), y = Int(side / 2 - radius * cos(angle))
      let at = (y * Self.side + x) * 4
      return Array(pixels[at..<at + 4])
    }

    func alpha(turn: Double) -> Double { Double(color(turn: turn)[3]) / 255 }
  }
}
