import Foundation
import OctoboardProtocol
import OctoboardTransport
import Testing

@testable import OctoboardClient
@testable import OctoboardFeatures

@MainActor
// Saved devices share the app's repository across launches, including the launches simulated in these tests.
@Suite(.serialized) struct AppNavigationTests {
  @Test func aFailedSelectionDoesNotReplaceTheLastConnectedDevice() async throws {
    let storage = MemoryStorage()
    let model = AppModel(storage: storage)
    let previous = try await rememberDevice(in: model)
    let failed = Device(user: "test", host: "failed.invalid")
    model.saved.save(failed)
    defer {
      model.saved.remove(failed)
      model.saved.remove(previous)
    }
    let link = ScriptedLink(deviceID: failed.id.rawValue)
    let failure = LinkFailure.authenticationFailed(detail: "Permission denied")
    link.failNextAttempts([failure])
    let client = model.devices.add(id: failed.id.rawValue, name: failed.host, link: link)
    model.homeTab = .devices
    model.openDevice(client)
    model.rememberConnectedSelection()
    try await waitFor { client.state == .disconnected(.link(failure)) }
    model.rememberConnectedSelection()
    #expect(model.homeTab == .devices)
    #expect(model.deviceFailure?.message.detail == "Permission denied")
    #expect(model.devices.selectedID == previous.id.rawValue)
    model.saved.disconnect(failed)

    let next = AppModel(storage: storage)
    defer { next.saved.disconnect(previous) }
    next.restoreLastDevice()
    #expect(next.opening?.id == previous.id.rawValue)
    #expect(next.devices.selectedID == nil)
    #expect(next.homeTab == .devices)
    try await waitFor { next.saved.prompts.first?.device.id == previous.id }
    let prompt = try #require(next.saved.prompts.first)
    next.saved.cancel(prompt.id)
    #expect(next.opening == nil)
    #expect(next.deviceFailure == nil)
    #expect(next.devices.devices.isEmpty)
    next.homeTab = .devices
    next.restoreLastDevice()
    #expect(next.devices.devices.isEmpty)
    #expect(next.homeTab == .devices)
  }

  @Test func manuallyDisconnectingTheRememberedDeviceStopsLaunchRestoration() async throws {
    let storage = MemoryStorage()
    let model = AppModel(storage: storage)
    let device = try await rememberDevice(in: model)
    defer { model.saved.remove(device) }
    model.saved.disconnect(device)
    let next = AppModel(storage: storage)
    defer { next.saved.disconnect(device) }
    next.restoreLastDevice()
    #expect(next.devices.devices.isEmpty)
    #expect(next.homeTab == .devices)
  }

  @Test func restoringADeviceWaitsForUnlockAndRespectsAnExistingDeviceSelection() async throws {
    let storage = MemoryStorage()
    let model = AppModel(storage: storage)
    let device = try await rememberDevice(in: model)
    defer { model.saved.remove(device) }
    model.clientSettings.settings.appLock = true
    let next = AppModel(storage: storage, authenticator: SuccessfulUnlock())
    defer { next.saved.disconnect(device) }
    #expect(next.appLock.isLocked)
    next.restoreLastDevice()
    #expect(next.devices.devices.isEmpty)
    await next.appLock.unlock(reason: "Test unlock")
    next.restoreLastDevice()
    #expect(next.opening?.id == device.id.rawValue)
    #expect(next.devices.selectedID == nil)
    #expect(next.homeTab == .devices)

    let other = AppModel(storage: storage, authenticator: SuccessfulUnlock())
    await other.appLock.unlock(reason: "Test unlock")
    let active = addDevice("active", to: other)
    defer { other.devices.remove(id: active.id) }
    other.showSessionList(active)
    other.restoreLastDevice()
    #expect(other.devices.selected === active)
    #expect(other.devices.devices.count == 1)
  }

  /// A tapped notification and the restoration of the last device both wait for the same unlock, in either order. A
  /// local one needs no remote notification services.
  @Test(arguments: TappedNotification.allCases, [true, false])
  func aTappedNotificationGoesBeforeTheLastDevice(tap: TappedNotification, restoresFirst: Bool) async throws {
    let launch = try await lockedLaunch(remote: tap == .alert)
    defer { launch.end() }
    launch.tap(tap, on: launch.tapped.id.rawValue)
    launch.model.restoreLastDevice()
    await Task.yield()
    #expect(launch.model.devices.devices.isEmpty)

    await launch.model.appLock.unlock(reason: "Test unlock")
    if restoresFirst {
      launch.model.restoreLastDevice()
      launch.model.followAlert()
    } else {
      launch.model.followAlert()
      launch.model.restoreLastDevice()
    }
    try await waitFor { launch.model.opening != nil }
    #expect(launch.model.opening?.id == launch.tapped.id.rawValue)
    #expect(launch.model.devices.devices.map(\.id) == [launch.tapped.id.rawValue])
    // The launch is spent: coming back from the background does not open the last device over it.
    launch.model.saved.disconnect(launch.tapped)
    launch.model.restoreLastDevice()
    #expect(launch.model.devices.devices.isEmpty)
  }

