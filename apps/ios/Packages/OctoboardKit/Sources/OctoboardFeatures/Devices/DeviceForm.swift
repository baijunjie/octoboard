import OctoboardTransport
import SwiftUI

/// The shared add and edit form. A Direct-only record has just its local name to edit.
/// SSH requires a host and user without whitespace and a port from 1 to 65535.
struct DeviceDraft: Equatable {
  var name = ""
  var host = ""
  var port = "22"
  var user = ""
  var octoboarddPath = ""
  var fingerprint = ""
  /// How the device signs in without its key: the method the picker shows, which a key added keeps for when it goes.
  var authentication: Device.Authentication = .password
  /// Whether a new device signs in with the key of a saved one, `lender`, the first time.
  var borrows = false
  /// The saved device whose key it is, which only the user picks.
  var lender: Device?
  /// The saved device being edited; nil for a new one.
  var base: Device?

  init() {}

  init(_ device: Device) {
    base = device
    name = device.name
    host = device.host
    port = String(device.port)
    user = device.user
    octoboarddPath = device.octoboarddPath ?? ""
    fingerprint = device.fingerprint ?? ""
    authentication = device.authenticationWithoutDeviceKey
  }

  init(_ details: ConnectionDetails) {
    name = details.name ?? ""
    host = details.host
    port = String(details.port)
    user = details.user
    octoboarddPath = details.octoboarddPath ?? ""
    fingerprint = details.fingerprint ?? ""
  }

  private static func isWord(_ text: String) -> Bool {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    return !trimmed.isEmpty && !trimmed.contains(where: \.isWhitespace)
  }

  var hostIsValid: Bool { Self.isWord(host) }
  var userIsValid: Bool { Self.isWord(user) }

  /// The port as a number, when it is one from 1 to 65535 written in digits alone.
  var portNumber: Int? {
    let trimmed = port.trimmingCharacters(in: .whitespaces)
    guard trimmed.allSatisfy(\.isASCII), trimmed.allSatisfy(\.isNumber), let value = Int(trimmed),
      (1...65535).contains(value)
    else { return nil }
    return value
  }

  var hasChanges: Bool { base.map { DeviceDraft($0) != self } ?? false }

  /// What keeps a new device from borrowing the key it is to sign in with.
  enum LenderProblem: Equatable {
    case notChosen
    case otherAccount(String)
    case otherHostKey
  }

  /// The problem with the chosen lender, if any; nil too while the user field itself is invalid, whose own message
  /// comes first.
  var lenderProblem: LenderProblem? {
    guard borrows else { return nil }
    guard let key = lender?.lendableKey else { return .notChosen }
    guard userIsValid else { return nil }
    let typed = fingerprint.trimmingCharacters(in: .whitespacesAndNewlines)
    let user = user.trimmingCharacters(in: .whitespacesAndNewlines)
    switch key.misfit(for: Device(user: user, host: host, fingerprint: typed.isEmpty ? nil : typed)) {
    case .account?: return .otherAccount(key.user)
    case .hostKey?: return .otherHostKey
    case nil: return nil
    }
  }

  /// The key a new device borrows for its first connection.
  var borrowing: BorrowedKey? { borrows ? lender?.lendableKey : nil }

