import Foundation
import OctoboardClient
import OctoboardProtocol
import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

@MainActor
@Suite struct WorkspaceAvatarTests {
  @Test func savedImageFillsTheTileAndFollowsTheWorkspace() throws {
    var work = try workspace("work")
    let initial = try render(work)
    work.icon = try icon(.blue, wide: true)
    let blue = try render(work)
    #expect(blue != initial)

    // The wide image's red side bars must be cropped away, not squeezed into the tile.
    var home = try workspace("home")
    home.icon = try icon(.blue)
    #expect(try render(home) == blue)
    work.icon = try icon(.green)
    let green = try render(work)
    #expect(green != blue)
    #expect(green != initial)
    #expect(try render(home) == blue)
    #expect(try render(home, badge: .count(3)) != blue)

    work.icon = nil
    #expect(try render(work) == initial)
    work.icon = "data:image/png;base64,AA=="
    #expect(try render(work) == initial)
    work.icon = "data:image/png;base64,!"
    #expect(try render(work) == initial)
  }

  @Test func savedImageKeepsItsTransparentCenterAndOriginalColor() throws {
    var work = try workspace("work")
    work.icon = try icon(.blue, clearCenter: true)
    let data = try render(work)
    let image = try #require(UIImage(data: data)?.cgImage)
    let context = try #require(
      CGContext(
        data: nil, width: 28, height: 28, bitsPerComponent: 8, bytesPerRow: 112,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(image, in: CGRect(x: 0, y: 0, width: 28, height: 28))
    let pixels = try #require(context.data).assumingMemoryBound(to: UInt8.self)
    #expect(pixels[(14 * 28 + 14) * 4 + 3] == 0)
    let edge = (14 * 28 + 4) * 4
    #expect(Array(UnsafeBufferPointer(start: pixels + edge, count: 4)) == [0, 0, 255, 255])
  }

  @Test func theBadgeHangsOverTheTrailingCornerInEitherDirection() async throws {
    let left = try await badge(.leftToRight)
    let right = try await badge(.rightToLeft)
    // The tile takes 16 to 44 of the 60 points. The badge reaches 6 points past it, and its white ring is 1.5 wide.
    #expect((47...50).contains(left.upperBound))
    #expect((10...13).contains(right.lowerBound))
    #expect(right.count == left.count)
  }

  /// The columns the waiting badge's orange takes in a window 60 points wide, with the avatar in its middle.
  private func badge(_ direction: LayoutDirection) async throws -> ClosedRange<Int> {
    let host = HostedView(
      WorkspaceAvatar(workspace: try workspace("work"), badge: .waiting).environment(\.layoutDirection, direction),
      side: 60)
    // The window is hidden once its host is gone.
    defer { withExtendedLifetime(host) {} }
    let image = try #require(await drawn(host.window).cgImage)
    var pixels = [UInt8](repeating: 0, count: 60 * 60 * 4)
    let context = try #require(
      CGContext(
        data: &pixels, width: 60, height: 60, bitsPerComponent: 8, bytesPerRow: 240,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(image, in: CGRect(x: 0, y: 0, width: 60, height: 60))
    let columns = (0..<60).filter { x in
      (0..<60).contains { y in
        let at = (y * 60 + x) * 4
        return pixels[at] > 200 && (100...190).contains(pixels[at + 1]) && pixels[at + 2] < 80
      }
    }
    return try #require(columns.first)...(try #require(columns.last))
  }

  private func workspace(_ id: String) throws -> ControlOutput.Workspace {
    let fields = ProtocolFixtures.workspace(id: id, name: "Example")
    return try JSONDecoder().decode(ControlOutput.Workspace.self, from: Data(ProtocolFixtures.frame(fields).utf8))
  }

  private func icon(_ color: UIColor, wide: Bool = false, clearCenter: Bool = false) throws -> String {
    let size = CGSize(width: wide ? 112 : 28, height: 28)
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    let data = UIGraphicsImageRenderer(size: size, format: format).pngData { context in
      UIColor.red.setFill()
      context.fill(CGRect(origin: .zero, size: size))
      color.setFill()
      context.fill(CGRect(origin: .zero, size: size).insetBy(dx: wide ? 28 : 0, dy: 0))
      if clearCenter { context.cgContext.clear(CGRect(x: 8, y: 8, width: 12, height: 12)) }
    }
    return try #require(WorkspaceForm.avatarURL(png: data))
  }

  private func render(_ workspace: ControlOutput.Workspace, badge: WorkspaceBadge? = nil) throws -> Data {
    let renderer = ImageRenderer(content: WorkspaceAvatar(workspace: workspace, badge: badge))
    let image = try #require(renderer.uiImage)
    #expect(image.size == CGSize(width: 28, height: 28))
    return try #require(image.pngData())
  }
}
