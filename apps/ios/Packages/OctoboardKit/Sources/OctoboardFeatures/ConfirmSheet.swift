import OctoboardClient
import SwiftUI

/// A confirmation over a device's screen, as a native form sheet, the app's one: what will happen, the choices that go
/// with it (`extra`, such as what the daemon's inspection turned up), Cancel and the confirming button, destructive
/// where the product doc says so. `typeToConfirm` asks for a word to be typed before the button works; `holding` holds
/// the button while what the choices depend on is on its way. Confirming waits for `onConfirm`, the button pending
/// meanwhile, which returns whether the sheet closes: a refusal shown in `failure` keeps it open for another try.
struct ConfirmSheet<Extra: View>: View {
  var title: String
  var subject: String
  var message: String?
  var confirmLabel: String
  var destructive: Bool
  var typeToConfirm: String?
  var holding: Bool
  @Binding var failure: DialogFailure?
  var extra: Extra
  var onConfirm: () async -> Bool
  /// Whether the sheet is shown, where the caller presents it itself; nil closes the device screen's sheet (`sheets`).
  var isPresented: Binding<Bool>?

  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @State private var typed = ""
  @State private var busy = false

  init(
    title: String, subject: String, message: String? = nil, confirmLabel: String, destructive: Bool = false,
    typeToConfirm: String? = nil, holding: Bool = false, failure: Binding<DialogFailure?> = .constant(nil),
    isPresented: Binding<Bool>? = nil, @ViewBuilder extra: () -> Extra, onConfirm: @escaping () async -> Bool
  ) {
    self.title = title
    self.subject = subject
    self.message = message
    self.confirmLabel = confirmLabel
    self.destructive = destructive
    self.typeToConfirm = typeToConfirm
    self.holding = holding
    _failure = failure
    self.extra = extra()
    self.onConfirm = onConfirm
    self.isPresented = isPresented
  }

  private var confirmed: Bool {
    typeToConfirm.map { ConsoleForm.confirmsDeletion(typed: typed, word: $0) } ?? true
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          Text(verbatim: subject).font(.headline)
          if let message { Text(verbatim: message) }
        }
        extra.disabled(busy)
        if let typeToConfirm {
          Section {
            LockableText(text: $typed, locked: busy) { field in
              TextField(l.shared("dialog.typeToConfirm.label", l.isolated(typeToConfirm)), text: field)
                .fieldName(l.shared("dialog.typeToConfirm.label", l.isolated(typeToConfirm)))
                .plainTextInput()
            }
          }
        }
      }
      .navigationTitle(Text(verbatim: title))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(l.shared("common.cancel"), action: close).disabled(busy)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(role: destructive ? .destructive : nil) {
            confirm()
          } label: {
            Text(verbatim: confirmLabel).pendingLabel(busy)
          }
          .disabled(holding || !confirmed)
        }
      }
    }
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
