import CryptoKit
import Foundation
import Observation
import OctoboardClient
import OctoboardTransport
import SwiftUI

enum HomeTab: Int, CaseIterable { case devices, sessions, scheduledTasks, settings }

/// The app's state above any one device: the connected devices and each one's workspace, list selection and panels.
@MainActor
@Observable
public final class AppModel {
  public let devices: ConnectedDevices
  /// The devices the user saved, with the links that connect them.
  public let saved: SavedDevices
  public var navigation: [String: NavigationState] = [:]
  let loopbackPages = LoopbackPages()
  var homeTab = HomeTab.devices {
    didSet {
      if homeTab != .devices { cancelDeviceOpen() }
    }
  }
  private(set) var opening: DeviceClient?
  var deviceFailure: DeviceFailure?
  var cancellation: Cancellation?

  struct Cancellation: Identifiable {
    let id = UUID()
    let client: DeviceClient
  }

  func confirmCancellation(_ request: Cancellation) {
    guard cancellation?.id == request.id else { return }
    cancellation = nil
    cancelConnection(request.client)
  }

  struct DeviceFailure: Identifiable {
    let id = UUID()
    let client: DeviceClient
    let message: FailureMessage
  }

  func cancelDeviceOpen() {
    cancellation = nil
    opening?.onConnectionOutcome = nil
    opening = nil
    deviceFailure = nil
  }
  private var coveredDevice: String?
  private var pendingSession: (device: DeviceClient, session: String)?
  @ObservationIgnored private let storage: any ClientSettingsStorage
  @ObservationIgnored private var rememberedSessions: [String: String]
  @ObservationIgnored private var handledLaunch = false
  private static let lastDeviceKey = "lastConnectedDevice"
  // This key predates workspaces and stores the selected session per device. Keep it across upgrades.
  private static let rememberedSessionsKey = "workspaceSessions"

  private struct HeldPanels {
    weak var client: DeviceClient?
    let models: PanelModels
  }
  @ObservationIgnored private var panelsByDevice: [String: HeldPanels] = [:]
  @ObservationIgnored private var heldNavigations: [String: HeldNavigation] = [:]

  /// Holds the client weakly: a device connected again under its id leaves the old one here until it is next shown.
  private struct HeldNavigation {
    weak var client: DeviceClient?
    let navigation: HeldBinding<NavigationState>
  }

  /// The settings the app holds itself, the same for every device.
  public let clientSettings: ClientSettingsStore
  var localizer: Localizer { Localizer(language: clientSettings.settings.language) }
  public let appLock: AppLock
  public let notifications: SystemNotifications
  /// The devices that may send this phone alerts while it is not connected.
  public let remoteSubscriptions: RemoteSubscriptions
  @ObservationIgnored let alertRoute: RemoteAlertRoute
  public let info: AppInfo
  @ObservationIgnored private var watcher: WaitingWatcher?
  @ObservationIgnored private var runWatcher: RunWatcher?

  public init(
    info: AppInfo = .empty, storage: any ClientSettingsStorage = UserDefaultsStorage(),
    authenticator: any OwnerAuthenticator = LocalOwnerAuthenticator(),
    remoteNotifications: RemoteNotificationServices? = nil, repository: DeviceRepository? = nil
  ) {
    let clientSettings = ClientSettingsStore(storage: storage)
    let connected = ConnectedDevices()
    connected.noticeToast = { client, notice, session in
      NoticeToast.make(
        notice, session: session, store: client.store,
        l: Localizer(language: clientSettings.settings.language).withDevice(client))
    }
    connected.errors.recoveryOf = { [weak connected] failure in
      let l = Localizer(language: clientSettings.settings.language)
      return connected?.localizer(for: failure, using: l)
        .classification(failure.error, recovery: failure.recovery).recovery
    }
    devices = connected
    self.storage = storage
    rememberedSessions =
      storage.data(forKey: Self.rememberedSessionsKey)
      .flatMap { try? JSONDecoder().decode([String: String].self, from: $0) } ?? [:]
    saved = SavedDevices(connected: connected, repository: repository, appName: info.name)
    self.info = info
    self.clientSettings = clientSettings
    notifications = SystemNotifications()
    appLock = AppLock(authenticator: authenticator) { clientSettings.settings.appLock }
    remoteSubscriptions = RemoteSubscriptions(
      services: remoteNotifications, storage: storage,
      accountID: { [weak saved] id in
        guard let device = saved?.devices.first(where: { $0.id.rawValue == id }),
          let fingerprint = device.fingerprint
        else { return nil }
        let key = Fingerprint.normalized(fingerprint)
        guard !key.isEmpty else { return nil }
        return Data(SHA256.hash(data: Data("\(key)\n\(device.user)".utf8)))
      },
      sameAccount: { [weak saved] first, second in
        saved?.sameAccount(first, second) == true
      }
    ) { id in
      connected.devices.first { $0.id == id }
    }
    alertRoute = RemoteAlertRoute(host: remoteNotifications?.host) { [remoteSubscriptions] alert, device in
      remoteSubscriptions.device(of: alert.binding) == device
    }
    saved.onCancelOpen = { [weak self] id in
      guard let self else { return }
      alertRoute.abandon(on: id)
      if cancellation?.client.id == id { cancellation = nil }
      guard opening?.id == id || deviceFailure?.client.id == id else { return }
      cancelDeviceOpen()
    }
    saved.onDisconnect = { [weak self] id in
      guard let self else { return }
      alertRoute.abandon(on: id)
      guard lastDeviceID == id else { return }
      self.storage.set(nil, forKey: Self.lastDeviceKey)
    }
    saved.onRemove = { [weak self] id in self?.forgetDevice(id) }
    saved.onMove = { [weak self] id in self?.remoteSubscriptions.forget(id) }
    notifications.localizer = { Localizer(language: clientSettings.settings.language) }
    notifications.onOpen = { [weak self] device, session in self?.show(device: device, session: session) }
    notifications.isOnScreen = { [weak self] device, session in self?.sessionOnScreen(of: device) == session }
    followRemoteAlerts()
    notifications.onOpenTask = { [weak self] device, task in self?.show(device: device, task: task) }
    watcher = WaitingWatcher(sink: notifications)
    runWatcher = RunWatcher(sink: notifications)
  }

