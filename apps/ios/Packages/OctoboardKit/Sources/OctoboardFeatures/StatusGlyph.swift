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

  private var size: CGFloat { small ? 14 : 16 }

  public var body: some View {
    Group {
      if let glyph = StatusGlyphDescription.bundled?.glyph(status, small: small) {
        if reduceMotion || !glyph.moves {
          drawing(glyph, at: nil)
        } else {
          TimelineView(.animation) { context in
            drawing(glyph, at: context.date.timeIntervalSinceReferenceDate)
          }
        }
      }
    }
    .frame(width: size, height: size)
  }

  /// The glyph's layers at `time`, or at rest without motion (`nil`).
  @ViewBuilder
  private func drawing(_ glyph: StatusGlyphDescription.Glyph, at time: Double?) -> some View {
    let layers = glyph.layers.enumerated().filter { $0.element.shows(moving: time != nil) }
    let stack = ZStack {
      ForEach(layers, id: \.offset) { _, layer in
        layerView(layer, at: time)
      }
    }
    .frame(width: size, height: size)
    if glyph.clip { stack.clipped() } else { stack }
  }

  private func layerView(_ layer: StatusGlyphDescription.Layer, at time: Double?) -> some View {
    let side = size * layer.box
    let pose =
      time.flatMap { time in layer.motion.flatMap { StatusGlyphDescription.bundled?.motions[$0]?.pose(at: time) } }
      ?? .rest(opacity: layer.opacity)
    let anchor = UnitPoint(x: layer.anchor[0], y: layer.anchor[1])
    return shape(layer, side: side)
      .frame(width: side, height: side)
      .scaleEffect(pose.scale, anchor: anchor)
      .rotationEffect(.degrees(pose.rotate), anchor: anchor)
      .offset(x: pose.x * side, y: pose.y * side)
      .opacity(pose.opacity)
  }

  @ViewBuilder
  private func shape(_ layer: StatusGlyphDescription.Layer, side: CGFloat) -> some View {
    let tone = tint ?? Color("StatusGlyph/\(layer.tone)", bundle: .main)
    if let image = layer.image {
      // Decorative: the asset's name is no name for the status; a glyph that stands alone is named by its caller.
      Image(decorative: "StatusGlyph/\(image)", bundle: .main)
        .resizable()
        .renderingMode(.template)
        .scaledToFit()
        .foregroundStyle(tone)
    } else if let line = layer.circle?.line {
      Circle().strokeBorder(tone, lineWidth: side * line)
    } else {
      Circle().fill(tone)
    }
  }
}

/// How the desktop window draws each status glyph, as the generator read it (`StatusGlyphs.json`): per status (by
/// `ShownStatus`'s raw value), the layers drawn one over the other, and the motions they run.
struct StatusGlyphDescription: Decodable, Sendable {
  /// The glyphs at the normal size and at the compact one.
  var glyphs: [String: Glyph]
  var small: [String: Glyph]
  var motions: [String: Motion]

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

  /// A looping CSS animation: its keyframes as whole poses, each segment between two keyframes eased by `timing`.
  struct Motion: Decodable, Sendable {
    var period: Double
    /// Seconds into the loop it starts at, negated, as CSS's `animation-delay`.
    var delay: Double
    /// A cubic Bézier's control points `x1, y1, x2, y2`.
    var timing: [Double]
    var frames: [Pose]

    /// The pose at `time` seconds.
    func pose(at time: Double) -> Pose {
      let loop = (time - delay) / period
      let progress = loop - loop.rounded(.down)
      guard let next = frames.firstIndex(where: { $0.at > progress }), next > 0 else {
        return frames.last ?? .rest(opacity: 1)
      }
      let from = frames[next - 1]
      let to = frames[next]
      let eased = Self.bezier(timing, (progress - from.at) / (to.at - from.at))
      return from.mixed(with: to, eased)
    }

    /// CSS's `cubic-bezier()`: the curve's y where its x is `x`.
    static func bezier(_ points: [Double], _ x: Double) -> Double {
      guard points.count == 4 else { return x }
      let (x1, y1, x2, y2) = (points[0], points[1], points[2], points[3])
      func curve(_ t: Double, _ a: Double, _ b: Double) -> Double {
        3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t
      }
      var low = 0.0
      var high = 1.0
      var t = x
      for _ in 0..<32 {
        let value = curve(t, x1, x2)
        if abs(value - x) < 1e-6 { break }
        if value < x { low = t } else { high = t }
        t = (low + high) / 2
      }
      return curve(t, y1, y2)
    }
  }

  /// A layer's transform and opacity: offset by `x`, `y` (shares of its box), turned by `rotate` degrees and scaled by
  /// `scale` about its anchor.
  struct Pose: Decodable, Sendable {
    var at: Double
    var rotate: Double
    var scale: Double
    var x: Double
    var y: Double
    var opacity: Double

    static func rest(opacity: Double) -> Pose {
      Pose(at: 0, rotate: 0, scale: 1, x: 0, y: 0, opacity: opacity)
    }

    func mixed(with other: Pose, _ share: Double) -> Pose {
      func mix(_ a: Double, _ b: Double) -> Double { a + (b - a) * share }
      return Pose(
        at: mix(at, other.at), rotate: mix(rotate, other.rotate), scale: mix(scale, other.scale), x: mix(x, other.x),
        y: mix(y, other.y), opacity: mix(opacity, other.opacity))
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
