import OctoboardClient
import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

@MainActor
@Suite(.timeLimit(.minutes(1))) struct ConfirmSheetTests {
  /// The navigation bar leaves the destructive role uncolored, so the sheet tints its confirming button itself.
  @Test(arguments: [ColorScheme.light, .dark])
  func onlyADestructiveButtonThatCanBeUsedIsRed(_ scheme: ColorScheme) async throws {
    #expect(try await barShowsRed(destructive: true, holding: false, scheme))
    #expect(try await !barShowsRed(destructive: true, holding: true, scheme))
    #expect(try await !barShowsRed(destructive: false, holding: false, scheme))
  }

  @Test func onlyTheWholeSessionNameHasABacking() throws {
    let localizer = Localizer(language: "en")
    let prefix = "The session "
    let parts = ["Launch preview", "Example project"]
    let name = parts.map(localizer.isolated).joined(separator: " | ")
    let visibleName = parts.joined(separator: " | ")
    let suffix = " will be archived."
    let picture = try backing(of: prefix + localizer.isolated(name) + suffix)
    let plain = try backing(of: prefix + visibleName + suffix)
    let ruler = String(repeating: "M", count: visibleName.count)

    #expect(plain.ink.isEmpty)
    let advance = CGFloat(try backing(of: ruler).width) / CGFloat(ruler.count)
    // Probe inside each end of the reference and halfway through the prose on either side.
    let nameColumns = [
      CGFloat(prefix.count + 2) * advance,
      CGFloat(prefix.count + visibleName.count - 2) * advance,
    ]
    try #require(!picture.ink.isEmpty)
    for x in nameColumns {
      #expect(picture.ink.minX < x && x < picture.ink.maxX)
      let column = CGRect(x: x.rounded(.down), y: 0, width: 1, height: CGFloat(picture.height))
      #expect(picture.count(in: column, where: { $0 != picture[0, 0] }) > 0)
    }
    #expect(picture.ink.minX > advance * CGFloat(prefix.count) / 2)
    #expect(picture.ink.maxX < CGFloat(picture.width) - advance * CGFloat(suffix.count) / 2)
  }

  @Test func distinctNamesLeaveTheWordsBetweenThemUnpainted() throws {
    let localizer = Localizer(language: "en")
    let prefix = "Run "
    let first = "Deploy"
    let between = " after the completion of "
    let second = "Review"
    let picture = try backing(of: prefix + localizer.isolated(first) + between + localizer.isolated(second) + ".")
    let visible = prefix + first + between + second + "."
    let ruler = String(repeating: "M", count: visible.count)
    let advance = CGFloat(try backing(of: ruler).width) / CGFloat(ruler.count)
    func painted(at character: Int) -> Bool {
      let x = (CGFloat(character) * advance).rounded(.down)
      let column = CGRect(x: x, y: 0, width: 1, height: CGFloat(picture.height))
      return picture.count(in: column, where: { $0 != picture[0, 0] }) > 0
    }

    #expect(painted(at: prefix.count + first.count / 2))
    #expect(!painted(at: prefix.count + first.count + between.count / 2))
    #expect(painted(at: prefix.count + first.count + between.count + second.count / 2))
  }

  @Test func aLongNameKeepsItsBackingAcrossLines() throws {
    let name = Localizer(language: "en").isolated("Prepare the local preview before reopening the session")
    let picture = try backing(of: "The session \(name) will be archived.", width: 165)
    #expect(paintedRows(in: picture).count > 1)
  }

  @Test func anIntroductionAlignsItsOptionalDetailUnderTheSummary() throws {
    func introduction(detail: String?) throws -> Picture {
      let renderer = ImageRenderer(
        content: SheetIntroduction(detail: detail) {
          Text(verbatim: "Memory in use")
        }
        .frame(width: 280, alignment: .leading)
        .background(.white)
        .environment(\.colorScheme, .light)
        .environment(\.layoutDirection, .leftToRight)
        .dynamicTypeSize(.large))
      let image = try #require(renderer.uiImage)
      return try #require(Picture(image))
    }

    let summary = try introduction(detail: nil)
    let both = try introduction(detail: "Manage the processes from their panels.")
    #expect(paintedRows(in: summary).count == 1)
    #expect(summary.height < both.height)

    let rows = paintedRows(in: both)
    try #require(rows.count == 2)
    let starts = try rows.map { band in
      try #require((0..<both.width).first { x in band.contains { both[x, $0] != both[both.width - 1, 0] } })
    }
    // The two fonts have slightly different side bearings for the same first glyph.
    #expect(abs(starts[0] - starts[1]) <= 2)
  }

  private func paintedRows(in picture: Picture) -> [Range<Int>] {
    let background = picture[picture.width - 1, 0]
    return (0..<picture.height).split { y in
      (0..<picture.width).allSatisfy { picture[$0, y] == background }
    }
  }

  /// Hide the glyphs to measure the backing itself without pinning down its shade, padding or corner radius.
  private func backing(of text: String, width: CGFloat? = nil) throws -> Picture {
    let renderer = ImageRenderer(
      content: ConfirmationSubject(text: text)
        .font(.system(size: 16, design: .monospaced))
        .foregroundStyle(Color.clear)
        .fixedSize(horizontal: width == nil, vertical: true)
        .frame(width: width, alignment: .leading)
        .background(.white)
        .environment(\.colorScheme, .light)
        .environment(\.layoutDirection, .leftToRight))
    renderer.scale = 2
    let image = try #require(renderer.uiImage)
    return try #require(Picture(image))
  }

  private func barShowsRed(destructive: Bool, holding: Bool, _ scheme: ColorScheme) async throws -> Bool {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    let client = ConnectedDevices().add(id: "d", name: "Mac", link: ScriptedLink(deviceID: "d"))
    window.rootViewController = UIHostingController(
      rootView: ConfirmSheet(
        title: "Title", subject: "Subject", confirmLabel: "Remove", destructive: destructive, holding: holding,
        client: client, extra: { EmptyView() }, onConfirm: { false }
      ).environment(\.colorScheme, scheme))
    window.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
    window.isHidden = false
    defer { window.isHidden = true }
    let view = try #require(window.rootViewController?.view)
    // The bar comes up faded in: read once it has settled.
    var last: [UInt8] = []
    for _ in 0..<50 {
      let image = try #require(await drawn(view).cgImage)
      let bar = try #require(
        image.cropping(to: CGRect(x: 0, y: 0, width: image.width, height: Int(view.safeAreaInsets.top) + 60)))
      let bytes = try rgba(bar)
      if bytes == last { break }
      last = bytes
      try await Task.sleep(for: .milliseconds(100))
    }
    return stride(from: 0, to: last.count, by: 4).contains { (index: Int) -> Bool in
      let (red, green, blue) = (last[index], last[index + 1], last[index + 2])
      return red > 180 && green < 110 && blue < 110
    }
  }

  private func rgba(_ image: CGImage) throws -> [UInt8] {
    var bytes = [UInt8](repeating: 0, count: image.width * image.height * 4)
    let done = bytes.withUnsafeMutableBytes { buffer in
      guard
        let context = CGContext(
          data: buffer.baseAddress, width: image.width, height: image.height, bitsPerComponent: 8,
          bytesPerRow: image.width * 4, space: CGColorSpaceCreateDeviceRGB(),
          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
      else { return false }
      context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
      return true
    }
    try #require(done)
    return bytes
  }
}
