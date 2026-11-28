import OctoboardTransport
import SwiftUI

/// Adds a device from connection details pasted from the clipboard or into the field.
struct PasteView: View {
  var onDetails: (ConnectionDetails) -> Void
  var onCancel: () -> Void
  @Environment(\.localizer) private var l
  @State private var text = ""
  @State private var invalid = false

  private static let command = "octoboardd connection"

  var body: some View {
    NavigationStack {
      Form {
        Section {
          VStack(alignment: .leading, spacing: 4) {
            MultilineInput(
              name: l.shared("remoteDaemons.form.details"), text: $text,
              prompt: "octoboard+ssh://…", height: .lines(3...8)
            )
            .plainTextInput()
            .font(.body.monospaced())
            .onChange(of: text) { invalid = false }
            if invalid {
              FormError(text: l.shared("remoteDaemons.form.details.invalid", l.isolated(Self.command)))
            }
          }
          // The system's paste button reads the clipboard on the person's own tap, so no paste prompt is raised.
          PasteButton(payloadType: String.self) { strings in
            guard let pasted = strings.first else { return }
            Task { @MainActor in text = pasted }
          }
          .frame(maxWidth: .infinity, alignment: .trailing)
        } header: {
          Text(verbatim: l.shared("remoteDaemons.form.details"))
        } footer: {
          Text(verbatim: l.shared("remoteDaemons.form.details.description", l.isolated(Self.command)))
        }
      }
      .scrollEdgeFade()
      .navigationTitle(l.app("devices.importFromLink"))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          CloseButton(title: l.shared("common.cancel"), action: onCancel)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(l.app("devices.continue"), action: submit)
            .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
      }
    }
  }

  private func submit() {
    if let details = ConnectionDetails(text) {
      onDetails(details)
    } else {
      invalid = true
      AccessibilityNotification.Announcement(
        l.shared("remoteDaemons.form.details.invalid", l.isolated(Self.command))
      ).post()
    }
  }
}
