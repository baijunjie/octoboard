import OctoboardClient
import SwiftUI

/// A form shown over Settings for one of the section's dialogs (adding an agent or an account, a login, a removal). It
/// is a local sheet: Settings is itself the device's one sheet, so a dialog inside it cannot go through `sheets`.
struct AccountsSheet<Content: View>: View {
  var title: String
  var confirmLabel: String?
  var destructive = false
  var confirmDisabled = false
  var dismissLabel: String
  var onDismiss: () -> Void
  var onConfirm: (() -> Void)?
  @ViewBuilder var content: () -> Content

  var body: some View {
    NavigationStack {
      Form { content() }
        .navigationTitle(title)
        .navigationBarTitleDisplayModeInline()
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button(dismissLabel, action: onDismiss)
          }
          if let confirmLabel, let onConfirm {
            ToolbarItem(placement: .confirmationAction) {
              Button(confirmLabel, role: destructive ? .destructive : nil, action: onConfirm)
                .disabled(confirmDisabled)
            }
          }
        }
    }
  }
}
