import SwiftUI

/// Keep Textual's links, images and selection interaction. The hosting controller joins its responder chain
/// so the edit menu can read the current piece through UITextInput without reaching into Textual's model.
struct ViewerDocument: View {
  let document: MarkdownView
  @Environment(\.viewerSelection) private var selection

  var body: some View {
    #if os(iOS)
      DocumentHost(document: document, selection: selection)
    #else
      ScrollView { document.padding() }
        .scrollEdgeFade()
    #endif
  }
}

#if os(iOS)
  private struct DocumentHost: UIViewControllerRepresentable {
    let document: MarkdownView
    let selection: ViewerSelection?

    var content: some View {
      ScrollView { document.padding() }
        .scrollEdgeFade()
        .environment(\.viewerSelection, selection)
    }

    func makeUIViewController(context: Context) -> DocumentController {
      let controller = DocumentController(rootView: AnyView(content))
      controller.selection = selection
      controller.source = document.markdown
      return controller
    }

    func updateUIViewController(_ controller: DocumentController, context: Context) {
      controller.selection = selection
      controller.source = document.markdown
      controller.rootView = AnyView(content)
    }
  }

  private final class DocumentController: UIHostingController<AnyView> {
    var selection: ViewerSelection?
    var source = ""

    override func buildMenu(with builder: any UIMenuBuilder) {
      super.buildMenu(with: builder)
      guard builder.system == .context, let selection,
        let input = selectedInput(view), !(input is UITextView),
        let range = input.selectedTextRange, let text = input.text(in: range),
        text.contains(where: { !$0.isWhitespace })
      else { return }
      let entirePiece =
        input.compare(range.start, to: input.beginningOfDocument) == .orderedSame
        && input.compare(range.end, to: input.endOfDocument) == .orderedSame
      let whole = entirePiece && MarkdownBlock.split(source).count == 1
      var actions: [UIMenuElement] = []
      if let quote = selection.quote {
        let selected = whole ? source : text
        actions.append(UIAction(title: selection.title, image: LucideIcon.textQuote.uiImage) { _ in quote(selected) })
      }
      if !entirePiece {
        actions.append(
          UIAction(title: selection.selectAll) { [weak input] _ in
            guard let input else { return }
            input.selectedTextRange = input.textRange(from: input.beginningOfDocument, to: input.endOfDocument)
          })
      }
      if whole {
        // The desktop copies the original Markdown when the selection covers the entire rendered file.
        builder.replaceChildren(ofMenu: .standardEdit) { [source] children in
          children.map { item in
            guard let command = item as? UICommand, command.action == #selector(UIResponderStandardEditActions.copy(_:))
            else { return item }
            return UIAction(title: command.title, image: command.image) { _ in copyToPasteboard(source) }
          }
        }
      }
      builder.insertChild(UIMenu(options: .displayInline, children: actions), atStartOfMenu: .standardEdit)
    }

    private func selectedInput(_ view: UIView) -> (any UITextInput)? {
      if view.isFirstResponder { return view as? any UITextInput }
      for child in view.subviews {
        if let input = selectedInput(child) { return input }
      }
      return nil
    }
  }
#endif
