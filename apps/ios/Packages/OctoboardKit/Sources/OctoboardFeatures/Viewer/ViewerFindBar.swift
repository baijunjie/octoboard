import OctoboardClient
import SwiftUI

/// The find bar's state: whether it is open, its query and switches, and what the last search found.
struct ViewerFindState: Equatable {
  var isOpen = false
  var query = ""
  var options = ViewerFindOptions()
  var result = ViewerFindResult.empty
  /// The current match, an index into `result.matches`.
  var current = 0

  /// The matches to highlight, none while the bar is closed or the query empty.
  var highlights: [Range<String.Index>] { isOpen && !query.isEmpty ? result.matches : [] }

  var currentHighlight: Int? {
    highlights.isEmpty ? nil : min(current, highlights.count - 1)
  }

  mutating func step(forward: Bool) {
    current = ViewerFind.step(current, count: result.matches.count, forward: forward)
  }
}

/// Find in the file ("Finding in the file viewer"): a query field with the count "n of m", Previous and Next match, the
/// switches Match case, Whole word and Use regular expression, and Close find. Enter steps to the next match.
struct ViewerFindBar: View {
  @Binding var state: ViewerFindState
  @Environment(\.localizer) private var l
  @FocusState private var focused: Bool

  var body: some View {
    VStack(spacing: 0) {
      Divider()
      HStack(spacing: 4) {
        TextField(l.shared("common.search"), text: $state.query)
          .fieldName(l.shared("viewer.find"))
          .textFieldStyle(.roundedBorder)
          .focused($focused)
          .submitLabel(.next)
          .autocorrectionDisabled()
          #if os(iOS)
            .textInputAutocapitalization(.never)
          #endif
          .onSubmit {
            state.step(forward: true)
            focused = true
          }
        Text(verbatim: count)
          .font(.footnote.monospacedDigit())
          .foregroundStyle(state.result.invalid ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary))
          .lineLimit(1)
          .fixedSize()
          .accessibilityLabel(Text(verbatim: spokenCount))
        Button {
          state.step(forward: false)
        } label: {
          Image(systemName: "chevron.up").touchTarget()
        }
        .accessibilityLabel(Text(verbatim: l.shared("viewer.find.previous")))
        .disabled(state.result.matches.isEmpty)
        Button {
          state.step(forward: true)
        } label: {
          Image(systemName: "chevron.down").touchTarget()
        }
        .accessibilityLabel(Text(verbatim: l.shared("viewer.find.next")))
        .disabled(state.result.matches.isEmpty)
        options
        Button {
          state.isOpen = false
        } label: {
          Image(systemName: "xmark.circle.fill")
            .foregroundStyle(.secondary)
            .touchTarget()
        }
        .accessibilityLabel(Text(verbatim: l.shared("viewer.find.close")))
      }
      .padding(.horizontal)
      .padding(.vertical, 8)
    }
    .background(.bar)
    .onAppear { focused = true }
  }

  private var options: some View {
    Menu {
      Toggle(l.shared("viewer.find.matchCase"), isOn: $state.options.matchCase)
      Toggle(l.shared("viewer.find.wholeWord"), isOn: $state.options.wholeWord)
      Toggle(l.shared("viewer.find.regex"), isOn: $state.options.regex)
    } label: {
      Image(systemName: "slider.horizontal.3").touchTarget()
    }
    .accessibilityLabel(Text(verbatim: l.app("viewer.find.options")))
  }

  /// "3 of 13", "5,000 of 5,000+" or nothing for an empty query.
  private var spokenCount: String {
    if state.result.invalid { return l.shared("viewer.find.invalid") }
    if state.query.isEmpty { return "" }
    let total = state.result.matches.count
    if total == 0 { return l.shared("viewer.find.none") }
    let current = (state.currentHighlight ?? 0) + 1
    let shownTotal = total.formatted(.number.locale(l.locale))
    let shownCurrent = current.formatted(.number.locale(l.locale))
    return l.shared(state.result.capped ? "viewer.find.countMore" : "viewer.find.count", shownCurrent, shownTotal)
  }

  /// The count written short: "3/13".
  private var count: String {
    if state.result.invalid { return l.shared("viewer.find.invalid") }
    if state.query.isEmpty { return "" }
    let total = state.result.matches.count
    let shownTotal = total.formatted(.number.locale(l.locale)) + (state.result.capped ? "+" : "")
    return "\(((state.currentHighlight ?? -1) + 1).formatted(.number.locale(l.locale)))/\(shownTotal)"
  }
}
