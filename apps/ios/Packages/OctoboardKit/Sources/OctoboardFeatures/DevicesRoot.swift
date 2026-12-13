import Observation
import OctoboardClient
import SwiftUI

/// The app's state above any one device: the connected devices and each one's own navigation, so switching between
/// devices shows each where it was left.
@MainActor
@Observable
public final class AppModel {
  public let devices: ConnectedDevices
  /// The devices the user saved, with the links that connect them.
  public let saved: SavedDevices
  public var navigation: [String: NavigationState] = [:]
  /// The settings the app holds itself, the same for every device.
  public let clientSettings: ClientSettingsStore
  public let appLock: AppLock
  public let notifications = SystemNotifications()
  public let info: AppInfo
  @ObservationIgnored private var watcher: WaitingWatcher?
  @ObservationIgnored private var runWatcher: RunWatcher?

  public init(
    info: AppInfo = .empty, storage: any ClientSettingsStorage = UserDefaultsStorage(),
    authenticator: any OwnerAuthenticator = LocalOwnerAuthenticator()
  ) {
    let connected = ConnectedDevices()
    connected.noticeToast = { client, notice, session in
      NoticeToast.make(notice, session: session, store: client.store, l: Localizer.of(client))
    }
    connected.queueChangeFailedTitle = { client in Localizer.of(client).shared("queue.changeFailedTitle") }
    connected.errors.recoveryOf = { [weak connected] failure in
      connected?.localizer(for: failure).classification(failure.error, recovery: failure.recovery).recovery
    }
    devices = connected
    saved = SavedDevices(connected: connected, appName: info.name)
    self.info = info
    let clientSettings = ClientSettingsStore(storage: storage)
    self.clientSettings = clientSettings
    appLock = AppLock(authenticator: authenticator) { clientSettings.settings.appLock }
    notifications.onOpen = { [weak self] device, session in self?.show(device: device, session: session) }
    notifications.isOnScreen = { [weak self] device, session in
      guard let self, self.devices.selectedID == device else { return false }
      return self.navigation[device]?.selectedSession == session
    }
    notifications.onOpenTask = { [weak self] device, task in self?.show(device: device, task: task) }
    watcher = WaitingWatcher(sink: notifications)
    runWatcher = RunWatcher(sink: notifications)
  }

  /// Follows the waiting sessions and the scheduled task runs of exactly the devices connected now.
  func followDevices() {
    watcher?.follow(devices.devices)
    runWatcher?.follow(devices.devices)
  }

  /// Shows `device`'s Scheduled tasks page on `task`: what tapping a run's notification does.
  public func show(device: String, task: String) {
    guard let client = devices.devices.first(where: { $0.id == device }) else { return }
    devices.selectedID = device
    client.taskPageRequest = task
  }

  /// Shows `session` on `device`: what tapping its notification does.
  public func show(device: String, session: String) {
    guard let client = devices.devices.first(where: { $0.id == device }) else { return }
    devices.selectedID = device
    guard let record = client.store.sessions[session] else { return }
    var state = navigation[device] ?? NavigationState()
    state.select(record)
    navigation[device] = state
  }

  func navigationBinding(_ id: String) -> Binding<NavigationState> {
    Binding(get: { self.navigation[id] ?? NavigationState() }, set: { self.navigation[id] = $0 })
  }
}

/// The root of the interface: the device list, or the selected device's screen; and the alert every failure is shown
/// in. `empty` is what the list shows with no device, given the ways to add one.
public struct DevicesRoot<Empty: View>: View {
  let model: AppModel
  let empty: (DeviceAddActions) -> Empty

  public init(model: AppModel, @ViewBuilder empty: @escaping (DeviceAddActions) -> Empty) {
    self.model = model
    self.empty = empty
  }

  public var body: some View {
    Group {
      if let client = model.devices.selected {
        DeviceScreen(
          client: client, navigation: model.navigationBinding(client.id),
          onShowDevices: { model.devices.selectedID = nil }
        )
        .id(client.id)
        .transition(.opacity)
      } else {
        DeviceListView(model: model, empty: empty)
      }
    }
    .animation(motion(), value: model.devices.selectedID)
    .toastStack(model.devices.toasts)
    .environment(\.savedDevices, model.saved)
    .connectionPrompts(model.saved)
    .errorAlert(model.devices)
    .appLockGate(model.appLock)
    .preferredColorScheme(model.clientSettings.settings.theme.colorScheme)
    .environment(\.clientSettings, model.clientSettings)
    .environment(\.appLock, model.appLock)
    .environment(\.systemNotifications, model.notifications)
    .environment(\.appInfo, model.info)
    .onChange(of: model.devices.devices.map(\.id), initial: true) { _, _ in model.followDevices() }
  }
}

extension View {
  /// Shows the devices' failures one at a time.
  func errorAlert(_ devices: ConnectedDevices) -> some View {
    modifier(ErrorAlert(devices: devices))
  }
}

extension ConnectedDevices {
  /// The localizer a failure is worded with: that of the device it came from (`Localizer.of`), whose daemon holds the
  /// interface language and whose host the message may name, wherever the alert shows; the system's for a failure of no
  /// device, or of one no longer added.
  func localizer(for failure: PresentedError?) -> Localizer {
    Localizer.of(failure?.deviceID.flatMap { id in devices.first { $0.id == id } })
  }
}

