import OctoboardClient
import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// The tag of a `BadgedTitle` follows the title's last word like a word of its own, whole, and the title keeps the full
/// width: read from the text's own layout, at the widths and sizes a form's row has.
@MainActor
@Suite struct BadgedTitleTests {
  private static let long = "先合并到本地集成分支，等全部检查通过后再推送"
  /// The Recommended badge in each interface language, so that every script's line breaking is met.
  nonisolated private static let badges = [
    "Recommended", "推荐", "推薦", "おすすめ", "추천", "แนะนำ", "सुझाया गया", "موصى به", "Đề xuất", "Рекомендуется",
    "Direkomendasikan", "Önerilen", "Empfohlen", "Recommandée", "Recomendada", "Consigliata",
  ]

  @Test func aShortTitleKeepsItsTagOnItsLine() throws {
    let lines = try lines("暂不处理", badge: "推荐", width: 300)
    try #require(lines.count == 1)
    let tag = try #require(lines[0].tag)
    let title = try #require(lines[0].title)
    #expect(tag.minX > title.maxX)
    #expect(tag.minX - title.maxX < 12)
  }

  @Test(arguments: [DynamicTypeSize.large, .xxxLarge, .accessibility5])
  func aWrappedTitleFillsItsLinesAndTheTagFollowsItsLastWord(size: DynamicTypeSize) throws {
    // As wide as the title needs for a line and a half, so its last line has room for the tag.
    let whole = try #require(try lines(Self.long, badge: "推荐", width: 10_000, size: size).first?.title).width
    let width = (whole / 1.5).rounded(.up)
    let lines = try lines(Self.long, badge: "推荐", width: width, size: size)
    try #require(lines.count == 2)
    #expect(lines[0].tag == nil)
    let first = try #require(lines[0].title)
    let last = try #require(lines[1].title)
    let tag = try #require(lines[1].tag)
    // No column is kept beside the first line: what is left of it is narrower than the tag.
    #expect(width - first.width < tag.width)
    #expect(tag.minX > last.maxX)
    #expect(tag.maxX <= width + 0.5)
  }

  @Test func aTagWithoutRoomMovesWholeToTheNextLinesStart() throws {
    let title = BadgedTitle(title: Self.long, badge: "推荐")
    let wide = try #require(try lines(of: title, width: 10_000).first)
    let whole = try #require(wide.title).width
    let lines = try lines(of: title, width: whole + 20)
    try #require(lines.count == 2)
    #expect(lines[0].tag == nil)
    #expect(abs(try #require(lines[0].title).width - whole) < 0.5)
    #expect(lines[1].title == nil)
    let tag = try #require(lines[1].tag)
    #expect(abs(tag.minX) < 1)
    #expect(abs(tag.width - (try #require(wide.tag)).width) < 0.5)
  }

  @Test(arguments: badges)
  func theTagNeverBreaks(badge: String) throws {
    let tag = try #require(try lines("A", badge: badge, width: 10_000).first?.tag).width
    var width = max(tag.rounded(.up) + 1, 120)
    while width < 420 {
      for title in [Self.long, "Merge into the local integration branch first"] {
        let tags = try lines(title, badge: badge, width: width).compactMap(\.tag)
        #expect(tags.count == 1, "\(title) at \(width)")
        #expect(abs((tags.first?.width ?? 0) - tag) < 0.5, "\(title) at \(width)")
      }
      width += 23
    }
  }

  @Test(arguments: badges + ["This machine only"], [DynamicTypeSize.xSmall, .large, .accessibility5])
  func theWidthAskedForIsTheTags(badge: String, size: DynamicTypeSize) throws {
    let tag = try #require(try lines("A", badge: badge, width: 10_000, size: size).first?.tag).width
    let asked = BadgedTitle.width(of: badge, at: size) + 2 * SoftBadge.compactPadding
    #expect(asked >= tag)
    #expect(asked < tag + 3)
  }

  @Test func itsIdealSizeIsOneLine() throws {
    let title = BadgedTitle(title: "Check the types of every package", badge: "Recommended").fixedSize()
    let layouts = try layouts(of: title, width: 100, size: .large, direction: .leftToRight)
    #expect(layouts.map(\.count) == [1])
  }

