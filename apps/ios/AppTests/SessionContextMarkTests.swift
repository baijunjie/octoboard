import OctoboardClient
import OctoboardProtocol
import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// The words and the room of a session row's context ring.
@MainActor
@Suite struct SessionContextMarkTests {
  private func usage(_ tokens: Int, window: Int? = nil, percent: Int? = nil) throws -> SessionContextUsage {
    try #require(SessionContextUsage(.init(tokens: tokens, window: window, usedPercent: percent)))
  }

  /// The text without the marks that keep each value's own direction.
  private func plain(_ text: String?) -> String? {
    text.map { String($0.unicodeScalars.filter { !(0x2066...0x2069).contains($0.value) }) }
  }

  @Test func theDetailsHoldCompactNumbersAndTheNameExactOnes() throws {
    let l = Localizer(language: "en")
    let wording = SessionContextWording(try usage(190_123, window: 475_000, percent: 40), l)
    #expect(plain(wording.amount) == "190.1K / 475K")
    #expect(wording.used == l.shared("session.context.used", "40%"))
    #expect(wording.left == l.shared("session.context.left", "284.9K"))
    for value in ["190,123", "475,000", "40%", "284,877"] { #expect(wording.details.contains(value)) }
  }

  @Test func withoutAWindowOnlyTheSizeIsSaid() throws {
    let wording = SessionContextWording(try usage(57_300), Localizer(language: "en"))
    #expect(wording.amount == "57.3K")
    #expect(wording.used == nil)
    #expect(wording.left == nil)
    #expect(wording.details.contains("57,300"))
  }

  @Test func theNumbersTakeTheLanguagesCompactForm() throws {
    let l = Localizer(language: "zh-CN")
    let wording = SessionContextWording(try usage(248_000, window: 1_000_000, percent: 25), l)
    #expect(plain(wording.amount) == "24.8万 / 100万")
    #expect(wording.used == l.shared("session.context.used", "25%"))
    #expect(wording.left == l.shared("session.context.left", "75.2万"))
  }

  @Test func theSizeStaysBeforeTheLimitInARightToLeftLanguage() throws {
    let l = Localizer(language: "ar")
    let amount = SessionContextWording(try usage(248_000, window: 1_000_000, percent: 25), l).amount
    #expect(plain(amount) == "248\u{A0}ألف / 1\u{A0}مليون")
    #expect(amount.hasPrefix("\u{2066}") && amount.hasSuffix("\u{2069}"))
    // Some systems isolate the numbers once more.
    #expect(amount.contains(l.isolated("248\u{A0}ألف")))
    #expect(amount.contains(l.isolated("1\u{A0}مليون")))
  }

  @Test(arguments: [
    "ar", "de", "es", "fr", "hi", "id", "it", "ja", "ko", "pt", "ru", "th", "tr", "vi", "zh-CN", "zh-TW",
  ])
  func everyLanguageWordsTheDetails(language: String) throws {
    let usage = try usage(190_123, window: 475_000, percent: 40)
    let wording = SessionContextWording(usage, Localizer(language: language))
    let english = SessionContextWording(usage, Localizer(language: "en"))
    #expect(wording.title != english.title)
    #expect(wording.used != english.used)
    #expect(wording.left != english.left)
    #expect(!wording.details.contains("session.context"))
    #expect(!wording.details.contains("$@"))
  }

  /// The details take their own width where there is room and give way on a narrower or lower screen.
  @Test func theDetailsShrinkToTheScreen() throws {
    let usage = try usage(190_123, window: 475_000, percent: 40)
    let details = SessionContextDetails(usage: usage, wording: SessionContextWording(usage, Localizer(language: "de")))
    func size(_ type: DynamicTypeSize, in room: CGSize) -> CGSize {
      UIHostingController(rootView: details.dynamicTypeSize(type)).sizeThatFits(in: room)
    }
    let ample = CGSize(width: 1_000, height: 2_000)
    #expect(abs(size(.large, in: ample).width - 270) < 0.5)
    #expect(abs(size(.accessibility5, in: ample).width - 320) < 0.5)
    #expect(size(.accessibility5, in: CGSize(width: 300, height: 2_000)).width <= 300.5)
    #expect(size(.accessibility5, in: CGSize(width: 300, height: 120)).height <= 120.5)
  }

  /// The trailing inset and decorative marks can share space with the ring. The title needs its own tap area.
  @Test(arguments: [DynamicTypeSize.large, .accessibility5])
  func theRingReservesItsLeadingMarginBesideTheTitle(type: DynamicTypeSize) throws {
    func size(_ view: some View) -> CGSize {
      UIHostingController(rootView: view.dynamicTypeSize(type))
        .sizeThatFits(in: CGSize(width: 1_000, height: 1_000))
    }
    let usage = try usage(100_000, window: 200_000, percent: 50)
    let besideMark = size(SessionContextMark(session: "s1", usage: usage, hasRoomBefore: true))
    let besideTitle = size(SessionContextMark(session: "s1", usage: usage, hasRoomBefore: false))
    let column = size(Column()).width
    let leadingMargin = max(0, (44 - column) / 2)
    #expect(abs(besideMark.width - column) < 0.5)
    #expect(abs(besideTitle.width - (column + leadingMargin)) < 0.5)
    #expect(besideMark.height >= 44)
    #expect(besideTitle.height >= 44)
  }

  /// A size without a window is told from an unused window's track by its dashes, not by color alone.
  @Test func onlyARingWithoutAWindowIsDashed() throws {
    #expect(try gaps(in: usage(57_300)) == 8)
    #expect(try gaps(in: usage(1_000, window: 200_000, percent: 0)) == 0)
    #expect(try gaps(in: usage(100_000, window: 200_000, percent: 50)) == 0)
  }

  /// How many times the ring's line breaks, going once around it.
  private func gaps(in usage: SessionContextUsage) throws -> Int {
    let side = 160
    let renderer = ImageRenderer(
      content: SessionContextRing(usage: usage, side: CGFloat(side)).frame(width: CGFloat(side), height: CGFloat(side)))
    let image = try #require(renderer.cgImage)
    var pixels = [UInt8](repeating: 0, count: side * side * 4)
    let context = try #require(
      CGContext(
        data: &pixels, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(image, in: CGRect(x: 0, y: 0, width: side, height: side))
    let drawn = (0..<720).map { step in
      let angle = Double(step) * .pi / 360
      let x = Int(80 + 70 * cos(angle)), y = Int(80 + 70 * sin(angle))
      return pixels[(y * side + x) * 4 + 3] > 40
    }
    return drawn.indices.count { drawn[$0] && !drawn[($0 + 1) % drawn.count] }
  }

  private struct Column: View {
    private(set) var columns = SidebarIconColumns()

    var body: some View { Color.clear.frame(width: columns.width, height: 1) }
  }
}