  /// Whether there is certainly no device to list. A saved list that could not be read may still hold some.
  var hasNoDevices: Bool { saved.isLoaded && saved.devices.isEmpty && devices.devices.isEmpty }

  /// The session of `device` the user is looking at, if any.
  func sessionOnScreen(of device: String) -> String? {
    guard homeTab == .sessions, let client = activeDevice, client.id == device, coveredDevice != device,
      !appLock.isLocked, loopbackPages.page == nil, devices.errors.current == nil, client.store.hasSnapshot,
      let state = navigation[device],
      state.archive == nil, let session = state.detailSession, client.store.visibleSession(session) != nil
    else { return nil }
    if case .incompatible = client.state { return nil }
    return session
  }

  /// Follows the waiting sessions and the scheduled task runs of exactly the devices connected now.
  func followDevices() {
    watcher?.follow(devices.devices)
    runWatcher?.follow(devices.devices)
    let ids = Set(devices.devices.map(\.id))
    panelsByDevice = panelsByDevice.filter { _, held in devices.devices.contains { $0 === held.client } }
    heldNavigations = heldNavigations.filter { _, held in devices.devices.contains { $0 === held.client } }
    for id in navigation.keys where !ids.contains(id) { navigation[id]?.closeDetail() }
    if let pendingSession, !devices.devices.contains(where: { $0 === pendingSession.device }) {
      self.pendingSession = nil
    }
  }

  /// Files and search models belong to an instance, even when a replacement keeps the saved device ID.
  func panelModels(for client: DeviceClient) -> PanelModels {
    if let held = panelsByDevice[client.id], held.client === client { return held.models }
    let models = PanelModels()
    panelsByDevice[client.id] = HeldPanels(client: client, models: models)
    return models
  }

  private var lastDeviceID: String? {
    storage.data(forKey: Self.lastDeviceKey).flatMap { String(data: $0, encoding: .utf8) }
  }

  /// Only a selected device with a live snapshot can replace the previous successful choice.
  var connectedSelection: String? {
    guard let client = devices.selected, client.isConnected, client.store.hasSnapshot else { return nil }
    return client.id
  }

  func rememberConnectedSelection() {
    guard let id = connectedSelection, saved.device(clientID: id) != nil, lastDeviceID != id else { return }
    storage.set(Data(id.utf8), forKey: Self.lastDeviceKey)
  }

  /// Spend the launch attempt before presenting any sign-in UI. Returning from a prompt or from the
  /// background must never start another attempt or switch away from a device view the user has opened. A tapped
  /// notification goes first: its device is the one to open, and `followAlert` comes back here when it leads nowhere.
  func restoreLastDevice() {
    guard !handledLaunch, !appLock.isLocked, alertRoute.target == nil else { return }
    spendLaunch()
    guard devices.devices.isEmpty, homeTab == .devices,
      let id = lastDeviceID, let device = saved.device(clientID: id)
    else { return }
    openDevice(device)
  }

  func spendLaunch() { handledLaunch = true }

  func openDevice(_ client: DeviceClient, manualRetry: Bool = true) {
    guard homeTab == .devices, opening !== client, devices.devices.contains(where: { $0 === client }) else { return }
    alertRoute.abandon(unlessOn: client.id)
    cancelDeviceOpen()
    if client.isConnected, client.snapshotConnection != nil {
      showSessionList(client)
      return
    }
    opening = client
    client.onConnectionOutcome = { [weak self, weak client] problem in
      guard let self, let client, opening === client, devices.devices.contains(where: { $0 === client }) else { return }
      opening = nil
      cancellation = nil
      if let problem {
        let message = localizer.failureMessage(
          problem, name: client.name, address: saved.address(clientID: client.id) ?? client.name)
        deviceFailure = DeviceFailure(client: client, message: message)
      } else if client.isConnected, client.snapshotConnection != nil {
        showSessionList(client)
      }
    }
    switch client.state {
    case .disconnected, .reconnecting, .incompatible: client.retry(manual: manualRetry)
    case .idle: client.start()
    case .connecting, .connected: break
    }
  }

  private func cancelConnection(_ client: DeviceClient) {
    guard devices.devices.contains(where: { $0 === client }), !client.isConnected else { return }
    if opening === client || deviceFailure?.client === client { cancelDeviceOpen() }
    if let device = saved.device(clientID: client.id) {
      saved.disconnect(device)
    } else {
      client.stop()
    }
  }

  /// Device rows always lead to the list, even when this device is already selected.
  func showSessionList(_ client: DeviceClient) {
    pendingSession = nil
    client.taskPageRequest = nil
    navigation[client.id]?.closeDetail()
    activateDevice(client)
  }

  func activateDevice(_ client: DeviceClient) {
    if activeDevice !== client {
      if let previous = activeDevice { navigation[previous.id]?.closeDetail() }
      navigation[client.id]?.closeDetail()
      pendingSession = nil
      coveredDevice = nil
    }
    devices.selectedID = client.id
    homeTab = .sessions
  }

  func setDeviceCovered(_ covered: Bool, client: DeviceClient) {
    guard activeDevice === client else { return }
    coveredDevice = covered ? client.id : nil
  }

