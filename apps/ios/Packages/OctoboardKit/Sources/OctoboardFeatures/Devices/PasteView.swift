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
          TextField(text: $text, axis: .vertical) {
            Text(verbatim: "octoboard+ssh://…")
          }
          .fieldName(l.shared("remoteDaemons.form.details"))
          .lineLimit(3...8)
          .plainTextInput()
          .font(.body.monospaced())
          .onChange(of: text) { invalid = false }
          // The system's paste button reads the clipboard on the person's own tap, so no paste prompt is raised.
          PasteButton(payloadType: String.self) { strings in
            guard let pasted = strings.first else { return }
            Task { @MainActor in text = pasted }
          }
        } footer: {
          VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: l.shared("remoteDaemons.form.details.description", l.isolated(Self.command)))
            if invalid {
              Text(verbatim: l.shared("remoteDaemons.form.details.invalid", l.isolated(Self.command)))
                .foregroundStyle(.red)
            }
          }
        }
      }
      .navigationTitle(l.app("devices.pasteDetails"))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(l.shared("common.cancel"), action: onCancel)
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
    }
  }
}
