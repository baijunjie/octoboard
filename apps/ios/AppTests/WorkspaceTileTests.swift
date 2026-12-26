import OctoboardClient
import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// A workspace's letter on the accent can be read over the rows it covers, on the tile as drawn: white in the light
/// appearance and black in the dark one.
@MainActor
@Suite struct WorkspaceTileTests {
  @Test(arguments: ClientSettings.Accent.allCases, [ColorScheme.light, .dark])
  func theDialogsLetterCanBeReadOnTheGradient(accent: ClientSettings.Accent, scheme: ColorScheme) throws {
    let drawn = try contrasts(
      on: WorkspaceTile(icon: nil, name: "M", side: 44, radius: 10, font: .title3.weight(.semibold), gradient: true),
      accent: accent, scheme: scheme)
    // Title3 semibold, 20 pt, is large text, whose WCAG minimum is 3:1; the light appearance's gradient falls short of
    // 4.5 at the letter's top.
    #expect(drawn.contrast >= 3, "\(drawn)")
    #expect(drawn.contrast >= drawn.otherInk, "\(drawn)")
  }

  @Test(arguments: ClientSettings.Accent.allCases, [ColorScheme.light, .dark])
  func theToolbarsLetterCanBeReadOnTheFlatAccent(accent: ClientSettings.Accent, scheme: ColorScheme) throws {
    let drawn = try contrasts(
      on: WorkspaceTile(icon: nil, name: "M", side: 28, radius: 7, font: .subheadline.weight(.semibold)),
      accent: accent, scheme: scheme)
    #expect(drawn.contrast >= 4.5, "\(drawn)")
  }

  /// Over the rows of the drawn letter, the lowest contrast with the fill beside it of its ink, white in the light
  /// appearance and black in the dark one, and of the other of the two.
  private func contrasts(
    on tile: WorkspaceTile, accent: ClientSettings.Accent, scheme: ColorScheme
  ) throws -> (contrast: Double, otherInk: Double) {
    let store = ClientSettingsStore(storage: MemoryStorage())
    store.settings.accent = accent
    store.settings.theme = scheme == .dark ? .dark : .light
    let renderer = ImageRenderer(
      content: tile.modifier(AppAppearance(settings: store.settings)).environment(\.colorScheme, scheme))
    renderer.scale = 3
    let picture = try #require(renderer.uiImage.flatMap { Picture($0) })
    let white = scheme == .light
    // The rounded corners are transparent, which reads as black ink.
    let corner = Int(tile.radius * renderer.scale)
    // Clear of the letter, and inside the corners in the letter's rows.
    let beside = 9
    // The rows with solid pixels of the expected ink: no fill that takes this ink is as light or as dark as it.
    let rows = (0..<picture.height).filter { y in
      (corner..<(picture.width - corner)).contains { x in
        let color = Picture.components(picture[x, y])
        return white
          ? min(color.red, color.green, color.blue) > 0.94 : max(color.red, color.green, color.blue) < 0.06
      }
    }
    try #require(!rows.isEmpty, "no \(white ? "white" : "black") letter")
    let fills = rows.map { Picture.components(picture[beside, $0]) }
    func lowest(white: Bool) -> Double { fills.map { contrastRatio(white: white, on: $0) }.min() ?? 0 }
    return (lowest(white: white), lowest(white: !white))
  }
}
