import SwiftUI

/// Explanatory prose in a native section header or footer, with the section’s typography and color.
struct SectionHint: View {
  let text: String

  init(_ text: String) {
    self.text = text
  }

  var body: some View {
    Text(verbatim: text)
      .textCase(nil)
      .fixedSize(horizontal: false, vertical: true)
      .allowsHitTesting(false)
  }
}