  func openDevice(_ device: Device) {
    guard homeTab == .devices else { return }
    openDevice(saved.client(of: device) ?? saved.connect(device))
  }

  var showsDeviceDetail: Bool {
    guard let client = activeDevice, client.store.hasSnapshot else { return false }
    if case .incompatible = client.state { return false }
    return navigation[client.id]?.showsDetail == true
  }

  var activeDevice: DeviceClient? {
    devices.selected ?? devices.devices.first { $0.state == .connected }
  }

  /// The user picks a tab. Leaving Devices gives up a tapped notification still on its way there: it must not pull them
  /// back once its device connects.
  func chooseTab(_ tab: HomeTab) {
    if tab != .devices { alertRoute.abandon() }
    homeTab = tab
    rememberActiveDevice()
  }

  /// Keeps the first connected fallback visible if another device connects later.
  func rememberActiveDevice() {
    guard homeTab == .sessions || homeTab == .scheduledTasks, devices.selectedID == nil else { return }
    devices.selectedID = activeDevice?.id
  }

  /// Shows `device`'s Scheduled tasks page on `task`: what tapping a run's notification does. A device that is not
  /// connected, as when the tap launched the app, is connected first; so is one whose connection ended, which the page
  /// has no way to try again.
  public func show(device: String, task: String) {
    loopbackPages.close()
    guard let client = devices.devices.first(where: { $0.id == device }), !hasEnded(client.state) else {
      alertRoute.open(task: task, on: device)
      followAlert()
      return
    }
    alertRoute.abandon()
    client.taskPageRequest = task
    activateDevice(client)
    homeTab = .scheduledTasks
  }

  /// Whether a connection ended and is worth asking for again now: the app offers Try again, or the daemon was
  /// incompatible and may have been updated since.
  private func hasEnded(_ state: ConnectionState) -> Bool {
    if case .incompatible = state { return true }
    return state.offersRetry
  }

  /// Shows `session` on `device`: what tapping its notification does. A device that is not listed, as when the tap
  /// launched the app, is connected first; one whose connection ended shows Sessions, which says so and leads on.
  public func show(device: String, session: String) {
    loopbackPages.close()
    guard let client = devices.devices.first(where: { $0.id == device }) else {
      alertRoute.open(session: session, on: device)
      followAlert()
      return
    }
    alertRoute.abandon()
    activateDevice(client)
    pendingSession = (client, session)
    openPendingSession(for: client)
  }

  private func openPendingSession(for client: DeviceClient) {
    guard activeDevice === client, homeTab == .sessions, client.store.hasSnapshot,
      let pendingSession, pendingSession.device === client
    else { return }
    self.pendingSession = nil
    guard let record = client.store.visibleSession(pendingSession.session) else { return }
    var state = navigation[client.id] ?? NavigationState()
    state.openNotifiedSession(record)
    setNavigation(state, for: client)
  }

  func prepareNavigation(for client: DeviceClient) {
    guard client.store.hasSnapshot, devices.devices.contains(where: { $0 === client }) else { return }
    let remembered = rememberedSessions[client.id]
    if remembered != nil, client.store.visibleSession(remembered) == nil {
      remember(nil, for: client.id)
    }
    var state = navigation[client.id] ?? NavigationState()
    state.prepareNavigation(in: client.store, remembering: remembered, order: clientSettings.settings.sessionOrder)
    if navigation[client.id] != state { navigation[client.id] = state }
    openPendingSession(for: client)
  }

  func navigationBinding(_ client: DeviceClient) -> Binding<NavigationState> {
    Binding(
      get: { self.navigation[client.id] ?? NavigationState() },
      set: { self.setNavigation($0, for: client) })
  }

  /// `navigationBinding` for the environment: the same one while the device is connected.
  func heldNavigation(_ client: DeviceClient) -> HeldBinding<NavigationState> {
    if let held = heldNavigations[client.id], held.client === client { return held.navigation }
    let navigation = HeldBinding { [weak self, weak client] in
      guard let self, let client else { return .constant(NavigationState()) }
      return self.navigationBinding(client)
    }
    heldNavigations[client.id] = HeldNavigation(client: client, navigation: navigation)
    return navigation
  }

  private func setNavigation(_ state: NavigationState, for client: DeviceClient) {
    guard devices.devices.contains(where: { $0 === client }) else { return }
    let previous = navigation[client.id]
    navigation[client.id] = state
    if previous?.detailSession != state.detailSession || previous?.selectedSession != state.selectedSession,
      let session = client.store.visibleSession(state.detailSession ?? state.selectedSession)
    {
      remember(session.id, for: client.id)
    }
  }

  private func remember(_ session: String?, for id: String) {
    guard rememberedSessions[id] != session else { return }
    rememberedSessions[id] = session
    storage.set(try? JSONEncoder().encode(rememberedSessions), forKey: Self.rememberedSessionsKey)
  }

  #if DEBUG
    func resetRememberedSessions() {
      rememberedSessions.removeAll()
      storage.set(nil, forKey: Self.rememberedSessionsKey)
    }
  #endif

  private func forgetDevice(_ id: String) {
    remoteSubscriptions.forget(id)
    if coveredDevice == id { coveredDevice = nil }
    navigation[id] = nil
    panelsByDevice[id] = nil
    remember(nil, for: id)
  }
}

extension Localizer {
  func sessionsTabTitle(split: Bool, waitingCount: Int) -> String {
    let title = app("home.sessions")
    return split && waitingCount > 0 ? "\(title) 👋" : title
  }
}

