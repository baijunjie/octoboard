import OctoboardClient
import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// The loops Core Animation plays for the status glyphs, the inline spinner and the iPad's waving hand.
@MainActor
@Suite(.serialized) struct LoopingMotionTests {
  private static let side: CGFloat = 60

  /// Every moving layer once, whichever statuses and sizes share it.
  private static var layers: [(name: String, layer: StatusGlyphDescription.Layer, motion: LoopingMotion)] {
    let description = StatusGlyphDescription.bundled
    var seen: Set<String> = []
    return ShownStatus.allCases.flatMap { description?.glyph($0, small: false)?.layers ?? [] }.compactMap { layer in
      guard let name = layer.motion, let motion = description?.motions[name] else { return nil }
      let key = "\(layer.image ?? "circle \(layer.circle?.line ?? 0)"), \(name)"
      return seen.insert(key).inserted ? (key, layer, motion) : nil
    }
  }

  @Test func everyLoopCoversItsWholePeriod() throws {
    for motion in try #require(StatusGlyphDescription.bundled).motions.values + [InlineSpinner.turn] {
      #expect(motion.frames.first?.at == 0 && motion.frames.last?.at == 1)
      #expect(motion.timing.count == 4)
    }
  }

  @Test(arguments: [LayoutDirection.leftToRight, .rightToLeft])
  func eachLayerIsDrawnInThePoseOfTheMoment(_ direction: LayoutDirection) async throws {
    try #require(!Self.layers.isEmpty)
    for (name, layer, motion) in Self.layers {
      let moving = HostedView(
        StatusGlyphLayer(layer: layer, side: Self.side, tint: .black, moving: true)
          .environment(\.layoutDirection, direction), side: Self.side * 3)
      for moment in [1000.11, 1000.47, 1001.3] {
        moving.freeze(at: moment)
        let posed = HostedView(
          Posed(layer: layer, side: Self.side, pose: motion.pose(at: moment))
            .environment(\.layoutDirection, direction), side: Self.side * 3)
        let difference = try difference(await drawn(moving.window), await drawn(posed.window))
        #expect(difference < 0.006, "\(name) at \(moment)")
      }
    }
  }

  @Test func loopsThatAppearedApartMoveTogether() async throws {
    let first = HostedView(LoadingIndicator.inline(size: Self.side), side: Self.side * 2)
    try await Task.sleep(for: .milliseconds(200))
    let second = HostedView(LoadingIndicator.inline(size: Self.side), side: Self.side * 2)
    first.freeze(at: 2000.3)
    second.freeze(at: 2000.3)
    #expect(try difference(await drawn(first.window), await drawn(second.window)) < 0.002)
  }

  @Test func theSpinnerTurnsTheSameWayInEitherDirection() async throws {
    let pictures = [LayoutDirection.leftToRight, .rightToLeft].map { direction in
      let host = HostedView(
        LoadingIndicator.inline(size: Self.side).environment(\.layoutDirection, direction), side: Self.side * 2)
      host.freeze(at: 2000.2)
      return host
    }
    #expect(try difference(await drawn(pictures[0].window), await drawn(pictures[1].window)) < 0.002)
  }

  @Test func aLoopGoesOnAfterItLeftTheScreenAndCameBack() throws {
    let host = HostedView(LoadingIndicator.inline(size: Self.side), side: Self.side * 2)
    let moving = try #require(host.movingLayer)
    #expect(moving.animationKeys() == ["transform.rotation.z"])
    // Core Animation removes an animation that is done when the app goes to the background.
    #expect(moving.animation(forKey: "transform.rotation.z")?.isRemovedOnCompletion == false)
    host.window.overrideUserInterfaceStyle = .dark
    host.window.layoutIfNeeded()
    #expect(host.movingLayer?.animationKeys() == ["transform.rotation.z"])
    let page = try #require(host.window.rootViewController)
    host.window.rootViewController = UIViewController()
    host.window.layoutIfNeeded()
    host.window.rootViewController = page
    host.window.layoutIfNeeded()
    #expect(host.movingLayer?.animationKeys() == ["transform.rotation.z"])
  }

  @Test func switchingLoopsOnTheSameViewMatchesAFreshView() throws {
    var motions = try #require(StatusGlyphDescription.bundled).motions
    motions["inline spinner"] = InlineSpinner.turn
    let names = motions.keys.sorted()
    for previous in names {
      for next in names where next != previous {
        let reused = MotionView()
        let fresh = MotionView()
        let first = try #require(motions[previous])
        let second = try #require(motions[next])
        reused.show(nil, side: Self.side, motion: first, anchor: .center)
        reused.show(nil, side: Self.side, motion: second, anchor: .center)
        fresh.show(nil, side: Self.side, motion: second, anchor: .center)

        let freshLayer = try #require(fresh.layer.sublayers?.first)
        let reusedLayer = try #require(reused.layer.sublayers?.first)
        let transition = "Switching from \(previous) to \(next)"
        let expected = Set(try #require(freshLayer.animationKeys(), "\(transition)"))
        let actual = Set(reusedLayer.animationKeys() ?? [])
        #expect(actual == expected, "\(transition)")
        for key in expected.intersection(actual).sorted() {
          let freshAnimation = try #require(freshLayer.animation(forKey: key) as? CAKeyframeAnimation)
          let reusedAnimation = try #require(reusedLayer.animation(forKey: key) as? CAKeyframeAnimation)
          let values = try #require(freshAnimation.values as? [Double])
          #expect(reusedAnimation.values as? [Double] == values, "\(transition), \(key)")
        }
      }
    }
  }

  /// The mean difference of two pictures' pixels, 0 to 1.
  private func difference(_ first: UIImage, _ second: UIImage) throws -> Double {
    let pixels = try [first, second].map { image in
      let image = try #require(image.cgImage)
      var bytes = [UInt8](repeating: 0, count: image.width * image.height)
      let context = try #require(
        CGContext(
          data: &bytes, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width,
          space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue))
      context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
      return bytes
    }
    try #require(pixels[0].count == pixels[1].count)
    // A blank picture would equal another blank one.
    try #require(pixels.allSatisfy { ($0.min() ?? 255) < 250 })
    let sum = zip(pixels[0], pixels[1]).reduce(0) { $0 + abs(Int($1.0) - Int($1.1)) }
    return Double(sum) / Double(pixels[0].count) / 255
  }

  /// A glyph's layer as SwiftUI draws it in one pose.
  private struct Posed: View {
    let layer: StatusGlyphDescription.Layer
    let side: CGFloat
    let pose: LoopingMotion.Pose

    var body: some View {
      let anchor = UnitPoint(x: layer.anchor[0], y: layer.anchor[1])
      StatusGlyphLayer(layer: still, side: side, tint: .black, moving: false)
        .scaleEffect(pose.scale, anchor: anchor)
        .rotationEffect(.degrees(pose.rotate), anchor: anchor)
        .offset(x: pose.x * side, y: pose.y * side)
        .opacity(pose.opacity)
    }

    private var still: StatusGlyphDescription.Layer {
      var layer = layer
      layer.opacity = 1
      return layer
    }
  }
}

extension HostedView {
  /// Stops the window's animations at `time` on Core Animation's clock.
  func freeze(at time: CFTimeInterval) {
    window.layer.speed = 0
    window.layer.timeOffset = time
  }

  /// The first layer in the window with an animation of its own.
  var movingLayer: CALayer? {
    func find(_ layer: CALayer) -> CALayer? {
      if layer.animationKeys()?.isEmpty == false { return layer }
      for child in [layer.mask].compactMap({ $0 }) + (layer.sublayers ?? []) {
        if let found = find(child) { return found }
      }
      return nil
    }
    return find(window.layer)
  }
}
