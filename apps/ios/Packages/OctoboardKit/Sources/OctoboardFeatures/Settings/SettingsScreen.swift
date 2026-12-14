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
/// Add agent dialog in front. `nonce` gives a steer (`SettingsSteering`) an identity of its own, so the section opens
/// afresh, as the desktop's navigation nonce does, even where the same section is already shown.
public struct SettingsTarget: Hashable, Sendable {
  public var section: SettingsSection
  public var row: String?
  public var addAgent = false
  var nonce: UUID?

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
  /// The section whose own page is on top, nil while a page pushed from it covers it or the list shows.
  @State private var onTop: SettingsTarget?
  /// Settings' own navigation stack, to tell its pages from sheets over them (`SettingsSteering`).
  @State private var stack = NavigationStackReference()
  /// The holds on Settings' own alert (`SettingsAlertHolds`): it says the failures handed up to it once none is held.
  @State private var alertHolds = SettingsAlertHolds()
  /// The steers begun (`SettingsSteering.steers`).
  @State private var steers = SteerCount()
  /// The page the steer begun opens (`SettingsTarget.nonce`), named as it begins so its hold is the page's.
  @State private var begunPage: UUID?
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
      // Which navigation stack is Settings' own, for a steer to tell its pages from sheets.
      .background(NavigationStackReader(reference: stack))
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
          // A page of its own for each target, so a steer (a new `nonce`) opens the section afresh rather than the
          // stack keeping the page it had at that place with its state (whether Add agent was opened).
          .id(target)
          .onAppear { onTop = target }
          .onDisappear { if onTop == target { onTop = nil } }
      }
    }
    // A failure within Settings whose remedy is Settings at Agent accounts steers this Settings there, closing the
    // sheet or page its alert stands over; Settings' own alert has none to close.
    .environment(
      \.settingsSteering,
      SettingsSteering(closesSheet: true, stack: stack, steers: steers, begin: begin, steer: steer)
    )
    .environment(\.settingsAlertHolds, alertHolds)
    .heldFailures($heldFailures, presence: presence, showsHere: true, holds: alertHolds)
    .environment(
      \.settingsSteering, SettingsSteering(closesSheet: false, stack: stack, steers: steers, begin: begin, steer: steer)
    )
  }

  /// Shows Agent accounts, with the Add agent dialog in front where `request` asks for it, as the desktop's
  /// `openSettingsAt` steers its one Settings and clears its search: a page of its own in the path's place, so what was
  /// pushed over the section goes with it. Where Agent accounts' own page already shows and no dialog is asked for, the
  /// sheet the alert stood over has closed and nothing moves.
  private func steer(_ request: SettingsRequest) {
    query = ""
    let page = begunPage ?? UUID()
    begunPage = nil
    guard moves(request) else { return }
    var target = SettingsTarget(section: .accounts, addAgent: request.addAgent)
    target.nonce = page
    path = [target]
  }

  /// Begins the steer `request` asks for as its remedy is pressed (`SettingsSteering.begin`): one that will move counts,
  /// and one that asks for Add agent holds Settings' alert at once, for the page it opens to release once Add agent
  /// closes.
  private func begin(_ request: SettingsRequest) {
    guard moves(request) else { return }
    let page = UUID()
    begunPage = page
    if request.addAgent { alertHolds.holdForSteer(page) }
    steers.begin()
  }

  /// Whether a steer moves Settings: not where Agent accounts' own page already shows and no Add agent is asked for.
  private func moves(_ request: SettingsRequest) -> Bool {
    if !request.addAgent, let onTop, onTop.section == .accounts, path.last == onTop, path.count == 1 { return false }
    return true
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
    case .accounts:
      AccountsSettings(client: client, addAgent: target.addAgent, steerHold: target.addAgent ? target.nonce : nil)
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
