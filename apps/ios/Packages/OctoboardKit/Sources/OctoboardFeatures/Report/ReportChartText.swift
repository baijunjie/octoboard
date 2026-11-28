import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

/// The text drawn within a chart, on its axes and its fills. It grows with the text size up to a limit, since the
/// plot's height does not grow with it; the tooltip, which says every value in full, follows the text size all the way.
struct ReportChartText {
  static let limit = DynamicTypeSize.accessibility1

  /// Whether the text is larger than by default. Up to there the axes are the system's own.
  let enlarged: Bool
  let font: Font
  let line: CGFloat
  #if canImport(UIKit)
    private let measured: UIFont
  #endif

  init(_ size: DynamicTypeSize, weight: LegibilityWeight? = nil) {
    enlarged = size > .large
    #if canImport(UIKit)
      let traits = UITraitCollection {
        $0.preferredContentSizeCategory = UIContentSizeCategory(min(size, Self.limit))
        $0.legibilityWeight = weight == .bold ? .bold : .regular
      }
      measured = UIFont.preferredFont(forTextStyle: .caption2, compatibleWith: traits)
      font = enlarged ? Font(measured) : .caption2
      line = measured.lineHeight
    #else
      font = .caption2
      line = 13
    #endif
  }

  func width(_ text: String) -> CGFloat {
    #if canImport(UIKit)
      (text as NSString).size(withAttributes: [.font: measured]).width.rounded(.up) + 1
    #else
      CGFloat(text.count) * 7
    #endif
  }
}
