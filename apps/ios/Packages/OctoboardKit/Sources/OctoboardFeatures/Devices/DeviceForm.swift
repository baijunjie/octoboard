import OctoboardTransport
import SwiftUI

/// The fields of the add and edit form, as typed, with the desktop's validation: the host and the user are required
/// and hold no whitespace, the port is from 1 to 65535.
struct DeviceDraft: Equatable {
  var name = ""
  var host = ""
  var port = "22"
  var user = ""
  var octoboarddPath = ""
  var fingerprint = ""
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

  var isValid: Bool { hostIsValid && userIsValid && portNumber != nil }

  /// The device the fields describe, or nil while they are invalid. An edit keeps the device's id, how it signs in and
  /// what it keeps about its key.
  func device() -> Device? {
    guard isValid, let portNumber else { return nil }
    func clean(_ text: String) -> String? {
      let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
      return trimmed.isEmpty ? nil : trimmed
    }
    return Device(
      id: base?.id ?? .make(), name: clean(name) ?? "",
      user: user.trimmingCharacters(in: .whitespacesAndNewlines),
      host: host.trimmingCharacters(in: .whitespacesAndNewlines), port: portNumber, fingerprint: clean(fingerprint),
      octoboarddPath: clean(octoboarddPath), authentication: base?.authentication ?? .password,
      deviceKey: base?.deviceKey ?? DeviceKeyRecord())
  }
}

/// The form that adds a device or edits a saved one.
struct DeviceForm: View {
  @State var draft: DeviceDraft
  var onSave: (Device) -> Void
  var onCancel: () -> Void
  @Environment(\.localizer) private var l
  @Environment(\.savedDevices) private var saved
  @State private var attempted = false
  @State private var confirmingKeyOff = false

  private var isEditing: Bool { draft.base != nil }

  /// The device being edited as it is saved now: its key can change while the form is open.
  private var savedDevice: Device? {
    draft.base.flatMap { base in saved?.devices.first { $0.id == base.id } }
  }