  @Test(arguments: [TappedNotification.session, .task])
  func aTapThatLaunchedTheAppOpensWhatItNamedOnceItsDeviceHasASnapshot(tap: TappedNotification) async throws {
    let launch = try await lockedLaunch(remote: false)
    defer { launch.end() }
    let model = launch.model
    let id = launch.tapped.id.rawValue
    launch.tap(tap, on: id)
    // Stands in for the connection to the saved device, which the app finds by its id.
    let link = ScriptedLink(deviceID: id)
    let client = model.devices.add(id: id, name: "Tapped", link: link)
    model.followAlert()
    await Task.yield()
    #expect(model.opening == nil)
    #expect(model.devices.selected == nil)

    await model.appLock.unlock(reason: "Test unlock")
    model.followAlert()
    try await waitFor { model.opening === client && link.current != nil }
    link.current?.deliver(detailFrame())
    try await waitFor { model.devices.selected === client }
    // As the app does when a device connects.
    model.followAlert()
    try await waitFor { opened(tap, on: client, in: model) }
  }

  @Test func aTapKeepsItsTargetThroughAFailedConnection() async throws {
    let launch = try await lockedLaunch(remote: false)
    defer { launch.end() }
    let model = launch.model
    let id = launch.tapped.id.rawValue
    launch.tap(.session, on: id)
    let frame = detailFrame()
    let link = ScriptedLink(deviceID: id) { $0.deliver(frame) }
    // Adding the client makes an attempt of its own, so the one the tap asks for is the second.
    let refusal = LinkFailure.authenticationFailed(detail: "Denied")
    link.failNextAttempts([refusal, refusal])
    let client = model.devices.add(id: id, name: "Tapped", link: link)
    try await waitFor { client.state == .disconnected(.link(refusal)) }
    await model.appLock.unlock(reason: "Test unlock")
    model.followAlert()
    try await waitFor { model.deviceFailure != nil }
    model.followAlert()
    await Task.yield()
    #expect(link.attempts == 2)

    model.openDevice(client)
    try await waitFor { model.devices.selected === client }
    model.followAlert()
    try await waitFor { opened(.session, on: client, in: model) }
  }

  /// The device the first tap asked for is listed while it still connects, so the newer tap meets it there.
  @Test(arguments: [TappedNotification.session, .task])
  func aNewerTapWhileTheDeviceStillConnectsIsOpened(tap: TappedNotification) async throws {
    let launch = try await lockedLaunch(remote: false)
    defer { launch.end() }
    let model = launch.model
    let id = launch.tapped.id.rawValue
    model.notifications.onOpen(id, "first")
    let link = ScriptedLink(deviceID: id)
    let client = model.devices.add(id: id, name: "Tapped", link: link)
    await model.appLock.unlock(reason: "Test unlock")
    model.followAlert()
    try await waitFor { model.opening === client }

    launch.tap(tap, on: id)
    try await waitFor { link.current != nil }
    link.current?.deliver(detailFrame())
    try await waitFor { client.isConnected && client.store.hasSnapshot }
    // As the app does at a device's snapshot.
    model.prepareNavigation(for: client)
    #expect(model.alertRoute.target?.device == nil)
    try await waitFor { opened(tap, on: client, in: model) }
  }

  @Test(arguments: HomeTab.allCases)
  func pickingAnotherTabGivesUpATapStillOnItsWay(tab: HomeTab) async throws {
    let launch = try await lockedLaunch(remote: false)
    defer { launch.end() }
    let model = launch.model
    let id = launch.tapped.id.rawValue
    launch.tap(.session, on: id)
    let link = ScriptedLink(deviceID: id)
    let client = model.devices.add(id: id, name: "Tapped", link: link)
    await model.appLock.unlock(reason: "Test unlock")
    model.followAlert()
    try await waitFor { model.opening === client && link.current != nil }

    model.chooseTab(tab)
    link.current?.deliver(detailFrame())
    try await waitFor { client.isConnected && client.store.hasSnapshot }
    model.followAlert()
    if tab == .devices {
      try await waitFor { opened(.session, on: client, in: model) }
    } else {
      #expect(model.alertRoute.target?.device == nil)
      await Task.yield()
      #expect(model.homeTab == tab)
      #expect(model.navigation[client.id]?.detailSession == nil)
    }
  }

  /// A connection that stays ended until it is asked for again.
  enum ConnectionEnd: CaseIterable, Sendable {
    case refused, incompatible

    private static let newerDaemon = DaemonVersion(daemonVersion: "9.0.0", generation: ProtocolGeneration.current + 1)

