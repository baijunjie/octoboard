import OctoboardClient
import SwiftUI

/// A confirmation over a device's screen, as a native form sheet, the app's one: what will happen, the choices that go
/// with it (`extra`, such as what the daemon's inspection turned up), Cancel and the confirming button, destructive
/// where the product doc says so. `holding` holds the button while what the choices depend on is on its way. Confirming
/// waits for `onConfirm`, the button pending meanwhile, which returns whether the sheet closes: a refusal shown in
/// `failure` keeps it open for another try.
struct ConfirmSheet<Extra: View>: View {
  var title: String
  var subject: String
  var message: String?
  var confirmLabel: String
  var destructive: Bool
  var holding: Bool
  @Binding var failure: DialogFailure?
  var extra: Extra
  var onConfirm: () async -> Bool
  /// Whether the sheet is shown, where the caller presents it itself; nil closes the device screen's sheet (`sheets`).
  var isPresented: Binding<Bool>?

  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @State private var busy = false

  init(
    title: String, subject: String, message: String? = nil, confirmLabel: String, destructive: Bool = false,
    holding: Bool = false, failure: Binding<DialogFailure?> = .constant(nil),
    isPresented: Binding<Bool>? = nil, @ViewBuilder extra: () -> Extra, onConfirm: @escaping () async -> Bool
  ) {
    self.title = title
    self.subject = subject
    self.message = message
    self.confirmLabel = confirmLabel
    self.destructive = destructive
    self.holding = holding
    _failure = failure
    self.extra = extra()
    self.onConfirm = onConfirm
    self.isPresented = isPresented
  }

  var body: some View {
    NavigationStack {
      Form {
        SheetIntroduction(detail: message) {
          ConfirmationSubject(text: subject)
        }
        extra.disabled(busy)
      }
      .scrollEdgeFade()
      .sheetIntroductionSpacing()
      .navigationTitle(Text(verbatim: title))
      .navigationBarTitleDisplayModeInline()
      .loadingToast(busy ? l.shared("common.loading") : nil)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          CloseButton(title: l.shared("common.cancel"), action: close).disabled(busy)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(role: destructive ? .destructive : nil) {
            confirm()
          } label: {
            Text(verbatim: confirmLabel)
          }
          // The bar gives the destructive role no color of its own.
          .tint(destructive ? .red : .accentColor)
          .disabled(holding || busy)
        }
      }
    }
    .decisionSheet()
    .interactiveDismissDisabled(busy)
    .dialogFailure($failure)
  }

  private func confirm() {
    guard !busy else { return }
    busy = true
    Task {
      let closes = await onConfirm()
      busy = false
      if closes { close() }
    }
  }

  private func close() {
    if let isPresented { isPresented.wrappedValue = false } else { sheets?.dismiss() }
  }
}

/// One choice of a confirmation: a switch with a note under it.
struct ConfirmationOption: View {
  var label: String
  var note: String
  @Binding var isOn: Bool

  var body: some View {
    Section {
      Toggle(isOn: $isOn) { Text(verbatim: label) }
    } footer: {
      Text(verbatim: note)
    }
  }
}

/// Named subjects wrap one name in the localizer's directional isolate. Keep the outer pair around the
/// entire name even when the name itself contains directional marks.
struct ConfirmationSubject: View {
  let text: String

  var body: some View {
    if let start = text.firstIndex(of: "\u{2068}"), let end = text.lastIndex(of: "\u{2069}"), start < end {
      let before = Text(verbatim: String(text[..<start]))
      let name = Text(verbatim: String(text[start...end])).fontWeight(.medium).customAttribute(Reference())
      let after = Text(verbatim: String(text[text.index(after: end)...]))
      Text("\(before)\(name)\(after)")
        .lineSpacing(5)
        .textRenderer(ReferenceRenderer())
        .accessibilityLabel(Text(verbatim: text))
    } else {
      Text(verbatim: text)
    }
  }

  private struct Reference: TextAttribute {}

  private struct ReferenceRenderer: TextRenderer {
    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
      for line in layout {
        var bounds = CGRect.null
        for run in line where run[Reference.self] != nil {
          bounds = bounds.union(run.typographicBounds.rect)
        }
        if !bounds.isNull {
          let rect = bounds.insetBy(dx: -3, dy: -1)
          context.fill(Path(roundedRect: rect, cornerRadius: 5), with: .color(.primary.opacity(0.09)))
        }
        context.draw(line)
      }
    }
  }
}
