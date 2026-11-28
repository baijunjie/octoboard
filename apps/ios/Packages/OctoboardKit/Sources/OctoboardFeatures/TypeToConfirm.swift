import OctoboardClient
import SwiftUI

extension View {
  /// The confirmation of a deletion that cannot be undone and takes everything at once (Delete all): an alert that asks
  /// for the language's word for delete to be typed. Its confirm button is unavailable until the word is typed, and
  /// does nothing without it, whatever the system makes of an unavailable button in an alert.
  func typeToConfirmDeletion(
    isPresented: Binding<Bool>, title: String, confirmLabel: String, message: String,
    onConfirm: @escaping () -> Void
  ) -> some View {
    modifier(
      TypeToConfirmModifier(
        isPresented: isPresented, title: title, confirmLabel: confirmLabel, message: message, onConfirm: onConfirm))
  }
}

private struct TypeToConfirmModifier: ViewModifier {
  @Binding var isPresented: Bool
  let title: String
  let confirmLabel: String
  let message: String
  let onConfirm: () -> Void
  @Environment(\.localizer) private var l
  @State private var typed = ""

  func body(content: Content) -> some View {
    let word = l.shared("dialog.typeToConfirm.delete")
    let confirmed = ConsoleForm.confirmsDeletion(typed: typed, word: word)
    content
      .alert(title, isPresented: $isPresented) {
        TextField(l.shared("dialog.typeToConfirm.label", l.isolated(word)), text: $typed)
          .fieldName(l.shared("dialog.typeToConfirm.label", l.isolated(word)))
          .plainTextInput()
        Button(confirmLabel, role: .destructive) {
          if confirmed { onConfirm() }
        }
        .disabled(!confirmed)
        Button(l.shared("common.cancel"), role: .cancel) {}
      } message: {
        Text(verbatim: message)
      }
      .onChange(of: isPresented) { _, shown in if shown { typed = "" } }
  }
}
