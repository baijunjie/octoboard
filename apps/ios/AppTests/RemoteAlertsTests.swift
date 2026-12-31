import Foundation
import OctoboardProtocol
import Testing
import UserNotifications

@testable import Octoboard
@testable import OctoboardClient
@testable import OctoboardFeatures

@MainActor
@Suite(.timeLimit(.minutes(1))) struct RemoteAlertsTests {
  private let alert = RemoteAlert(binding: "binding-1", occurrence: "occurrence-000001", kind: .waiting)

  @Test func registrationWaitsForTheCallbackAndCanRetryAfterFailure() async {
    var requests = 0
    var registrar: PushRegistration!
    registrar = PushRegistration(topic: "example", environment: .sandbox) {
      requests += 1
      registrar.finish(requests == 1 ? nil : PushToken(Data(repeating: 3, count: 32)))
    }
    #expect(await registrar.register() == nil)
    #expect(await registrar.register() != nil)
    #expect(requests == 2)
  }

  @Test func generalShowsNoWarningWithoutAnAffectedDeviceOrPermission() {
    let l = Localizer(language: "zh-CN")
    #expect(notificationWarning(names: [], allowed: true, l: l) == nil)
    #expect(notificationWarning(names: ["MacBook Pro"], allowed: false, l: l) == nil)
  }

  @Test func generalShowsOneLocalizedWarningForTheAffectedDevices() {
    let l = Localizer(language: "zh-CN")
    #expect(
      notificationWarning(names: ["MacBook Pro"], allowed: true, l: l)
        == l.app("remoteNotifications.degraded", l.isolatedList(["MacBook Pro"])))
    let names = ["MacBook Pro", "Mac mini"]
    #expect(
      notificationWarning(names: names, allowed: true, l: l)
        == l.app("remoteNotifications.degraded", l.isolatedList(names)))
  }

  @Test func theAppAsShippedOffersAndShowsNothing() async {
    let model = AppModel(storage: MemoryStorage())
    #expect(model.remoteSubscriptions.offer(for: "mac") == nil)
    #expect(!model.remoteSubscriptions.isDegraded("mac"))
    #expect(!model.notifications.suppressesLocal("mac"))
    #expect(await !model.shows(alert))
    // A tap on an alert of a binding this phone does not hold goes nowhere.
    let tab = model.homeTab
    model.open(alert)
    await Task.yield()
    #expect(model.homeTab == tab && model.opening == nil && model.devices.devices.isEmpty)
  }

  @Test func aSubscribedDeviceRaisesNoLocalNotification() async throws {
    let center = AllowedCenter()
    let notifications = SystemNotifications(center: center)
    await notifications.refresh()
    var remote = true
    notifications.suppressesLocal = { _ in remote }
    let waiting = WaitingWatcher(sink: notifications)
    let link = ScriptedLink(deviceID: "mac") {
      $0.deliver(
        ProtocolFixtures.snapshot(
          workspaces: [ProtocolFixtures.workspace(id: "c", name: "Work")],
          sessions: ["one", "two"].map {
            ProtocolFixtures.session(id: $0, workspace: "c", title: $0, status: "working")
          }))
    }
    let client = DeviceClient(id: "mac", name: "Mac", link: link, errors: ErrorCenter())
    waiting.follow([client])
    defer {
      waiting.follow([])
      client.stop()
    }
    client.start()
    await until { client.store.hasSnapshot }
    let connection = try #require(link.current)
    connection.deliver(Self.waits("one"))
    await until { client.store.sessions["one"]?.status == .waitingUser && center.badges.last == 1 }
    #expect(center.sessions.isEmpty)

    remote = false
    connection.deliver(Self.waits("two"))
    await until { center.sessions == ["two"] }
  }

  @Test func aDelayedObservationUsesThePathChosenBeforeActivation() async {
    let center = AllowedCenter()
    let notifications = SystemNotifications(center: center)
    await notifications.refresh()
    notifications.suppressesLocal = { _ in true }
    notifications.presentsObservation = { _, observation in observation.tags.isEmpty }
    for id in ["remote", "local"] {
      let observation = ControlOutput.PushObservation(occurrence: id, tags: id == "remote" ? ["assigned"] : [])
      notifications.notify(
        WaitingNotice(
          deviceID: "mac", deviceName: "Mac", sessionID: id, observation: observation, title: id, location: nil))
    }
    await until { center.sessions == ["local"] }
  }

  @Test func aForegroundAlertNeedsPermissionAndAReadablePayload() async {
    let notifications = SystemNotifications(center: AllowedCenter())
    notifications.showsRemoteAlert = { _ in true }
    #expect(await !notifications.showsBanner(remote: alert))
    await notifications.refresh()
    #expect(await notifications.showsBanner(remote: alert))
    #expect(await !notifications.showsBanner(remote: nil))
  }

  @Test func everyKindHasItsTextUnderTheNameThePushServiceSends() {
    for kind in RemoteAlertKind.allCases {
      let key = "remote_notification.\(kind.rawValue)"
      #expect(Bundle.main.localizedString(forKey: key, value: "", table: nil) != "")
      #expect(Bundle.main.localizedString(forKey: key, value: "", table: nil) != key)
    }
  }

  private static func waits(_ id: String) -> String {
    ProtocolFixtures.sessionUpserted(
      ProtocolFixtures.session(id: id, workspace: "c", title: id, status: "waiting_user"))
  }

  private func until(_ condition: @MainActor () -> Bool) async {
    let end = ContinuousClock.now + .seconds(5)
    while !condition() && ContinuousClock.now < end { await Task.yield() }
    #expect(condition())
  }
}

@MainActor
private final class AllowedCenter: LocalNotificationCenter {
  private(set) var sessions: [String] = []
  private(set) var badges: [Int] = []

  func readAccess() async -> SystemNotifications.Access { .allowed }
  func askForAccess() async {}
  func add(_ request: UNNotificationRequest) async throws {
    if let session = request.content.userInfo["session"] as? String { sessions.append(session) }
  }
  func setBadgeCount(_ count: Int) async throws { badges.append(count) }
  func removeAllPendingNotificationRequests() {}
  func removePendingNotificationRequests(withIdentifiers identifiers: [String]) {}
}