    var failure: LinkFailure {
      switch self {
      case .refused: .authenticationFailed(detail: "Denied")
      case .incompatible: .generationMismatch(daemon: Self.newerDaemon, appGeneration: ProtocolGeneration.current)
      }
    }

    var state: ConnectionState {
      switch self {
      case .refused: .disconnected(.link(failure))
      case .incompatible:
        .incompatible(
          daemonGeneration: Self.newerDaemon.generation, daemonVersion: Self.newerDaemon.daemonVersion)
      }
    }
  }

  /// The Scheduled tasks page cannot try such a device again, so a task's tap does; the Sessions tab has its own.
  @Test(arguments: [TappedNotification.session, .task], ConnectionEnd.allCases)
  func aTapOnADeviceWhoseConnectionEnded(tap: TappedNotification, end: ConnectionEnd) async throws {
    let model = AppModel(storage: MemoryStorage())
    let frame = detailFrame()
    let link = ScriptedLink(deviceID: "ended") { $0.deliver(frame) }
    let client = model.devices.add(id: "ended", name: "Ended", link: link)
    defer { model.devices.remove(id: client.id) }
    try await waitFor { client.isConnected && client.store.hasSnapshot }
    link.setOnOpen(nil)
    link.failNextAttempts([end.failure])
    link.dropCurrent()
    try await waitFor { client.state == end.state }
    let attempts = link.attempts

    switch tap {
    case .task:
      model.notifications.onOpenTask(client.id, "task-1")
      try await waitFor { model.opening === client && link.current != nil }
      #expect(model.homeTab == .devices)
      #expect(client.taskPageRequest == nil)
      link.current?.deliver(frame)
      try await waitFor { model.devices.selected === client }
      // As the app does when a device connects.
      model.followAlert()
      try await waitFor { opened(.task, on: client, in: model) }
    case .session, .alert:
      model.notifications.onOpen(client.id, "last")
      await Task.yield()
      #expect(model.homeTab == .sessions)
      #expect(model.devices.selected === client)
      #expect(model.opening == nil)
      #expect(link.attempts == attempts)
    }
  }

  @Test(arguments: [TappedNotification.session, .task])
  func aTapOnAListedDeviceReplacesAnEarlierOneStillOnItsWay(tap: TappedNotification) async throws {
    let launch = try await lockedLaunch(remote: false)
    defer { launch.end() }
    let model = launch.model
    launch.tap(.session, on: launch.tapped.id.rawValue)
    let listed = addDevice("listed", to: model)
    defer { model.devices.remove(id: listed.id) }
    launch.tap(tap, on: listed.id)
    #expect(model.alertRoute.target?.device == nil)

    await model.appLock.unlock(reason: "Test unlock")
    model.followAlert()
    await Task.yield()
    #expect(model.devices.devices.map(\.id) == [listed.id])
    #expect(model.devices.selected === listed)
  }

  @Test func aTapAfterTheLastDeviceStartedOpeningReplacesIt() async throws {
    let launch = try await lockedLaunch()
    defer { launch.end() }
    await launch.model.appLock.unlock(reason: "Test unlock")
    launch.model.restoreLastDevice()
    #expect(launch.model.opening?.id == launch.last.id.rawValue)
    launch.model.open(launch.alert)
    try await waitFor { launch.model.opening?.id == launch.tapped.id.rawValue }
  }

  @Test func aTapThatLeadsNowhereLeavesTheLastDeviceToBeRestored() async throws {
    // Of a binding this phone does not hold.
    let unknown = try await lockedLaunch()
    defer { unknown.end() }
    unknown.model.open(RemoteAlert(binding: "other", occurrence: "occurrence-000009", kind: .waiting))
    await unknown.model.appLock.unlock(reason: "Test unlock")
    unknown.model.followAlert()
    unknown.model.restoreLastDevice()
    #expect(unknown.model.opening?.id == unknown.last.id.rawValue)
  }

  @Test func aSubscriptionThatEndedWhileLockedLeavesTheLastDeviceToBeRestored() async throws {
    let launch = try await lockedLaunch()
    defer { launch.end() }
    launch.model.open(launch.alert)
    launch.model.remoteSubscriptions.becameActive(allowed: false)
    await launch.model.appLock.unlock(reason: "Test unlock")
    launch.model.restoreLastDevice()
    #expect(launch.model.opening == nil)
    launch.model.followAlert()
    try await waitFor { launch.model.opening?.id == launch.last.id.rawValue }
  }

  @Test(arguments: TappedNotification.allCases)
  func aTappedDeviceThatIsNoLongerSavedLeavesTheLastDeviceToBeRestored(tap: TappedNotification) async throws {
    let launch = try await lockedLaunch(savesTapped: false, remote: tap == .alert)
    defer { launch.end() }
    launch.tap(tap, on: launch.tapped.id.rawValue)
    await launch.model.appLock.unlock(reason: "Test unlock")
    launch.model.restoreLastDevice()
    launch.model.followAlert()
    try await waitFor { launch.model.opening?.id == launch.last.id.rawValue }
  }

