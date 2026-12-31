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

  @State private var activeSheet: PendingPrompt?

  private var confirmation: PendingPrompt? {
    guard activeSheet == nil, let first = saved.prompts.first, case .startDaemon = first.kind else { return nil }
    return first
  }

  /// The first key that was not added, once no question is on the screen.
  private var notAdded: KeyNotAddedNotice? {
    activeSheet == nil && saved.prompts.isEmpty ? saved.keyNotAddedNotices.first : nil
  }

  /// A half-height sheet on an iPad in landscape has to move up for the keyboard, and the field loses the focus it took
  /// as it appeared, before the keyboard is up. A full-height one already has its field above the keyboard.
  private static var passwordDetent: PresentationDetent {
    #if os(iOS)
      UIDevice.current.userInterfaceIdiom == .pad ? .large : .medium
    #else
      .medium
    #endif
  }

  private func promptTitle(_ prompt: PendingPrompt) -> String {
    switch prompt.kind {
    case .password: l.shared("remoteDaemons.secret.password.title")
    case .privateKeyText: l.app("devices.signIn.keyText.title")
    case .hostKey: l.shared("remoteDaemons.hostKey.title")
    case .deviceKey: l.shared("remoteDaemons.deviceKey.offer.title")
    case .startDaemon: ""
    }
  }

  /// A question of signing in or trust, answered only on the device; an application may only call it off, and not the
  /// device key's, whose no is remembered.
  private func promptDialog(_ prompt: PendingPrompt) -> LentDialog {
    let cancel = l.shared("common.cancel")
    let buttons: [LentButton] =
      switch prompt.kind {
      case .password, .privateKeyText: [.dismiss(cancel) { saved.cancel(prompt.id) }]
      case .hostKey: [.dismiss(cancel) { saved.answer(prompt.id, confirmed: false) }]
      case .deviceKey, .startDaemon: []
      }
    return LentDialog(subject: "\(prompt.id)", buttons: buttons)
  }

  private func advance() {
    guard activeSheet == nil, let first = saved.prompts.first, confirmation == nil else { return }
    saved.presentingPromptSheet = true
    activeSheet = first
  }

  func body(content: Content) -> some View {
    content
      .onChange(of: saved.prompts.first?.id, initial: true) { _, _ in advance() }
      // Keep the presenter occupied until UIKit finishes dismissal, even if the link has already
      // returned a failure or asked its next question.
      .sheet(
        item: Binding(
          get: { activeSheet?.id == saved.prompts.first?.id ? activeSheet : nil },
          set: { if $0 == nil, let activeSheet { saved.cancel(activeSheet.id) } }),
        onDismiss: {
          activeSheet = nil
          saved.presentingPromptSheet = false
          advance()
        }
      ) { prompt in
        Group {
          switch prompt.kind {
          case .password:
            PasswordPrompt(
              device: prompt.device, onSubmit: { saved.answer(prompt.id, password: $0) },
              onCancel: { saved.cancel(prompt.id) }
            )
            .presentationDetents([Self.passwordDetent])
          case .privateKeyText:
            PrivateKeyTextPrompt(
              device: prompt.device, onSubmit: { saved.answer(prompt.id, privateKeyText: $0) },
              onCancel: { saved.cancel(prompt.id) }
            )
            // Half a screen cuts the passphrase off on an iPad and on the smaller iPhones.
            .presentationDetents([.large])
          case .hostKey, .deviceKey:
            ConnectionQuestion(prompt: prompt) { saved.answer(prompt.id, confirmed: $0) }
              .holdingDialogActions(replacing: String(describing: prompt.id))
          case .startDaemon:
            EmptyView()
          }
        }
        .appAccent()
        .lending(promptTitle(prompt), promptDialog(prompt), to: nil)
      }
      .lentAlert(
        l.shared("remoteDaemons.noDaemon.title"),
        isPresented: Binding(
          get: { confirmation != nil },
          set: { if !$0, let prompt = confirmation { saved.answer(prompt.id, confirmed: false) } }),
        on: nil, presenting: confirmation, watched: true
      ) { prompt in
        LentDialog(
          message: [
            l.shared("remoteDaemons.noDaemon.subject", l.isolated(l.isolated(prompt.device.displayName))),
            l.shared("remoteDaemons.noDaemon.message"),
          ].joined(separator: "\n\n"),
          subject: "\(prompt.id)",
          buttons: [
            LentButton(label: l.shared("remoteDaemons.noDaemon.confirm"), effect: .confirm) {
              saved.answer(prompt.id, confirmed: true)
            },
            .dismiss(l.shared("common.cancel")) { saved.answer(prompt.id, confirmed: false) },
          ])
      }
      .lentAlert(
        l.app(notAdded?.borrowed == false ? "devices.deviceKey.notAdded.title" : "devices.borrow.notAdded.title"),
        isPresented: Binding(
          get: { notAdded != nil },
          set: { if !$0, !saved.keyNotAddedNotices.isEmpty { saved.keyNotAddedNotices.removeFirst() } }),
        on: nil, presenting: notAdded, watched: true
      ) { notice in
        LentDialog(
          message: l.keyNotAddedText(notice), subject: "\(notice.id)",
          buttons: [.dismiss(l.shared("error.acknowledge"))])
      }
  }
}

