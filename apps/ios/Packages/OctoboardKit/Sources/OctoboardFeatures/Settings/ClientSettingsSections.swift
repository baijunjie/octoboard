import OctoboardClient
import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

/// The theme, the Markdown style, the terminal font size and the view a session opens in, which the app holds itself.
struct AppearanceSettings: View {
  @Environment(\.clientSettings) private var store
  @Environment(\.localizer) private var l

  var body: some View {
    if let store {
      AppearanceRows(store: store)
    }
  }
}

private struct AppearanceRows: View {
  @Bindable var store: ClientSettingsStore
  @Environment(\.localizer) private var l

  var body: some View {
    let settings = store.settings
    Section {
      VStack(alignment: .leading, spacing: 8) {
        SettingLabel(label: l.shared("settings.theme.label"), description: l.shared("settings.theme.description"))
        Picker(l.shared("settings.theme.label"), selection: $store.settings.theme) {
          ForEach(ClientSettings.Theme.allCases, id: \.self) { theme in
            Text(verbatim: l.shared("settings.theme.\(theme.rawValue)")).tag(theme)
          }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
      }
      .id("theme")
      SettingPickerRow(
        id: "markdown-style", label: l.shared("settings.markdownStyle.label"),
        description: l.shared("settings.markdownStyle.description"),
        options: ClientSettings.MarkdownStyle.allCases.map { ($0, $0.name) }, selection: settings.markdownStyle
      ) { store.settings.markdownStyle = $0 }
      VStack(alignment: .leading, spacing: 8) {
        SettingLabel(
          label: l.shared("settings.terminalFontSize.label"),
          description: l.app("settings.terminalFontSize.descriptionPhone"))
        HStack {
          Stepper(value: $store.settings.terminalFontSize, in: ClientSettings.terminalFontSizes) {
            Text(verbatim: l.number(settings.terminalFontSize)).monospacedDigit()
          }
          // Named after the setting, the size its value, so VoiceOver does not hear a bare number as the name.
          .accessibilityLabel(Text(verbatim: l.shared("settings.terminalFontSize.label")))
          .accessibilityValue(Text(verbatim: l.number(settings.terminalFontSize)))
          if settings.terminalFontSize != ClientSettings.defaultTerminalFontSize {
            Button {
              store.resetTerminalFontSize()
            } label: {
              Image(systemName: "arrow.counterclockwise").touchTarget()
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(l.shared("settings.terminalFontSize.reset"))
          }
        }
      }
      .id("terminal-font-size")
      SettingPickerRow(
        id: "session-view", label: l.app("settings.sessionView.label"),
        description: l.app("settings.sessionView.description"),
        options: SessionViewMode.allCases.map { ($0, l.app("sessionView.\($0.rawValue)")) },
        selection: settings.sessionView
      ) { store.settings.sessionView = $0 }
    } footer: {
      Text(verbatim: l.app("settings.clientHeld.footer"))
    }
  }
}

/// Whether the app may notify when a session starts waiting for the user, as the system holds it: an Enable button
/// while the system has not asked yet, a way to the app's page of the system's Settings once it has.
struct NotificationSettings: View {
  @Environment(\.systemNotifications) private var notifications
  @Environment(\.localizer) private var l
  @Environment(\.openURL) private var openURL

  var body: some View {
    Section {
      VStack(alignment: .leading, spacing: 8) {
        SettingLabel(label: l.shared("settings.notifications.label"), description: state)
        switch notifications?.access {
        case .undecided?:
          Button {
            Task { await notifications?.requestAccess() }
          } label: {
            Text(verbatim: l.shared("settings.notifications.enable"))
          }
          .buttonStyle(.borderedProminent)
        case .allowed?, .blocked?:
          #if canImport(UIKit)
            Button {
              if let url = URL(string: UIApplication.openNotificationSettingsURLString) { openURL(url) }
            } label: {
              Text(verbatim: l.app("settings.notifications.openSystem"))
            }
            .buttonStyle(.bordered)
          #endif
        default:
          EmptyView()
        }
      }
      .id("notifications")
    } footer: {
      Text(verbatim: l.app("settings.notifications.whileRunning"))
    }
    .task { await notifications?.refresh() }
  }

  private var state: String {
    switch notifications?.access {
    case .undecided?: l.shared("settings.notifications.undecided")
    case .allowed?: l.shared("settings.notifications.allowed")
    case .blocked?: l.app("settings.notifications.blocked")
    default: l.shared("settings.notifications.unavailable")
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
      SettingSwitchRow(
        id: "app-lock", label: l.app("settings.appLock.label"),
        description: l.app(isOn ? "settings.appLock.description.on" : "settings.appLock.description.off"),
        isOn: isOn, disabled: !available && !isOn
      ) { value in
        store?.settings.appLock = value
        if !value { lock?.disabled() }
      }
    } footer: {
      if !available {
        Text(verbatim: l.app("settings.appLock.unavailable"))
      }
    }
  }
}
