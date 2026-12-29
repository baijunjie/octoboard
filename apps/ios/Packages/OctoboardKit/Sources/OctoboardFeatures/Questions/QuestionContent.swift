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
  let open: (Int) -> Void

  var body: some View {
    LazyVGrid(columns: [GridItem(.adaptive(minimum: 128), spacing: 12)], spacing: 12) {
      ForEach(images.indices, id: \.self) { position in
        let image = images[position]
        let caption = TextMarkdown.withoutMarks(image.description)
        DimmingTapButton(name: caption) {
          open(position)
        } label: {
          VStack(spacing: 6) {
            QuestionImage(image: image, zoom: false)
              .frame(maxWidth: .infinity).frame(height: 104)
              .background(.quaternary, in: RoundedRectangle(cornerRadius: 10))
            Text(verbatim: caption).font(.footnote).lineLimit(2, reservesSpace: true)
          }
          .contentShape(Rectangle())
        }
      }
    }
  }
}

struct QuestionImagePreview: View {
  let images: [ControlOutput.QuestionImage]
  @State var index: Int
  @Environment(\.dismiss) private var dismiss
  @Environment(\.localizer) private var l

  var body: some View {
    NavigationStack {
      previewContent
        .navigationTitle(Text(verbatim: caption))
        .navigationBarTitleDisplayModeInline()
        .toolbar {
          ToolbarItem(placement: .principal) {
            SidebarText(caption).font(.headline).accessibilityAddTraits(.isHeader)
          }
          ToolbarItem(placement: .cancellationAction) { CloseButton { dismiss() } }
        }
        .onChange(of: images.count, initial: true) {
          if !images.indices.contains(index) { dismiss() }
        }
    }
  }

  private var caption: String {
    images.indices.contains(index) ? TextMarkdown.withoutMarks(images[index].description) : ""
  }

  private var previewContent: some View {
    VStack {
      if images.indices.contains(index) {
        let image = images[index]
        QuestionImage(image: image, zoom: true, onPage: images.count > 1 ? { step in move(step) } : nil)
          .id(index)
        if images.count > 1 {
          HStack {
            pageButton(.chevronLeft, label: l.shared("report.previous"), step: -1)
            Spacer()
            Text(verbatim: l.shared("report.position", l.number(index + 1), l.number(images.count)))
              .foregroundStyle(.secondary)
              .monospacedDigit()
              .environment(\.layoutDirection, .leftToRight)
            Spacer()
            pageButton(.chevronRight, label: l.shared("report.next"), step: 1)
          }
          .padding(.horizontal)
          .padding(.bottom, 8)
        }
      }
    }
  }

  @ViewBuilder
  private func pageButton(_ icon: LucideIcon, label: String, step: Int) -> some View {
    let button = Button {
      move(step)
    } label: {
      icon.actionIcon().flipsForRightToLeftLayoutDirection(true)
        .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
    }
    .accessibilityLabel(label)
    .disabled(!images.indices.contains(index + step))

    if #available(iOS 26, macOS 26, *) {
      button.buttonStyle(.glass).buttonBorderShape(.circle)
    } else {
      button
    }
  }

  private func move(_ step: Int) {
    guard images.indices.contains(index + step) else { return }
    index += step
  }
}

private struct QuestionImage: View {
  let image: ControlOutput.QuestionImage
  let zoom: Bool
  var onPage: ((Int) -> Void)? = nil
  @State private var loaded: PlatformImage?

  var body: some View {
    Group {
      if let loaded {
        if zoom {
          ZoomableImageView(image: loaded, name: TextMarkdown.withoutMarks(image.description), onPage: onPage)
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
