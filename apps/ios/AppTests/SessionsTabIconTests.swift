import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

@MainActor
@Suite struct SessionsTabIconTests {
  @Test func addingTheHandKeepsTheBubbleAndTitleInPlaceAcrossLayoutChanges() throws {
    let ordinary = try #require(LucideIcon.messageSquare.uiImage)
    let ordinaryAlignment = alignmentRect(of: ordinary)
    for inline in [false, true, false] {
      let icon = SessionsTabIcon(
        tab: .sessions, scheme: .light, accent: .blue, waiting: true, locked: false, inline: inline)
      for angle in [0, 16, -10] {
        let image = try #require(icon.frame(angle: angle, bar: nil))
        let picture = try #require(Picture(image))
        let alignment = alignmentRect(of: image)
        let bubble = picture.bounds(where: Picture.isBlue)
        let hand = picture.bounds { pixel in
          let color = Picture.components(pixel)
          return color.red - color.blue > 0.15
        }
        let layout = inline ? "Inline" : "Stacked"
        try #require(!bubble.isEmpty && !hand.isEmpty, "\(layout), \(angle)°")
        #expect(alignment.size == ordinaryAlignment.size, "\(layout), \(angle)°")
        #expect(abs(bubble.midX / image.scale - alignment.midX) <= 1, "\(layout), \(angle)°")
        #expect(hand.minX > 0 && hand.maxX < CGFloat(picture.width), "\(layout), \(angle)°")
        #expect(hand.minY > 0 && hand.maxY < CGFloat(picture.height), "\(layout), \(angle)°")
        if inline {
          #expect(image.size.width == ordinary.size.width, "The inline image and ordinary icon need the same slot")
        } else {
          #expect(hand.maxX / image.scale > alignment.maxX, "The stacked hand reaches past the aligned bubble")
        }
      }
    }
  }

  private func alignmentRect(of image: UIImage) -> CGRect {
    CGRect(origin: .zero, size: image.size).inset(by: image.alignmentRectInsets)
  }
}
