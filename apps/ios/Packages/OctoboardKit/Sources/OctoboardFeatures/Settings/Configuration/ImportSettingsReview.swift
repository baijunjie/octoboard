import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The Settings of a file in the review ("Settings in the review" in
/// `docs/product/configuration-export-and-import-dialogs.md`): a section for each Settings section the file carries,
/// whose checkbox imports it or leaves it out, with a line for each setting saying what applying would change. The
/// settings this app holds itself (the sorting, the theme, the Markdown style, the terminal font size) are among them
/// and are applied to this app alone.
struct ImportSettingsReview: View {
  let client: DeviceClient
  @Binding var review: ImportReviewState
  /// The document as read from the file, which carries the settings only a client reads.
  var document: JSONValue
  @Environment(\.localizer) private var l
  @Environment(\.clientSettings) private var clientSettings

  var body: some View {
    ForEach(review.carriedSections, id: \.rawValue) { section in
      Section {
        Toggle(isOn: checked(section)) {
          Text(verbatim: l.shared(ConfigurationSections.label(section))).fontWeight(.medium)
        }
        if review.sectionsChecked.contains(section) {
          ForEach(lines(section), id: \.self) { line in
            if case .cloneDir(let file, let current, false, _) = line, let file, file != current {
              Toggle(isOn: $review.useCloneDir) {
                Text(verbatim: l.shared("configuration.import.cloneDir.use"))
              }
            }
            SettingLineRow(line: line)
          }
        }
      }
    }
  }

  private func lines(_ section: ControlInput.SettingsSection) -> [ImportSettingLine] {
    review.lines(
      section, document: document, held: clientSettings?.settings ?? ClientSettings(),
      language: client.store.settings?.interfaceLanguage, offeredLanguages: Set(GeneralSettings.languages.map(\.tag)))
  }

  private func checked(_ section: ControlInput.SettingsSection) -> Binding<Bool> {
    Binding {
      review.sectionsChecked.contains(section)
    } set: { on in
      if on { review.sectionsChecked.insert(section) } else { review.sectionsChecked.remove(section) }
      review.followOffers()
    }
  }
}

/// One setting of a section's card: its name, what applying would do (turns on, turns off, set to the file's, no
/// change) and, for a value, the file's and the one now.
struct SettingLineRow: View {
  var line: ImportSettingLine
  @Environment(\.localizer) private var l

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      HStack(alignment: .firstTextBaseline) {
        Text(verbatim: label)
        Spacer(minLength: 8)
        Text(verbatim: l.shared(badgeKey)).font(.footnote).foregroundStyle(line.badge == .same ? .secondary : .primary)
      }
      if line.badge == .changes, let value {
        Text(verbatim: value).font(.footnote).foregroundStyle(.secondary)
      }
      if let note {
        Text(verbatim: note).font(.footnote).foregroundStyle(.secondary)
      }
      if case .sorting(let changes) = line {
        ForEach(changes.indices, id: \.self) { index in
          Text(
            verbatim: l.shared(
              "configuration.import.settingValue", l.shared("settings.sort.\(changes[index].part.rawValue).label"),
              l.shared(
                "configuration.import.settingValueChange", l.shared("settings.sort.option.\(changes[index].file)"),
                l.shared("settings.sort.option.\(changes[index].current)")))
          ).font(.footnote).foregroundStyle(.secondary)
        }
      }
    }
  }

  private var badgeKey: String {
    switch line.badge {
    case .turnsOn: "configuration.import.settings.badge.turnsOn"
    case .turnsOff: "configuration.import.settings.badge.turnsOff"
    case .same: "configuration.import.settings.badge.same"
    case .changes: "configuration.import.settings.badge.changes"
    }
  }

  private var label: String {
    switch line {
    case .toggle(let field, _, _): l.shared(field.label)
    case .keepAwakeWhen: l.shared("settings.keepAwake.when.label")
    case .language: l.shared("settings.language.label")
    case .cloneDir: l.shared("settings.cloneDir.label")
    case .gitWorkflow: l.shared("configuration.import.gitWorkflow")
    case .theme: l.shared("settings.theme.label")
    case .markdownStyle: l.shared("settings.markdownStyle.label")
    case .terminalFontSize: l.shared("settings.terminalFontSize.label")
    case .sorting: l.shared("settings.sort.group")
    }
  }

  /// The file's value and, in brackets, the one now, for a setting that would change.
  private var value: String? {
    func change(_ file: String, _ current: String) -> String {
      l.shared("configuration.import.settingValueChange", file, current)
    }
    switch line {
    case .keepAwakeWhen(let file, let current): return change(when(file), when(current))
    case .language(let file, let current):
      return current.map { change(language(file), language($0)) } ?? language(file)
    case .cloneDir(let file, let current, _, _): return file.map { change(l.isolated($0), l.isolated(current)) }
    case .theme(let file, let current): return change(theme(file), theme(current))
    case .markdownStyle(let file, let current): return change(file.name, current.name)
    case .terminalFontSize(let file, let current):
      return change(
        l.shared("configuration.import.value.pixels", String(file)),
        l.shared("configuration.import.value.pixels", String(current)))
    case .toggle, .gitWorkflow, .sorting: return nil
    }
  }

  /// What a line says besides its badge: where a clone directory of the file cannot be used, or is kept.
  private var note: String? {
    guard case .cloneDir(let file, let current, let foreign, let use) = line else { return nil }
    if foreign { return l.shared("configuration.import.cloneDir.foreign") }
    if let file, file != current, !use {
      return l.shared("configuration.import.cloneDir.kept", l.isolated(current), l.isolated(file))
    }
    return nil
  }

  private func when(_ value: ControlOutput.KeepAwakeWhen) -> String {
    switch value {
    case .always: l.shared("settings.keepAwake.when.always")
    case .working: l.shared("settings.keepAwake.when.working")
    case .unrecognized(let raw): raw
    }
  }

  private func theme(_ value: ClientSettings.Theme) -> String { l.shared("settings.theme.\(value.rawValue)") }

  private func language(_ tag: String) -> String {
    GeneralSettings.languages.first { $0.tag == tag }?.name ?? tag
  }
}
