import QuartzCore
import UIKit

// What tests share for working inside a hosted window: its views, a tap handed to one, and the end of a frame.

@MainActor
func views(_ root: UIView) -> [UIView] {
  [root] + root.subviews.flatMap { views($0) }
}

/// A tap at a point of the view it is handed to.
final class Tap: UITapGestureRecognizer {
  private let point: CGPoint

  init(at point: CGPoint) {
    self.point = point
    super.init(target: nil, action: nil)
  }

  override func location(in view: UIView?) -> CGPoint { point }
}

/// Lets the frame under way end: SwiftUI drops the second `onChange` of a value within one.
@MainActor
func frameEnds() async throws {
  let frames = FrameCounter()
  defer { frames.stop() }
  // The first may be the one under way.
  await eventually { frames.count >= 2 || Task.isCancelled }
  try Task.checkCancellation()
}

@MainActor private final class FrameCounter: NSObject {
  private(set) var count = 0
  private var link: CADisplayLink?

  override init() {
    super.init()
    link = CADisplayLink(target: self, selector: #selector(tick))
    link?.add(to: .main, forMode: .common)
  }

  /// The link holds its target until then.
  func stop() { link?.invalidate() }

  @objc private func tick() { count += 1 }
}
