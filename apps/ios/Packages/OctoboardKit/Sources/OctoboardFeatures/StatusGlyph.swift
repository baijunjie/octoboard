import Foundation
import OctoboardClient
import SwiftUI

/// A session status glyph ("Status glyphs" in `docs/product/session-statuses.md`), drawn from the desktop window's own:
/// the generator renders the window's `StatusIcon` for each status and writes its drawings into the asset catalog
/// (`StatusGlyph/<image>`, `StatusGlyph/<colour token>`) and how they are layered and moved into `StatusGlyphs.json`
/// (`apps/ios/scripts/status-glyphs.mjs`). Every glyph sits in a box of one size, 16 points or the window's compact
/// 14 (`small`, drawn from the window's compact rendering, not scaled), and the motion stands still under reduced
/// motion, each layer at rest or the still drawing in place of the moving one, as in the window. Where the bundle has no
/// description (the package's tests and previews) nothing is drawn.
public struct StatusGlyph: View {
  public var status: ShownStatus
  public var small: Bool
  /// One colour every layer is drawn in, in place of the glyph's own tones: for a glyph on a coloured badge.
  public var tint: Color?

  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  public init(_ status: ShownStatus, small: Bool = false, tint: Color? = nil) {
    self.status = status
    self.small = small
    self.tint = tint
  }

  nonisolated static let regularSize: CGFloat = 16

  private var size: CGFloat { small ? 14 : Self.regularSize }

  public var body: some View {
    Group {
      if let glyph = StatusGlyphDescription.bundled?.glyph(status, small: small) {
        drawing(glyph, moving: glyph.moves && !reduceMotion)
      }
    }
    .frame(width: size, height: size)
  }

  @ViewBuilder
  private func drawing(_ glyph: StatusGlyphDescription.Glyph, moving: Bool) -> some View {
    let layers = glyph.layers.enumerated().filter { $0.element.shows(moving: moving) }
    let stack = ZStack {
      ForEach(layers, id: \.offset) { _, layer in
        StatusGlyphLayer(layer: layer, side: size * layer.box, tint: tint, moving: moving)
      }
    }
    .frame(width: size, height: size)
    if glyph.clip { stack.clipped() } else { stack }
  }
}

/// One layer of a status glyph, `side` points wide, in its own tone or `tint`: running its motion, or at rest.
struct StatusGlyphLayer: View {
  let layer: StatusGlyphDescription.Layer
  let side: CGFloat
  var tint: Color?
  let moving: Bool

  var body: some View {
    let motion = moving ? layer.motion.flatMap { StatusGlyphDescription.bundled?.motions[$0] } : nil
    Group {
      if let motion {
        MovingDrawing(
          name: "StatusGlyph/\(layer.image ?? "circle-\(layer.circle?.line ?? 0)")", side: side, motion: motion,
          anchor: UnitPoint(x: layer.anchor[0], y: layer.anchor[1])
        ) { shape }
      } else {
        shape.frame(width: side, height: side).opacity(layer.opacity)
      }
    }
    .foregroundStyle(tint ?? Color("StatusGlyph/\(layer.tone)", bundle: .main))
  }

  @ViewBuilder
  private var shape: some View {
    if let image = layer.image {
      // Decorative: the asset's name is no name for the status; a glyph that stands alone is named by its caller.
      Image(decorative: "StatusGlyph/\(image)", bundle: .main)
        .resizable()
        .renderingMode(.template)
        .scaledToFit()
    } else if let line = layer.circle?.line {
      Circle().strokeBorder(lineWidth: side * line)
    } else {
      Circle()
    }
  }
}

/// How the desktop window draws each status glyph, as the generator read it (`StatusGlyphs.json`): per status (by
/// `ShownStatus`'s raw value), the layers drawn one over the other, and the motions they run.
struct StatusGlyphDescription: Decodable, Sendable {
  /// The glyphs at the normal size and at the compact one.
  var glyphs: [String: Glyph]
  var small: [String: Glyph]
  var motions: [String: LoopingMotion]

  func glyph(_ status: ShownStatus, small: Bool) -> Glyph? {
    (small ? self.small : glyphs)[status.rawValue]
  }

  /// The description in the app's bundle; `nil` where there is none (the package's tests), which the app's tests
  /// rule out (`StatusGlyphTests`).
  static let bundled: StatusGlyphDescription? = try? load(from: .main)

  /// The description in `bundle`, `nil` where it has none; an unreadable one throws.
  static func load(from bundle: Bundle) throws -> StatusGlyphDescription? {
    guard let url = bundle.url(forResource: "StatusGlyphs", withExtension: "json") else { return nil }
    return try JSONDecoder().decode(StatusGlyphDescription.self, from: Data(contentsOf: url))
  }

  struct Glyph: Decodable, Sendable {
    var clip: Bool
    var layers: [Layer]

    /// Whether any layer moves where motion is allowed.
    var moves: Bool { layers.contains { $0.motion != nil } }
  }

  struct Layer: Decodable, Sendable {
    /// The colour token it is drawn in, a colour set `StatusGlyph/<tone>`.
    var tone: String
    /// Its side, as a share of the glyph's box.
    var box: Double
    /// `always`, `still` (only without motion) or `moving` (only with it).
    var shows: String
    var opacity: Double
    /// The point it scales and turns about, as shares of its own box.
    var anchor: [Double]
    /// The image it draws, `StatusGlyph/<image>`; or else a circle.
    var image: String?
    var circle: Circle?
    var motion: String?

    struct Circle: Decodable, Sendable {
      /// The ring's line as a share of the circle's side; a filled circle without one.
      var line: Double?
    }

    func shows(moving: Bool) -> Bool {
      switch shows {
      case "still": !moving
      case "moving": moving
      default: true
      }
    }
  }
}

extension ShownStatus {
  /// The key of its name in the shared strings.
  var labelKey: String {
    "session.status.\(rawValue)"
  }
}

#Preview {
  Grid(horizontalSpacing: 12, verticalSpacing: 8) {
    ForEach(ShownStatus.allCases, id: \.self) { status in
      GridRow {
        StatusGlyph(status)
        Text(verbatim: status.rawValue).gridColumnAlignment(.leading)
      }
    }
  }
  .padding()
}