/// The app's four tabs and the alert every failure is shown in.
public struct DevicesRoot<Empty: View>: View {
  let model: AppModel
  let empty: (DeviceAddActions) -> Empty
  private var l: Localizer { model.localizer }
  @Environment(\.verticalSizeClass) private var verticalSizeClass
  @State private var tabHost = HomeTabHost()
  @State private var sidebars = HomeSidebars()
  @State private var tabIcon = SessionsTabIconSource()
  @Environment(\.horizontalSizeClass) private var sizeClass
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.colorScheme) private var scheme

  public init(model: AppModel, @ViewBuilder empty: @escaping (DeviceAddActions) -> Empty) {
    self.model = model
    self.empty = empty
  }

  public var body: some View {
    GeometryReader { geometry in
      let split = HomeColumns.isEnabled(for: geometry.size.width)
      tabs(split: split, tabSizeClass: split ? .regular : sizeClass, width: geometry.size.width)
        .environment(\.homeWindowWidth, geometry.size.width)
        .environment(\.usesHomeColumns, split)
        .onChange(of: split && sizeClass != .compact, initial: true) { _, active in
          sidebars.columnsActive = active
        }
    }
  }

  private func tabs(split: Bool, tabSizeClass: UserInterfaceSizeClass?, width: CGFloat) -> some View {
    let count = waitingSessionCount
    let settings = model.clientSettings.settings
    let suppressLoading =
      !model.saved.prompts.isEmpty || model.saved.presentingPromptSheet || model.devices.errors.current != nil
    let icon = SessionsTabIcon(
      // The shared iPad bar reads selection directly.
      tab: split ? nil : model.homeTab, scheme: settings.theme.colorScheme ?? scheme, accent: settings.accent,
      waiting: count > 0, locked: model.appLock.isLocked, inline: !split && verticalSizeClass == .compact)
    return TabView(selection: tabSelection) {
      Tab(value: HomeTab.devices) {
        DeviceListView(model: model, empty: empty).environment(\.horizontalSizeClass, tabSizeClass)
          .environment(\.homeSidebar, sidebar(for: .devices))
      } label: {
        Label(l.app("home.devices"), lucide: .server)
      }
      sessionsTab(waitingCount: count, icon: icon, split: split, tabSizeClass: tabSizeClass)
      scheduledTasksTab(split: split, tabSizeClass: tabSizeClass, width: width)
      Tab(value: HomeTab.settings) {
        LocalSettingsScreen(store: model.clientSettings)
          .environment(\.horizontalSizeClass, tabSizeClass)
          .environment(\.homeSidebar, sidebar(for: .settings))
      } label: {
        Label(l.shared("settings.title"), lucide: .settings)
      }
    }
    .environment(\.horizontalSizeClass, split ? .regular : .compact)
    .overlay {
      if split {
        HomeTabOverlay(host: tabHost, selection: tabSelection, waiting: count, l: l, hidden: questionsCoverTabs)
          .ignoresSafeArea(.keyboard)
      }
    }
    .environment(\.sessionsTabIcon, tabIcon)
    .onChange(of: icon, initial: true) { _, icon in tabIcon.icon = icon }
    .environment(\.homePicker, split ? tabHost : nil)
    #if os(iOS)
      .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
        tabHost.keyboardPresented = true
      }
      .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidHideNotification)) { _ in
        tabHost.keyboardPresented = false
      }
    #endif
    .onChange(of: model.activeDevice?.id, initial: true) { _, _ in
      model.rememberActiveDevice()
    }
    .onChange(of: model.connectedSelection, initial: true) { _, _ in
      model.rememberConnectedSelection()
    }
    .onChange(of: scenePhase == .active && !model.appLock.isLocked, initial: true) { _, ready in
      guard ready else { return }
      model.saved.loadIfNeeded()
      #if DEBUG
        let defaults = UserDefaults.standard
        guard !defaults.bool(forKey: "demo"), !defaults.bool(forKey: "resetState"),
          defaults.object(forKey: "connectDevices") == nil, defaults.string(forKey: "selectDevice") == nil
        else { return }
      #endif
      model.restoreLastDevice()
    }
    .onChange(of: scenePhase == .active && !model.appLock.isLocked, initial: true) { _, ready in
      if ready { model.followAlert() }
    }
    .onChange(of: model.devices.devices.map { [ObjectIdentifier($0): $0.snapshotConnection] }, initial: true) {
      old, new in
      for device in model.devices.devices where device.isConnected {
        let entry = [ObjectIdentifier(device): device.snapshotConnection]
        if new.contains(entry), old == new || !old.contains(entry) { model.remoteSubscriptions.connected(device.id) }
      }
      model.followAlert()
    }
    .transformPreference(LoadingRequest.self) { request in
      if suppressLoading { request = nil }
    }
    .modifier(DirectNotices(model: model))
    .errorAlert(model.devices)
    .toastHost()
    .environment(\.toasts, model.devices.toasts)
    .environment(\.loopbackPages, model.loopbackPages)
    .loopbackPageBrowser(
      model.loopbackPages, scheme: settings.theme.colorScheme,
      covered: model.appLock.isLocked || model.appLock.isCovered
    )
    .environment(\.savedDevices, model.saved)
    .connectionPrompts(model.saved)
    .appLockGate(model.appLock, settings: settings)
    .modifier(AppAppearance(settings: model.clientSettings.settings))
    .disclosureGroupStyle(NestedDisclosureStyle())
    .preferredColorScheme(model.clientSettings.settings.theme.colorScheme)
    .environment(\.clientSettings, model.clientSettings)
    .environment(\.appLock, model.appLock)
    .environment(\.systemNotifications, model.notifications)
    .environment(\.remoteSubscriptions, model.remoteSubscriptions)
    .task(id: scenePhase) {
      guard scenePhase == .active else { return }
      Task.detached(priority: .utility) { FileCopies.removeLeftovers() }
      await model.notifications.refresh()
    }
    .environment(\.activeDeviceClient, model.activeDevice)
    .environment(\.appInfo, model.info)
    .environment(\.localizer, l)
    .environment(\.locale, l.locale)
    .environment(\.layoutDirection, l.layoutDirection)
    .onChange(of: model.devices.devices.map(ObjectIdentifier.init), initial: true) { _, _ in model.followDevices() }
  }

  private func sidebar(for tab: HomeTab) -> HeldBinding<NavigationSplitViewVisibility> {
    sidebars.sidebar(for: tab, model: model)
  }

  private var tabSelection: Binding<HomeTab> {
    Binding(
      get: { model.homeTab },
      set: { tab in
        model.chooseTab(tab)
        if tab == .sessions, let client = model.activeDevice { model.prepareNavigation(for: client) }
      })
  }

  private var waitingSessionCount: Int {
    guard let client = model.activeDevice, client.isConnected, client.store.hasSnapshot else { return 0 }
    return WaitingRule.shownCount(client.store.sessions)
  }

  private var questionsCoverTabs: Bool {
    guard model.homeTab == .sessions, sessionsHasColumns, let client = model.activeDevice,
      let navigation = model.navigation[client.id]
    else { return false }
    return client.expandedQuestions(in: navigation) != nil
  }

  private var sessionsHasColumns: Bool {
    guard let client = model.activeDevice, client.store.hasSnapshot else { return false }
    if case .incompatible = client.state { return false }
    return true
  }

  private func sessionsTab(
    waitingCount: Int, icon: SessionsTabIcon, split: Bool, tabSizeClass: UserInterfaceSizeClass?
  )
    -> some TabContent<HomeTab>
  {
    let title = l.app("home.sessions")
    let status = l.shared(ShownStatus.waitingUser.labelKey)
    let count = l.number(waitingCount)
    return Tab(value: HomeTab.sessions) {
      Group {
        if let client = model.activeDevice {
          DeviceScreen(
            client: client, navigation: model.navigationBinding(client),
            viewerNavigation: model.heldNavigation(client),
            onSnapshot: { model.prepareNavigation(for: client) },
            onShowDevices: {
              model.navigation[client.id]?.closeDetail()
              model.homeTab = .devices
            },
            onCoverChange: { model.setDeviceCovered($0, client: client) },
            panelModels: model.panelModels(for: client), isActive: model.homeTab == .sessions
          )
          .id(client.id)
        } else {
          ConnectDeviceEmptyState { model.homeTab = .devices }
        }
      }
      .environment(\.horizontalSizeClass, tabSizeClass)
      .environment(\.homeSidebar, sidebar(for: .sessions))
      .modifier(HomeTabInset(enabled: !sessionsHasColumns))
      #if canImport(UIKit)
        .homeTabBar(
          .sessions,
          hidden: split || model.showsDeviceDetail)
      #endif
    } label: {
      Label {
        Text(verbatim: l.sessionsTabTitle(split: split, waitingCount: waitingCount))
      } icon: {
        icon.still
      }
    }
    // The native top tab exposes its selection state as the accessibility value.
    .accessibilityIdentifier(title, isEnabled: split)
    .accessibilityLabel(
      Text(verbatim: l.app("home.sessions.waiting", title, status, count)), isEnabled: split && waitingCount > 0
    )
    .accessibilityValue(Text(verbatim: l.phrases([count, status])), isEnabled: !split && waitingCount > 0)
  }

  private func scheduledTasksTab(split: Bool, tabSizeClass: UserInterfaceSizeClass?, width: CGFloat) -> some TabContent<
    HomeTab
  > {
    let title = l.tasksTitle
    let visible = title.compactTab(width: width, landscape: verticalSizeClass == .compact)
    return Tab(value: HomeTab.scheduledTasks) {
      Group {
        if let client = model.activeDevice, client.state == .connected {
          HomeScheduledTasksView(
            client: client, navigation: model.navigationBinding(client), isActive: model.homeTab == .scheduledTasks
          ) {
            model.activateDevice(client)
          }
          .id(client.id)
        } else {
          ConnectDeviceEmptyState { model.homeTab = .devices }
            .modifier(HomeTabInset())
            #if os(iOS)
              .homeTabBar(.scheduledTasks, hidden: split)
            #endif
        }
      }
      .environment(\.horizontalSizeClass, tabSizeClass)
      .environment(\.homeSidebar, sidebar(for: .scheduledTasks))
    } label: {
      Label(visible, lucide: .clock)
    }
    .accessibilityLabel(Text(verbatim: title.full))
    .accessibilityInputLabels([visible, title.full])
  }

}

