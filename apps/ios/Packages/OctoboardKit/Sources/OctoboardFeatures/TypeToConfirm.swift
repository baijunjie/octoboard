import OctoboardClient
import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

extension View {
  /// The confirmation of a deletion that cannot be undone and takes everything at once (Delete all): an alert that asks
  /// for the language's word for delete to be typed. Its confirm button is unavailable until the word is typed, and
  /// does nothing without it, whatever the system makes of an unavailable button in an alert.
  func typeToConfirmDeletion(
    isPresented: Binding<Bool>, on client: DeviceClient, title: String, confirmLabel: String, message: String,
    onConfirm: @escaping () -> Void
  ) -> some View {
    modifier(
      TypeToConfirmModifier(
        isPresented: isPresented, client: client, title: title, confirmLabel: confirmLabel, message: message,
        onConfirm: onConfirm))
  }
}

private struct TypeToConfirmModifier: ViewModifier {
  @Binding var isPresented: Bool
  let client: DeviceClient
  let title: String
  let confirmLabel: String
  let message: String
  let onConfirm: () -> Void
  @Environment(\.localizer) private var l
  @State private var typed = ""

  func body(content: Content) -> some View {
    let word = l.shared("dialog.typeToConfirm.delete")
    let instruction = l.shared("dialog.typeToConfirm.label", l.isolated(word))
    let confirmed = WorkspaceForm.confirmsDeletion(typed: typed, word: word)
    content
      .alert(title, isPresented: $isPresented) {
        TextField(instruction, text: $typed, prompt: Text(verbatim: ""))
          .fieldName(instruction)
          .plainTextInput()
        Button(confirmLabel, role: .destructive) {
          if confirmed { onConfirm() }
        }
        .disabled(!confirmed)
        Button(l.shared("common.cancel"), role: .cancel) {}
      } message: {
        Text(verbatim: message + "\n\n" + instruction)
      }
      #if canImport(UIKit)
        // The alert is UIKit's, and SwiftUI passes its field no name; the field takes the focus as the alert opens.
        .onReceive(NotificationCenter.default.publisher(for: UITextField.textDidBeginEditingNotification)) { note in
          guard isPresented, let field = note.object as? UITextField, field.isInAlert(titled: title) else { return }
          field.accessibilityLabel = instruction
        }
      #endif
      .countedAsQuestion(isPresented)
      // Only the device can type the word, and what is typed is never sent.
      .lending(
        title,
        isPresented
          ? LentDialog(
            message: message, localOnly: true,
            buttons: [.dismiss(l.shared("common.cancel")) { isPresented = false }])
          : nil,
        to: client
      )
      .onChange(of: isPresented) { _, shown in if shown { typed = "" } }
  }
}

#if canImport(UIKit)
  extension UITextField {
    /// Whether the field is one of a system alert with this title.
    fileprivate func isInAlert(titled title: String) -> Bool {
      var responder = next
      while let current = responder {
        if let alert = current as? UIAlertController { return alert.title == title }
        responder = current.next
      }
      return false
    }
  }
#endif