  enum TappedNotification: CaseIterable, Sendable { case alert, session, task }

  /// An app launched behind its lock, with a last connected device and another one, which with `remote` is subscribed
  /// to remote notifications.
  private struct LockedLaunch {
    var model: AppModel
    var last: Device
    var tapped: Device
    let alert = RemoteAlert(binding: "binding-1", occurrence: "occurrence-000001", kind: .waiting)

    /// Taps a notification; `device` is the one a local one names, a remote alert's being its binding's.
    @MainActor func tap(_ tapped: TappedNotification, on device: String) {
      switch tapped {
      case .alert: model.open(alert)
      case .session: model.notifications.onOpen(device, "last")
      case .task: model.notifications.onOpenTask(device, "task-1")
      }
    }

    @MainActor func end() {
      model.saved.disconnect(last)
      model.saved.disconnect(tapped)
      model.saved.remove(last)
      model.saved.remove(tapped)
    }
  }

  /// Whether what a local notification of `tap` named is on screen.
  private func opened(_ tap: TappedNotification, on client: DeviceClient, in model: AppModel) -> Bool {
    guard model.devices.selected === client else { return false }
    switch tap {
    case .session: return model.homeTab == .sessions && model.navigation[client.id]?.detailSession == "last"
    case .task: return model.homeTab == .scheduledTasks && client.taskPageRequest == "task-1"
    case .alert: return false
    }
  }

  private func lockedLaunch(savesTapped: Bool = true, remote: Bool = true) async throws -> LockedLaunch {
    let storage = MemoryStorage()
    let earlier = AppModel(storage: storage)
    let last = try await rememberDevice(in: earlier)
    let tapped = Device(user: "test", host: "tapped.invalid")
    if savesTapped { earlier.saved.save(tapped) }
    earlier.devices.remove(id: last.id.rawValue)
    earlier.clientSettings.settings.appLock = true
    let service = RemoteCapability(origin: "https://push.example.test", topic: "dev.example", environment: .sandbox)
    let record = RemoteSubscription(
      device: tapped.id.rawValue, service: service, binding: "binding-1", generation: 1,
      expiresAt: .now.addingTimeInterval(86_400), reported: true)
    storage.set(try JSONEncoder().encode([record]), forKey: "remoteNotifications")
    let outside = SilentServices(service: service)
    let model = AppModel(
      storage: storage, authenticator: SuccessfulUnlock(),
      remoteNotifications: remote
        ? RemoteNotificationServices(
          approved: [service], host: outside, registrar: outside, keys: outside, relay: { _, _ in nil }) : nil)
    #expect(model.appLock.isLocked)
    return LockedLaunch(model: model, last: last, tapped: tapped)
  }

  /// Everything outside the phone, giving no answer.
  private final class SilentServices: RemoteNotificationHost, PushRegistrar, InstallationKeyStore {
    let service: RemoteCapability
    var topic: String { service.topic }
    var environment: PushEnvironment { service.environment }

    init(service: RemoteCapability) { self.service = service }

    func capability(of client: DeviceClient) -> RemoteCapability? { service }
    func pair(_ client: DeviceClient, installation: String) async throws(RemoteHostUnavailable) -> RemoteGrant {
      throw RemoteHostUnavailable()
    }
    func report(_ client: DeviceClient, binding: String, state: RelayBinding) async throws(RemoteHostUnavailable)
      -> RemoteBindingState
    { throw RemoteHostUnavailable() }
    func status(_ client: DeviceClient, binding: String) async throws(RemoteHostUnavailable) -> RemoteBindingState {
      throw RemoteHostUnavailable()
    }
    func unbind(_ client: DeviceClient, binding: String) async throws(RemoteHostUnavailable) {
      throw RemoteHostUnavailable()
    }
    func resolve(_ client: DeviceClient, alert: RemoteAlert) async throws(RemoteHostUnavailable) -> RemoteTarget {
      throw RemoteHostUnavailable()
    }
    func register() async -> PushToken? { nil }
    nonisolated func load() throws -> Data? { Data(repeating: 2, count: 32) }
    nonisolated func save(_ key: Data) throws {}
    nonisolated func delete() throws {}
  }

  private struct SuccessfulUnlock: OwnerAuthenticator {
    func canAuthenticate() -> Bool { true }
    func authenticate(reason: String) async -> AuthenticationOutcome { .succeeded }
  }

  private func rememberDevice(in model: AppModel) async throws -> Device {
    let device = Device(user: "test", host: "previous.invalid")
    let link = ScriptedLink(deviceID: device.id.rawValue) { $0.deliver(ProtocolFixtures.snapshot()) }
    let client = model.devices.add(id: device.id.rawValue, name: device.host, link: link)
    model.openDevice(client)
    try await waitFor { client.isConnected && client.store.hasSnapshot }
    model.saved.save(device)
    model.rememberConnectedSelection()
    return device
  }