struct ErrorAlert: ViewModifier {
  let devices: ConnectedDevices
  @Environment(\.appInfo) private var info
  @Environment(\.openURL) private var openURL

  func body(content: Content) -> some View {
    let errors = devices.errors
    let current = errors.current
    let l = devices.localizer(for: current)
    content.alert(
      current.map { l.alertTitle(of: $0) } ?? l.shared("error.title"),
      isPresented: Binding(get: { errors.current != nil }, set: { if !$0 { errors.dismissCurrent() } }),
      presenting: current
    ) { _ in
      // The control the desktop's alert offers for the failure's remedy: Settings at Agent accounts, with the Add agent
      // dialog in front for an agent that is not added, Change model for the session it is about, or the page Git is
      // downloaded from.
      if let remedy = errors.currentRemedy {
        Button {
          switch remedy {
          case .link(let link): openURL(link.url)
          case .device: errors.performCurrentRemedy()
          }
        } label: {
          Text(verbatim: l.shared(Self.remedyLabelKey(remedy)))
        }
      }
      // An unexpected failure is reported from here, as the desktop's alert offers it.
      if let current,
        let url = l.issueReportURL(
          current.error, info: info, device: device(of: current), recovery: current.recovery)
      {
        Button {
          openURL(url)
        } label: {
          Text(verbatim: l.shared("error.issue.report"))
        }
      }
      // Content the failure hands back (a dropped queued message) is copied from here, since an alert's text cannot be
      // selected.
      if let content = current?.content {
        Button {
          copyToPasteboard(content)
          devices.toasts.show(kind: "copied", l.shared("common.copied"))
        } label: {
          Text(verbatim: l.shared("common.copy"))
        }
      }
      Button(role: .cancel) {
      } label: {
        Text(verbatim: l.shared("error.acknowledge"))
      }
    } message: { presented in
      // A provider with no login flow says how to log in with the agent's own command.
      let hint = errors.currentSignInHint.map { l.signInHint(agent: $0.agent, displayedDir: $0.dir) }
      Text(
        verbatim: Self.message(presented, hint: hint, store: store(of: presented), l: l, issueURL: info.issueURL))
    }
  }

  /// The shared key of the label of a remedy's button, as the desktop's `recoveryAction` labels it.
  static func remedyLabelKey(_ remedy: ErrorRemedy) -> String {
    switch remedy {
    case .device(.settings(let request)): request.addAgent ? "agents.addAction" : "sidebar.session.manageAccounts"
    case .device(.sessionModel): "sidebar.session.changeModel"
    case .link(.downloadGit): "error.recovery.installGit.action"
    }
  }

  /// The device a failure came from, for the session it names and what its Issue report says of the device.
  private func device(of failure: PresentedError) -> DeviceClient? {
    failure.deviceID.flatMap { id in devices.devices.first { $0.id == id } }
  }

  /// The device's store a failure came from, for the session it names.
  private func store(of failure: PresentedError) -> DeviceStore? {
    device(of: failure)?.store
  }

  /// The alert's text: the session the failure is about and where it is (as the desktop's alert names it first), the
  /// failure's words and the guidance the alert adds, the sign-in hint standing in for the advice to log in, the
  /// device, the content it hands back under its label, then, last, the daemon's English text its words leave out
  /// (`Localizer.alertText`); `issueURL` is where an unexpected failure is reported.
  static func message(
    _ failure: PresentedError, hint: String?, store: DeviceStore?, l: Localizer, issueURL: String
  ) -> String {
    var lines: [String] = []
    if let id = failure.session, let named = sessionLines(id, store: store, l: l) {
      lines.append(named)
    }
    var after = [failure.device]
    if let content = failure.content {
      let key = "daemon.\(failure.error.code).detailLabel"
      let labelled = Localizer.daemonCodes[failure.error.code]?.detailLabel == true
      after.append(labelled ? l.shared(key) + "\n" + content : content)
    }
    lines.append(
      l.alertText(failure.error, issueURL: issueURL, signInHint: hint, recovery: failure.recovery, adding: after))
    return lines.joined(separator: "\n\n")
  }

  /// "Session: …" and "Project: …" or "Console: …" for the session `id`; none where the device no longer holds it
  /// or it has no title to show, as the desktop's `AlertSessionLines` leaves them out: a raw id names nothing to a
  /// person.
  private static func sessionLines(_ id: String, store: DeviceStore?, l: Localizer) -> String? {
    guard let session = store?.sessions[id] else { return nil }
    let name = SessionFormat.title(session)
    guard !name.isEmpty else { return nil }
    var lines = [l.shared("error.alertSession", l.isolated(name))]
    if let project = session.projectId {
      let place = store?.projects[project]?.name
      lines.append(l.shared("error.alertProject", place.map(l.isolated) ?? l.shared("error.alertLocationUnknown")))
    } else {
      let place = store?.consoles[session.consoleId]?.name
      lines.append(l.shared("error.alertConsole", place.map(l.isolated) ?? l.shared("error.alertLocationUnknown")))
    }
    return lines.joined(separator: "\n")
  }
}