struct ConnectDeviceEmptyState: View {
  let onShowDevices: () -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    EmptyStateView(
      lucide: .server, title: Text(verbatim: l.app("home.deviceRequired")),
      message: Text(verbatim: l.emptyMessage("devices.connect"))
    ) {
      EmptyStateActionButton(action: onShowDevices) {
        Text(verbatim: l.app("home.openDevices"))
      }
    }
  }
}

extension View {
  /// Shows the devices' failures one at a time.
  func errorAlert(_ devices: ConnectedDevices) -> some View {
    modifier(ErrorAlert(devices: devices))
  }
}

extension ConnectedDevices {
  /// The app's current language with the failed device's host wording, wherever the alert is shown.
  func localizer(for failure: PresentedError?, using localizer: Localizer) -> Localizer {
    localizer.withDevice(failure?.deviceID.flatMap { id in devices.first { $0.id == id } })
  }
}

struct ErrorAlert: ViewModifier {
  @State private var details: CommandFailure?
  @State private var position: CommandLogPosition?
  let devices: ConnectedDevices
  @Environment(\.appInfo) private var info
  @Environment(\.openURL) private var openURL
  @Environment(\.localizer) private var appLocalizer

  func body(content: Content) -> some View {
    let errors = devices.errors
    let current = errors.current
    let l = devices.localizer(for: current, using: appLocalizer)
    let command = current.flatMap(CommandFailure.init)
    let alert = details == nil ? current : nil
    let title = alert.map { l.alertTitle(of: $0) } ?? l.shared("error.title")
    let isPresented = Binding(
      get: { alert != nil },
      // Opening the log dismisses the system alert without acknowledging its failure.
      set: { if !$0, command == nil, let alert, errors.current?.id == alert.id { errors.dismissCurrent() } })
    content.lentAlert(
      title, isPresented: isPresented, on: current.flatMap { device(of: $0) }, presenting: alert, watched: true
    ) { presented in
      var buttons: [LentButton] = []
      if case .link(let link) = errors.currentRemedy {
        buttons.append(LentButton(label: l.shared(Self.remedyLabelKey(.link(link)))) { openURL(link.url) })
      }
      // An unexpected failure is reported from here, as the desktop's alert offers it.
      if let current,
        let url = l.issueReportURL(
          current.error, info: info, device: device(of: current), recovery: current.recovery)
      {
        buttons.append(LentButton(label: l.shared("error.issue.report")) { openURL(url) })
      }
      // Content the failure hands back (a dropped queued message) is copied from here, since an alert's text cannot be
      // selected.
      if let content = current?.content {
        buttons.append(
          LentButton(label: l.shared("common.copy")) {
            copyToPasteboard(content)
            devices.toasts.success(kind: "copied", l.shared("common.copied"))
          })
      }
      if let command {
        buttons.append(LentButton(label: l.shared("error.diagnostics")) { details = command })
      }
      buttons.append(
        .dismiss(l.shared("error.acknowledge")) {
          // Without a log the alert's closing acknowledges too, and only the first of the two finds the failure.
          if errors.current?.id == presented.id { errors.dismissCurrent() }
        })
      // A provider with no login flow says how to log in with the agent's own command.
      let hint = errors.currentSignInHint.map { l.signInHint(agent: $0.agent, displayedDir: $0.dir) }
      let message =
        command?.message(using: l, issueURL: info.issueURL)
        ?? Self.message(presented, hint: hint, store: store(of: presented), l: l, issueURL: info.issueURL)
      let redacted = Self.redactedMessage(
        presented, hint: hint, store: store(of: presented), l: l, issueURL: info.issueURL)
      return LentDialog(message: message, redactedMessage: redacted, subject: "\(presented.id)", buttons: buttons)
    }
    .toastSheet(item: $details) { item in
      CommandFailureSheet(item: item, position: $position)
        .environment(\.localizer, l)
        // The log itself is not published.
        .lending(
          l.shared("error.diagnostics"),
          LentDialog(buttons: [.dismiss(CloseButton.name(nil, l)) { details = nil }]),
          to: device(of: item.failure))
    }
  }