  var body: some View {
    NavigationStack {
      Form {
        Section(l.shared("remoteDaemons.form.section.connection")) {
          LabelledField(title: l.shared("remoteDaemons.form.name")) {
            TextField(
              l.shared("remoteDaemons.form.name"), text: $draft.name,
              prompt: Text(verbatim: l.shared("remoteDaemons.form.name.placeholder"))
            )
            .fieldName(l.shared("remoteDaemons.form.name"))
          }
          field(
            l.shared("remoteDaemons.form.host"), text: $draft.host, valid: draft.hostIsValid,
            error: "remoteDaemons.form.host.required", keyboard: .url)
          field(
            l.shared("remoteDaemons.form.port"), text: $draft.port, valid: draft.portNumber != nil,
            error: "remoteDaemons.form.port.invalid", keyboard: .number)
          field(
            l.shared("remoteDaemons.form.user"), text: $draft.user, valid: draft.userIsValid,
            error: "remoteDaemons.form.user.required")
        }
        Section(l.shared("remoteDaemons.form.section.advanced")) {
          LabelledField(title: l.shared("remoteDaemons.form.octoboardd")) {
            TextField(
              l.shared("remoteDaemons.form.octoboardd"), text: $draft.octoboarddPath,
              prompt: Text(verbatim: l.shared("remoteDaemons.form.octoboardd.placeholder"))
            )
            .fieldName(l.shared("remoteDaemons.form.octoboardd"))
            .plainTextInput()
          }
          Text(verbatim: l.shared("remoteDaemons.form.octoboardd.description", l.isolated("octoboardd")))
            .font(.footnote)
            .foregroundStyle(.secondary)
        }
        if let device = savedDevice {
          deviceKeySection(device)
        }
        Section(l.shared("remoteDaemons.form.fingerprint")) {
          if draft.fingerprint.isEmpty {
            Text(verbatim: l.shared("remoteDaemons.form.fingerprint.none")).foregroundStyle(.secondary)
          } else {
            Text(verbatim: draft.fingerprint)
              .font(.footnote.monospaced())
              .textSelection(.enabled)
            Button(l.shared("common.clear"), role: .destructive) { draft.fingerprint = "" }
          }
          Text(verbatim: l.shared("remoteDaemons.form.fingerprint.description"))
            .font(.footnote)
            .foregroundStyle(.secondary)
        }
      }
      .alert(
        l.app("devices.deviceKey.turnOff.title"), isPresented: $confirmingKeyOff, presenting: savedDevice
      ) { device in
        Button(l.shared("remoteDaemons.deviceKey.turnOff.confirm"), role: .destructive) {
          saved?.setDeviceKey(device, enabled: false)
        }
        Button(l.shared("common.cancel"), role: .cancel) {}
      } message: { device in
        Text(
          verbatim: [
            l.app("devices.deviceKey.turnOff.subject", l.isolated(device.displayName)),
            l.app("devices.deviceKey.turnOff.message"),
          ].joined(separator: "\n\n"))
      }
      .navigationTitle(isEditing ? l.app("devices.editTitle") : l.shared("remoteDaemons.add"))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(l.shared("common.cancel"), action: onCancel)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(isEditing ? l.shared("common.save") : l.shared("common.add"), action: save)
        }
      }
    }
  }

  /// The switch of the app's own key for the device, as the desktop's card of a saved remote daemon has it: on while
  /// the key is added, and while it is not but the next connection would ask before adding it; off once the user said
  /// no or turned it off. Its line says which, and is the switch's accessible description. Turning it off where a key
  /// is added asks first, since that removes the key from the server and from this app. A change of address while a
  /// key is added warns that saving takes it off the old host.
  @ViewBuilder private func deviceKeySection(_ device: Device) -> some View {
    let installed = device.authentication == .deviceKey
    let on = installed || !device.deviceKey.declined
    let line =
      installed
      ? l.app("devices.deviceKey.installed", l.isolated("\(device.user)@\(device.host)"))
      : on ? l.shared("remoteDaemons.deviceKey.asks") : l.app("devices.deviceKey.off")
    Section {
      Toggle(
        l.app("devices.deviceKey.label"),
        isOn: Binding(
          get: { on },
          set: { enabled in
            if !enabled && installed { confirmingKeyOff = true } else { saved?.setDeviceKey(device, enabled: enabled) }
          })
      )
      .disabled(saved?.turningKeyOff.contains(device.id) == true)
      .accessibilityHint(line)
      Text(verbatim: line)
        .font(.footnote)
        .foregroundStyle(.secondary)
        .accessibilityHidden(true)
      if installed, let changed = draft.device(), changed.identity != device.identity {
        VStack(alignment: .leading, spacing: 4) {
          Label(l.shared("remoteDaemons.deviceKey.repoint.title"), systemImage: "exclamationmark.triangle.fill")
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.orange)
          Text(verbatim: l.app("devices.deviceKey.repoint.body", l.isolated("\(device.user)@\(device.host)")))
            .font(.footnote)
          Text(verbatim: l.shared("remoteDaemons.deviceKey.repoint.remedy"))
            .font(.footnote)
            .foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
      }
    }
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
        Text(verbatim: l.shared(error)).font(.footnote).foregroundStyle(.red)
      }
    }
  }

  /// The messages of the fields a save found invalid, in the form's order.
  private var invalidMessages: [String] {
    [
      draft.hostIsValid ? nil : "remoteDaemons.form.host.required",
      draft.portNumber != nil ? nil : "remoteDaemons.form.port.invalid",
      draft.userIsValid ? nil : "remoteDaemons.form.user.required",
    ].compactMap { $0.map { l.shared($0) } }
  }

  private func save() {
    guard let device = draft.device() else {
      attempted = true
      // The messages appear under their fields, which VoiceOver focus may be nowhere near.
      AccessibilityNotification.Announcement(l.sentences(invalidMessages)).post()
      return
    }
    onSave(device)
  }
}
