import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// Settings of one device ("Settings" in `docs/product/settings.md`): the sections a remote client can use as a list,
/// each a grouped form of its own, with a search over every section's rows. The daemon's settings are that device's;
/// the settings the app holds itself (Appearance, the sorting, App lock) are the same whichever device shows them.
public enum SettingsDialogs {
  /// Settings over the device's screen, opened at `section` (its list when none); `addAgent` puts the Add agent
  /// dialog in front of the Agent accounts section. `replacing` gives the route an id of its own, so it takes the place
  /// of an open Settings too and opens at `section`, rather than leaving that one where it is.
  @MainActor
  public static func settings(
    client: DeviceClient, section: SettingsSection? = nil, addAgent: Bool = false, replacing: Bool = false
  ) -> SheetRoute {
    SheetRoute(id: replacing ? "settings-\(UUID().uuidString)" : "settings") {
      SettingsScreen(client: client, initial: section.map { SettingsTarget(section: $0, addAgent: addAgent) })
    }
  }
}

/// Where Settings is opened or a search result leads: a section, the row to bring into view, and whether to put the
/// Add agent dialog in front.
public struct SettingsTarget: Hashable, Sendable {
  public var section: SettingsSection
  public var row: String?
  public var addAgent = false

  public init(section: SettingsSection, row: String? = nil, addAgent: Bool = false) {
    self.section = section
    self.row = row
    self.addAgent = addAgent
  }
}

struct SettingsScreen: View {
  let client: DeviceClient
  @State private var path: [SettingsTarget]
  @State private var query = ""
  /// For failures of sheets gone once the section they were open over is gone too (`SheetPresence`), said over
  /// Settings.
  @State private var presence = SheetPresence()
  @State private var heldFailures: [DialogFailure] = []
  @Environment(\.localizer) private var l
  @Environment(\.dismiss) private var dismiss
  @Environment(\.appInfo) private var info

  init(client: DeviceClient, initial: SettingsTarget?) {
    self.client = client
    _path = State(initialValue: initial.map { [$0] } ?? [])
  }

  var body: some View {
    let context = SettingsSearchContext(store: client.store, about: info.settingsAbout)
    let listed = SettingsSection.allCases.filter { $0.isListed(context) }
    NavigationStack(path: $path) {
      List {
        if query.trimmingCharacters(in: .whitespaces).isEmpty {
          ForEach(listed) { section in
            NavigationLink(value: SettingsTarget(section: section)) {
              Label {
                Text(verbatim: l.text(section.label))
              } icon: {
                Image(systemName: section.symbol)
              }
            }
          }
        } else {
          results(context: context, listed: listed)
        }
      }
      .searchable(
        text: $query, placement: .navigationBarDrawerCompat, prompt: Text(verbatim: l.shared("settings.search.label"))
      )
      .navigationTitle(l.shared("settings.title"))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          // Closes the sheet Settings is in: the device's (whose presenter takes it as swiped away), or the one a
          // dialog's failure drew over that dialog.
          Button {
            dismiss()
          } label: {
            Text(verbatim: l.shared("common.close"))
          }
        }
      }
      .navigationDestination(for: SettingsTarget.self) { target in
        SettingsSectionScreen(client: client, target: target)
      }
    }
    // A failure within Settings whose remedy is Settings at Agent accounts steers this Settings there, closing the
    // sheet or page its alert stands over; Settings' own alert has none to close.
    .environment(\.settingsSteering, SettingsSteering(closesSheet: true, steer: steer))
    .heldFailures($heldFailures, presence: presence, showsHere: true)
    .environment(\.settingsSteering, SettingsSteering(closesSheet: false, steer: steer))
  }

  /// Shows Agent accounts, with the Add agent dialog in front where `request` asks for it, as the desktop's
  /// `openSettingsAt` steers its one Settings; from the list, so what was open over the section closes with it.
  private func steer(_ request: SettingsRequest) {
    let target = SettingsTarget(section: .accounts, addAgent: request.addAgent)
    path = []
    Task { @MainActor in path = [target] }
  }

  @ViewBuilder
  private func results(context: SettingsSearchContext, listed: [SettingsSection]) -> some View {
    let matches = SettingsSearch.matches(
      SettingsSearch.words(query, locale: l.locale), context: context, locale: l.locale, text: { l.text($0) })
    let sections = matches.sections(in: listed)
    if sections.isEmpty {
      ContentUnavailableView.search(text: query)
    } else {
      ForEach(sections) { section in
        Section {
          ForEach(
            SettingsSearch.index(section, context: context).filter { matches.ids[section]?.contains($0.id) == true },
            id: \.id
          ) {
            entry in
            NavigationLink(value: SettingsTarget(section: section, row: entry.id)) {
              VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: l.text(entry.label))
                if let group = entry.group {
                  Text(verbatim: l.text(group)).font(.caption).foregroundStyle(.secondary)
                }
              }
            }
          }
        } header: {
          Text(verbatim: l.text(section.label))
        }
      }
    }
  }
}

