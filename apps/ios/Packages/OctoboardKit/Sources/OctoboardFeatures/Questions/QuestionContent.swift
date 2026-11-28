import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// A single selectable document across the question's otherwise separate controls. The user can narrow the initial
/// selection with the standard handles before quoting or copying it.
struct QuestionSelection: View {
  let text: String
  let selection: ViewerSelection
  @Environment(\.localizer) private var l
  @Environment(\.dismiss) private var dismiss
  @State private var selected: String?

  var body: some View {
    NavigationStack {
      Group {
        #if os(iOS)
          QuestionText(text: text, selection: selection, selected: $selected)
        #else
          ScrollView { Text(verbatim: text).textSelection(.enabled) }
            .scrollEdgeFade()
        #endif
      }
      .padding()
      .navigationTitle(l.shared("common.selectAll"))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          CloseButton { dismiss() }
        }
        ToolbarItemGroup(placement: .confirmationAction) {
          #if os(iOS)
            Button(l.shared("common.copy"), lucide: .copy) {
              copyToPasteboard(selected ?? text)
              dismiss()
            }
            .disabled(selected?.isEmpty == true)
          #endif
          if let quote = selection.quote {
            Button(l.shared("common.quote"), lucide: .textQuote) { quote(selected ?? text) }
              .disabled(selected?.isEmpty == true)
          }
        }
      }
    }
  }
}

#if os(iOS)
  private struct QuestionText: UIViewRepresentable {
    let text: String
    let selection: ViewerSelection
    @Binding var selected: String?

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UITextView {
      let view = FadingTextView()
      NativeScrollEdgeFade.replaceNativeEffects(in: view)
      view.font = .preferredFont(forTextStyle: .body)
      view.adjustsFontForContentSizeCategory = true
      view.isEditable = false
      view.text = text
      view.delegate = context.coordinator
      Task { @MainActor [weak view] in
        view?.becomeFirstResponder()
        view?.selectAll(nil)
      }
      return view
    }

    func updateUIView(_ view: UITextView, context: Context) { context.coordinator.parent = self }

    final class Coordinator: NSObject, UITextViewDelegate {
      var parent: QuestionText
      init(_ parent: QuestionText) { self.parent = parent }

      func textViewDidChangeSelection(_ textView: UITextView) {
        textView.setNeedsLayout()
        let range = textView.selectedRange
        guard range.location != NSNotFound, NSMaxRange(range) <= textView.textStorage.length else { return }
        parent.selected = (textView.text as NSString).substring(with: range)
      }

      func textView(
        _ textView: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]
      ) -> UIMenu? {
        parent.selection.menu(for: textView, range: range, suggested: suggestedActions)
      }
    }
  }
#endif

struct QuestionImages: View {
  let images: [ControlOutput.QuestionImage]
  @State private var index = 0
  @State private var preview = false
  @Environment(\.localizer) private var l

  var body: some View {
    LazyVGrid(columns: [GridItem(.adaptive(minimum: 128), spacing: 12)], spacing: 12) {
      ForEach(images.indices, id: \.self) { position in
        let image = images[position]
        Button {
          index = position
          preview = true
        } label: {
          VStack(spacing: 6) {
            QuestionImage(image: image, zoom: false)
              .frame(maxWidth: .infinity).frame(height: 104)
              .background(.quaternary, in: RoundedRectangle(cornerRadius: 10))
            Text(verbatim: TextMarkdown.withoutMarks(image.description)).font(.footnote).lineLimit(
              2, reservesSpace: true)
          }
        }
        .buttonStyle(.plain).accessibilityLabel(Text(verbatim: TextMarkdown.withoutMarks(image.description)))
      }
    }
    .toastSheet(isPresented: $preview) {
      NavigationStack {
        VStack {
          QuestionImage(image: images[index], zoom: true).id(index)
          Text(verbatim: TextMarkdown.withoutMarks(images[index].description)).font(.subheadline).padding(.horizontal)
          if images.count > 1 {
            HStack {
              Button(l.shared("report.previous")) { index -= 1 }.disabled(index == 0)
              Spacer()
              Text(verbatim: "\(index + 1) / \(images.count)").monospacedDigit()
              Spacer()
              Button(l.shared("report.next")) { index += 1 }.disabled(index + 1 >= images.count)
            }.padding()
          }
        }
        .navigationBarTitleDisplayModeInline()
        .toolbar {
          ToolbarItem(placement: .topBarTrailingCompat) { CloseButton { preview = false } }
        }
      }
    }
  }
}

private struct QuestionImage: View {
  let image: ControlOutput.QuestionImage
  let zoom: Bool
  @State private var loaded: PlatformImage?

  var body: some View {
    Group {
      if let loaded {
        if zoom {
          ZoomableImageView(image: loaded, name: TextMarkdown.withoutMarks(image.description))
        } else {
          Image(platform: loaded).resizable().scaledToFit()
        }
      } else {
        Color.clear
      }
    }
    .task(id: image.url) { loaded = await ReportDataImage.load(image.url, detail: zoom ? .viewer : .page) }
  }
}