  private func waitFor(_ condition: @MainActor () -> Bool) async throws {
    let end = ContinuousClock.now + .seconds(5)
    while !condition() && ContinuousClock.now < end { await Task.yield() }
    try #require(condition())
  }

  @Test func onlyTheLatestOpenCanSelectADevice() async throws {
    let model = AppModel(storage: MemoryStorage())
    let first = ScriptedLink(deviceID: "first")
    let second = ScriptedLink(deviceID: "second")
    let a = model.devices.add(id: "first", name: "First", link: first)
    let b = model.devices.add(id: "second", name: "Second", link: second)
    defer {
      model.devices.remove(id: a.id)
      model.devices.remove(id: b.id)
    }
    model.openDevice(a)
    model.openDevice(a)
    #expect(first.attempts == 1)
    model.openDevice(b)
    first.current?.deliver(ProtocolFixtures.snapshot())
    try await waitFor { a.isConnected }
    #expect(model.homeTab == .devices)
    #expect(model.devices.selected == nil)
    model.homeTab = .settings
    model.homeTab = .devices
    second.current?.deliver(ProtocolFixtures.snapshot())
    try await waitFor { b.isConnected }
    #expect(model.homeTab == .devices)
    model.openDevice(b)
    #expect(model.homeTab == .sessions)
    #expect(model.devices.selected === b)
    #expect(second.attempts == 1)
  }

