import OctoboardClient
import SwiftUI

#if os(iOS)
  import UIKit
#endif

/// The file viewer's Quote ("Selecting and copying" in `docs/product/file-viewer.md`): the file's text, selectable, for
/// the part to quote to be chosen; Quote writes it into the composer of the session the screen shows as a block quote
/// and closes the sheet, the composer taking keyboard focus as it next shows. The viewer's own text is drawn line by line
/// and selects within one line at a time, so the choice is made here, where the whole text selects as one.
struct QuoteSheet: View {
  let title: String
  let text: String
  let input: ComposerInput
  var done: () -> Void
  @State private var selected = ""
  @Environment(\.localizer) private var l

  var body: some View {
    NavigationStack {
      SelectableText(text: text, quoteTitle: l.shared("common.quote"), selected: $selected, quote: quote)
        .ignoresSafeArea(.container, edges: .bottom)
        .navigationTitle(Text(verbatim: title))
        .navigationBarTitleDisplayModeInline()
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button(l.shared("common.cancel"), action: done)
          }
          ToolbarItem(placement: .confirmationAction) {
            Button(l.shared("common.quote")) { quote(selected) }
              .disabled(selected.allSatisfy(\.isWhitespace))
          }
        }
    }
  }

  private func quote(_ text: String) {
    guard !text.allSatisfy(\.isWhitespace) else { return }
    input.quote(text, announcing: l.app("composer.addedToMessage"))
    done()
  }
}

/// Read-only text that selects as a whole, its edit menu offering Quote beside Copy.
private struct SelectableText: View {
  let text: String
  let quoteTitle: String
  @Binding var selected: String
  var quote: (String) -> Void

  var body: some View {
    #if os(iOS)
      SelectableTextView(text: text, quoteTitle: quoteTitle, selected: $selected, quote: quote)
    #else
      ScrollView { Text(verbatim: text).textSelection(.enabled) }
    #endif
  }
}

#if os(iOS)
  private struct SelectableTextView: UIViewRepresentable {
    let text: String
    let quoteTitle: String
    @Binding var selected: String
    var quote: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UITextView {
      let view = UITextView()
      view.isEditable = false
      view.isSelectable = true
      view.alwaysBounceVertical = true
      view.adjustsFontForContentSizeCategory = true
      // The footnote size at the default text size, scaled with Dynamic Type; code, read left to right in any language.
      view.font = UIFontMetrics(forTextStyle: .footnote).scaledFont(
        for: UIFont.monospacedSystemFont(ofSize: 13, weight: .regular))
      view.semanticContentAttribute = .forceLeftToRight
      view.textAlignment = .left
      view.textContainerInset = UIEdgeInsets(top: 12, left: 10, bottom: 12, right: 10)
      view.text = text
      view.delegate = context.coordinator
      return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
      context.coordinator.parent = self
      if view.text != text { view.text = text }
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate {
      var parent: SelectableTextView

      init(_ parent: SelectableTextView) {
        self.parent = parent
      }

      func textViewDidChangeSelection(_ textView: UITextView) {
        let range = textView.selectedRange
        parent.selected = range.length > 0 ? (textView.text as NSString).substring(with: range) : ""
      }

      func textView(
        _ textView: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]
      ) -> UIMenu? {
        guard range.length > 0 else { return nil }
        let text = (textView.text as NSString).substring(with: range)
        let quote = UIAction(title: parent.quoteTitle, image: UIImage(systemName: "text.quote")) { [parent] _ in
          parent.quote(text)
        }
        return UIMenu(children: [quote] + suggestedActions)
      }
    }
  }
#endif