  var directOnly: Bool { base?.direct != nil && base?.hasSSH == false }
  var isValid: Bool {
    if directOnly { return !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    return hostIsValid && userIsValid && portNumber != nil
  }

  func device() -> Device? { device(current: base) }

  /// The device the fields describe, or nil while they are invalid. An edit keeps the device's id, and how it signs in
  /// and what it keeps about its key as `current`, the device as saved now, has them (as the form opened on, without
  /// it): a key turned off or added while the form was open is not undone by saving it.
  func device(current saved: Device?) -> Device? {
    guard isValid, base?.id == saved?.id else { return nil }
    if directOnly {
      // Keep any route updates made while editing. A removed device or pairing cannot be restored by saving.
      guard var device = saved, device.direct != nil else { return nil }
      device.name = name.trimmingCharacters(in: .whitespacesAndNewlines)
      return device
    }
    guard let portNumber else { return nil }
    func clean(_ text: String) -> String? {
      let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
      return trimmed.isEmpty ? nil : trimmed
    }
    let pin = fingerprint == (base?.fingerprint ?? "") && base != nil ? saved?.fingerprint : clean(fingerprint)
    var result = Device(
      id: base?.id ?? .make(), name: clean(name) ?? "",
      user: user.trimmingCharacters(in: .whitespacesAndNewlines),
      host: host.trimmingCharacters(in: .whitespacesAndNewlines), port: portNumber, fingerprint: pin,
      octoboarddPath: clean(octoboarddPath),
      authentication: saved?.authentication == .deviceKey ? .deviceKey : authentication,
      deviceKey: saved?.deviceKey ?? DeviceKeyRecord())
    result.direct = saved?.direct
    return result
  }
}

/// The ways to sign in the form offers.
private enum SignInChoice: Hashable {
  case password, privateKeyText, otherDeviceKey
}

/// The form that adds a device or edits a saved one.
struct DeviceForm: View {
  var attach: (() -> Void)? = nil
  @State var draft: DeviceDraft
  /// Saves the device, with what the user confirmed where the change gives its key up, or the key a new device borrows.
  var onSave: (Device, KeyGiveUp?, BorrowedKey?) -> Void
  var onCancel: () -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    NavigationStack {
      DeviceEditor(draft: $draft, onSave: onSave, onCancel: onCancel) {
        if let attach { DirectAttach(changed: draft.hasChanges, action: attach).disabled(draft.hasChanges) }
      }
    }
    .lendingForm(draft.base != nil ? l.app("devices.editTitle") : l.shared("remoteDaemons.add"), on: nil)
  }
}

struct DeviceEditor<Header: View>: View {
  @Binding var draft: DeviceDraft
  /// Saves the device, with what the user confirmed where the change gives its key up, or the key a new device borrows.
  var onSave: (Device, KeyGiveUp?, BorrowedKey?) -> Void
  var onCancel: () -> Void
  var inlineTitle: String?
  private var inline: Bool { inlineTitle != nil }
  @ViewBuilder var header: () -> Header
  @Environment(\.localizer) private var l
  @Environment(\.savedDevices) private var saved
  private enum ImportMethod: Identifiable {
    case scan, link
    var id: Self { self }
  }
  @State private var importing: ImportMethod?
  @State private var attempted = false
  @State private var confirmingKeyOff = false
  @State private var confirmingPinCleared = false
  @State private var confirmingGiveUp: KeyGiveUp?
  /// The saved devices whose key a new one can sign in with the first time.
  @State private var lenders: [Device] = []
  /// The chosen device whose key could not be read when the new one was to be saved.
  @State private var unreadableLender: Device?

  private func applyDetails(_ details: ConnectionDetails) {
    var imported = DeviceDraft(details)
    imported.authentication = draft.authentication
    imported.borrows = draft.borrows
    imported.lender = draft.lender
    draft = imported
    attempted = false
    importing = nil
  }

  private var isEditing: Bool { draft.base != nil }

  /// The device being edited as it is saved now: its key can change while the form is open.
  private var savedDevice: Device? {
    draft.base.flatMap { base in saved?.devices.first { $0.id == base.id } }
  }

