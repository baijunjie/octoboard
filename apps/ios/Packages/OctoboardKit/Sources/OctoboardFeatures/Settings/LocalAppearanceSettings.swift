import OctoboardClient
import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

struct LocalSettingsScreen: View {
  private enum Destination: Hashable { case general, appearance, security }

  let store: ClientSettingsStore
  @State private var path: [Destination] = []
  @Environment(\.localizer) private var l
  @Environment(\.usesHomeColumns) private var usesHomeColumns
  @Environment(\.homePicker) private var homePicker

  var body: some View {
    Group {
      if usesHomeColumns {
        HomeSplitView {
          List(selection: selection) { rows }
            .listStyle(.sidebar)
            .scrollEdgeFade()
            .homeSidebarTitle(l.shared("settings.title"))
        } detail: {
          detail(selected)
            .groupedPageBackground()
            .navigationBarTitleDisplayModeInline()
        }
      } else {
        NavigationStack(path: $path) {
          Form { rows }
            .scrollEdgeFade()
            .navigationTitle(l.shared("settings.title"))
            .transparentNavigationBar()
            .navigationDestination(for: Destination.self) { detail($0).transparentNavigationBar() }
        }
      }
    }
    #if os(iOS)
      .homeTabBar(.settings, hidden: usesHomeColumns ? homePicker != nil : !path.isEmpty)
    #endif
  }

  private var selected: Destination { path.last ?? .general }

  private var selection: Binding<Destination?> {
    Binding(get: { selected }, set: { if let route = $0 { path = [route] } })
  }

  @ViewBuilder private var rows: some View {
    destinationRow(.general, icon: .settings2)
    destinationRow(.appearance, icon: .palette)
    destinationRow(.security, icon: .shieldCheck)
  }

  private func title(_ route: Destination) -> String {
    switch route {
    case .general: l.shared("settings.section.general")
    case .appearance: l.shared("settings.section.appearance")
    case .security: l.app("settings.security.title")
    }
  }

  private func destinationRow(_ route: Destination, icon: LucideIcon) -> some View {
    HomeDestinationRow(route: route) {
      if usesHomeColumns {
        Label {
          Text(verbatim: title(route))
        } icon: {
          icon.view().accessibilityHidden(true)
        }
        .labelStyle(SidebarDestinationLabelStyle(selected: selected == route))
      } else {
        Label {
          Text(verbatim: title(route))
        } icon: {
          icon.view().foregroundStyle(Color.primary).accessibilityHidden(true)
        }
      }
    }
  }

  private func detail(_ destination: Destination) -> some View {
    Group {
      switch destination {
      case .general:
        Form {
          #if canImport(UIKit)
            GeneralSettingsSection(store: store)
          #else
            AppLanguagePicker(store: store)
          #endif
        }
        .scrollEdgeFade()
      case .appearance: LocalAppearanceSettings(store: store)
      case .security:
        Form { AppLockSettings() }
          .scrollEdgeFade()
      }
    }
    .navigationTitle(title(destination))
  }
}

