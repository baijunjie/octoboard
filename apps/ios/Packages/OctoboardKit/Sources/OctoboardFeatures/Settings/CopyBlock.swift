import SwiftUI

/// A command or address shown to be copied: its text, selectable, and a button that puts it on the pasteboard and says
/// it did.
struct CopyBlock: View {
  var text: String
  var copyLabel: String

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(verbatim: text)
        .font(.system(.footnote, design: .monospaced))
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
      CopyButton(text: text, label: copyLabel)
        .buttonStyle(.bordered)
        .controlSize(.small)
    }
  }
}