  /// The shared key of the label of a remedy's button, as the desktop's `recoveryAction` labels it.
  static func remedyLabelKey(_ remedy: ErrorRemedy) -> String {
    switch remedy {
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

  /// `message` without the content the failure hands back, which is the user's own unsent text; nil where it hands
  /// back none.
  static func redactedMessage(
    _ failure: PresentedError, hint: String?, store: DeviceStore?, l: Localizer, issueURL: String
  ) -> String? {
    guard failure.content != nil else { return nil }
    var bare = failure
    bare.content = nil
    return message(bare, hint: hint, store: store, l: l, issueURL: issueURL)
  }

  /// "Session: …" and "Project: …" or "Workspace: …" for the session `id`; none where the device no longer holds it
  /// or it has no title to show, as the desktop's `AlertSessionLines` leaves them out: a raw id names nothing to a
  /// person.
  static func sessionLines(_ id: String, store: DeviceStore?, l: Localizer) -> String? {
    guard let session = store?.sessions[id] else { return nil }
    let name = SessionFormat.title(session)
    guard !name.isEmpty else { return nil }
    var lines = [l.shared("error.alertSession", l.isolated(name))]
    if let project = session.projectId {
      let place = store?.projects[project]?.name
      lines.append(l.shared("error.alertProject", place.map(l.isolated) ?? l.shared("error.alertLocationUnknown")))
    } else {
      let place = store?.workspaces[session.workspaceId]?.name
      lines.append(l.shared("error.alertWorkspace", place.map(l.isolated) ?? l.shared("error.alertLocationUnknown")))
    }
    return lines.joined(separator: "\n")
  }
}

extension EnvironmentValues {
  @Entry var homePicker: HomeTabHost?
  @Entry var homeTabOwner: HomeTab?
}

@MainActor
@Observable
final class HomeTabHost {
  struct Edge: Equatable {
    let width: CGFloat
    let bottom: CGFloat

    // The tab row and its page can receive the new window size in different layout passes.
    func overlap(by page: Edge) -> CGFloat {
      width == page.width ? max(0, bottom - page.bottom) : 0
    }
  }

  // A detail can keep its old bottom even after receiving the new window width. Only a
  // keyboard presentation can cover the row. Keep measuring through interactive dismissal.
  var keyboardPresented = false
  // Retained tabs can report different keyboard safe areas.
  var pageBottoms: [HomeTab: Edge] = [:]
  var barEdge: Edge?
  static let height: CGFloat = 70

  /// Only the part of the tab row still visible above the keyboard needs space.
  func inset(at page: Edge) -> CGFloat {
    guard keyboardPresented else { return Self.height }
    return max(0, Self.height - (barEdge?.overlap(by: page) ?? 0))
  }

  static func overlapsBar(sideWidth: CGFloat, windowWidth: CGFloat) -> Bool {
    sideWidth > (windowWidth - barWidth(in: windowWidth)) / 2
  }

  static func barWidth(in column: CGFloat) -> CGFloat {
    // At 240 pt, German at xxxLarge needs 237 pt including the two inner insets.
    max(0, min(340, column - 3, max(237, column - 16)))
  }

  #if canImport(UIKit)
    @ObservationIgnored weak var controller: UITabBarController?
  #endif
}

struct TabClearance: ViewModifier {
  let height: CGFloat
  let scrolling: Bool

  func body(content: Content) -> some View {
    content
      .padding(.bottom, scrolling ? 0 : height)
      .contentMargins(.bottom, scrolling && height > 0 ? height + ComposerBar.outerInset : nil, for: .scrollContent)
  }
}

struct HomeTabInset: ViewModifier {
  var enabled = true
  var scrolling = false
  @Environment(\.homePicker) private var host
  @Environment(\.homeTabOwner) private var owner
  @Environment(\.homeWindowWidth) private var windowWidth

  func body(content: Content) -> some View {
    if enabled, let host, let owner {
      GeometryReader { geometry in
        let bottom = HomeTabHost.Edge(width: windowWidth, bottom: geometry.frame(in: .global).maxY)
        content.frame(maxWidth: .infinity, maxHeight: .infinity)
          .modifier(TabClearance(height: host.inset(at: bottom), scrolling: scrolling))
          .onChange(of: bottom, initial: true) { _, value in host.pageBottoms[owner] = value }
          .onDisappear {
            if host.pageBottoms[owner] == bottom { host.pageBottoms[owner] = nil }
          }
      }
      // The reserved row lifts the page off the bottom safe area, so the page's own background stops above it.
      .continuesPageBackground()
    } else {
      content
    }
  }
}

private struct HomeTabOverlay: View {
  let host: HomeTabHost
  @Binding var selection: HomeTab
  let waiting: Int
  let l: Localizer
  let hidden: Bool

  var body: some View {
    GeometryReader { geometry in
      let bottom = HomeTabHost.Edge(width: geometry.size.width, bottom: geometry.frame(in: .global).maxY)
      let covered = host.keyboardPresented && (host.pageBottoms[selection].map { bottom.overlap(by: $0) > 1 } ?? false)
      ZStack {
        if !hidden {
          HomePicker(selection: $selection, host: host, waiting: waiting, l: l)
            .transaction { $0.animation = nil }
            .frame(width: HomeTabHost.barWidth(in: geometry.size.width), height: HomeTabHost.height)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
            .accessibilityHidden(covered)
            .allowsHitTesting(!covered)
        }
      }
      .onChange(of: bottom, initial: true) { _, value in host.barEdge = value }
    }
  }
}

private struct HomeTabButtonStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.opacity(configuration.isPressed ? 0.65 : 1)
  }
}

