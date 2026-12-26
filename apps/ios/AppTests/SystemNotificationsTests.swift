import Foundation
import OctoboardProtocol
import Synchronization
import Testing
import UserNotifications

@testable import OctoboardClient
@testable import OctoboardFeatures

@MainActor
@Suite(.timeLimit(.minutes(1))) struct SystemNotificationsTests {
  @Test func existingPermissionNeedsNoFurtherPrompt() async {
    let center = NotificationRecorder(access: .allowed)
    let notifications = SystemNotifications(center: center)
    await notifications.requestAccessIfNeeded()
    #expect(notifications.isEnabled)
    #expect(center.requestsForPermission == 0)
  }

  @Test func openingNotificationSettingsRequestsPermissionOnlyOnce() async {
    let center = NotificationRecorder(access: .undecided)
    let notifications = SystemNotifications(center: center)
    await notifications.refresh()
    #expect(!notifications.isEnabled)
    #expect(center.requestsForPermission == 0)

    await notifications.requestAccessIfNeeded()
    #expect(center.requestsForPermission == 1)
    #expect(notifications.access == .blocked)
    #expect(!notifications.isEnabled)
    await notifications.requestAccessIfNeeded()
    #expect(center.requestsForPermission == 1)

    center.access = .allowed
    await notifications.refresh()
    #expect(notifications.isEnabled)
    center.access = .blocked
    await notifications.refresh()
    #expect(!notifications.isEnabled)

    center.access = .allowed
    await notifications.refresh()
    #expect(notifications.isEnabled)
  }

  @Test func bothNoticeTypesAndTheIconBadgeFollowSystemAccess() async throws {
    let center = NotificationRecorder(access: .allowed)
    let notifications = SystemNotifications(center: center)
    let waiting = WaitingWatcher(sink: notifications)
    let runs = RunWatcher(sink: notifications)
    let link = ScriptedLink(deviceID: "mac") {
      $0.deliver(Self.snapshot(desktopNotifications: false))
    }
    let client = DeviceClient(id: "mac", name: "Mac", link: link, errors: ErrorCenter())
    waiting.follow([client])
    runs.follow([client])
    defer {
      waiting.follow([])
      runs.follow([])
      client.stop()
    }

    await notifications.refresh()
    client.start()
    await until { client.store.hasSnapshot }
    let connection = try #require(link.current)
    connection.deliver(Self.session(id: "initial", status: "waiting_user"))
    connection.deliver(Self.run(id: "run-on"))
    await until { center.deliveries.count == 2 && center.badges.last == 1 }
    let delivery = try #require(center.deliveries[0].content.userInfo["delivery"] as? String)
    #expect(center.deliveries.contains { $0.content.userInfo["session"] as? String == "initial" })
    #expect(center.deliveries.contains { $0.content.userInfo["task"] as? String == "task" })
    #expect(notifications.showsBanner(delivery: delivery, device: "mac", session: "initial", task: nil))
    notifications.isOnScreen = { _, _ in true }
    #expect(!notifications.showsBanner(delivery: delivery, device: "mac", session: "initial", task: nil))
    #expect(notifications.showsBanner(delivery: delivery, device: "mac", session: nil, task: "task"))

    center.access = .blocked
    await notifications.refresh()
    await until { center.badges.last == 0 }
    #expect(center.pendingClears == 1)
    #expect(!notifications.showsBanner(delivery: delivery, device: "mac", session: nil, task: "task"))
    var sawRunWhileOff = false
    let observer = client.addObserver { event in
      if case .scheduledTaskRunAdded(let added) = event, added.run.id == "run-off" { sawRunWhileOff = true }
    }
    defer { client.removeObserver(observer) }
    connection.deliver(Self.snapshot(desktopNotifications: true, initialStatus: "waiting_user"))
    connection.deliver(Self.session(id: "second", status: "waiting_user"))
    connection.deliver(Self.run(id: "run-off"))
    await until { sawRunWhileOff && client.store.sessions["second"]?.status == .waitingUser }
    #expect(center.deliveries.count == 2)
    #expect(center.badges.last == 0)

    center.access = .allowed
    await notifications.refresh()
    await until { center.badges.last == 2 }
    #expect(!notifications.showsBanner(delivery: delivery, device: "mac", session: nil, task: "task"))
    #expect(center.deliveries.count == 2)
    #expect(center.requestsForPermission == 0)
    #expect(
      connection.sent.allSatisfy { request in
        if case .updateSettings = request.body { return false }
        return true
      })
  }

  /// What a tapped notification may carry.
  enum Tap: CaseIterable, Sendable {
    case remote, unreadableRemote, task, session, noDevice, nothingNamed

    var payload: [String: any Sendable] {
      switch self {
      case .remote: [RemoteAlert.payloadKey: SystemNotificationsTests.alertFields(binding: "binding-1")]
      case .unreadableRemote:
        [RemoteAlert.payloadKey: ["v": 2] as [String: any Sendable], "device": "mac", "session": "s1"]
      // Delivered by an earlier launch, as one that launches the app is.
      case .task: ["device": "mac", "task": "t1", "delivery": "earlier"]
      case .session: ["device": "mac", "session": "s1", "delivery": "earlier"]
      case .noDevice: ["session": "s1"]
      case .nothingNamed: ["device": "mac"]
      }
    }

    var opened: String? {
      switch self {
      case .remote: "alert binding-1"
      case .task: "task mac t1"
      case .session: "session mac s1"
      case .unreadableRemote, .noDevice, .nothingNamed: nil
      }
    }
  }

  @Test(arguments: Tap.allCases)
  func aTapIsOpenedThenAnsweredOnceOnTheMainThread(tap: Tap) async {
    let notifications = SystemNotifications(center: NotificationRecorder(access: .allowed))
    let calls = Calls()
    notifications.onOpenAlert = { calls.add("alert \($0.binding)") }
    notifications.onOpenTask = { calls.add("task \($0) \($1)") }
    notifications.onOpen = { calls.add("session \($0) \($1)") }
    Self.tap(tap.payload, on: notifications, recording: calls)
    await until { calls.all.contains("answered on main") || calls.all.contains("answered off main") }
    let expected = [tap.opened, "answered on main"].compactMap { $0 }
    #expect(calls.all == expected)
  }

  @Test func anArrivingNotificationIsAnsweredOnceOnTheMainThreadWithHowItShows() async throws {
    let center = NotificationRecorder(access: .allowed)
    let notifications = SystemNotifications(center: center)
    notifications.isOnScreen = { device, session in device == "mac" && session == "shown" }
    notifications.showsRemoteAlert = { $0.binding == "binding-1" }
    await notifications.refresh()
    notifications.notify(
      WaitingNotice(deviceID: "mac", deviceName: "Mac", sessionID: "s1", title: "Notes", location: nil))
    await until { center.deliveries.count == 1 }
    let delivery = try #require(center.deliveries.first?.content.userInfo["delivery"] as? String)

    let banner: UNNotificationPresentationOptions = [.banner, .list, .sound]
    let arrivals: [([String: any Sendable], UNNotificationPresentationOptions)] = [
      (["delivery": delivery, "device": "mac", "session": "s1"], banner),
      (["delivery": delivery, "device": "mac", "session": "shown"], []),
      (["delivery": delivery, "device": "mac", "task": "t1"], banner),
      (["delivery": "earlier", "device": "mac", "session": "s1"], []),
      ([RemoteAlert.payloadKey: Self.alertFields(binding: "binding-1")], banner),
      ([RemoteAlert.payloadKey: Self.alertFields(binding: "binding-2")], []),
      ([RemoteAlert.payloadKey: ["v": 2] as [String: any Sendable]], []),
      ([:], []),
    ]
    let calls = Calls()
    var expected: [String] = []
    for (payload, options) in arrivals {
      Self.arrive(payload, at: notifications, recording: calls)
      expected.append("main \(options.rawValue)")
      await until { calls.all.count >= expected.count }
      #expect(calls.all == expected)
    }
  }

  nonisolated private static func alertFields(binding: String) -> [String: any Sendable] {
    ["v": 1, "binding": binding, "occurrence": "occurrence-000001", "kind": "waiting"]
  }

  /// Calls the delegate's work from a background thread, as the system may.
  nonisolated private static func tap(
    _ payload: [String: any Sendable], on notifications: SystemNotifications, recording calls: Calls
  ) {
    DispatchQueue.global().async {
      notifications.open(payload) { calls.add(Thread.isMainThread ? "answered on main" : "answered off main") }
    }
  }

  nonisolated private static func arrive(
    _ payload: [String: any Sendable], at notifications: SystemNotifications, recording calls: Calls
  ) {
    DispatchQueue.global().async {
      notifications.present(payload) { calls.add("\(Thread.isMainThread ? "main" : "background") \($0.rawValue)") }
    }
  }

  private func until(_ condition: @MainActor () -> Bool) async {
    let end = ContinuousClock.now + .seconds(5)
    while !condition() && ContinuousClock.now < end { await Task.yield() }
    #expect(condition())
  }

  private nonisolated static func snapshot(
    desktopNotifications: Bool, initialStatus: String = "working"
  ) -> String {
    ProtocolFixtures.snapshot(
      workspaces: [ProtocolFixtures.workspace(id: "workspace", name: "Work")],
      sessions: [
        ProtocolFixtures.session(id: "initial", workspace: "workspace", title: "Initial", status: initialStatus),
        ProtocolFixtures.session(id: "second", workspace: "workspace", title: "Second", status: "working"),
      ],
      settings: [
        "notify_session_waiting": desktopNotifications,
        "notify_scheduled_task_failed": desktopNotifications,
        "notify_scheduled_task_condition_not_met": desktopNotifications,
        "notify_scheduled_task_started": desktopNotifications,
      ])
  }

  private static func session(id: String, status: String) -> String {
    ProtocolFixtures.sessionUpserted(
      ProtocolFixtures.session(id: id, workspace: "workspace", title: id, status: status))
  }

  private static func run(id: String) -> String {
    ProtocolFixtures.frame([
      "type": "scheduled_task_run_added",
      "run": [
        "id": id, "task_id": "task", "ran_at": 5, "due_at": NSNull(), "trigger": "run_now",
        "outcome": [
          "kind": "failed", "code": "script_timed_out", "params": ["timeout_seconds": "60"], "message": "late",
        ] as ProtocolFixtures.Fields,
      ] as ProtocolFixtures.Fields,
    ])
  }
}

/// What was called, in order, from whichever thread.
private final class Calls: Sendable {
  private let entries = Mutex<[String]>([])
  var all: [String] { entries.withLock { $0 } }
  func add(_ entry: String) { entries.withLock { $0.append(entry) } }
}

@MainActor
private final class NotificationRecorder: LocalNotificationCenter {
  var access: SystemNotifications.Access
  private(set) var requestsForPermission = 0
  private(set) var pendingClears = 0
  private(set) var deliveries: [UNNotificationRequest] = []
  private(set) var badges: [Int] = []

  init(access: SystemNotifications.Access) { self.access = access }

  func readAccess() async -> SystemNotifications.Access { access }
  func askForAccess() async {
    requestsForPermission += 1
    access = .blocked
  }

  func add(_ request: UNNotificationRequest) async throws { deliveries.append(request) }
  func setBadgeCount(_ count: Int) async throws { badges.append(count) }
  func removeAllPendingNotificationRequests() { pendingClears += 1 }
  func removePendingNotificationRequests(withIdentifiers identifiers: [String]) {}
}