/// The host key to confirm or the device key to add: two or three sentences on what the answer does, the technical
/// details folded under Learn more, and the two answers in the toolbar. Opening the details answers nothing. The device
/// key's question cannot be swiped away: its no is remembered, so it is given only by its button.
private struct ConnectionQuestion: View {
  let prompt: PendingPrompt
  var onAnswer: (Bool) -> Void
  @Environment(\.localizer) private var l
  @Environment(\.dialogActionsHeld) private var held
  @State private var expanded = false
  @State private var detent: PresentationDetent = .medium

  private var isDeviceKey: Bool {
    if case .deviceKey = prompt.kind { return true }
    return false
  }

  var body: some View {
    NavigationStack {
      Form {
        Section { summary }
        Section {
          DisclosureGroup(isExpanded: $expanded) {
            ForEach(details, id: \.self) { Text(verbatim: $0).font(.footnote).foregroundStyle(.secondary) }
          } label: {
            Text(verbatim: l.shared("remoteDaemons.prompt.learnMore"))
          }
        }
      }
      .scrollEdgeFade()
      .navigationTitle(
        isDeviceKey ? l.shared("remoteDaemons.deviceKey.offer.title") : l.shared("remoteDaemons.hostKey.title")
      )
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Group {
            if isDeviceKey {
              Button(l.shared("remoteDaemons.deviceKey.offer.decline")) { onAnswer(false) }
            } else {
              CloseButton(title: l.shared("common.cancel")) { onAnswer(false) }
            }
          }
          .disabled(held)
        }
        ToolbarItem(placement: .confirmationAction) {
          let name = l.shared(isDeviceKey ? "remoteDaemons.deviceKey.offer.confirm" : "remoteDaemons.connect")
          let label = isDeviceKey ? l.shared("common.add") : name
          Button(label) { onAnswer(true) }
            .spokenInFull(name, short: label)
            .disabled(held)
        }
      }
    }
    // Opening the details raises the sheet to its full height, so they are not left below its fold.
    .onChange(of: expanded) { _, open in if open { detent = .large } }
    .decisionSheet(detent: $detent)
    .interactiveDismissDisabled(isDeviceKey)
  }

  @ViewBuilder private var summary: some View {
    let name = l.isolated(prompt.device.displayName)
    switch prompt.kind {
    case .hostKey(let fingerprint, _):
      Text(verbatim: l.shared("remoteDaemons.hostKey.subject", name))
      // The whole fingerprint, on a line of its own, wrapping rather than cut short.
      Text(verbatim: fingerprint)
        .font(.body.monospaced())
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)
      Text(verbatim: l.shared("remoteDaemons.hostKey.matchOnly"))
    case .deviceKey:
      if let lender = prompt.lender {
        Text(verbatim: l.app("devices.borrow.offer.subject", name, l.isolated(lender)))
      } else {
        // Worded for what the next connection would otherwise ask for: the password or the pasted private key.
        Text(
          verbatim: l.app(
            prompt.device.authenticationWithoutDeviceKey == .privateKeyText
              ? "devices.deviceKey.offer.subject.keyText" : "devices.deviceKey.offer.subject", name))
      }
      Text(verbatim: l.app("devices.deviceKey.offer.keep"))
    case .password, .privateKeyText, .startDaemon:
      EmptyView()
    }
  }

  /// What Learn more holds: how to compare and what pinning means, or what adding the key writes where, what takes it
  /// back and what a no means.
  private var details: [String] {
    let name = l.isolated(prompt.device.displayName)
    switch prompt.kind {
    case .hostKey:
      return [
        l.shared("remoteDaemons.hostKey.more.compare", l.isolated("ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub")),
        l.shared("remoteDaemons.hostKey.more.pin", name),
        l.app("devices.hostKey.more.clear"),
      ]
    case .deviceKey(let file, let mark, _):
      let device = prompt.device
      return [
        l.app(
          "devices.deviceKey.offer.what", l.isolated(file), l.isolated("\(device.user)@\(device.host)"),
          l.isolated(mark)),
        l.app("devices.deviceKey.offer.cleanup"),
        l.app(prompt.lender == nil ? "devices.deviceKey.offer.later" : "devices.borrow.offer.later"),
      ]
    default:
      return []
    }
  }
}

