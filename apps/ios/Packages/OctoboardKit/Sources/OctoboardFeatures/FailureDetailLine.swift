import SwiftUI

/// Text a failure carries that is not written for the reader (the daemon's English text its words leave out,
/// `Localizer.unwordedText`, or the system's own), as a line of its own: small, monospaced, secondary and selectable,
/// and laid out left to right whatever the interface's direction, the text being the system's. Bare only where it
/// already sits behind a disclosure or in a popover; a pane or a form shows it through `FailureDetails`.
struct FailureDetailLine: View {
  let text: String

  /// None for no text: nil, empty or only white space.
  init?(_ text: String?) {
    guard let text = text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
    self.text = text
  }

  var body: some View {
    Text(verbatim: text)
      .font(.footnote.monospaced())
      .foregroundStyle(.secondary)
      .multilineTextAlignment(.leading)
      .textSelection(.enabled)
      .frame(maxWidth: .infinity, alignment: .leading)
      .environment(\.layoutDirection, .leftToRight)
  }
}

/// A failure's text not written for the reader behind Error details, as the desktop keeps it behind Details on a pane
/// or a form (`docs/conventions/ui-standard.md`, "Alerts and marks"): a disclosure labelled Error details holding the
/// `FailureDetailLine`, at one text size wherever it is shown, its toggle a full touch target. None where there is no
/// such text.
struct FailureDetails: View {
  /// The widest it is laid out in a `ContentUnavailableView`, whose centred lines would otherwise run the screen's
  /// width.
  static let unavailableWidth: CGFloat = 360

  let text: String
  @Environment(\.localizer) private var l

  /// None for no text: nil, empty or only white space.
  init?(_ text: String?) {
    guard let text = text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
    self.text = text
  }

  var body: some View {
    DisclosureGroup {
      FailureDetailLine(text)
    } label: {
      Text(verbatim: l.shared("error.diagnostics"))
        .frame(minHeight: touchTargetSide, alignment: .leading)
        .contentShape(Rectangle())
    }
    .font(.footnote)
  }

  /// Laid out in a `ContentUnavailableView`, no wider than `unavailableWidth`.
  func inUnavailableView() -> some View {
    frame(maxWidth: Self.unavailableWidth)
  }
}
