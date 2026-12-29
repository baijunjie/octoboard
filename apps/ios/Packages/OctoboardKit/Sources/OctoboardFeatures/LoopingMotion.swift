import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

/// A looping CSS animation: its keyframes as whole poses, each segment between two keyframes eased by `timing`.
struct LoopingMotion: Decodable, Equatable, Sendable {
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

  /// The same loop seen in a mirror.
  var mirrored: LoopingMotion {
    var motion = self
    motion.frames = frames.map { frame in
      var frame = frame
      frame.rotate = -frame.rotate
      frame.x = -frame.x
      return frame
    }
    return motion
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

  /// A layer's transform and opacity: offset by `x`, `y` (shares of its box), turned by `rotate` degrees and scaled by
  /// `scale` about its anchor.
  struct Pose: Decodable, Equatable, Sendable {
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

/// A drawing in the foreground style around it, `side` points wide, that runs `motion` about `anchor`. Core Animation
/// plays the loop in the render server: the app does no work from frame to frame, however many of these are on screen.
/// Every loop runs on one clock, so equal ones move together whenever they appeared. As SwiftUI's own effects do, it
/// turns and drifts the other way, about the mirrored anchor, in a right-to-left layout; the drawing is not mirrored. The caller draws the resting
/// picture itself where motion is reduced. `name` identifies the drawing among all those that move.
struct MovingDrawing<Drawing: View>: View {
  let name: String
  let side: CGFloat
  let motion: LoopingMotion
  let anchor: UnitPoint
  @ViewBuilder let drawing: Drawing

  var body: some View {
    // Only a drawing's opacity is moved, as a mask, so its color stays SwiftUI's: it follows the foreground style, the
    // color scheme and a disabled control. The style is laid out past the box, for what grows or turns out of it.
    Color.clear
      .frame(width: side, height: side)
      .overlay {
        Rectangle()
          .padding(-side)
          .mask { MovingMask(name: name, side: side, motion: motion, anchor: anchor) { drawing } }
          // It reaches over its neighbors, whose taps are theirs.
          .allowsHitTesting(false)
      }
  }
}

/// The moving opacity behind `MovingDrawing`, for what else is to be cut by a moving shape.
struct MovingMask<Drawing: View>: View {
  let name: String
  let side: CGFloat
  let motion: LoopingMotion
  let anchor: UnitPoint
  @ViewBuilder let drawing: Drawing
  @Environment(\.displayScale) private var displayScale
  @Environment(\.layoutDirection) private var direction

  var body: some View {
    #if canImport(UIKit)
      MotionHost(
        key: MotionPicture.Key(
          name: name, side: side, scale: displayScale * max(1, motion.frames.map(\.scale).max() ?? 1)),
        drawing: drawing, motion: direction == .rightToLeft ? motion.mirrored : motion,
        anchor: direction == .rightToLeft ? UnitPoint(x: 1 - anchor.x, y: anchor.y) : anchor
      )
      .frame(width: side, height: side)
    #else
      drawing.frame(width: side, height: side)
    #endif
  }
}

#if canImport(UIKit)
  /// The drawings that move, each rendered once per size, sharp at the largest scale its motion reaches.
  @MainActor
  private enum MotionPicture {
    struct Key: Hashable {
      let name: String
      let side: CGFloat
      let scale: CGFloat
    }

    private static var pictures: [Key: CGImage] = [:]

    static func image(_ key: Key, of drawing: some View) -> CGImage? {
      if let picture = pictures[key] { return picture }
      // Text can be resized while the app runs. Few sizes are in use at once.
      if pictures.count >= 64 { pictures.removeAll() }
      let renderer = ImageRenderer(
        content: drawing.frame(width: key.side, height: key.side).foregroundStyle(.black)
          .environment(\.displayScale, key.scale))
      renderer.scale = key.scale
      pictures[key] = renderer.cgImage
      return pictures[key]
    }
  }

  private struct MotionHost<Drawing: View>: UIViewRepresentable {
    let key: MotionPicture.Key
    let drawing: Drawing
    let motion: LoopingMotion
    let anchor: UnitPoint

    func makeUIView(context: Context) -> MotionView { MotionView() }

    func updateUIView(_ view: MotionView, context: Context) {
      view.show(MotionPicture.image(key, of: drawing), side: key.side, motion: motion, anchor: anchor)
    }
  }

  final class MotionView: UIView {
    private let picture = CALayer()
    private var side: CGFloat = 0
    private var motion: LoopingMotion?

    override init(frame: CGRect) {
      super.init(frame: frame)
      isUserInteractionEnabled = false
      picture.allowsEdgeAntialiasing = true
      layer.addSublayer(picture)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func show(_ image: CGImage?, side: CGFloat, motion: LoopingMotion, anchor: UnitPoint) {
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      picture.contents = image
      picture.anchorPoint = CGPoint(x: anchor.x, y: anchor.y)
      picture.bounds = CGRect(x: 0, y: 0, width: side, height: side)
      picture.position = CGPoint(x: anchor.x * side, y: anchor.y * side)
      CATransaction.commit()
      guard self.motion != motion || self.side != side else { return }
      self.motion = motion
      self.side = side
      play()
    }

    override func didMoveToWindow() {
      super.didMoveToWindow()
      // The window sets the time its layers run on.
      if window != nil { play() }
    }

    private func play() {
      guard let motion else { return }
      // A reused layer may still be looping properties the next motion leaves at rest.
      picture.removeAllAnimations()
      for animation in motion.animations(side: side) {
        animation.beginTime = picture.convertTime(motion.start, from: nil)
        picture.add(animation, forKey: animation.keyPath)
      }
    }
  }

  extension LoopingMotion {
    /// When a loop began, in Core Animation's time: the same for every layer, and long past.
    fileprivate var start: CFTimeInterval {
      let offset = delay.truncatingRemainder(dividingBy: period)
      return offset > 0 ? offset : offset + period
    }

    /// The motion of a layer `side` points wide, one animation for each property that moves.
    func animations(side: CGFloat) -> [CAKeyframeAnimation] {
      let properties: [(String, KeyPath<Pose, Double>, Double)] = [
        ("transform.rotation.z", \.rotate, .pi / 180), ("transform.scale", \.scale, 1),
        ("transform.translation.x", \.x, side), ("transform.translation.y", \.y, side), ("opacity", \.opacity, 1),
      ]
      return properties.compactMap { path, value, unit in
        let resting = Pose.rest(opacity: 1)[keyPath: value]
        guard frames.contains(where: { $0[keyPath: value] != resting }) else { return nil }
        let animation = CAKeyframeAnimation(keyPath: path)
        animation.values = frames.map { $0[keyPath: value] * unit }
        animation.keyTimes = frames.map { NSNumber(value: $0.at) }
        let pace = CAMediaTimingFunction(
          controlPoints: Float(timing[0]), Float(timing[1]), Float(timing[2]), Float(timing[3]))
        animation.timingFunctions = Array(repeating: pace, count: frames.count - 1)
        animation.duration = period
        animation.repeatCount = .infinity
        // Core Animation drops the others when the app leaves the screen.
        animation.isRemovedOnCompletion = false
        return animation
      }
    }
  }
#endif