/// The header of a sign-in prompt's first field: the device and account being signed in to, then the field's name, kept
/// outside the card so that it cannot be taken for the prompt inside the empty field.
private struct SignInHeader: View {
  let subject: String
  let field: String

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      SectionHint(subject)
      Text(verbatim: field)
    }
  }
}

/// Asks for a private key to paste from a password manager. The key text and optional passphrase are never saved.
private struct PrivateKeyTextPrompt: View {
  private static let example = "-----BEGIN OPENSSH PRIVATE KEY-----\n*****\n-----END OPENSSH PRIVATE KEY-----"

  let device: Device
  var onSubmit: (PrivateKeyText) -> Void
  var onCancel: () -> Void
  @Environment(\.localizer) private var l
  @State private var keyText = ""
  @State private var passphrase = PassphraseEntry()
  @State private var attempted = false

  private var trimmedKey: String { keyText.trimmingCharacters(in: .whitespacesAndNewlines) }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          VStack(alignment: .leading, spacing: 4) {
            ZStack(alignment: .topLeading) {
              MultilineInput(name: l.app("devices.signIn.keyText.label"), text: $keyText, height: .editor)
                .plainTextInput()
                .privacySensitive()
                .frame(minHeight: 120)
                .accessibilityHint(Text(verbatim: keyText.isEmpty ? Self.example : ""))
              if keyText.isEmpty {
                Text(verbatim: Self.example)
                  .foregroundStyle(.tertiary)
                  .fixedSize(horizontal: false, vertical: true)
                  .padding(.horizontal, 5)
                  .padding(.vertical, 8)
                  .allowsHitTesting(false)
                  .accessibilityHidden(true)
              }
            }
            .font(.system(.footnote, design: .monospaced))
            .environment(\.layoutDirection, .leftToRight)
            if attempted && trimmedKey.isEmpty {
              FormError(text: l.app("devices.signIn.keyText.required"))
            }
          }
        } header: {
          SignInHeader(
            subject: l.app("devices.signIn.subject", l.isolated(device.displayName), l.isolated(device.user)),
            field: l.app("devices.signIn.keyText.label"))
        } footer: {
          // A device still signing in with its key is asked once the server refused that key.
          Text(
            verbatim: [
              device.authentication == .deviceKey ? l.app("devices.deviceKey.refused.keyText") : nil,
              l.app("devices.signIn.keyText.promptDescription"),
            ].compactMap { $0 }.joined(separator: "\n\n"))
        }
        Section {
          SecureField(
            l.app("devices.signIn.passphrase"), text: $passphrase.shown,
            prompt: Text(verbatim: l.shared("remoteDaemons.secret.passphrase.placeholder"))
          )
          .fieldName(l.app("devices.signIn.passphrase"))
        } header: {
          Text(verbatim: l.app("devices.signIn.passphrase"))
        }
      }
      .onSheetLeaving {
        passphrase.withhold()
      } stayed: {
        passphrase.giveBack()
      } left: {
        passphrase.clear()
      }
      .scrollEdgeFade()
      .navigationTitle(l.app("devices.signIn.keyText.title"))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          CloseButton(title: l.shared("common.cancel")) { close(onCancel) }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(l.shared("remoteDaemons.connect"), action: submit)
        }
      }
    }
  }

  /// Clears the passphrase, then ends the prompt with `answer`: iOS offers to save a text and a secure field that leave
  /// the screen filled as an account's name and password. What the system closes the sheet for, such as a swipe or
  /// VoiceOver's escape gesture, does not pass here (see `onSheetLeaving`).
  private func close(_ answer: () -> Void) {
    passphrase.clear()
    answer()
  }

  private func submit() {
    guard !trimmedKey.isEmpty else {
      attempted = true
      AccessibilityNotification.Announcement(l.app("devices.signIn.keyText.required")).post()
      return
    }
    let given = PrivateKeyText(key: trimmedKey, passphrase: passphrase.typed)
    close { onSubmit(given) }
  }
}