#if canImport(UIKit)
  // Keep the slide running on the render server while UIKit lays out another page.
  private struct HomeTabCapsule: UIViewRepresentable {
    let size: CGSize
    let position: CGFloat
    let lifted: Bool
    let reduceMotion: Bool

    final class Surface: UIView {
      let capsule = UIView()
      var tracking = false

      override init(frame: CGRect) {
        super.init(frame: frame)
        addSubview(capsule)
        capsule.layer.cornerCurve = .continuous
        capsule.layer.shadowRadius = 6
        capsule.layer.shadowOffset = CGSize(width: 0, height: 3)
        capsule.layer.borderColor = UIColor.white.withAlphaComponent(0.6).cgColor
      }

      required init?(coder: NSCoder) { nil }
    }

    func makeUIView(context: Context) -> Surface { Surface() }

    func updateUIView(_ view: Surface, context: Context) {
      let capsule = view.capsule
      let width = size.width / CGFloat(HomeTab.allCases.count)
      let x = width * (position + 0.5)
      let center = CGPoint(
        x: context.environment.layoutDirection == .rightToLeft ? size.width - x : x, y: size.height / 2)
      let bounds = CGRect(x: 0, y: 0, width: width, height: size.height)
      let resize = capsule.bounds != bounds
      let transition = view.tracking != lifted
      guard resize || transition || center != capsule.center else { return }
      view.tracking = lifted
      capsule.bounds = bounds
      capsule.layer.cornerRadius = size.height / 2
      let update = {
        capsule.center = center
        capsule.transform = lifted ? CGAffineTransform(scaleX: 1.16, y: 1.16) : .identity
        capsule.backgroundColor = .label.withAlphaComponent(lifted ? 0.14 : 0.08)
        capsule.layer.borderWidth = lifted ? 0.75 : 0
        capsule.layer.shadowOpacity = lifted ? 0.18 : 0
      }
      if reduceMotion || resize || (lifted && !transition) {
        UIView.performWithoutAnimation(update)
      } else {
        UIView.animate(
          withDuration: 0.24, delay: 0, options: [.beginFromCurrentState, .allowUserInteraction], animations: update)
      }
    }
  }
#endif

private struct HomeCaptionStyle: ViewModifier {
  @ScaledMetric(relativeTo: .caption2) private var lineHeight: CGFloat = 15

  func body(content: Content) -> some View {
    // Scaling a long caption must not move its icon relative to the other three.
    content.font(.caption2.weight(.medium)).lineLimit(1).frame(height: lineHeight)
  }
}

struct HomePicker: View {
  static let inset: CGFloat = 4

