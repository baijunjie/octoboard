import SwiftUI

/// The chart colours: the same fixed palette of eight hues as the desktop window (`report/page/chart/chartOption.ts`),
/// each stepped for the light and the dark appearance, assigned to series in their order, and a one-hue ramp a heatmap
/// shades with. The page never chooses a colour; it cannot know which appearance its chart is read in.
enum ReportPalette {
  private static let light: [UInt32] = [0x2A78D6, 0xEB6834, 0x1BAF7A, 0xEDA100, 0xE87BA4, 0x008300, 0x6250D6, 0xE34948]
  private static let dark: [UInt32] = [0x3987E5, 0xD95926, 0x199E70, 0xC98500, 0xD55181, 0x008300, 0x9085E9, 0xE66767]
  private static let rampLight: [UInt32] = [0xCDE2FB, 0x86B6EF, 0x3987E5, 0x1C5CAB, 0x0D366B]
  private static let rampDark: [UInt32] = [0x184F95, 0x256ABF, 0x3987E5, 0x86B6EF, 0xCDE2FB]

  static func colour(_ index: Int, _ scheme: ColorScheme) -> Color {
    let hues = scheme == .dark ? dark : light
    return rgb(hues[index % hues.count])
  }

  static func colours(_ count: Int, _ scheme: ColorScheme) -> [Color] {
    (0..<max(count, 1)).map { colour($0, scheme) }
  }

  /// The ramp's colour at `fraction` (0 to 1) of the way from low to high.
  static func ramp(_ fraction: Double, _ scheme: ColorScheme) -> Color {
    let stops = scheme == .dark ? rampDark : rampLight
    let position = min(1, max(0, fraction)) * Double(stops.count - 1)
    let low = Int(position.rounded(.down))
    let high = min(low + 1, stops.count - 1)
    let t = position - Double(low)
    func channel(_ shift: UInt32) -> Double {
      let a = Double((stops[low] >> shift) & 0xFF)
      let b = Double((stops[high] >> shift) & 0xFF)
      return (a + (b - a) * t) / 255
    }
    return Color(red: channel(16), green: channel(8), blue: channel(0))
  }

  private static func rgb(_ value: UInt32) -> Color {
    Color(
      red: Double(value >> 16 & 0xFF) / 255, green: Double(value >> 8 & 0xFF) / 255, blue: Double(value & 0xFF) / 255)
  }
}
