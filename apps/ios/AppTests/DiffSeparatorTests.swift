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
    // At scale 1 the sample of the solid fill can miss one pixel at the edge of the bar.
    #expect(resting.height + 1 >= 32)
    #expect(loading.height == resting.height)
    // The arc's line starts a little inside its box.
    #expect(abs(loading.start - resting.start) <= 4)
    #expect(resting.start < 20)
  }

  @Test func theArrowsMatchTheDesktopAndShareOneColumn() async throws {
    let patch = UnifiedPatch(
      parsing: "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -30 +30 @@\n-old\n+new\n@@ -70 +70 @@\n-old\n+new\n")
    let separators = DiffSeparators(
      before: [.init(run: 0, hidden: 29), .init(run: 1, hidden: 39)],
      trailing: .init(run: 2, hidden: 30, isLast: true), reveal: { _, _ in })
    let view = DiffView(patch, wrap: true, separators: separators, hasFileSummary: true)
      .environment(\.localizer, Localizer(language: "en"))
      .dynamicTypeSize(.large)
    let host = HostedView(view, side: Self.width)
    defer { withExtendedLifetime(host) {} }
    let picture = try #require(Picture(await drawn(host.window)))

    func isControlFill(_ x: Int, _ y: Int) -> Bool {
      let (red, _, blue) = Picture.components(picture[x, y])
      return blue - red > 0.22
    }
    func isInk(_ x: Int, _ y: Int) -> Bool {
      let (red, green, blue) = Picture.components(picture[x, y])
      return max(red, green, blue) < 0.61
    }

    let firstBar = try #require((0..<picture.height).first { isControlFill(2, $0) })
    let controlWidth = (0..<picture.width).prefix { isControlFill($0, firstBar) }.count
    try #require(controlWidth > 12)
    let centre = controlWidth / 2
    let inkRows = (0..<picture.height).filter { y in
      isControlFill(2, y) && (0..<controlWidth).contains { isInk($0, y) }
    }
    var glyphs: [[Int]] = []
    for row in inkRows {
      if let last = glyphs.last?.last, last + 1 == row {
        glyphs[glyphs.count - 1].append(row)
      } else {
        glyphs.append([row])
      }
    }
    try #require(glyphs.count == 4, "Four glyphs occupy one column when the middle pair is stacked")

    for (rows, pointsUp) in zip(glyphs, [true, false, true, false]) {
      func meanY(_ columns: Range<Int>) throws -> Double {
        let samples = rows.flatMap { y in columns.filter { isInk($0, y) }.map { _ in y } }
        try #require(!samples.isEmpty)
        return Double(samples.reduce(0, +)) / Double(samples.count)
      }
      let tip = try meanY((centre - 1)..<(centre + 1))
      let wings = try meanY((centre - 6)..<(centre - 3))
      #expect(pointsUp ? tip < wings : tip > wings)
    }
  }

  @Test(arguments: [false, true])
  func controlsAndLineNumberFillsShareTheFileGutter(_ split: Bool) async throws {
    let patch = UnifiedPatch(
      parsing: """
        diff --git a/f b/f
        --- a/f
        +++ b/f
        @@ -3 +3 @@ line 2
        -line 3
        +low
        @@ -12345 +12345 @@ line 12344
        -line 12345
        +high

        """)
    let separators = DiffSeparators(
      before: [.init(run: 0, hidden: 2), .init(run: 1, hidden: 12_341)], reveal: { _, _ in })
    let picture = try await drawPatch(patch, separators: separators, split: split)
    let additionStart = split ? picture.width / 2 : 0

    func isControlFill(_ pixel: UInt32) -> Bool {
      let (red, _, blue) = Picture.components(pixel)
      return blue - red > 0.22
    }

    func fillBands(from start: Int, matches: (UInt32) -> Bool) -> [Range<Int>] {
      var bands: [Range<Int>] = []
      for y in 0..<picture.height where matches(picture[start + 2, y]) {
        if let last = bands.last, last.upperBound == y {
          bands[bands.count - 1] = last.lowerBound..<(y + 1)
        } else {
          bands.append(y..<(y + 1))
        }
      }
      return bands
    }

    func fillWidth(from start: Int, in rows: [Int], matches: (UInt32) -> Bool) -> Int {
      // Some pixels under a glyph remain unobscured in each column. Start inside the fill to clear the split rule.
      (start + 2..<picture.width).prefix { x in rows.contains { matches(picture[x, $0]) } }.count + 2
    }

    let removals = fillBands(from: 0, matches: Picture.isRed)
    let additions = fillBands(from: additionStart, matches: Picture.isGreen)
    try #require(removals.count == 2 && additions.count == 2)
    var previousHunkEnd = 0
    var controlWidths: [Int] = []
    for (removal, addition) in zip(removals, additions) {
      let firstChangedRow = min(removal.lowerBound, addition.lowerBound)
      try #require(previousHunkEnd < firstChangedRow)
      let control = (previousHunkEnd..<firstChangedRow).filter { isControlFill(picture[2, $0]) }
      try #require(!control.isEmpty)
      let width = fillWidth(from: 0, in: control, matches: isControlFill)
      controlWidths.append(width)
      let deletionWidth = fillWidth(from: 0, in: Array(removal), matches: Picture.isRed)
      let additionWidth = fillWidth(from: additionStart, in: Array(addition), matches: Picture.isGreen)
      #expect(abs(deletionWidth - width) <= 1)
      #expect(abs(additionWidth - width) <= 1)
      previousHunkEnd = max(removal.upperBound, addition.upperBound)
    }
    #expect(abs(controlWidths[0] - controlWidths[1]) <= 1)
  }

  @Test func unifiedRowsShowOnlyTheNumberOfTheSideTheyDraw() async throws {
    func diff(old: Int, new: Int) async throws -> Picture {
      // A context line between the removal and insertion keeps word highlighting out of the samples.
      let patch = UnifiedPatch(
        parsing: """
          diff --git a/f b/f
          --- a/f
          +++ b/f
          @@ -\(old),4 +\(new),4 @@
           head
          -remove
           middle
          +insert
           end

          """)
      return try await drawPatch(patch, separators: DiffSeparators(before: []))
    }

    let original = try await diff(old: 11, new: 16)
    let shiftedOld = try await diff(old: 81, new: 16)
    let shiftedNew = try await diff(old: 11, new: 86)
    let removals = (0..<original.height).filter { Picture.isRed(original[2, $0]) }
    let additions = (0..<original.height).filter { Picture.isGreen(original[2, $0]) }
    let firstRemoval = try #require(removals.first)
    let context = Array(0..<firstRemoval)
    try #require(!context.isEmpty && !additions.isEmpty)

    func changedColumns(in rows: [Int], when shifted: Picture) -> Set<Int> {
      Set((0..<original.width).filter { x in rows.contains { y in original[x, y] != shifted[x, y] } })
    }

    #expect(changedColumns(in: context, when: shiftedOld).isEmpty)
    #expect(changedColumns(in: additions, when: shiftedOld).isEmpty)
    #expect(changedColumns(in: removals, when: shiftedNew).isEmpty)

    // Each shift changes the tens digit from 1 to 8 in the same gutter column.
    let contextNumber = changedColumns(in: context, when: shiftedNew)
    let additionNumber = changedColumns(in: additions, when: shiftedNew)
    let removalNumber = changedColumns(in: removals, when: shiftedOld)
    #expect(!contextNumber.intersection(additionNumber).intersection(removalNumber).isEmpty)
  }

  @Test func gitBookkeepingDoesNotDrawAboveTheCode() async throws {
    let withoutIndex = try await addedLine(index: "")
    let withIndex = try await addedLine(index: "index e69de29bb..3e757656c 100644\n")
    let bounds = CGRect(x: 0, y: 0, width: withoutIndex.width, height: withoutIndex.height)
    #expect(withoutIndex.matches(withIndex, in: bounds))

    let hunkBar = withIndex.bounds { pixel in
      let (red, green, blue) = Picture.components(pixel)
      return green > 0.75 && blue - red > 0.10
    }
    #expect(hunkBar.isEmpty)
    let addition = withIndex.bounds { pixel in
      let (red, green, blue) = Picture.components(pixel)
      return green - red > 0.10 && green - blue > 0.08
    }
    #expect(!addition.isEmpty, "The changed line is visible")
  }

  private func addedLine(index: String) async throws -> Picture {
    let patch = UnifiedPatch(
      parsing: "diff --git a/f b/f\n\(index)--- a/f\n+++ b/f\n@@ -0,0 +1 @@\n+new\n")
    return try await drawPatch(patch)
  }

  private func drawPatch(_ patch: UnifiedPatch, separators: DiffSeparators? = nil, split: Bool = false) async throws
    -> Picture
  {
    let view = DiffView(patch, wrap: true, separators: separators, hasFileSummary: true, split: split)
      .environment(\.localizer, Localizer(language: "en"))
      .dynamicTypeSize(.large)
    let host = HostedView(view, side: Self.width)
    defer { withExtendedLifetime(host) {} }
    return try #require(Picture(await drawn(host.window)))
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
