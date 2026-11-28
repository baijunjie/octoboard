import SwiftUI
import Testing
import UIKit

/// The view as drawn, at scale 1, once SwiftUI has taken in what changed.
@MainActor
func drawn(_ view: UIView) async -> UIImage {
  view.window?.layoutIfNeeded()
  view.layoutIfNeeded()
  await withCheckedContinuation { continuation in
    DispatchQueue.main.async { continuation.resume() }
  }
  let format = UIGraphicsImageRendererFormat()
  format.scale = 1
  format.preferredRange = .standard
  return UIGraphicsImageRenderer(bounds: view.bounds, format: format).image { _ in
    view.drawHierarchy(in: view.bounds, afterScreenUpdates: true)
  }
}

/// The RGBA bytes of a point near the leading edge of an image drawn at scale 1.
@MainActor
func pixel(_ image: UIImage, y: CGFloat) throws -> [UInt8] {
  let source = try #require(image.cgImage?.cropping(to: CGRect(x: 4, y: y.rounded(.down), width: 1, height: 1)))
  var bytes = [UInt8](repeating: 0, count: 4)
  let drawn = bytes.withUnsafeMutableBytes { buffer in
    guard
      let context = CGContext(
        data: buffer.baseAddress, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { return false }
    context.draw(source, in: CGRect(x: 0, y: 0, width: 1, height: 1))
    return true
  }
  try #require(drawn)
  return bytes
}

/// A view in the middle of a white window of its own, `side` points wide.
@MainActor
final class HostedView {
  let window: UIWindow

  init(_ view: some View, side: CGFloat) {
    let frame = CGRect(x: 0, y: 0, width: side, height: side)
    let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
    window = scene.map(UIWindow.init(windowScene:)) ?? UIWindow(frame: frame)
    window.frame = frame
    window.overrideUserInterfaceStyle = .light
    window.backgroundColor = .white
    window.rootViewController = UIHostingController(rootView: view.frame(width: side, height: side).ignoresSafeArea())
    window.isHidden = false
    window.layoutIfNeeded()
  }

  isolated deinit { window.isHidden = true }
}

/// WCAG's contrast ratio of black or white on a color of sRGB components, for a test to judge the source by.
func contrastRatio(white: Bool, on color: (red: Double, green: Double, blue: Double)) -> Double {
  func linear(_ value: Double) -> Double { value <= 0.04045 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4) }
  let back = 0.2126 * linear(color.red) + 0.7152 * linear(color.green) + 0.0722 * linear(color.blue)
  return white ? 1.05 / (back + 0.05) : (back + 0.05) / 0.05
}

/// The pixels of a drawn view, each point of it `scale` pixels wide at the scale it was drawn at.
struct Picture {
  private let pixels: [UInt32]
  let width: Int
  var height: Int { pixels.count / width }
  /// The smallest rectangle holding every pixel unlike the corner's, which is the background's; zero with none.
  var ink: CGRect { bounds { $0 != pixels[0] } }

  var isOpaque: Bool { pixels[0] >> 24 == 255 }

  init?(_ image: UIImage) {
    guard let source = image.cgImage else { return nil }
    let (width, height) = (source.width, source.height)
    var pixels = [UInt32](repeating: 0, count: width * height)
    let drawn = pixels.withUnsafeMutableBytes { buffer in
      guard
        let context = CGContext(
          data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
      else { return false }
      context.draw(source, in: CGRect(x: 0, y: 0, width: width, height: height))
      return true
    }
    guard drawn else { return nil }
    self.pixels = pixels
    self.width = width
  }

  subscript(x: Int, y: Int) -> UInt32 { pixels[y * width + x] }

  /// The smallest rectangle holding every pixel `matches` says yes to; zero with none.
  func bounds(where matches: (UInt32) -> Bool) -> CGRect {
    var bounds = CGRect.null
    for (index, pixel) in pixels.enumerated() where matches(pixel) {
      bounds = bounds.union(CGRect(x: index % width, y: index / width, width: 1, height: 1))
    }
    return bounds.isNull ? .zero : bounds
  }

  /// A pixel of the red or green accent, in either appearance and however the button's material shades it.
  static func isRed(_ pixel: UInt32) -> Bool {
    let (red, green, blue) = channels(pixel)
    return red - green > 40 && red - blue > 40
  }

  static func isGreen(_ pixel: UInt32) -> Bool {
    let (red, green, blue) = channels(pixel)
    return green - red > 40 && green - blue > 20
  }

  static func isBlue(_ pixel: UInt32) -> Bool {
    let (red, green, blue) = channels(pixel)
    return blue - red > 80 && blue - green > 40
  }

  static func isPurple(_ pixel: UInt32) -> Bool {
    let (red, green, blue) = channels(pixel)
    return red - green > 30 && blue - red > 40
  }

  static func components(_ pixel: UInt32) -> (red: Double, green: Double, blue: Double) {
    let (red, green, blue) = channels(pixel)
    return (Double(red) / 255, Double(green) / 255, Double(blue) / 255)
  }

  static func isLight(_ pixel: UInt32) -> Bool {
    let (red, green, blue) = channels(pixel)
    return min(red, green, blue) > 200
  }

  static func isDark(_ pixel: UInt32) -> Bool {
    let (red, green, blue) = channels(pixel)
    return max(red, green, blue) < 80
  }

  /// How many pixels within `rect` `matches` says yes to.
  func count(in rect: CGRect, where matches: (UInt32) -> Bool) -> Int {
    (Int(rect.minY)..<Int(rect.maxY)).reduce(0) { total, y in
      total + pixels[(y * width + Int(rect.minX))..<(y * width + Int(rect.maxX))].filter(matches).count
    }
  }

  private static func channels(_ pixel: UInt32) -> (Int, Int, Int) {
    (Int(pixel & 0xFF), Int(pixel >> 8 & 0xFF), Int(pixel >> 16 & 0xFF))
  }

  /// Whether both have the same pixels in `rect`.
  func matches(_ other: Picture, in rect: CGRect) -> Bool {
    width == other.width
      && (Int(rect.minY)..<Int(rect.maxY)).allSatisfy { y in
        let row = (y * width + Int(rect.minX))..<(y * width + Int(rect.maxX))
        return pixels[row] == other.pixels[row]
      }
  }
}
