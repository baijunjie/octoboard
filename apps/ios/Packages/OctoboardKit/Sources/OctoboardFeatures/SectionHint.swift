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

/// A summary of the whole sheet, independent of the groups that follow it.
struct SheetIntroduction<Summary: View>: View {
  let detail: String?
  @ViewBuilder let summary: Summary

  var body: some View {
    Section {
      VStack(alignment: .leading, spacing: 8) {
        summary.font(.body)
        if let detail {
          Text(verbatim: detail).font(.subheadline).foregroundStyle(.secondary)
        }
      }
      .fixedSize(horizontal: false, vertical: true)
    }
  }
}

extension View {
  func sheetIntroductionSpacing() -> some View {
    #if os(iOS)
      listSectionSpacing(16)
        .contentMargins(.top, 12, for: .scrollContent)
    #else
      self
    #endif
  }
}