  var body: some View {
    Form {
      header()
      if !isEditing {
        Section {
          Button(l.app("devices.scanQR"), lucide: .scanQrCode) {
            importing = .scan
          }
          Button(l.app("devices.importFromLink"), lucide: .link) {
            importing = .link
          }
        }
      }
      Section {
        LabelledField(title: l.shared("remoteDaemons.form.name")) {
          TextField(
            l.shared("remoteDaemons.form.name"), text: $draft.name,
            prompt: Text(
              verbatim: draft.directOnly
                ? l.shared("settings.direct.namePlaceholder") : l.shared("remoteDaemons.form.name.placeholder"))
          )
          .fieldName(l.shared("remoteDaemons.form.name"))
          if draft.directOnly, attempted, !draft.isValid {
            FormError(text: l.shared("dialog.nameRequired"))
          }
        }
        if !draft.directOnly {
          field(
            l.shared("remoteDaemons.form.host"), text: $draft.host, valid: draft.hostIsValid,
            error: "remoteDaemons.form.host.required", keyboard: .url)
          field(
            l.shared("remoteDaemons.form.port"), text: $draft.port, valid: draft.portNumber != nil,
            error: "remoteDaemons.form.port.invalid", keyboard: .number)
          field(
            l.shared("remoteDaemons.form.user"), text: $draft.user, valid: draft.userIsValid,
            error: "report.invalid.required")
        }
      } header: {
        if !draft.directOnly {
          FormSectionHeader(title: l.shared("remoteDaemons.form.section.connection"))
        }
      }
      if !draft.directOnly { sshSections }
    }
    .scrollEdgeFade()
    .sheet(item: $importing) { method in
      Group {
        if method == .scan {
          ScanView(
            canImportLink: true, onDetails: applyDetails, onManual: { importing = .link },
            onCancel: { importing = nil }
          )
          .lendingForm(l.app("devices.scanQR"), on: nil)
        } else {
          PasteView(onDetails: applyDetails, onCancel: { importing = nil })
            .lendingForm(l.app("devices.importFromLink"), on: nil)
        }
      }
      .appAccent()
    }
    .lentAlert(
      l.app("devices.deviceKey.turnOff.title"), isPresented: $confirmingKeyOff, on: nil, presenting: savedDevice
    ) { device in
      LentDialog(
        message: [
          l.app("devices.deviceKey.turnOff.subject", l.isolated(device.displayName)),
          l.app(
            device.authenticationWithoutDeviceKey == .privateKeyText
              ? "devices.deviceKey.turnOff.message.keyText" : "devices.deviceKey.turnOff.message"),
          saved?.sharesAccount(device) == true ? l.app("devices.borrow.othersKeep") : nil,
        ].compactMap { $0 }.joined(separator: "\n\n"),
        buttons: [
          LentButton(
            label: l.shared("remoteDaemons.deviceKey.turnOff.confirm"), role: .destructive, effect: .destroy
          ) {
            saved?.setDeviceKey(device, enabled: false)
          },
          .dismiss(l.shared("common.cancel")),
        ])
    }
    .lentAlert(
      l.app("devices.deviceKey.giveUp.title"),
      isPresented: Binding(get: { confirmingGiveUp != nil }, set: { if !$0 { confirmingGiveUp = nil } }),
      on: nil, presenting: confirmingGiveUp
    ) { giveUp in
      LentDialog(
        message: l.app("devices.deviceKey.giveUp.message", keyAccount(giveUp.saved)),
        buttons: [
          LentButton(label: l.app("devices.deviceKey.giveUp.confirm"), role: .destructive, effect: .destroy) {
            onSave(giveUp.change, giveUp, nil)
          },
          .dismiss(l.shared("common.cancel")),
        ])
    }
    .onChange(of: saved?.devices, initial: true) { _, _ in
      guard !isEditing else { return }
      lenders = saved?.lenders() ?? []
      // One changed or removed meanwhile is not the one the user picked.
      if let lender = draft.lender, !lenders.contains(lender) { draft.lender = nil }
    }
    // A key turned off (here, or by a refusal while the form is open) brings back how the device signed in before
    // it, which the picker shows at once and can change again.
    .onChange(of: savedDevice?.authentication) { _, authentication in
      if let authentication, authentication != .deviceKey { draft.authentication = authentication }
    }
    .navigationTitle(
      inlineTitle ?? (isEditing ? l.app("devices.editTitle") : l.shared("remoteDaemons.add"))
    )
    .navigationBarTitleDisplayModeInline()
    .toolbar {
      if !inline || draft.hasChanges {
        ToolbarItem(placement: .cancellationAction) {
          if inline {
            Button(l.shared("unsavedChanges.discard"), action: cancel)
          } else {
            CloseButton(title: l.shared("common.cancel"), action: cancel)
          }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(isEditing ? l.shared("common.save") : l.shared("common.add"), action: save)
        }
      }
    }
  }

