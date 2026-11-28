import SwiftUI

/// Black or white, whichever can be read better on a fill the text or glyph lies on: at least 4.58:1 on any single
/// opaque color.
struct ContrastingInk: ShapeStyle {
  /// The colors under the text. On a gradient, its ends: the ink is the one whose worst contrast is the better.
  let fills: [Color]

  func resolve(in environment: EnvironmentValues) -> Color {
    let luminances = fills.map { $0.resolve(in: environment).luminance }
    guard let darkest = luminances.min(), let lightest = luminances.max() else { return .primary }
    return (darkest + 0.05) / 0.05 > 1.05 / (lightest + 0.05) ? .black : .white
  }
}

extension ShapeStyle where Self == ContrastingInk {
  static func ink(on fills: Color...) -> ContrastingInk { ContrastingInk(fills: fills) }
}

extension Color.Resolved {
  /// WCAG's relative luminance, whose weights are for the linear components.
  var luminance: Double {
    0.2126 * Double(linearRed) + 0.7152 * Double(linearGreen) + 0.0722 * Double(linearBlue)
  }
}
