import OctoboardTransport
import SwiftUI

extension View {
  /// Presents the questions the links ask while connecting, one at a time, and answers them.
  func connectionPrompts(_ saved: SavedDevices) -> some View {
    modifier(ConnectionPrompts(saved: saved))
  }
}

private struct ConnectionPrompts: ViewModifier {
  let saved: SavedDevices
  @Environment(\.localizer) private var l

  private var passwordPrompt: PendingPrompt? {
    guard let first = saved.prompts.first, case .password = first.kind else { return nil }
    return first
  }

  private var confirmation: PendingPrompt? {
    guard let first = saved.prompts.first else { return nil }
    if case .password = first.kind { return nil }
    return first
  }

  func body(content: Content) -> some View {
    content
      .sheet(
        item: Binding(
          get: { passwordPrompt },
          set: { if $0 == nil, let prompt = passwordPrompt { saved.answer(prompt.id, password: nil) } })
      ) { prompt in
        PasswordPrompt(
          device: prompt.device, onSubmit: { saved.answer(prompt.id, password: $0) },
          onCancel: { saved.answer(prompt.id, password: nil) }
        )
        .presentationDetents([.medium])
      }
      .alert(
        confirmation.map(title) ?? "",
        isPresented: Binding(
          get: { confirmation != nil },
          set: { if !$0, let prompt = confirmation { saved.answer(prompt.id, confirmed: false) } }),
        presenting: confirmation
      ) { prompt in
        Button(confirmLabel(prompt)) { saved.answer(prompt.id, confirmed: true) }
        Button(cancelLabel(prompt), role: .cancel) { saved.answer(prompt.id, confirmed: false) }
      } message: { prompt in
        Text(verbatim: message(prompt))
      }
  }

  private func title(_ prompt: PendingPrompt) -> String {
    switch prompt.kind {
    case .hostKey: l.shared("remoteDaemons.hostKey.title")
    case .deviceKey: l.app("devices.deviceKey.offer.title")
    default: l.shared("remoteDaemons.noDaemon.title")
    }
  }

  private func confirmLabel(_ prompt: PendingPrompt) -> String {
    switch prompt.kind {
    case .hostKey: l.shared("remoteDaemons.connect")
    case .deviceKey: l.shared("remoteDaemons.deviceKey.offer.confirm")
    default: l.shared("remoteDaemons.noDaemon.confirm")
    }
  }

  /// The answer that declines: for the device key a no that is remembered, so it says so.
  private func cancelLabel(_ prompt: PendingPrompt) -> String {
    if case .deviceKey = prompt.kind { return l.shared("remoteDaemons.deviceKey.offer.decline") }
    return l.shared("common.cancel")
  }

  private func message(_ prompt: PendingPrompt) -> String {
    let name = l.isolated(prompt.device.displayName)
    switch prompt.kind {
    case .deviceKey(let file, let mark, _):
      let device = prompt.device
      return [
        l.app("devices.deviceKey.offer.subject", name),
        l.app(
          "devices.deviceKey.offer.what", l.isolated(file), l.isolated("\(device.user)@\(device.host)"),
          l.isolated(mark)),
        l.app("devices.deviceKey.offer.keep"),
        l.app("devices.deviceKey.offer.later"),
      ].joined(separator: "\n\n")
    case .hostKey(let fingerprint, _):
      return [
        l.shared("remoteDaemons.hostKey.subject", l.isolated(name), l.isolated(fingerprint)),
        l.shared("remoteDaemons.hostKey.compare", l.isolated("ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub")),
      ].joined(separator: "\n\n")
    default:
      return [l.shared("remoteDaemons.noDaemon.subject", l.isolated(name)), l.shared("remoteDaemons.noDaemon.message")]
        .joined(separator: "\n\n")
    }
  }
}

/// Asks for the password of the device's account. It is used for this connection only and not stored.
private struct PasswordPrompt: View {
  let device: Device
  var onSubmit: (String) -> Void
  var onCancel: () -> Void
  @Environment(\.localizer) private var l
  @State private var password = ""
  @State private var attempted = false
  @FocusState private var focused: Bool

  var body: some View {
    NavigationStack {
      Form {
        Section {
          SecureField(
            l.shared("remoteDaemons.secret.password.label"), text: $password,
            prompt: Text(verbatim: l.shared("remoteDaemons.secret.password.placeholder"))
          )
          .fieldName(l.shared("remoteDaemons.secret.password.label"))
          .focused($focused)
          .onSubmit(submit)
          if attempted && password.isEmpty {
            Text(verbatim: l.shared("remoteDaemons.secret.password.required")).foregroundStyle(.red)
          }
        } header: {
          Text(
            verbatim: l.shared("remoteDaemons.secret.subject", l.isolated(device.displayName), l.isolated(device.user))
          )
          .textCase(nil)
        } footer: {
          Text(verbatim: l.shared("remoteDaemons.secret.description"))
        }
      }
      .navigationTitle(l.shared("remoteDaemons.secret.password.title"))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(l.shared("common.cancel"), action: onCancel)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(l.shared("remoteDaemons.connect"), action: submit)
        }
      }
      .onAppear { focused = true }
    }
  }

  private func submit() {
    guard !password.isEmpty else {
      attempted = true
      return
    }
    onSubmit(password)
  }
}
