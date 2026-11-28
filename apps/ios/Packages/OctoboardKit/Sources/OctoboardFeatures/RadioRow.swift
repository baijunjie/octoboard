import SwiftUI

/// One option of a radio list: a 44 pt row with the choice's glyph, its label and, where there is one, a line of small
/// print under it. The row carries the selected trait when chosen; a list holds its rows by disabling them together.
struct RadioRow<Label: View>: View {
  var label: Label
  var description: String?
  var chosen: Bool
  var action: () -> Void

  var body: some View {
    Button(action: action) {
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        (chosen ? LucideIcon.circleDot : .circle).view()
          .alignmentGuide(.firstTextBaseline) { $0.height * 0.8 }
          .foregroundStyle(chosen ? Color.accentColor : .secondary)
          .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 2) {
          label.foregroundStyle(.primary)
          if let description { Footnote(text: description) }
        }
        Spacer(minLength: 0)
      }
      .frame(minHeight: touchTargetSide)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(chosen ? .isSelected : [])
  }
}
