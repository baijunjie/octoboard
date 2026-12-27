import OctoboardTransport
import SwiftUI

/// Adds a device from connection details entered in the field.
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
          LinkInputRow(text: $text) {
            MultilineInput(
              name: l.shared("remoteDaemons.form.details"), text: $text,
              prompt: "octoboard+ssh://…", height: .lines(1...8)
            )
            .plainTextInput()
            .onChange(of: text) { invalid = false }
          }
        } header: {
          Text(verbatim: l.shared("remoteDaemons.form.details"))
        } footer: {
          VStack(alignment: .leading, spacing: 6) {
            if invalid { FormError(text: l.shared("remoteDaemons.form.details.invalid", l.isolated(Self.command))) }
            SectionHint(l.shared("remoteDaemons.form.details.description", l.isolated(Self.command)))
          }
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

/// The button's hit area fits inside a normal form row, without extra vertical cell padding.
struct LinkInputRow<Field: View>: View {
  @Binding var text: String
  @ViewBuilder let field: () -> Field

  var body: some View {
    HStack {
      field()
      LinkPasteButton(text: $text).layoutPriority(1)
    }
    .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
  }
}

/// Request text only when the user taps Paste. Never preview the clipboard in the form.
private struct LinkPasteButton: View {
  @Binding var text: String
  @Environment(\.scenePhase) private var phase
  @State private var hasText = false
  @Environment(\.localizer) private var l

  var body: some View {
    #if os(iOS)
      Button {
        let board = PasteClipboard.board
        hasText = board.hasStrings
        guard hasText, let value = board.string else { return }
        text = value
      } label: {
        Text(verbatim: l.shared("common.paste"))
          .frame(minWidth: touchTargetSide, minHeight: touchTargetSide, alignment: .trailing)
          .contentShape(Rectangle())
      }
      .buttonStyle(.borderless)
      .accessibilityIdentifier("link-paste")
      .disabled(!hasText)
      .onChange(of: phase, initial: true) {
        if phase == .active { hasText = PasteClipboard.board.hasStrings }
      }
      .onReceive(NotificationCenter.default.publisher(for: UIPasteboard.changedNotification)) { _ in
        if phase == .active { hasText = PasteClipboard.board.hasStrings }
      }
    #else
      PasteButton(payloadType: String.self) { values in
        guard let value = values.first else { return }
        Task { @MainActor in text = value }
      }
      .labelStyle(.titleOnly)
      .buttonStyle(.borderless)
    #endif
  }
}