  /// The lines a tag wider than its row is written on, at the largest size and the widths rows have there.
  @Test(
    arguments: [
      ("Recommended", 270, ["Recommended"]), ("Recommended", 130, ["Recommended"]),
      ("This machine only", 320, ["This machine", "only"]),
    ] as [(String, CGFloat, [String])])
  func aTagWiderThanTheLineKeepsItsWordsWhole(badge: String, width: CGFloat, expected: [String]) throws {
    let size = DynamicTypeSize.accessibility5
    try #require(BadgedTitle.width(of: badge, at: size) + 2 * SoftBadge.compactPadding > width)
    let texts = try shown("Daily", badge: badge, width: width, size: size)
    try #require(texts.count == 2)
    #expect(!texts.joined().joined().contains { $0[BadgePart.self] != nil })
    let lines = Array(texts[1])
    try #require(lines.count == expected.count)
    for (line, words) in zip(lines, expected) {
      let drawn = line.typographicBounds.rect.width
      #expect(drawn <= width)
      // Shrunk only where one word is wider than the row.
      let whole = BadgedTitle.width(of: words, at: size)
      #expect(whole > width ? drawn > width * 0.8 : abs(drawn - whole) < BadgedTitle.width(of: " ", at: size) + 2)
    }
    // Every letter is there, not cut short with an ellipsis.
    if expected == [badge] { #expect(lines[0].reduce(0) { $0 + $1.count } == badge.count) }
    // With room for the capsule it stays in the title's text.
    #expect(try shown("Daily", badge: badge, width: 400, size: size).count == 1)
  }

  @Test(arguments: ["Daily", "يوميًا"], ["Recommended", "موصى به", "git"])
  func theTagFollowsInTheInterfacesDirection(title: String, badge: String) throws {
    let leftToRight = try #require(try lines(title, badge: badge, width: 300).first)
    #expect(try #require(leftToRight.tag).minX > #require(leftToRight.title).maxX)
    let rightToLeft = try #require(try lines(title, badge: badge, width: 300, direction: .rightToLeft).first)
    #expect(try #require(rightToLeft.tag).maxX < #require(rightToLeft.title).minX)
  }

  @Test(arguments: [DynamicTypeSize.large, .accessibility5])
  func theCapsuleIsSoftBadgesCentredOnItsLine(size: DynamicTypeSize) throws {
    let line = try #require(try lines("暂不处理", badge: "推荐", width: 10_000, size: size).first)
    let tag = try #require(line.tag)
    #expect(abs(tag.midY - line.bounds.midY) < 0.5)
    let badge = UIHostingController(rootView: SoftBadge("推荐", tint: .accentColor).dynamicTypeSize(size))
      .sizeThatFits(in: CGSize(width: 10_000, height: 10_000))
    #expect(abs(tag.width - badge.width) <= 1)
    #expect(abs(tag.height - badge.height) <= 1)
  }

  @Test(
    arguments: [(nil, .light), (nil, .dark), (.purple, .light), (.purple, .dark)] as [(Color?, ColorScheme)],
    [LayoutDirection.leftToRight, .rightToLeft])
  func theCapsuleIsDrawnAsSoftBadgeDrawsIt(look: (Color?, ColorScheme), direction: LayoutDirection) throws {
    let (tint, scheme) = look
    let tag = try #require(try lines("Daily", badge: "git", width: 200, direction: direction).first?.tag)
    // At the left in either direction, where the layout's places are counted from.
    let title = BadgedTitle(title: "Daily", badge: "git", tint: tint)
      .frame(width: 200, alignment: direction == .rightToLeft ? .trailing : .leading)
      .environment(\.layoutDirection, direction)
    let badge = SoftBadge("git", tint: tint)
    let backdrop = scheme == .dark ? Color.black : .white
    // On the capsule's outline at its leading end, and in its padding.
    for inset in [0.25, 3] as [CGFloat] {
      let drawn = try color(of: title, at: CGPoint(x: tag.minX + inset, y: tag.midY), scheme)
      let expected = try color(of: badge, at: CGPoint(x: inset, y: tag.height / 2), scheme)
      #expect(zip(drawn, expected).allSatisfy { abs(Int($0) - Int($1)) <= 12 }, "\(drawn) against \(expected)")
      if inset < 1 || tint != nil {
        #expect(try drawn != color(of: backdrop.frame(width: 10, height: 10), at: CGPoint(x: 5, y: 5), scheme))
      }
    }
  }

  /// A title drawn with its Markdown wraps with its tag after its last word, as a plain one does.
  @Test(arguments: [DynamicTypeSize.large, .accessibility5], [LayoutDirection.leftToRight, .rightToLeft])
  func theTagFollowsAStyledTitlesLastWord(size: DynamicTypeSize, direction: LayoutDirection) throws {
    for markdown in ["先合并到**本地集成分支**，再运行 `pnpm test`", "ادمج الفرع **المحلي** ثم شغّل ~~كل~~ *الاختبارات*"] {
      let title = TextMarkdown.styled(markdown)
      #expect(!String(title.characters).contains(where: "*`~".contains))
      let whole = try #require(
        try lines(title, badge: "推荐", width: 10_000, size: size, direction: direction).first?.title
      ).width
      let lines = try lines(title, badge: "推荐", width: (whole / 1.4).rounded(.up), size: size, direction: direction)
      try #require(lines.count > 1)
      #expect(lines.dropLast().allSatisfy { $0.tag == nil })
      let last = try #require(lines.last)
      let tag = try #require(last.tag)
      // With no room left beside the last word, the tag has the next line to itself.
      if let title = last.title {
        #expect(direction == .rightToLeft ? tag.maxX < title.minX : tag.minX > title.maxX)
      }
    }
  }

