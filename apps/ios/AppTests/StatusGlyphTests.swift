import OctoboardClient
import Testing
import UIKit

@testable import OctoboardFeatures

/// The status glyphs the generator takes from the desktop window (`StatusGlyphs.json` and the asset catalog's
/// `StatusGlyph/`): `StatusGlyph` draws nothing where they are missing, so the app's bundle must hold all of them.
@Suite struct StatusGlyphTests {
  @Test func theBundleHoldsAReadableDescription() throws {
    let description = try StatusGlyphDescription.load(from: .main)
    #expect(description != nil)
    #expect(StatusGlyphDescription.bundled != nil)
  }

  @Test func everySemanticForegroundHasBothAppearances() throws {
    for foreground in SemanticForeground.allCases {
      let color = try #require(UIColor(named: foreground.assetName), "\(foreground)")
      let light = color.resolvedColor(with: UITraitCollection(userInterfaceStyle: .light))
      let dark = color.resolvedColor(with: UITraitCollection(userInterfaceStyle: .dark))
      #expect(light != dark, "\(foreground)")
    }
  }

  @Test func everyStatusHasAGlyphAtBothSizesWithItsImagesColoursAndMotions() throws {
    let description = try #require(try StatusGlyphDescription.load(from: .main))
    for small in [false, true] {
      for status in ShownStatus.allCases {
        let glyph = try #require(description.glyph(status, small: small), "\(status) small: \(small)")
        #expect(!glyph.layers.isEmpty, "\(status)")
        for layer in glyph.layers {
          #expect(UIColor(named: "StatusGlyph/\(layer.tone)") != nil, "\(status): \(layer.tone)")
          if let image = layer.image {
            #expect(UIImage(named: "StatusGlyph/\(image)") != nil, "\(status): \(image)")
          } else {
            #expect(layer.circle != nil, "\(status)")
          }
          if let motion = layer.motion {
            #expect(description.motions[motion] != nil, "\(status): \(motion)")
          }
        }
      }
    }
  }
}
