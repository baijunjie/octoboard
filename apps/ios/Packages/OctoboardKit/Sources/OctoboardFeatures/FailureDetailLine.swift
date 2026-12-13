import SwiftUI

/// The daemon's English text a failure's words leave out (`Localizer.unwordedText`), on a line of its own under the
/// failure where the desktop shows the failure with Details: small, monospaced, secondary and selectable, and laid out
/// left to right whatever the interface's direction, the text being English.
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
      .environment(\.layoutDirection, .leftToRight)
  }
}