  private func color(of view: some View, at point: CGPoint, _ scheme: ColorScheme) throws -> [UInt8] {
    let renderer = ImageRenderer(
      content: view.background(scheme == .dark ? Color.black : .white).environment(\.colorScheme, scheme))
    // Fine enough for a pixel to lie wholly within the outline wherever the capsule starts.
    let scale: CGFloat = 16
    renderer.scale = scale
    let place = CGRect(
      x: (point.x * scale).rounded(.down), y: (point.y * scale).rounded(.down), width: 1, height: 1)
    let source = try #require(renderer.cgImage?.cropping(to: place))
    var bytes = [UInt8](repeating: 0, count: 4)
    let context = try #require(
      CGContext(
        data: &bytes, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(source, in: CGRect(x: 0, y: 0, width: 1, height: 1))
    return bytes
  }

  // MARK: Reading the layout

  private struct Line {
    var bounds: CGRect
    /// The title's extent, nil where the line has none of it.
    var title: CGRect?
    var tag: CGRect?
  }

  private final class Box {
    var layouts: [Text.Layout] = []

    func hold(_ layouts: Text.LayoutKey.Value) -> Color {
      self.layouts = layouts.map(\.layout)
      return .clear
    }
  }

  /// The texts a `BadgedTitle` of a width draws: one, or the title and the tag under it.
  private func shown(_ title: String, badge: String, width: CGFloat, size: DynamicTypeSize) throws -> [Text.Layout] {
    try layouts(of: BadgedTitle(title: title, badge: badge), width: width, size: size, direction: .leftToRight)
  }

  private func layouts(
    of view: some View, width: CGFloat, size: DynamicTypeSize, direction: LayoutDirection
  ) throws -> [Text.Layout] {
    let box = Box()
    let view =
      view
      .fixedSize(horizontal: false, vertical: true)
      .overlayPreferenceValue(Text.LayoutKey.self) { box.hold($0) }
      .frame(width: width, alignment: .leading)
      .dynamicTypeSize(size)
      .environment(\.layoutDirection, direction)
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: width, height: 3000))
    window.rootViewController = UIHostingController(rootView: view)
    window.isHidden = false
    window.layoutIfNeeded()
    defer { window.isHidden = true }
    return box.layouts
  }

  private func lines(
    _ title: String, badge: String, width: CGFloat, size: DynamicTypeSize = .large,
    direction: LayoutDirection = .leftToRight
  ) throws -> [Line] {
    try lines(AttributedString(title), badge: badge, width: width, size: size, direction: direction)
  }

  private func lines(
    _ title: AttributedString, badge: String, width: CGFloat, size: DynamicTypeSize = .large,
    direction: LayoutDirection = .leftToRight
  ) throws -> [Line] {
    let text = BadgedTitle.text(title, badge: badge, tint: .accentColor, direction: direction)
    return try lines(of: text, width: width, size: size, direction: direction)
  }

  private func lines(
    of view: some View, width: CGFloat, size: DynamicTypeSize = .large, direction: LayoutDirection = .leftToRight
  ) throws -> [Line] {
    let layouts = try layouts(of: view, width: width, size: size, direction: direction)
    let height = BadgedTitle.capsuleHeight(at: size)
    return layouts.flatMap { $0 }.map { line in
      let title = line.filter { $0[BadgePart.self] == nil }.reduce(CGRect.null) { $0.union($1.typographicBounds.rect) }
      return Line(
        bounds: line.typographicBounds.rect, title: title.isNull ? nil : title,
        tag: BadgeCapsule(on: line, height: height)?.frame)
    }
  }
}
