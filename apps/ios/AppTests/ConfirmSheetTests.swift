import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// The navigation bar leaves the destructive role uncolored, so the sheet tints its confirming button itself.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct ConfirmSheetTests {
  @Test(arguments: [ColorScheme.light, .dark])
  func onlyADestructiveButtonThatCanBeUsedIsRed(_ scheme: ColorScheme) async throws {
    #expect(try await barShowsRed(destructive: true, holding: false, scheme))
    #expect(try await !barShowsRed(destructive: true, holding: true, scheme))
    #expect(try await !barShowsRed(destructive: false, holding: false, scheme))
  }

  private func barShowsRed(destructive: Bool, holding: Bool, _ scheme: ColorScheme) async throws -> Bool {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    window.rootViewController = UIHostingController(
      rootView: ConfirmSheet(
        title: "Title", subject: "Subject", confirmLabel: "Remove", destructive: destructive, holding: holding,
        extra: { EmptyView() }, onConfirm: { false }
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