private struct LocalAppearanceSettings: View {
  @Bindable var store: ClientSettingsStore
  @Environment(\.localizer) private var l
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    Form {
      LabeledPicker(selection: $store.settings.theme) {
        ForEach(ClientSettings.Theme.allCases, id: \.self) { theme in
          Text(verbatim: l.shared("settings.theme.\(theme.rawValue)")).tag(theme)
        }
      } label: {
        Text(verbatim: l.shared("settings.theme.label"))
      }
      accentChoices
      LabeledPicker(selection: $store.settings.markdownStyle) {
        ForEach(ClientSettings.MarkdownStyle.allCases, id: \.self) { style in
          Text(verbatim: style.name).tag(style)
        }
      } label: {
        Text(verbatim: l.shared("settings.markdownStyle.label"))
      }
      fontSizeRow
    }
    .scrollEdgeFade()
  }

  private var accentChoices: some View {
    let title = Text(verbatim: l.app("settings.accent.label"))
      .accessibilityAddTraits(.isHeader)
    return ViewThatFits(in: .horizontal) {
      HStack(spacing: 12) {
        title.fixedSize()
        accentButtons.frame(maxWidth: .infinity, alignment: .trailing)
      }
      VStack(alignment: .leading, spacing: 4) {
        title
        accentButtons.frame(maxWidth: .infinity, alignment: .trailing)
      }
    }
  }

  private var accentButtons: some View {
    HStack(spacing: 0) {
      ForEach(ClientSettings.Accent.allCases, id: \.self) { accent in
        let selected = store.settings.accent == accent
        Button {
          store.settings.accent = accent
        } label: {
          Circle()
            .fill(accent.color(in: scheme))
            .frame(width: 24, height: 24)
            .overlay {
              if selected {
                Circle().strokeBorder(.primary, lineWidth: 2).padding(-4)
                Image(lucide: .check).resizable().frame(width: 16, height: 16)
                  .foregroundStyle(.ink(on: accent.color(in: scheme)))
              }
            }
            // The buttons divide the 34 pt pitch into nonoverlapping targets.
            .frame(width: 34, height: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(l.app("settings.accent.\(accent.rawValue)"))
        .accessibilityAddTraits(selected ? .isSelected : [])
      }
    }
    .fixedSize()
  }

  private var fontSizeRow: some View {
    let label = l.app("settings.conversationFontSize.label")
    let value = l.number(store.settings.conversationFontSize)
    let sizes = ClientSettings.terminalFontSizes
    let size = Binding(
      get: { Double(store.settings.conversationFontSize) },
      set: { store.settings.conversationFontSize = Int($0.rounded()) })
    let title = Text(verbatim: label).accessibilityHidden(true)
    let number = Text(verbatim: value).monospacedDigit().foregroundStyle(.secondary)
      .fixedSize().accessibilityHidden(true)

    func controls(width: CGFloat?) -> some View {
      HStack {
        Text(verbatim: "A").font(.footnote).accessibilityHidden(true)
        Slider(value: size, in: Double(sizes.lowerBound)...Double(sizes.upperBound), step: 1) {
          Text(verbatim: label)
        }
        .labelsHidden()
        .frame(minWidth: width, idealWidth: width, maxWidth: width ?? 320)
        .accessibilityValue(Text(verbatim: value))
        Text(verbatim: "A").font(.title3).accessibilityHidden(true)
      }
    }

    return ViewThatFits(in: .horizontal) {
      HStack(spacing: 12) {
        title.fixedSize()
        Spacer(minLength: 0)
        controls(width: 300)
        number
      }
      VStack(alignment: .leading, spacing: 4) {
        HStack(alignment: .firstTextBaseline) {
          title.fixedSize(horizontal: false, vertical: true)
          Spacer()
          number
        }
        controls(width: nil)
      }
    }
  }
}

struct AppAppearance: ViewModifier {
  let settings: ClientSettings
  @Environment(\.colorScheme) private var scheme

  func body(content: Content) -> some View {
    let scheme = settings.theme.colorScheme ?? scheme
    let accent = settings.accent.color(in: scheme)
    content.appAccent().tint(accent)
      .environment(\.accentFills, AccentFills(color: accent, switches: settings.accent.switchColor(in: scheme)))
  }
}

private struct AccentFills: Equatable {
  let color: Color
  let switches: Color
}

extension EnvironmentValues {
  @Entry fileprivate var accentFills: AccentFills?
}

extension View {
  /// Gives `Color.accentColor` and the switches in it the colors `AppAppearance` says. The content of a sheet or a cover
  /// asks again: of what presents it, it is sure to take the tint only. A menu takes the switches' style too, which breaks
  /// a toggle's title and subtitle into items of their own, so a toggle in a menu goes back to `.automatic`.
  func appAccent() -> some View { modifier(AppAccent()) }
}

private struct AppAccent: ViewModifier {
  @Environment(\.accentFills) private var fills

  func body(content: Content) -> some View {
    content.accentColor(fills?.color).toggleStyle(SwitchToggleStyle(tint: fills?.switches ?? .accentColor))
  }
}

extension ClientSettings.Accent {
  func color(in scheme: ColorScheme) -> Color {
    let dark = scheme == .dark
    return switch self {
    case .red: dark ? Color(red: 1, green: 0.43, blue: 0.46) : Color(red: 0.76, green: 0.15, blue: 0.22)
    case .orange: dark ? Color(red: 1, green: 0.67, blue: 0.35) : Color(red: 0.68, green: 0.28, blue: 0.04)
    case .green: dark ? Color(red: 0.39, green: 0.80, blue: 0.51) : Color(red: 0.08, green: 0.46, blue: 0.24)
    case .blue: dark ? Color(red: 0.40, green: 0.68, blue: 1) : Color(red: 0.05, green: 0.38, blue: 0.80)
    case .purple: dark ? Color(red: 0.76, green: 0.61, blue: 1) : Color(red: 0.43, green: 0.26, blue: 0.72)
    case .black: dark ? Color.white : Color.black
    }
  }

  /// The fill of a switch that is on. Its knob is always white, which would not show on Black's white.
  func switchColor(in scheme: ColorScheme) -> Color {
    self == .black && scheme == .dark ? .green : color(in: scheme)
  }
}

#if canImport(UIKit)
  func notificationWarning(names: [String], allowed: Bool, l: Localizer) -> String? {
    guard allowed, !names.isEmpty else { return nil }
    return l.app("remoteNotifications.degraded", l.isolatedList(names))
  }

  private struct GeneralSettingsSection: View {
    let store: ClientSettingsStore
    @Environment(\.remoteSubscriptions) private var subscriptions
    @Environment(\.systemNotifications) private var notifications
    @Environment(\.savedDevices) private var saved
    @Environment(\.localizer) private var l
    @Environment(\.scenePhase) private var scenePhase

    private var affected: [String] {
      guard let subscriptions, let saved else { return [] }
      return saved.devices.compactMap { subscriptions.isDegraded($0.id.rawValue) ? $0.displayName : nil }
    }

    var body: some View {
      let enabled = notifications?.isEnabled == true
      let visible = enabled && scenePhase == .active
      let warning = notificationWarning(names: affected, allowed: enabled, l: l)
      Section {
        AppLanguagePicker(store: store)
        NotificationSettingsLink()
      } footer: {
        if let warning { SectionHint(warning) }
      }
      .task(id: visible) {
        if visible { await subscriptions?.checkStatus() }
      }
      .task(id: visible && warning != nil) {
        guard visible, warning != nil, let subscriptions else { return }
        while !Task.isCancelled {
          do { try await Task.sleep(for: .seconds(30)) } catch { return }
          await subscriptions.checkStatus()
        }
      }
    }
  }

  private struct NotificationSettingsLink: View {
    @Environment(\.systemNotifications) private var notifications
    @Environment(\.localizer) private var l
    @Environment(\.openURL) private var openURL

    var body: some View {
      Button {
        guard let notifications, let url = URL(string: UIApplication.openNotificationSettingsURLString) else { return }
        Task {
          await notifications.requestAccessIfNeeded()
          openURL(url)
        }
      } label: {
        HStack(spacing: 12) {
          LucideIcon.bell.view().foregroundStyle(Color.primary).frame(width: 28).accessibilityHidden(true)
          Text(verbatim: l.app("settings.notifications.label")).foregroundStyle(Color.primary)
          Spacer()
          LucideIcon.arrowUpRight.view(size: 16)
            .flipsForRightToLeftLayoutDirection(true)
            .foregroundStyle(Color.secondary)
            .accessibilityHidden(true)
        }
        .contentShape(Rectangle())
      }
      .accessibilityIdentifier("local-notifications")
      .disabled(notifications == nil || notifications?.isRequestingAccess == true)
    }
  }
#endif
