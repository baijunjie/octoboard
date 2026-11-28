import SwiftUI

extension VerticalAlignment {
  private enum FirstLineCenter: AlignmentID {
    static func defaultValue(in dimensions: ViewDimensions) -> CGFloat {
      dimensions[VerticalAlignment.center]
    }
  }

  static let firstLineCenter = VerticalAlignment(FirstLineCenter.self)
}

extension View {
  /// Apply to the first text, before any asymmetric padding. The guide propagates through enclosing stacks.
  func firstLineCenterGuide() -> some View {
    alignmentGuide(.firstLineCenter) { text in
      let extraLines = text[.lastTextBaseline] - text[.firstTextBaseline]
      return (text.height - extraLines) / 2
    }
  }
}

struct CompactInlineLabelStyle: LabelStyle {
  func makeBody(configuration: Configuration) -> some View {
    HStack(alignment: .firstLineCenter, spacing: 4) {
      configuration.icon
      configuration.title.firstLineCenterGuide()
    }
  }
}

extension LabelStyle where Self == CompactInlineLabelStyle {
  static var compactInline: Self { Self() }
}
