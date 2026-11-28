import OctoboardClient
import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// Text or a glyph on a fill is black or white, whichever can be read on it.
@MainActor
@Suite struct ContrastingInkTests {
  @Test(arguments: ClientSettings.Accent.allCases, [ColorScheme.light, .dark])
  func theLabelCanBeReadOnEveryAccent(accent: ClientSettings.Accent, scheme: ColorScheme) {
    var environment = EnvironmentValues()
    environment.colorScheme = scheme
    let fill = accent.color(in: scheme).resolve(in: environment)
    let ink = ContrastingInk(fills: [accent.color(in: scheme)]).resolve(in: environment)
    // White in the light appearance, as the system draws it; the dark appearance's accents are all light.
    #expect(ink == (scheme == .dark ? .black : .white))
    #expect(contrast(of: ink, on: fill) >= 4.5)
  }

  @Test func aWhiteFillTakesABlackLabelAndABlackOneAWhiteLabel() {
    #expect(ContrastingInk(fills: [.white]).resolve(in: EnvironmentValues()) == .black)
    #expect(ContrastingInk(fills: [.black]).resolve(in: EnvironmentValues()) == .white)
  }

  @Test(arguments: [UIUserInterfaceStyle.light, .dark], [UIAccessibilityContrast.normal, .high])
  func theLabelCanBeReadOnTheSystemsRedGrayAndYellow(
    style: UIUserInterfaceStyle, increased: UIAccessibilityContrast
  ) {
    let traits = UITraitCollection {
      $0.userInterfaceStyle = style
      $0.accessibilityContrast = increased
    }
    var environment = EnvironmentValues()
    environment.colorScheme = style == .dark ? .dark : .light
    let system = [UIColor.systemRed, .systemGray, .systemYellow].map { Color(uiColor: $0.resolvedColor(with: traits)) }
    for color in system + [.red, .gray, .yellow] {
      let ink = ContrastingInk(fills: [color]).resolve(in: environment)
      #expect(contrast(of: ink, on: color.resolve(in: environment)) >= 4.5, "\(color)")
    }
  }

  @Test(arguments: [ColorScheme.light, .dark])
  func theValueCanBeReadOnEveryColorOfAReportsCharts(scheme: ColorScheme) {
    var environment = EnvironmentValues()
    environment.colorScheme = scheme
    // The eight series colors, and the heatmap's ramp at its five steps and between them.
    let fills = ReportPalette.colours(8, scheme) + (0...20).map { ReportPalette.ramp(Double($0) / 20, scheme) }
    for color in fills {
      let ink = ContrastingInk(fills: [color]).resolve(in: environment)
      #expect(contrast(of: ink, on: color.resolve(in: environment)) >= 4.5, "\(color.resolve(in: environment))")
    }
  }

  /// Fills as sRGB gray levels: alone, the ink would be white on 0, 0.35 and 0.4 and black on 0.5, 0.55 and 1. Of two
  /// that differ, the ink whose worst contrast is the better one wins.
  @Test(arguments: [
    (fills: [0.4, 1], black: true), (fills: [0.5, 0], black: false),
    (fills: [0.4, 0.55], black: true), (fills: [0.35, 0.5], black: false),
  ])
  func theWorstOfTheFillsDecides(fills: [Double], black: Bool) {
    let colors = fills.map { Color(red: $0, green: $0, blue: $0) }
    for order in [colors, colors.reversed()] {
      #expect(ContrastingInk(fills: order).resolve(in: EnvironmentValues()) == (black ? .black : .white))
    }
    #expect(ContrastingInk.ink(on: colors[0], colors[1]).resolve(in: EnvironmentValues()) == (black ? .black : .white))
  }

  private func contrast(of ink: Color, on fill: Color.Resolved) -> Double {
    contrastRatio(white: ink == .white, on: (Double(fill.red), Double(fill.green), Double(fill.blue)))
  }
}
