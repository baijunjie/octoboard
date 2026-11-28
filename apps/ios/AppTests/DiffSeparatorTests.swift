import OctoboardClient
import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// The row that stands for a diff's unmodified lines, as wide as the diff.
@MainActor
@Suite struct DiffSeparatorTests {
  private static let width: CGFloat = 360

  /// While its lines are read it says so where its text stood, and the lines below stay where they are. A diff is laid
  /// out left to right in every language.
  @Test(arguments: [LayoutDirection.leftToRight, .rightToLeft])
  func aRowThatLoadsKeepsItsStartAndItsHeight(_ direction: LayoutDirection) async throws {
    let resting = try await row(loading: false, direction)
    let loading = try await row(loading: true, direction)
    #expect(resting.height >= 32)
    #expect(loading.height == resting.height)
    // The arc's line starts a little inside its box.
    #expect(abs(loading.start - resting.start) <= 4)
    #expect(resting.start < 20)
  }

  @Test func theLoadingTextIsAmongTheAppsStrings() {
    #expect(Localizer(language: "en").shared("viewer.expand.loading") != "viewer.expand.loading")
  }

  /// The row's height, and how far from its left edge its text starts.
  private func row(loading: Bool, _ direction: LayoutDirection) async throws -> (height: Int, start: Int) {
    let patch = "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -20 +20 @@\n-old\n+new\n"
    let separators = DiffSeparators(before: [.init(run: 0, hidden: 19)], loadingRun: loading ? 0 : nil)
    let view = DiffView(UnifiedPatch(parsing: patch), wrap: true, separators: separators, hasFileSummary: true)
      .environment(\.localizer, Localizer(language: "en")).environment(\.layoutDirection, direction)
      .dynamicTypeSize(.large)
    let host = HostedView(view, side: Self.width)
    // The window is hidden once its host is gone.
    defer { withExtendedLifetime(host) {} }
    let image = try #require(await drawn(host.window).cgImage)
    let width = image.width
    var pixels = [UInt8](repeating: 0, count: width * image.height * 4)
    let context = try #require(
      CGContext(
        data: &pixels, width: width, height: image.height, bitsPerComponent: 8, bytesPerRow: width * 4,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: image.height))
    func color(_ x: Int, _ y: Int) -> [Int] {
      let at = (y * width + x) * 4
      return pixels[at..<at + 3].map(Int.init)
    }
    // The diff may stand anywhere in the window, which is white.
    let top = try #require((0..<image.height).first { color(2, $0) != [255, 255, 255] })
    let bar = color(2, top + 2)
    let height = (top + 2..<image.height).prefix { color(2, $0) == bar }.count + 2
    let start = (0..<width).first { x in
      (top + 2..<top + height).contains { y in zip(color(x, y), bar).contains { abs($0 - $1) > 24 } }
    }
    return (height, try #require(start))
  }
}
