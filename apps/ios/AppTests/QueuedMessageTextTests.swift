import OctoboardClient
import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

@MainActor
@Suite struct QueuedMessageTextTests {
  @Test(arguments: [DynamicTypeSize.large, .accessibility2], [Font.TextStyle.callout, .body])
  func attachmentIconsAlignWithFilenames(size: DynamicTypeSize, style: Font.TextStyle) throws {
    let attachments: [MessageSegments.Shown] = [.image(name: "IMAGE.PNG"), .file(name: "INVOICE.PDF")]
    for attachment in attachments {
      let renderer = ImageRenderer(
        content: QueuedMessageText(pieces: [attachment], command: false, style: style)
          .environment(\.dynamicTypeSize, size)
          .environment(\.layoutDirection, .leftToRight)
          .environment(\.colorScheme, .light)
          .accentColor(.blue)
      )
      renderer.scale = 3
      let image = try #require(renderer.uiImage)
      let picture = try #require(Picture(image))
      let ink = (0..<picture.width).filter { x in
        (0..<picture.height).contains { Picture.isBlue(picture[x, $0]) }
      }
      let start = try #require(ink.first)
      // Both glyphs have continuous strokes across their width. The first gap separates the glyph from the name.
      let gap = try #require(ink.indices.dropFirst().first { ink[$0] > ink[$0 - 1] + 1 })
      // The glyph spans more than the filename's leading "I", even at the tested accessibility size.
      #expect(CGFloat(ink[gap - 1] - start + 1) / renderer.scale > 8, "\(attachment)")
      let icon = try inkCenter(picture, columns: start..<ink[gap])
      let name = try inkCenter(picture, columns: ink[gap]..<picture.width)
      #expect(abs(icon - name) / renderer.scale <= 2, "\(attachment)")
    }
  }

  private func inkCenter(_ picture: Picture, columns: Range<Int>) throws -> CGFloat {
    let rows = (0..<picture.height).filter { y in
      columns.contains { Picture.isBlue(picture[$0, y]) }
    }
    return (CGFloat(try #require(rows.first)) + CGFloat(try #require(rows.last))) / 2
  }
}
