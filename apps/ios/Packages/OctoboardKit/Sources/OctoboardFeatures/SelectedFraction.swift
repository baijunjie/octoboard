import SwiftUI

/// How many of a list's checkboxes are ticked, as the desktop's `SelectionSummary` shows it: the bare fraction on
/// screen, drawn left to right in every language with even digits, and the full plural sentence for VoiceOver.
struct SelectedFraction: View {
  var selected: Int
  var total: Int
  @Environment(\.localizer) private var l

  var body: some View {
    Text(verbatim: l.shared("common.selectedFraction", l.number(selected), l.number(total)))
      .environment(\.layoutDirection, .leftToRight)
      .monospacedDigit()
      .accessibilityLabel(Text(verbatim: l.shared("common.selectedOf", selected, l.number(total))))
  }
}