  @Binding var selection: HomeTab
  let host: HomeTabHost
  let waiting: Int
  let l: Localizer

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.layoutDirection) private var direction
  @GestureState private var touch: Touch?
  @State private var held = false

  private struct Touch {
    var position: CGFloat?
    var moved = false
  }

  private var preview: CGFloat? {
    guard let touch, held || touch.moved else { return nil }
    return touch.position
  }

  private func title(_ tab: HomeTab) -> String {
    switch tab {
    case .devices: l.app("home.devices")
    case .sessions: l.app("home.sessions")
    case .scheduledTasks: l.shared("scheduledTasks.label")
    case .settings: l.shared("settings.title")
    }
  }

  private func select(_ tab: HomeTab) {
    guard selection != tab else { return }
    #if canImport(UIKit)
      // The four fixed tabs follow HomeTab order. SwiftUI transactions cannot suppress UIKit's
      // separate page transition. Keep the button feedback outside this scope.
      if let tabs = host.controller, tabs.viewControllers?.count == HomeTab.allCases.count,
        tabs.selectedIndex != tab.rawValue
      {
        UIView.performWithoutAnimation { tabs.selectedIndex = tab.rawValue }
      }
    #endif
    selection = tab
  }

  private func symbol(_ tab: HomeTab) -> LucideIcon {
    switch tab {
    case .devices: .server
    case .sessions: .messageSquare
    case .scheduledTasks: .clock
    case .settings: .settings
    }
  }

  private func position(at point: CGPoint, in size: CGSize) -> CGFloat? {
    guard CGRect(origin: .zero, size: size).contains(point) else { return nil }
    let x = direction == .rightToLeft ? size.width - point.x : point.x
    let count = CGFloat(HomeTab.allCases.count)
    return min(count - 1, max(0, x / size.width * count - 0.5))
  }

  // One touch surface spans the button boundaries. Gesture state also clears on system
  // cancellation, while keyboard and accessibility activation go through the buttons.
  private func scrub(in size: CGSize) -> some Gesture {
    DragGesture(minimumDistance: 0)
      .updating($touch) { value, touch, _ in
        let moved = touch?.moved == true || abs(value.translation.width) > 3
        touch = Touch(position: position(at: value.location, in: size), moved: moved)
      }
      .onEnded { value in
        if let target = position(at: value.location, in: size) {
          select(HomeTab.allCases[Int(target.rounded())])
        }
      }
  }

  var body: some View {
    let position = preview ?? CGFloat(selection.rawValue)
    let highlighted = HomeTab.allCases[Int(position.rounded())]
    let lifted = preview != nil && !reduceMotion
    let feedback: Animation? = reduceMotion ? nil : .smooth(duration: 0.18)
    let bar = HStack(spacing: 0) {
      ForEach(HomeTab.allCases, id: \.self) { tab in
        let selected = highlighted == tab
        Button {
          select(tab)
        } label: {
          VStack(spacing: 3) {
            if tab == .sessions && waiting > 0 {
              SessionsTabMark(selected: selected)
            } else {
              symbol(tab).view(size: 20)
            }
            Group {
              if tab == .scheduledTasks {
                l.tasksTitle.caption
              } else {
                Text(verbatim: title(tab)).minimumScaleFactor(0.75)
              }
            }
            .modifier(HomeCaptionStyle())
          }
          .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
          .foregroundStyle(selected ? Color.accentColor : Color.primary)
          .frame(minWidth: 0, maxWidth: .infinity, minHeight: 50)
          .scaleEffect(lifted && selected ? 1.1 : 1)
          .animation(feedback, value: selected)
          .animation(feedback, value: lifted)
          .contentShape(Rectangle())
        }
        .buttonStyle(HomeTabButtonStyle())
        .accessibilityIdentifier(title(tab))
        .accessibilityLabel(
          Text(
            verbatim: l.app(
              "home.sessions.waiting", title(tab), l.shared(ShownStatus.waitingUser.labelKey), l.number(waiting))),
          isEnabled: tab == .sessions && waiting > 0
        )
        .accessibilityAddTraits(selection == tab ? .isSelected : [])
      }
    }
    .background {
      GeometryReader { geometry in
        #if canImport(UIKit)
          HomeTabCapsule(size: geometry.size, position: position, lifted: lifted, reduceMotion: reduceMotion)
        #else
          let width = geometry.size.width / CGFloat(HomeTab.allCases.count)
          Capsule().fill(.primary.opacity(0.08)).frame(width: width)
            .offset(x: width * position)
        #endif
      }
    }
    .overlay {
      GeometryReader { geometry in
        Color.clear.contentShape(Rectangle()).gesture(scrub(in: geometry.size))
      }
      .accessibilityHidden(true)
    }
    // Start a tap's slide with the page change. Starting on touch-down can spend the
    // animation while UIKit is laying out the destination. A drag takes over immediately.
    .task(id: touch != nil) {
      held = false
      guard touch != nil else { return }
      try? await Task.sleep(for: .milliseconds(120))
      if !Task.isCancelled { held = true }
    }
    .padding(Self.inset)
    .accessibilityElement(children: .contain)
    .accessibilityAddTraits(.isTabBar)
    if #available(iOS 26, macOS 26, *) {
      bar.background { Color.clear.glassEffect(.regular, in: Capsule()) }
    } else {
      bar.background(.regularMaterial, in: Capsule())
    }
  }
}

struct HomeTitleItem<Title: View>: ToolbarContent {
  let maxWidth: CGFloat
  @ViewBuilder let title: () -> Title
  var body: some ToolbarContent {
    let item = ToolbarItem(placement: .topBarLeadingCompat) {
      CappedWidth(maxWidth: maxWidth) {
        title().font(.headline).lineLimit(1).accessibilityAddTraits(.isHeader)
      }.fixedSize()
    }
    if #available(iOS 26, macOS 26, *) { item.sharedBackgroundVisibility(.hidden) } else { item }
  }
}
