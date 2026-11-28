import SwiftUI

/// A line of small print under a row, as the rows of Settings carry their descriptions.
struct Footnote: View {
  var text: String
  var tone: HierarchicalShapeStyle = .secondary

  var body: some View {
    Text(verbatim: text).font(.footnote).foregroundStyle(tone)
  }
}

/// A line saying what is wrong with what was typed.
struct FormError: View {
  var text: String

  var body: some View {
    Text(verbatim: text).font(.footnote).foregroundStyle(SemanticForeground.fieldError.color)
  }
}

/// A form field with its name shown above it at all times, not only as a placeholder that goes once it is filled. The
/// field carries the name for VoiceOver (`fieldName`), so the shown one is hidden from it and not read twice.
struct LabelledField<Content: View>: View {
  var title: String
  @ViewBuilder var content: Content

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(verbatim: title).font(.footnote).foregroundStyle(.secondary).accessibilityHidden(true)
      content
    }
  }
}

/// The system's own words behind Details, closed until opened.
struct DetailsDisclosure: View {
  var text: String
  @Environment(\.localizer) private var l

  var body: some View {
    DisclosureGroup {
      Text(verbatim: text)
        .font(.caption)
        .foregroundStyle(.secondary)
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
    } label: {
      Text(verbatim: l.shared("error.details")).font(.footnote)
    }
  }
}