  @Test func cancellingWhileWaitingForASnapshotRetiresTheClient() async throws {
    let model = AppModel(storage: MemoryStorage())
    let device = Device(user: "test", host: "cancel.invalid")
    model.saved.save(device)
    defer { model.saved.remove(device) }
    let link = ScriptedLink(deviceID: device.id.rawValue)
    let client = model.devices.add(id: device.id.rawValue, name: device.host, link: link)
    model.openDevice(client)
    let stale = try #require(client.onConnectionOutcome)
    let request = AppModel.Cancellation(client: client)
    model.cancellation = request
    model.confirmCancellation(request)
    #expect(link.current == nil)
    #expect(model.saved.client(of: device) == nil)
    model.openDevice(device)
    try await waitFor { model.saved.prompts.first?.device.id == device.id }
    let replacement = try #require(model.opening)
    model.cancellation = AppModel.Cancellation(client: replacement)
    model.confirmCancellation(request)
    #expect(model.cancellation?.client === replacement)
    stale(.closed)
    stale(nil)
    #expect(model.opening === replacement)
    #expect(model.deviceFailure == nil)
    #expect(model.homeTab == .devices)
    model.confirmCancellation(try #require(model.cancellation))
    #expect(model.saved.prompts.isEmpty)
    #expect(model.saved.device(clientID: client.id) != nil)
  }

  @Test func aRetryCanFailIdenticallyBeforeASuccessfulSnapshot() async throws {
    let model = AppModel(storage: MemoryStorage())
    let link = ScriptedLink(deviceID: "retry")
    let refusal = LinkFailure.authenticationFailed(detail: "Denied")
    link.failNextAttempts([refusal, refusal])
    let client = model.devices.add(id: "retry", name: "Retry", link: link)
    defer { model.devices.remove(id: client.id) }
    for _ in 0..<2 {
      model.openDevice(client)
      model.cancellation = AppModel.Cancellation(client: client)
      try await waitFor { model.deviceFailure?.message.detail == "Denied" }
      #expect(model.cancellation == nil)
      #expect(model.homeTab == .devices)
      model.deviceFailure = nil
    }
    model.openDevice(client)
    #expect(model.homeTab == .devices)
    model.cancellation = AppModel.Cancellation(client: client)
    link.current?.deliver(ProtocolFixtures.snapshot())
    try await waitFor { model.homeTab == .sessions }
    #expect(model.cancellation == nil)
    #expect(model.devices.selected === client)
    #expect(model.deviceFailure == nil)
  }

  @Test func aDevicesNavigationForTheEnvironmentStaysTheSameAndFollowsItsState() {
    let model = AppModel(storage: MemoryStorage())
    let laptop = addDevice("laptop", to: model)
    let server = addDevice("server", to: model)
    let held = model.heldNavigation(laptop)
    #expect(model.heldNavigation(server) !== held)

    var navigation = NavigationState()
    navigation.detailSession = "s1"
    model.navigation[laptop.id] = navigation
    #expect(model.heldNavigation(laptop) === held)
    #expect(held.binding.wrappedValue.detailSession == "s1")
    held.binding.wrappedValue.detailSession = "s2"
    #expect(model.navigation[laptop.id]?.detailSession == "s2")

    model.devices.remove(id: laptop.id)
    model.followDevices()
    let again = addDevice("laptop", to: model)
    #expect(model.heldNavigation(again) !== held)
  }

  /// A device whose settings are changed is connected again under its id, with no change to the list of ids.
  @Test func aDeviceConnectedAgainGetsANavigationOfItsOwnAndLetsTheOldClientGo() {
    let model = AppModel(storage: MemoryStorage())
    weak var old: DeviceClient?
    var held: HeldBinding<NavigationState>?
    autoreleasepool {
      let laptop = addDevice("laptop", to: model)
      old = laptop
      held = model.heldNavigation(laptop)
      model.devices.remove(id: laptop.id)
    }
    #expect(old == nil)

    let again = addDevice("laptop", to: model)
    model.navigation[again.id] = NavigationState()
    #expect(model.heldNavigation(again) !== held)
    held?.binding.wrappedValue.detailSession = "s1"
    #expect(model.navigation[again.id]?.detailSession == nil)
  }

  @Test func panelModelsFollowTheClientBeforeTheDeviceListObserverRuns() {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: file) }
    let model = AppModel(storage: MemoryStorage(), repository: DeviceRepository(file: file, keys: HeldKeys()))
    let first = addDevice("studio", to: model)
    let panels = model.panelModels(for: first)
    let files = panels.model("files:project") { NSObject() }
    first.stop()
    first.start()
    model.followDevices()
    #expect(model.panelModels(for: first) === panels)
    #expect(model.panelModels(for: first).existing("files:project") as NSObject? === files)
    model.devices.remove(id: first.id)
    let next = addDevice(first.id, to: model)
    let replacement = model.panelModels(for: next)
    #expect(replacement !== panels)
    #expect(replacement.existing("files:project") as NSObject? == nil)
    model.followDevices()
    #expect(model.panelModels(for: next) === replacement)
    model.devices.remove(id: next.id)
    model.followDevices()
  }

  @Test func openingTheSelectedDeviceClosesTheDetailAndKeepsTheListState() {
    let model = AppModel(storage: MemoryStorage())
    let laptop = addDevice("laptop", to: model)
    let server = addDevice("server", to: model)
    var navigation = NavigationState()
    navigation.workspaceID = "c1"
    navigation.detailSession = "s1"
    navigation.selectedSessions["c1"] = "s1"
    model.navigation[laptop.id] = navigation
    let panels = model.panelModels(for: laptop)

    model.showSessionList(laptop)
    model.homeTab = .settings
    model.showSessionList(laptop)
    #expect(model.homeTab == .sessions)
    #expect(model.devices.selected === laptop)
    #expect(model.navigation[laptop.id]?.detailSession == nil)

    model.showSessionList(server)
    #expect(model.devices.selected === server)
    #expect(model.navigationBinding(server).wrappedValue.panel == nil)
    #expect(model.panelModels(for: server) !== panels)

    model.showSessionList(laptop)
    #expect(model.devices.selected === laptop)
    #expect(model.navigationBinding(laptop).wrappedValue.selectedSession == "s1")
    #expect(model.panelModels(for: laptop) === panels)
  }

  @Test func notificationsOpenTheNamedDeviceAndOnlySessionsCountsAsOnScreen() throws {
    let model = AppModel(storage: MemoryStorage())
    let laptop = addDevice("laptop", to: model)
    let server = addDevice("server", to: model)
    let snapshot = ProtocolFixtures.snapshot(
      workspaces: [ProtocolFixtures.workspace(id: "c1", name: "Workspace")],
      sessions: [ProtocolFixtures.session(id: "s1", workspace: "c1", title: "Notes")])
    let event = try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8))
    laptop.store.apply(event)
    server.store.apply(event)
    model.showSessionList(server)

    model.showSessionList(laptop)
    model.prepareNavigation(for: laptop)
    #expect(model.navigation[laptop.id]?.selectedSession == "s1")
    #expect(!model.notifications.isOnScreen(laptop.id, "s1"))
    model.showSessionList(server)

    model.notifications.onOpen(laptop.id, "s1")
    #expect(model.homeTab == .sessions)
    #expect(model.devices.selected === laptop)
    #expect(model.notifications.isOnScreen(laptop.id, "s1"))
    #expect(!model.notifications.isOnScreen(server.id, "s1"))
    model.setDeviceCovered(true, client: laptop)
    #expect(!model.notifications.isOnScreen(laptop.id, "s1"))
    model.setDeviceCovered(false, client: laptop)
    for tab in [HomeTab.devices, .scheduledTasks, .settings] {
      model.homeTab = tab
      #expect(!model.notifications.isOnScreen(laptop.id, "s1"))
    }

    model.notifications.onOpenTask(server.id, "task-1")
    #expect(model.homeTab == .scheduledTasks)
    #expect(model.devices.selected === server)
    #expect(server.taskPageRequest == "task-1")
    #expect(laptop.taskPageRequest == nil)
    #expect(model.navigation[laptop.id]?.selectedSession == "s1")
    #expect(model.navigation[laptop.id]?.detailSession == nil)
  }

  @Test func eachNotificationRevealsItsSessionInTheCurrentWorkspace() throws {
    let model = AppModel(storage: MemoryStorage())
    let laptop = addDevice("laptop", to: model)
    defer { model.devices.remove(id: laptop.id) }
    let snapshot = ProtocolFixtures.snapshot(
      workspaces: [
        ProtocolFixtures.workspace(id: "work", name: "Work"),
        ProtocolFixtures.workspace(id: "elsewhere", name: "Elsewhere"),
      ],
      projects: [
        ProtocolFixtures.project(id: "target", workspace: "work", name: "Target"),
        ProtocolFixtures.project(id: "other", workspace: "work", name: "Other"),
      ],
      sessions: [
        ProtocolFixtures.session(id: "first", workspace: "work", project: "other", title: "First"),
        ProtocolFixtures.session(id: "waiting", workspace: "work", project: "target", title: "Waiting"),
      ])
    laptop.store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
    model.showSessionList(laptop)
    let binding = model.navigationBinding(laptop)
    let projects = laptop.store.content(workspace: "work").projects
    let target = try #require(projects.first { $0.id == "target" })
    let other = try #require(projects.first { $0.id == "other" })
    let first = try #require(laptop.store.sessions["first"])

    binding.wrappedValue.selectSession(first)
    binding.wrappedValue.setCollapsed(true, target)
    binding.wrappedValue.setCollapsed(true, other)

    model.notifications.onOpen(laptop.id, "waiting")

    #expect(binding.wrappedValue.workspaceID == "work")
    #expect(binding.wrappedValue.detailSession == "waiting")
    #expect(binding.wrappedValue.selectedSession == "waiting")
    #expect(!binding.wrappedValue.isCollapsed(target))
    #expect(binding.wrappedValue.isCollapsed(other))
    let reveal = try #require(binding.wrappedValue.notificationReveal)

    binding.wrappedValue.setCollapsed(true, target)
    model.notifications.onOpen(laptop.id, "waiting")

    let repeatedReveal = try #require(binding.wrappedValue.notificationReveal)
    #expect(repeatedReveal != reveal)
    #expect(!binding.wrappedValue.isCollapsed(target))

    binding.wrappedValue.selectSession(first)
    #expect(binding.wrappedValue.selectedSession == "first")
    #expect(binding.wrappedValue.notificationReveal == nil)

    model.notifications.onOpen(laptop.id, "waiting")
    #expect(binding.wrappedValue.notificationReveal != nil)
    binding.wrappedValue.showWorkspace("elsewhere", sessions: laptop.store.sessions)
    #expect(binding.wrappedValue.workspaceID == "elsewhere")
    #expect(binding.wrappedValue.notificationReveal == nil)
  }

  @Test func aSessionNotificationWaitsForTheFirstSnapshotAndSnapshotsDoNotReopenDetails() throws {
    let model = AppModel(storage: MemoryStorage())
    let laptop = addDevice("laptop", to: model)
    model.notifications.onOpen(laptop.id, "last")
    #expect(model.homeTab == .sessions)
    #expect(model.activeDevice === laptop)
    #expect(!model.showsDeviceDetail)
    #expect(model.navigation[laptop.id]?.detailSession == nil)
    #expect(model.navigation[laptop.id]?.notificationReveal == nil)

    laptop.store.apply(try deviceSnapshot())
    model.prepareNavigation(for: laptop)
    #expect(model.navigation[laptop.id]?.detailSession == "last")
    #expect(model.navigation[laptop.id]?.notificationReveal != nil)
    model.navigation[laptop.id]?.closeDetail()

    laptop.store.apply(try deviceSnapshot())
    model.prepareNavigation(for: laptop)
    #expect(model.navigation[laptop.id]?.selectedSession == "last")
    #expect(model.navigation[laptop.id]?.detailSession == nil)
  }

  @Test func snapshotRemovingAnOpenSessionReturnsToItsWorkspaceList() throws {
    let model = AppModel(storage: MemoryStorage())
    let laptop = addDevice("laptop", to: model)
    laptop.store.apply(try deviceSnapshot())
    model.showSessionList(laptop)
    model.prepareNavigation(for: laptop)
    model.show(device: laptop.id, session: "last")

    laptop.store.apply(try deviceSnapshot(lastStatus: nil))
    model.prepareNavigation(for: laptop)
    #expect(model.navigation[laptop.id]?.showsDetail == false)
    #expect(model.navigation[laptop.id]?.workspaceID == "work")
    #expect(!model.notifications.isOnScreen(laptop.id, "first"))
  }

  @Test func anAccountFailureLeavesTheCurrentTabAndDevice() {
    let model = AppModel(storage: MemoryStorage())
    let laptop = addDevice("laptop", to: model)
    let server = addDevice("server", to: model)
    model.showSessionList(server)
    model.homeTab = .settings
    model.devices.errors.recoveryOf = { _ in "agentNotAdded" }
    laptop.report(DaemonError(code: "agent_not_added", message: "Missing agent"), title: nil)

    #expect(model.devices.errors.currentRemedy == nil)
    #expect(model.homeTab == .settings)
    #expect(model.devices.selected === server)
  }

  @Test func aNewAppRestoresEachDevicesLastSessionAfterItsFirstSnapshot() throws {
    let storage = MemoryStorage()
    let initialApp = AppModel(storage: storage)
    let laptop = addDevice("laptop", to: initialApp)
    let server = addDevice("server", to: initialApp)
    for client in [laptop, server] {
      client.store.apply(try deviceSnapshot())
      initialApp.prepareNavigation(for: client)
      #expect(initialApp.navigation[client.id]?.selectedSession == "first")
    }
    var selection = initialApp.navigationBinding(laptop).wrappedValue
    selection.select(try #require(laptop.store.sessions["last"]))
    initialApp.navigationBinding(laptop).wrappedValue = selection
    initialApp.show(device: server.id, session: "first")
    initialApp.devices.remove(id: laptop.id)

    let relaunched = AppModel(storage: storage)
    for (id, expected) in [(laptop.id, "last"), (server.id, "first")] {
      let client = addDevice(id, to: relaunched)
      relaunched.prepareNavigation(for: client)
      #expect(relaunched.navigation[id]?.selectedSession == nil)
      client.store.apply(try deviceSnapshot())
      relaunched.prepareNavigation(for: client)
      #expect(relaunched.navigation[id]?.selectedSession == expected)
      #expect(relaunched.navigation[id]?.detailSession == nil)
    }
  }

  @Test(arguments: [nil, "archived"] as [String?])
  func unavailableRememberedSessionFallsBackToTheFirstLiveRow(status: String?) throws {
    let storage = MemoryStorage()
    let initialApp = AppModel(storage: storage)
    let client = addDevice("laptop", to: initialApp)
    client.store.apply(try deviceSnapshot())
    initialApp.show(device: client.id, session: "last")

    let relaunched = AppModel(storage: storage)
    let reconnected = addDevice(client.id, to: relaunched)
    reconnected.store.apply(try deviceSnapshot(lastStatus: status))
    relaunched.prepareNavigation(for: reconnected)
    #expect(relaunched.navigation[client.id]?.workspaceID == "work")
    #expect(relaunched.navigation[client.id]?.selectedSession == "first")

    // The earlier workspace has no live sessions. The user's choice to browse it survives a later snapshot.
    var navigation = relaunched.navigationBinding(reconnected).wrappedValue
    navigation.showWorkspace("empty", sessions: reconnected.store.sessions)
    relaunched.navigationBinding(reconnected).wrappedValue = navigation
    reconnected.store.apply(try deviceSnapshot())
    relaunched.prepareNavigation(for: reconnected)
    #expect(relaunched.navigation[client.id]?.workspaceID == "empty")
    #expect(relaunched.navigation[client.id]?.selectedSession == nil)
  }

  @Test func removingASavedDeviceForgetsItsSession() throws {
    let storage = MemoryStorage()
    let model = AppModel(storage: storage)
    let device = Device(user: "test", host: "\(UUID().uuidString.lowercased()).invalid")
    model.saved.save(device)
    defer { model.saved.remove(device) }
    let client = addDevice(device.id.rawValue, to: model)
    client.store.apply(try deviceSnapshot())
    model.show(device: client.id, session: "last")
    model.saved.remove(device)

    let relaunched = AppModel(storage: storage)
    let readded = addDevice(client.id, to: relaunched)
    readded.store.apply(try deviceSnapshot())
    relaunched.prepareNavigation(for: readded)
    #expect(relaunched.navigation[client.id]?.selectedSession == "first")
  }

  private func deviceSnapshot(lastStatus: String? = "working") throws -> ControlOutput.Event {
    try JSONDecoder().decode(ControlOutput.Event.self, from: Data(detailFrame(lastStatus: lastStatus).utf8))
  }

  private func detailFrame(lastStatus: String? = "working") -> String {
    var sessions = [ProtocolFixtures.session(id: "first", workspace: "work", title: "First", status: "idle")]
    if let lastStatus {
      sessions.append(ProtocolFixtures.session(id: "last", workspace: "work", title: "Last", status: lastStatus))
    }
    return ProtocolFixtures.snapshot(
      workspaces: [
        ProtocolFixtures.workspace(id: "empty", name: "Empty", createdAt: 0),
        ProtocolFixtures.workspace(id: "work", name: "Work", createdAt: 1),
      ],
      sessions: sessions)
  }

  private func addDevice(_ id: String, to model: AppModel) -> DeviceClient {
    model.devices.add(id: id, name: id, link: ScriptedLink(deviceID: id))
  }
}