  @ViewBuilder private var sshSections: some View {
    if let device = savedDevice, device.authentication == .deviceKey {
      Section {
        Text(
          verbatim: l.app(
            device.authenticationWithoutDeviceKey == .privateKeyText
              ? "devices.signIn.deviceKey.keyText" : "devices.signIn.deviceKey"))
      } header: {
        Text(verbatim: l.app("devices.signIn.title"))
      }
    } else {
      Section {
        Picker(l.app("devices.signIn.title"), selection: signInChoice) {
          Text(l.app("devices.signIn.password")).tag(SignInChoice.password)
          Text(l.app("devices.signIn.keyText")).tag(SignInChoice.privateKeyText)
          if !isEditing, draft.borrows || !lenders.isEmpty {
            Text(l.app("devices.borrow.option")).tag(SignInChoice.otherDeviceKey)
          }
        }
        .pickerStyle(.inline)
        .systemPickerTint()
        .labelsHidden()
        if draft.borrows {
          LabeledPicker(selection: $draft.lender) {
            ForEach(lenders) { device in
              pickerOption(name: device.displayName, detail: keyAccount(device)).tag(Optional(device))
            }
          } label: {
            Text(verbatim: l.app("devices.borrow.source")).foregroundStyle(.primary)
          }
          if attempted, let problem = draft.lenderProblem {
            FormError(text: message(problem))
          } else if let unreadableLender, unreadableLender == draft.lender {
            FormError(text: unavailable(unreadableLender))
          }
        }
      } header: {
        Text(verbatim: l.app("devices.signIn.title"))
      } footer: {
        Text(verbatim: signInDescription)
      }
    }
    Section {
      LabelledField(title: l.shared("remoteDaemons.form.octoboardd")) {
        TextField(
          l.shared("remoteDaemons.form.octoboardd"), text: $draft.octoboarddPath,
          prompt: Text(verbatim: l.shared("remoteDaemons.form.octoboardd.placeholder"))
        )
        .fieldName(l.shared("remoteDaemons.form.octoboardd"))
        .plainTextInput()
      }
    } header: {
      Text(verbatim: l.shared("remoteDaemons.form.section.advanced"))
    } footer: {
      Text(verbatim: l.shared("remoteDaemons.form.octoboardd.description", l.isolated("octoboardd")))
    }
    if let device = savedDevice {
      deviceKeySection(device)
    }
    Section {
      if draft.fingerprint.isEmpty {
        Text(verbatim: l.app("devices.hostKey.notPinned")).foregroundStyle(.secondary)
      } else {
        Text(verbatim: draft.fingerprint)
          .font(.footnote.monospaced())
          .textSelection(.enabled)
        Button(l.shared("common.clear"), role: .destructive) { confirmingPinCleared = true }
          .lentAlert(l.app("devices.hostKey.clear.title"), isPresented: $confirmingPinCleared, on: nil) {
            LentDialog(
              message: l.app("devices.hostKey.clear.message"),
              buttons: [
                LentButton(label: l.shared("common.clear"), role: .destructive, effect: .destroy) {
                  draft.fingerprint = ""
                },
                .dismiss(l.shared("common.cancel")),
              ])
          }
      }
    } header: {
      Text(verbatim: l.shared("remoteDaemons.form.fingerprint"))
    } footer: {
      if draft.fingerprint.isEmpty {
        Text(verbatim: l.app("devices.hostKey.pinDescription"))
      } else {
        Text(verbatim: l.shared("remoteDaemons.form.fingerprint.description"))
      }
    }
  }

  private func cancel() {
    attempted = false
    onCancel()
  }

  /// The switch of the app's own key for the device, as the desktop's card of a saved remote daemon has it: on while
  /// the key is added, and while it is not but the next connection would ask before adding it; off once the user said
  /// no or turned it off. Its line says which, and is the switch's accessible description. Turning it off where a key
  /// is added asks first, since that removes the key from the server and from this app. While the address is one the
  /// key has not signed in at yet, typed here or saved, the line says when the key is used there.
  @ViewBuilder private func deviceKeySection(_ device: Device) -> some View {
    let installed = device.authentication == .deviceKey
    let on = installed || !device.deviceKey.declined
    let state =
      installed
      ? l.app(
        device.authenticationWithoutDeviceKey == .privateKeyText
          ? "devices.deviceKey.installed.keyText" : "devices.deviceKey.installed", keyAccount(device))
      : on ? l.shared("remoteDaemons.deviceKey.asks") : l.app("devices.deviceKey.off")
    let changed = draft.device(current: device)
    let newAddress =
      installed && changed?.givesUpKey(of: device) != true
      && (device.deviceKey.target != nil || (changed.map { $0.identity != device.identity } ?? false))
    let line = newAddress ? l.sentences([state, l.app("devices.deviceKey.newAddress")]) : state
    Section {
      Toggle(
        l.app("devices.deviceKey.label"),
        isOn: Binding(
          get: { on },
          set: { enabled in
            if !enabled && device.mayHaveKeyLine {
              confirmingKeyOff = true
            } else {
              saved?.setDeviceKey(device, enabled: enabled)
            }
          })
      )
      .disabled(saved?.turningKeyOff.contains(device.id) == true)
      .accessibilityHint(line)
    } footer: {
      Text(verbatim: line)
        .accessibilityHidden(true)
    }
  }