/// One section's form, scrolled to the row a search result named, titled as the list names the section.
private struct SettingsSectionScreen: View {
  let client: DeviceClient
  var target: SettingsTarget
  @Environment(\.localizer) private var l

  var body: some View {
    ScrollViewReader { proxy in
      sectionForm
        .navigationTitle(l.text(target.section.label))
        .navigationBarTitleDisplayModeInline()
        .task {
          guard let row = target.row else { return }
          try? await Task.sleep(for: .milliseconds(350))
          withAnimation(motion()) { proxy.scrollTo(row, anchor: .center) }
        }
    }
  }

  @ViewBuilder
  private var sectionForm: some View {
    if target.section == .extensions {
      // A form of its own, which follows the library at the screen's level rather than from a row of the lazy form.
      ExtensionsSettings(client: client)
    } else {
      Form {
        SettingsSectionContent(client: client, target: target)
      }
    }
  }
}

/// What each section shows.
struct SettingsSectionContent: View {
  let client: DeviceClient
  var target: SettingsTarget
  @Environment(\.localizer) private var l

  var body: some View {
    switch target.section {
    case .general: GeneralSettings(client: client)
    case .appearance: AppearanceSettings()
    case .agentBehavior: AgentBehaviorSettings(client: client)
    case .accounts: AccountsSettings(client: client, addAgent: target.addAgent)
    case .memory: MemorySettings(client: client)
    // Shown as a form of its own by `SettingsSectionScreen`.
    case .extensions: EmptyView()
    case .git: GitSettings(client: client)
    case .trustedFolders: TrustedFoldersSettings(client: client)
    case .notifications:
      NotificationSettings()
      Section {
        DaemonSwitchRow(client: client, field: .notifySessionWaiting)
      } header: {
        Text(verbatim: l.shared("sidebar.sessions"))
      }
      Section {
        DaemonSwitchRow(client: client, field: .notifyScheduledTaskFailed)
        DaemonSwitchRow(client: client, field: .notifyScheduledTaskConditionNotMet)
        DaemonSwitchRow(client: client, field: .notifyScheduledTaskStarted)
      } header: {
        Text(verbatim: l.shared("scheduledTasks.label"))
      }
    case .cleanup:
      Section { DaemonSwitchRow(client: client, field: .autoDeleteUnresumableArchives) }
      UninstallCleanupElsewhere()
    case .configuration: ConfigurationSettings(client: client)
    case .updates: UpdatesSettings(client: client)
    case .appLock: AppLockSettings()
    case .about: AboutSettings(client: client)
    }
  }
}

extension SettingsSection {
  /// The section's icon in the list.
  var symbol: String {
    switch self {
    case .general: "gearshape"
    case .appearance: "paintpalette"
    case .agentBehavior: "person.badge.shield.checkmark"
    case .accounts: "key"
    case .memory: "brain"
    case .extensions: "puzzlepiece.extension"
    case .git: "arrow.triangle.branch"
    case .trustedFolders: "checkmark.shield"
    case .notifications: "bell"
    case .cleanup: "paintbrush"
    case .configuration: "doc.badge.gearshape"
    case .updates: "arrow.up.circle"
    case .appLock: "lock"
    case .about: "info.circle"
    }
  }
}

extension SearchFieldPlacement {
  static var navigationBarDrawerCompat: SearchFieldPlacement {
    #if canImport(UIKit)
      .navigationBarDrawer(displayMode: .always)
    #else
      .automatic
    #endif
  }
}
