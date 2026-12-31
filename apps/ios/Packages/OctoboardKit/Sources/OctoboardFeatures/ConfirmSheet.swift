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
  /// The device the sheet's action runs on, which it is lent to (`ClientDialogs`).
  var client: DeviceClient
  /// What `extra` shows, in words, for the lent dialog: its lists, and its options with their state (`lentOption`).
  var details: [String]
  @Binding var failure: DialogFailure?
  var extra: Extra
  var onConfirm: () async -> Bool
  /// Whether the sheet is shown, where the caller presents it itself; nil closes the device screen's sheet (`sheets`).
  var isPresented: Binding<Bool>?

  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @State private var busy = false
  /// Set as the sheet closes itself, so nothing is offered while it goes.
  @State private var closed = false

  init(
    title: String, subject: String, message: String? = nil, confirmLabel: String, destructive: Bool = false,
    holding: Bool = false, client: DeviceClient, details: [String] = [],
    failure: Binding<DialogFailure?> = .constant(nil),
    isPresented: Binding<Bool>? = nil, @ViewBuilder extra: () -> Extra, onConfirm: @escaping () async -> Bool
  ) {
    self.title = title
    self.subject = subject
    self.message = message
    self.confirmLabel = confirmLabel
    self.destructive = destructive
    self.holding = holding
    self.client = client
    self.details = details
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
    .lending(title, lent, to: client)
  }

  private var lent: LentDialog {
    LentDialog(
      message: ([subject, message].compactMap { $0 } + details).joined(separator: "\n\n"),
      buttons: [
        LentButton(label: l.shared("common.cancel"), effect: .dismiss, isEnabled: !busy && !closed, action: close),
        LentButton(
          label: confirmLabel, effect: destructive ? .destroy : .confirm, isEnabled: !holding && !busy && !closed,
          action: confirm),
      ])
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
    closed = true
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

/// The localizer isolates each name. Nested directional marks belong to the enclosing reference.
struct ConfirmationSubject: View {
  let text: String

  var body: some View {
    if let subject {
      subject
        .lineSpacing(5)
        .textRenderer(ReferenceRenderer())
        .accessibilityLabel(Text(verbatim: text))
    } else {
      Text(verbatim: text)
    }
  }

  private var subject: Text? {
    var result = Text(verbatim: "")
    var cursor = text.startIndex
    var start = cursor
    var depth = 0
    var number = 0
    for index in text.indices {
      switch text[index] {
      case "\u{2068}", "\u{2066}", "\u{2067}":
        if depth == 0 { start = index }
        depth += 1
      case "\u{2069}" where depth > 0:
        depth -= 1
        guard depth == 0 else { continue }
        let before = Text(verbatim: String(text[cursor..<start]))
        let name = Text(verbatim: String(text[start...index])).fontWeight(.medium)
          .customAttribute(Reference(number: number))
        result = Text("\(result)\(before)\(name)")
        cursor = text.index(after: index)
        number += 1
      default: break
      }
    }
    guard number > 0 else { return nil }
    return Text("\(result)\(Text(verbatim: String(text[cursor...])))")
  }

  private struct Reference: TextAttribute { let number: Int }

  private struct ReferenceRenderer: TextRenderer {
    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
      for line in layout {
        var bounds: [Int: CGRect] = [:]
        for run in line {
          guard let reference = run[Reference.self] else { continue }
          bounds[reference.number] = (bounds[reference.number] ?? .null).union(run.typographicBounds.rect)
        }
        for box in bounds.values {
          let rect = box.insetBy(dx: -3, dy: -1)
          context.fill(Path(roundedRect: rect, cornerRadius: 5), with: .color(.primary.opacity(0.09)))
        }
        context.draw(line)
      }
    }
  }
}
