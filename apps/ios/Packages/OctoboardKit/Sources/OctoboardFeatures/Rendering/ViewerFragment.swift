import SwiftUI

/// A Markdown fence or one diff row. The surrounding layout still owns the scroll view, diff controls and gutters.
struct ViewerFragment: View {
  let text: AttributedString
  let size: CGFloat
  let wrap: Bool
  @Environment(\.viewerSelection) private var selection

  var body: some View {
    #if os(iOS)
      if let selection, !text.characters.isEmpty {
        FragmentText(text: text, size: size, selection: selection)
          .fixedSize(horizontal: !wrap, vertical: true)
          .frame(maxWidth: wrap ? .infinity : nil, alignment: .leading)
      } else {
        plain
      }
    #else
      plain
    #endif
  }

  private var plain: some View {
    Text(text.characters.isEmpty ? AttributedString(" ") : text)
      .font(.system(size: size, design: .monospaced))
      .lineLimit(wrap ? nil : 1)
      .fixedSize(horizontal: !wrap, vertical: false)
      .frame(maxWidth: wrap ? .infinity : nil, alignment: .leading)
  }
}

#if os(iOS)
  private struct FragmentText: UIViewRepresentable {
    let text: AttributedString
    let size: CGFloat
    let selection: ViewerSelection

    func makeUIView(context: Context) -> UITextView {
      let view = UITextView()
      view.isEditable = false
      view.isScrollEnabled = false
      view.backgroundColor = .clear
      view.textContainerInset = .zero
      view.textContainer.lineFragmentPadding = 0
      view.delegate = context.coordinator
      return view
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
      uiView.sizeThatFits(CGSize(width: proposal.width ?? .greatestFiniteMagnitude, height: .greatestFiniteMagnitude))
    }

    func updateUIView(_ view: UITextView, context: Context) {
      context.coordinator.selection = selection
      let value = NSMutableAttributedString(
        string: String(text.characters),
        attributes: [
          .font: UIFont.monospacedSystemFont(ofSize: size, weight: .regular), .foregroundColor: UIColor.label,
        ])
      var offset = 0
      for run in text.runs {
        let range = NSRange(location: offset, length: String(text[run.range].characters).utf16.count)
        if let color = run.foregroundColor { value.addAttribute(.foregroundColor, value: UIColor(color), range: range) }
        if let fill = run.backgroundColor { value.addAttribute(.backgroundColor, value: UIColor(fill), range: range) }
        offset += range.length
      }
      if view.attributedText != value { view.attributedText = value }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    final class Coordinator: NSObject, UITextViewDelegate {
      var selection: ViewerSelection?

      func textView(
        _ textView: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]
      ) -> UIMenu? {
        selection?.menu(for: textView, range: range, suggested: suggestedActions)
      }
    }
  }
#endif
