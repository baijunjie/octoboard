import OctoboardClient
import SwiftUI

/// The find bar's state: whether it is open, its query and switches, and what the last search found.
struct ViewerFindState: Equatable {
  var isOpen = false
  var editing = false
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

/// Keep the full width for the query. The navigation bar owns Close find.
struct ViewerFindBar: View {
  @Binding var state: ViewerFindState
  @Environment(\.localizer) private var l

  var body: some View {
    #if os(iOS)
      FindField(state: $state, title: l.shared("viewer.find"))
        .fixedSize(horizontal: false, vertical: true)
        .onAppear { state.editing = true }
        .onDisappear { state.editing = false }
    #else
      TextField(l.shared("viewer.find"), text: $state.query)
        .onSubmit { state.step(forward: true) }
    #endif
  }
}

#if os(iOS)
  /// A bottom navigation toolbar can sit behind the keyboard. Keep the same system toolbar in the
  /// viewer's safe area as the keyboard appears and disappears.
  struct ViewerFindToolbar: UIViewRepresentable {
    @Binding var state: ViewerFindState
    @Environment(\.localizer) private var l

    final class Coordinator {
      var previous: ViewerFindState?
      var language: String?
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIToolbar { UIToolbar() }

    func updateUIView(_ bar: UIToolbar, context: Context) {
      // The accent can change without a new query or language. Let image items inherit it from the bar.
      let accent = Color.accentColor.resolve(in: context.environment)
      bar.tintColor = UIColor(Color(accent))
      // Setting items invalidates the toolbar's intrinsic size and can itself trigger another update.
      let coordinator = context.coordinator
      guard coordinator.previous != state || coordinator.language != l.language else { return }
      coordinator.previous = state
      coordinator.language = l.language
      let options = UIBarButtonItem(
        image: LucideIcon.slidersHorizontal.uiImage,
        menu: UIMenu(children: [
          option("viewer.find.matchCase", .caseSensitive, $state.options.matchCase),
          option("viewer.find.wholeWord", .wholeWord, $state.options.wholeWord),
          option("viewer.find.regex", .regex, $state.options.regex),
        ]))
      options.accessibilityLabel = l.app("viewer.find.options")
      var items: [UIBarButtonItem] = [options, .flexibleSpace()]
      if !state.query.isEmpty {
        let label = UILabel()
        label.font = .preferredFont(forTextStyle: .subheadline)
        label.adjustsFontForContentSizeCategory = true
        label.textColor = state.result.invalid ? UIColor(SemanticForeground.fieldError.color) : .secondaryLabel
        label.text = count
        label.accessibilityLabel = spokenCount
        let status = UIBarButtonItem(customView: label)
        if #available(iOS 26, *) { status.hidesSharedBackground = true }
        items += [status, .flexibleSpace()]
      }
      items += [stepButton(forward: false), stepButton(forward: true)]
      if state.editing {
        let hide = UIBarButtonItem(
          image: KeyboardDismissIcon.uiImage,
          primaryAction: UIAction { _ in state.editing = false })
        hide.accessibilityLabel = l.app("terminal.key.hideKeyboard")
        items += [.flexibleSpace(), hide]
      }
      bar.items = items
    }

    private func option(_ key: String, _ icon: LucideIcon, _ value: Binding<Bool>) -> UIAction {
      UIAction(title: l.shared(key), image: icon.uiImage, state: value.wrappedValue ? .on : .off) { _ in
        value.wrappedValue.toggle()
      }
    }

    private func stepButton(forward: Bool) -> UIBarButtonItem {
      let icon: LucideIcon = forward ? .chevronDown : .chevronUp
      let button = UIBarButtonItem(
        image: icon.uiImage, primaryAction: UIAction { _ in state.step(forward: forward) })
      button.accessibilityLabel = l.shared(forward ? "viewer.find.next" : "viewer.find.previous")
      button.isEnabled = !state.highlights.isEmpty
      return button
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
      if state.result.invalid { return l.shared("viewer.find.invalidShort") }
      let total = state.result.matches.count
      if total == 0 { return l.shared("viewer.find.none") }
      let shownTotal = total.formatted(.number.locale(l.locale)) + (state.result.capped ? "+" : "")
      return "\(((state.currentHighlight ?? -1) + 1).formatted(.number.locale(l.locale)))/\(shownTotal)"
    }
  }

  private struct FindField: UIViewRepresentable {
    @Binding var state: ViewerFindState
    let title: String

    func makeCoordinator() -> Coordinator { Coordinator(state: $state) }

    func makeUIView(context: Context) -> UISearchBar {
      let bar = UISearchBar()
      bar.searchBarStyle = .minimal
      bar.autocapitalizationType = .none
      bar.autocorrectionType = .no
      bar.returnKeyType = .next
      bar.delegate = context.coordinator
      return bar
    }

    func updateUIView(_ bar: UISearchBar, context: Context) {
      bar.placeholder = title
      bar.searchTextField.accessibilityLabel = title
      if bar.text != state.query { bar.text = state.query }
      if state.editing && !bar.searchTextField.isFirstResponder {
        bar.becomeFirstResponder()
      } else if !state.editing && bar.searchTextField.isFirstResponder {
        bar.resignFirstResponder()
      }
    }

    final class Coordinator: NSObject, UISearchBarDelegate {
      @Binding var state: ViewerFindState

      init(state: Binding<ViewerFindState>) { _state = state }

      func searchBarTextDidBeginEditing(_ searchBar: UISearchBar) { state.editing = true }
      func searchBarTextDidEndEditing(_ searchBar: UISearchBar) { state.editing = false }

      func searchBar(_ searchBar: UISearchBar, textDidChange searchText: String) {
        state.query = searchText
      }

      func searchBarSearchButtonClicked(_ searchBar: UISearchBar) {
        state.step(forward: true)
      }
    }
  }
#endif
