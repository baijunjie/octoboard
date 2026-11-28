import SwiftUI

/// A native spinner matching the diameter of pull-to-refresh, independent of the surrounding control size and accent.
struct LoadingIndicator: View {
  private let label: String?
  private let diameter: CGFloat = 30

  init(_ label: String? = nil) {
    self.label = label
  }

  var body: some View {
    if let label {
      VStack(spacing: 8) {
        spinner
        Text(verbatim: label).foregroundStyle(.secondary)
      }
      .accessibilityElement(children: .combine)
    } else {
      spinner
    }
  }

  /// The spinner in an icon's place, before a title or over a pending button's label: an arc of an icon's `size`,
  /// gray or in the `tint` of the text beside it.
  static func inline(
    size: CGFloat = 20, relativeTo style: Font.TextStyle = .body, tint: Color = .secondary
  ) -> some View {
    InlineSpinner(size: size, relativeTo: style).foregroundStyle(tint)
  }

  /// The same arc in the foreground color of a filled button, which it follows as the button is disabled.
  static func inlineOnFill(size: CGFloat = 20) -> some View {
    InlineSpinner(size: size)
  }

  private var spinner: some View {
    // The regular iOS spinner draws at 20 pt. Scale the drawing and reserve the same space in layout.
    ProgressView()
      .progressViewStyle(.circular)
      .controlSize(.regular)
      .tint(.secondary)
      .scaleEffect(diameter / 20)
      .frame(width: diameter, height: diameter)
  }
}