  private var signInChoice: Binding<SignInChoice> {
    Binding(
      get: {
        draft.borrows ? .otherDeviceKey : draft.authentication == .privateKeyText ? .privateKeyText : .password
      },
      set: { choice in
        draft.borrows = choice == .otherDeviceKey
        // What the device signs in with once the borrowed key is done with, where it got no key of its own.
        draft.authentication = choice == .privateKeyText ? .privateKeyText : .password
      })
  }

  /// What the chosen way to sign in means. For a device saved to borrow a key, the next connection still uses it while
  /// the way it was saved with stays chosen.
  private var signInDescription: String {
    if draft.borrows { return l.app("devices.borrow.description") }
    if let device = savedDevice, device.authentication == draft.authentication,
      let lent = saved?.borrowings[device.id]
    {
      return l.app("devices.borrow.pending", l.isolated(lent.name))
    }
    return l.app(
      draft.authentication == .privateKeyText
        ? "devices.signIn.keyText.description" : "devices.signIn.password.description")
  }

  private func message(_ problem: DeviceDraft.LenderProblem) -> String {
    switch problem {
    case .notChosen: l.app("devices.borrow.source.required")
    case .otherAccount(let user): l.app("devices.borrow.otherUser", l.isolated(user))
    case .otherHostKey: l.app("devices.borrow.otherHostKey")
    }
  }

  private func unavailable(_ lender: Device) -> String {
    l.app("devices.borrow.error.unavailable.body", l.isolated(lender.displayName))
  }

  /// The account the device's key was added for, which the address saved now may not be.
  private func keyAccount(_ device: Device) -> String {
    l.isolated("\(device.keyTarget.user)@\(device.keyTarget.host)")
  }

  /// A text field for part of the address, with its message once a save found it invalid.
  private func field(
    _ title: String, text: Binding<String>, valid: Bool, error: String, keyboard: PlainKeyboard = .text
  ) -> some View {
    LabelledField(title: title) {
      // The label above names it; no placeholder repeats it.
      TextField(title, text: text, prompt: Text(verbatim: ""))
        .fieldName(title)
        .plainTextInput(keyboard)
      if attempted && !valid {
        FormError(text: l.shared(error))
      }
    }
  }

  /// The messages of the fields a save found invalid, in the form's order.
  private var invalidMessages: [String] {
    if draft.directOnly { return [l.shared("dialog.nameRequired")] }
    return [
      draft.hostIsValid ? nil : "remoteDaemons.form.host.required",
      draft.portNumber != nil ? nil : "remoteDaemons.form.port.invalid",
      draft.userIsValid ? nil : "report.invalid.required",
    ].compactMap { $0.map { l.shared($0) } } + [draft.lenderProblem.map(message)].compactMap { $0 }
  }

  private func save() {
    let current = savedDevice
    if isEditing && current == nil || draft.directOnly && current?.direct == nil {
      cancel()
      return
    }
    guard draft.lenderProblem == nil, let device = draft.device(current: current) else {
      attempted = true
      // The messages appear under their fields, which VoiceOver focus may be nowhere near.
      AccessibilityNotification.Announcement(l.sentences(invalidMessages)).post()
      return
    }
    unreadableLender = nil
    if let giveUp = saved?.keyGiveUp(by: device) {
      confirmingGiveUp = giveUp
    } else if let lender = draft.lender, let borrowing = draft.borrowing, saved?.lends(borrowing) == false {
      unreadableLender = lender
      AccessibilityNotification.Announcement(unavailable(lender)).post()
    } else {
      onSave(device, nil, draft.borrowing)
    }
  }
}
