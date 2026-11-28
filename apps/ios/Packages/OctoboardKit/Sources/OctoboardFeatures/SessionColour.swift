import OctoboardProtocol
import SwiftUI

#if canImport(UIKit)
  import UIKit
#elseif canImport(AppKit)
  import AppKit
#endif

/// A console session's colour as the desktop window draws it: one value per `ConsoleSessionColour` for each appearance,
/// taken from the UI's `sessions/sessionColours.ts` (its OKLCH table fitted to sRGB), and a dot with the hairline ring
/// the desktop gives it so a pale colour keeps an edge. The colour is decorative, so the dot is hidden from
/// accessibility.
public enum SessionColourSwatch {
  /// The colour in the light and the dark appearance, as `0xRRGGBB`. A value this build does not know has no entry.
  static func values(_ colour: ControlOutput.ConsoleSessionColour) -> (light: UInt32, dark: UInt32)? {
    switch colour {
    case .red: (0xFB2C38, 0xFF6661)
    case .orange: (0xF87500, 0xFF8A3F)
    case .amber: (0xEFA200, 0xFFB744)
    case .yellow: (0xF2CC00, 0xFDD500)
    case .lime: (0x86CC00, 0x98E600)
    case .green: (0x00C65C, 0x26DF6D)
    case .teal: (0x00BB92, 0x10D5A7)
    case .cyan: (0x00B7D1, 0x00D0EF)
    case .sky: (0x00A6E6, 0x1BBAFF)
    case .blue: (0x4D7BFF, 0x749CFF)
    case .indigo: (0x6160FF, 0x7D87FF)
    case .violet: (0x8D56FF, 0xA586FF)
    case .fuchsia: (0xE12BFB, 0xEB6EFF)
    case .pink: (0xFD54AD, 0xFF79BA)
    case .brown: (0x8E5B36, 0xBA8059)
    case .gray: (0x7A818D, 0x989FAB)
    case .unrecognized: nil
    }
  }

  /// The colour for the current appearance; a value this build does not know is shown as gray.
  public static func color(_ colour: ControlOutput.ConsoleSessionColour) -> Color {
    let pair = values(colour) ?? values(.gray)!
    #if canImport(UIKit)
      return Color(
        uiColor: UIColor { $0.userInterfaceStyle == .dark ? rgb(pair.dark) : rgb(pair.light) })
    #elseif canImport(AppKit)
      return Color(
        nsColor: NSColor(name: nil) { appearance in
          appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? rgb(pair.dark) : rgb(pair.light)
        })
    #else
      return Color(
        red: Double(pair.light >> 16) / 255, green: Double(pair.light >> 8 & 0xFF) / 255,
        blue: Double(pair.light & 0xFF) / 255)
    #endif
  }

  /// The colour's dot.
  public struct Dot: View {
    public var colour: ControlOutput.ConsoleSessionColour
    public var size: CGFloat

    public init(_ colour: ControlOutput.ConsoleSessionColour, size: CGFloat = 10) {
      self.colour = colour
      self.size = size
    }

    public var body: some View {
      Circle()
        .fill(SessionColourSwatch.color(colour))
        .overlay(Circle().strokeBorder(Color.primary.opacity(0.22), lineWidth: 1))
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
  }
}

#if canImport(UIKit)
  private func rgb(_ value: UInt32) -> UIColor {
    UIColor(
      red: CGFloat(value >> 16) / 255, green: CGFloat(value >> 8 & 0xFF) / 255, blue: CGFloat(value & 0xFF) / 255,
      alpha: 1)
  }
#elseif canImport(AppKit)
  private func rgb(_ value: UInt32) -> NSColor {
    NSColor(
      srgbRed: CGFloat(value >> 16) / 255, green: CGFloat(value >> 8 & 0xFF) / 255, blue: CGFloat(value & 0xFF) / 255,
      alpha: 1)
  }
#endif