extension View {
  /// Runs `leaving` as the sheet around the view starts to leave, which a swipe down does as soon as it moves the sheet,
  /// then `stayed` where the swipe lets go too early to dismiss it, or `left` once it is dismissed. `onDisappear` and the
  /// sheet's binding hear of a swipe only after it dismissed the sheet.
  fileprivate func onSheetLeaving(
    _ leaving: @escaping () -> Void, stayed: @escaping () -> Void, left: @escaping () -> Void
  ) -> some View {
    #if os(iOS)
      background(SheetDeparture(leaving: leaving, stayed: stayed, left: left))
    #else
      self
    #endif
  }
}

#if os(iOS)
  /// Only listens to what UIKit tells a view controller in the sheet, so the sheet closes the same without it.
  private struct SheetDeparture: UIViewControllerRepresentable {
    let leaving: () -> Void
    let stayed: () -> Void
    let left: () -> Void

    func makeUIViewController(context: Context) -> Controller { Controller() }

    func updateUIViewController(_ controller: Controller, context: Context) { controller.actions = self }

    final class Controller: UIViewController {
      var actions: SheetDeparture?
      private var isLeaving = false

      override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        isLeaving = true
        actions?.leaving()
      }

      override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        // The sheet's first appearance comes here too.
        guard isLeaving else { return }
        isLeaving = false
        actions?.stayed()
      }

      override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        var sheet: UIViewController = self
        while let parent = sheet.parent { sheet = parent }
        // A full-screen view over the sheet hides it too, and it comes back from under that one.
        if sheet.isBeingDismissed { actions?.left() }
      }
    }
  }
#endif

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
          VStack(alignment: .leading, spacing: 4) {
            SecureField(
              l.shared("remoteDaemons.secret.password.label"), text: $password,
              prompt: Text(verbatim: l.shared("remoteDaemons.secret.password.placeholder"))
            )
            .fieldName(l.shared("remoteDaemons.secret.password.label"))
            .focused($focused)
            .onSubmit(submit)
            if attempted && password.isEmpty {
              FormError(text: l.shared("remoteDaemons.secret.password.required"))
            }
          }
        } header: {
          SignInHeader(
            subject: l.shared("remoteDaemons.secret.subject", l.isolated(device.displayName), l.isolated(device.user)),
            field: l.shared("remoteDaemons.secret.password.label"))
        } footer: {
          // A device still signing in with its key is asked once the server refused that key.
          Text(
            verbatim: [
              device.authentication == .deviceKey ? l.app("devices.deviceKey.refused") : nil,
              l.shared("remoteDaemons.secret.description"),
            ].compactMap { $0 }.joined(separator: "\n\n"))
        }
      }
      .scrollEdgeFade()
      .navigationTitle(l.shared("remoteDaemons.secret.password.title"))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          CloseButton(title: l.shared("common.cancel"), action: onCancel)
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
      AccessibilityNotification.Announcement(l.shared("remoteDaemons.secret.password.required")).post()
      return
    }
    onSubmit(password)
  }
}
