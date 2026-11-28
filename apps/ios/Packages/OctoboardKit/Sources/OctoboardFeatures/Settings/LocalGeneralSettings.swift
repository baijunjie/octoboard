import OctoboardClient
import SwiftUI

struct AppLanguagePicker: View {
  @Bindable var store: ClientSettingsStore
  @Environment(\.localizer) private var l

  var body: some View {
    LabeledPicker(selection: $store.settings.language, lucide: .globe) {
      languages
    } label: {
      Text(verbatim: l.shared("settings.language.label"))
    }
    .accessibilityIdentifier("app-language")
  }

  @ViewBuilder private var languages: some View {
    Text(verbatim: l.app("settings.language.followSystem")).tag(nil as String?)
    ForEach(ClientSettings.languages, id: \.tag) { language in
      Text(verbatim: language.name).tag(language.tag)
    }
  }
}

/// The app lock: off by default; when on, opening the app or bringing it back asks for Face ID, Touch ID or the
/// device passcode before anything is shown. A device with no passcode cannot turn it on.
struct AppLockSettings: View {
  @Environment(\.clientSettings) private var store
  @Environment(\.appLock) private var lock
  @Environment(\.localizer) private var l

  var body: some View {
    let isOn = store?.settings.appLock ?? false
    let available = lock?.isAvailable ?? false
    Section {
      Toggle(
        isOn: Binding(
          get: { store?.settings.appLock ?? false },
          set: { value in
            guard !value || lock?.isAvailable == true else { return }
            store?.settings.appLock = value
            if !value { lock?.disabled() }
          }
        )
      ) {
        Text(verbatim: l.app("settings.appLock.label"))
      }
      .disabled(!available && !isOn)
      .accessibilityIdentifier("app-lock")
      .id("app-lock")
    } footer: {
      Text(verbatim: l.app(available ? "settings.appLock.description" : "settings.appLock.unavailable"))
    }
  }
}
