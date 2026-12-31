import SwiftUI

/// A way out of a form other than Back, such as opening a session from it, which asks first while the form has changes
/// not saved: Discard drops them and goes, Keep editing stays.
struct UnsavedLeave: Identifiable {
  let id = UUID()
  let go: () -> Void
}

extension View {
  /// Asks before a pushed form with changes not saved is left (`docs/product/leaving-a-form-with-unsaved-changes.md`):
  /// while `dirty`, Back asks whether to discard them, and the sheet holding the form cannot be swiped away. A way out
  /// set in `leaving` asks the same. While a save is under way (`busy`) leaving does nothing: Back is unavailable, the
  /// sheet cannot be swiped away and a way out is dropped.
  func confirmingUnsavedChanges(
    _ dirty: Bool, busy: Bool = false, leaving: Binding<UnsavedLeave?> = .constant(nil),
    showsBack: Bool = true, onDiscard: @escaping () -> Void = {}
  ) -> some View {
    modifier(
      UnsavedChangesModifier(dirty: dirty, busy: busy, leaving: leaving, showsBack: showsBack, onDiscard: onDiscard))
  }
}

private struct UnsavedChangesModifier: ViewModifier {
  let dirty: Bool
  let busy: Bool
  @Binding var leaving: UnsavedLeave?
  let showsBack: Bool
  let onDiscard: () -> Void
  @Environment(\.localizer) private var l
  @Environment(\.dismiss) private var dismiss
  @Environment(\.deviceClient) private var client
  @State private var asking = false
  /// The way out the question was asked for; nil for Back.
  @State private var pending: UnsavedLeave?

  func body(content: Content) -> some View {
    let held = dirty || busy
    content
      .navigationBarBackButtonHidden(held)
      .interactiveDismissDisabled(held)
      .toolbar {
        if held && showsBack {
          ToolbarItem(placement: .cancellationAction) {
            BackButton {
              pending = nil
              asking = true
            }
            .disabled(busy)
          }
        }
      }
      .onChange(of: leaving?.id) {
        guard let leave = leaving else { return }
        leaving = nil
        if busy { return }
        if dirty {
          pending = leave
          asking = true
        } else {
          leave.go()
        }
      }
      .lentConfirmationDialog(l.shared("unsavedChanges.title"), isPresented: $asking, on: client) {
        LentDialog(
          message: l.shared("unsavedChanges.message"),
          // What was typed is discarded only by the person at the device.
          localOnly: true,
          buttons: [
            LentButton(label: l.shared("unsavedChanges.discard"), role: .destructive, effect: .destroy) {
              onDiscard()
              if let pending { pending.go() } else { dismiss() }
            },
            .dismiss(l.shared("unsavedChanges.keep")),
          ])
      }
  }
}
