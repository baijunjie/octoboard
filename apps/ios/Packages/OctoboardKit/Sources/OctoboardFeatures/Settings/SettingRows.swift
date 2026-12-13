import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// A row's name with what it does under it, as each Settings row reads.
struct SettingLabel: View {
  var label: String
  var description: String?
  var help: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      Text(verbatim: label)
      if let description, !description.isEmpty {
        Text(verbatim: description).font(.footnote).foregroundStyle(.secondary)
      }
      if let help {
        Text(verbatim: help).font(.footnote).foregroundStyle(.tertiary)
      }
    }
  }
}

/// An on/off switch, its description following its position.
struct SettingSwitchRow: View {
  var id: String
  var label: String
  var description: String?
  var help: String?
  var isOn: Bool
  var disabled = false
  var onChange: (Bool) -> Void

  var body: some View {
    Toggle(isOn: Binding(get: { isOn }, set: { onChange($0) })) {
      SettingLabel(label: label, description: description, help: help)
    }
    .disabled(disabled)
    .id(id)
  }
}

/// A switch the daemon holds (`DaemonSwitch`), written as a checked write of its own field.
struct DaemonSwitchRow: View {
  let client: DeviceClient
  var field: DaemonSwitch
  @Environment(\.localizer) private var l

  var body: some View {
    let isOn = client.store.settings.map(field.value) ?? false
    SettingSwitchRow(
      id: field.rawValue, label: l.shared(field.label),
      description: l.shared(isOn ? field.descriptionOn : field.descriptionOff),
      help: field.help.map { l.shared($0.text) }, isOn: isOn
    ) { value in
      client.write(field.change(value), paths: [field.rawValue], l)
    }
  }
}

/// A choice among a few values. A value this build does not know (a newer daemon's) shows no choice and no
/// description, and is replaced by choosing one of the known.
struct SettingPickerRow<Value: Hashable>: View {
  var id: String
  var label: String
  var description: String?
  var options: [(value: Value, label: String)]
  var selection: Value?
  var onChange: (Value) -> Void

  var body: some View {
    Picker(selection: Binding(get: { selection }, set: { if let value = $0 { onChange(value) } })) {
      if selection == nil {
        Text(verbatim: "").tag(Value?.none)
      }
      ForEach(options, id: \.value) { option in
        Text(verbatim: option.label).tag(Value?.some(option.value))
      }
    } label: {
      SettingLabel(label: label, description: description)
    }
    .pickerStyle(.menu)
    .id(id)
  }
}

/// The checked write of one or more settings fields, worded as a setting that could not be saved, a write of the
/// application's own data (`Localizer.appDataRecovery`, as the desktop's `useSettingsWrite`).
extension DeviceClient {
  @MainActor
  func write(_ changes: ControlInput.RequestBody.UpdateSettings, paths: [String], _ l: Localizer) {
    writeSettings(
      changes, paths: paths, failureTitle: l.shared("settings.saveFailedTitle"), recovery: l.appDataRecovery)
  }
}

extension Localizer {
  /// A Settings text in the language shown, its arguments worded first. A literal stays as it is for a search to match,
  /// which is never isolated; shown in a sentence (`isolating`), it is isolated, since it can carry left-to-right
  /// content.
  func text(_ text: SettingsText, isolating: Bool = false) -> String {
    let word = { (part: SettingsText) in self.text(part, isolating: isolating) }
    switch text {
    case .shared(let key, let arguments): return shared(key, arguments: arguments.map(word))
    case .app(let key, let arguments): return app(key, arguments: arguments.map(word))
    case .verbatim(let value): return isolating ? isolated(value) : value
    }
  }
}
