import SwiftUI

/// Text a failure carries that is not written for the reader (the daemon's English text its words leave out,
/// `Localizer.unwordedText`, or the system's own), as a line of its own: small, monospaced, secondary and selectable,
/// and laid out left to right whatever the interface's direction, the text being the system's. Bare only where it
/// already sits behind a disclosure or in a popover; a pane or a form shows it through `FailureDetails`.
struct FailureDetailLine: View {
  let text: String

  init?(_ text: String?) {
    guard let text else { return nil }
    self.text = text
  }

  var body: some View {
    Text(verbatim: text)
      .font(.footnote.monospaced())
      .foregroundStyle(.secondary)
      .textSelection(.enabled)
      .frame(maxWidth: .infinity, alignment: .leading)
      .environment(\.layoutDirection, .leftToRight)
  }
}

/// A failure's text not written for the reader behind Error details, as the desktop keeps it behind Details on a pane
/// or a form (`docs/conventions/ui-standard.md`, "Alerts and marks"): a disclosure labelled Error details holding the
/// `FailureDetailLine`. None where there is no such text.
struct FailureDetails: View {
  let text: String
  @Environment(\.localizer) private var l

  init?(_ text: String?) {
    guard let text else { return nil }
    self.text = text
  }

  var body: some View {
    DisclosureGroup {
      FailureDetailLine(text)
    } label: {
      Text(verbatim: l.shared("error.diagnostics"))
    }
  }
}
