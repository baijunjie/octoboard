import Foundation
import Observation
import OctoboardClient
import OctoboardProtocol
import UserNotifications

/// The system's notifications for the raised hand: a local notification naming the device for each session that
/// starts waiting for the user on any connected device, and the app icon's badge at the count across devices; and for
/// a failed scheduled task run. They fire only while the app runs; a
/// suspended app learns nothing until it is brought forward. Tapping one shows that device and session (`onOpen`), or
/// that device's Scheduled tasks page on the task (`onOpenTask`). A notification that cannot be shown is not reported:
/// the sidebar's marker and the run history carry the same signal.
///
/// A device subscribed to remote notifications (`suppressesLocal`) is announced by its remote alerts alone.
@MainActor
@Observable
public final class SystemNotifications: NSObject, WaitingNotificationSink, RunNotificationSink {
  /// Where the app's permission to notify stands, as the Notifications row shows it.
  enum Access: Equatable, Sendable { case undecided, allowed, blocked }

  private(set) var access: Access?
  private(set) var isRequestingAccess = false
  var isEnabled: Bool { access == .allowed }

  @ObservationIgnored private let center: any LocalNotificationCenter
  @ObservationIgnored private var refreshID = 0
  @ObservationIgnored private var deliveryID = UUID()
  @ObservationIgnored private var badgeCount = 0
  @ObservationIgnored private var pendingBadge: Int?
  @ObservationIgnored private var badgeWrite: Task<Void, Never>?
  /// Called with the device and the session of a notification the user tapped.
  @ObservationIgnored public var onOpen: (_ device: String, _ session: String) -> Void = { _, _ in }
  /// Called with the device and the scheduled task of a run's notification the user tapped.
  @ObservationIgnored public var onOpenTask: (_ device: String, _ task: String) -> Void = { _, _ in }
  /// Whether a session is the one on screen, whose wait the user sees without a banner.
  @ObservationIgnored public var isOnScreen: (_ device: String, _ session: String) -> Bool = { _, _ in false }
  @ObservationIgnored var onAccess: (Bool) -> Void = { _ in }
  /// Whether remote delivery or another address of this same computer handles this notification.
  @ObservationIgnored var suppressesLocal: (_ device: String) -> Bool = { _ in false }
  @ObservationIgnored var presentsObservation: (String, ControlOutput.PushObservation) -> Bool = { _, _ in true }
  @ObservationIgnored var followsTap: (String, String) -> Bool = { _, _ in true }
  /// Whether a remote alert that arrives while the app is in front is shown.
  @ObservationIgnored var showsRemoteAlert: (RemoteAlert) async -> Bool = { _ in false }
  /// Called with a remote alert the user tapped.
  @ObservationIgnored var onOpenAlert: (RemoteAlert) -> Void = { _ in }
  @ObservationIgnored var localizer: @MainActor () -> Localizer = { .system }
  public override convenience init() {
    let center = UNUserNotificationCenter.current()
    self.init(center: center)
    center.delegate = self
  }

  init(center: any LocalNotificationCenter) {
    self.center = center
    super.init()
  }

  /// Reads permission again on foreground entry.
  public func refresh() async {
    refreshID += 1
    let id = refreshID
    let current = await center.readAccess()
    guard id == refreshID else { return }
    let wasEnabled = isEnabled
    access = current
    onAccess(isEnabled)
    if wasEnabled && !isEnabled { stopDelivery() }
    syncBadge()
  }

  func requestAccessIfNeeded() async {
    guard !isRequestingAccess else { return }
    isRequestingAccess = true
    defer { isRequestingAccess = false }
    if access == nil { await refresh() }
    guard access == .undecided else { return }
    await center.askForAccess()
    await refresh()
  }

  private func stopDelivery() {
    deliveryID = UUID()
    center.removeAllPendingNotificationRequests()
  }

  public func notify(_ notice: WaitingNotice) {
    guard isEnabled,
      notice.observation.map({ presentsObservation(notice.deviceID, $0) }) ?? !suppressesLocal(notice.deviceID)
    else { return }
    let l = localizer()
    let content = UNMutableNotificationContent()
    content.title = l.shared("notification.waiting.title")
    content.subtitle = notice.deviceName
    content.body = Self.line(notice, l)
    content.sound = .default
    content.threadIdentifier = notice.deviceID
    deliver(
      content, route: ["device": notice.deviceID, "session": notice.sessionID],
      occurrence: notice.observation?.occurrence)
  }

  public func notify(_ notice: RunNotice) {
    guard isEnabled,
      notice.observation.map({ presentsObservation(notice.deviceID, $0) }) ?? !suppressesLocal(notice.deviceID)
    else { return }
    let l = Localizer(language: localizer().language, host: notice.host, providers: notice.providers)
    let words = Self.words(notice, l)
    let content = UNMutableNotificationContent()
    content.title = words.title
    content.subtitle = notice.deviceName
    content.body = words.body
    content.sound = .default
    content.threadIdentifier = notice.deviceID
    deliver(
      content, route: ["device": notice.deviceID, "task": notice.taskID], occurrence: notice.observation?.occurrence)
  }

  private func deliver(_ content: UNMutableNotificationContent, route: [String: String], occurrence: String?) {
    let delivery = deliveryID
    var info = route
    info["occurrence"] = occurrence
    info["delivery"] = delivery.uuidString
    content.userInfo = info
    let request = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
    Task {
      guard isEnabled, deliveryID == delivery else { return }
      try? await center.add(request)
      if deliveryID != delivery {
        center.removePendingNotificationRequests(withIdentifiers: [request.identifier])
      }
    }
  }

  static func words(_ notice: RunNotice, _ l: Localizer) -> (title: String, body: String) {
    let detail = l.briefMessage(notice.error)
    let body = notice.taskName.map { l.shared("scheduledTasks.notification.body", l.isolated($0), detail) } ?? detail
    return (l.shared("scheduledTasks.notification.failedTitle"), body)
  }

  public func setBadge(_ count: Int) {
    badgeCount = count
    if isEnabled { syncBadge() }
  }

  private func syncBadge() {
    pendingBadge = isEnabled ? badgeCount : 0
    guard badgeWrite == nil else { return }
    // Let an in-flight write finish before clearing or restoring the icon badge.
    badgeWrite = Task {
      while let count = pendingBadge {
        pendingBadge = nil
        try? await center.setBadgeCount(count)
      }
      badgeWrite = nil
    }
  }

  func showsBanner(delivery: String?, device: String, session: String?, task: String?) -> Bool {
    guard isEnabled, delivery == deliveryID.uuidString else { return false }
    if task != nil { return true }
    return session.map { !isOnScreen(device, $0) } ?? false
  }

  /// Whether the remote alert `alert`, nil for one this build cannot read, is shown while the app is in front.
  func showsBanner(remote alert: RemoteAlert?) async -> Bool {
    guard isEnabled, let alert else { return false }
    return await showsRemoteAlert(alert)
  }

  /// The session's title with where it is (the desktop window's `sessionWithLocation`).
  static func line(_ notice: WaitingNotice, _ l: Localizer) -> String {
    guard let location = notice.location else { return notice.title }
    return l.shared(
      "session.withLocation", l.isolated(notice.title), l.sessionLocation(location, inSentence: true))
  }
}

/// The system calls its completion handlers' UIKit work on the thread they are called from, and stops the app when that
/// is not the main one. An `async` delegate method calls them from a background thread, so these take the handler and
/// call it on the main actor, once the notification has been dealt with.
extension SystemNotifications: UNUserNotificationCenterDelegate {
  public nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    present(notification.request.content.userInfo, completion: completionHandler)
  }

  public nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    open(response.notification.request.content.userInfo, completion: completionHandler)
  }

  /// Decides how a notification carrying `info` shows while the app is in front.
  nonisolated func present(
    _ info: [AnyHashable: Any], completion: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    let origin = NotificationOrigin(info)
    // Handed to the main actor whole and called there once.
    nonisolated(unsafe) let completion = completion
    Task { @MainActor in
      completion(await showsBanner(origin) ? [.banner, .list, .sound] : [])
    }
  }

  /// Opens what the tapped notification carrying `info` is about.
  nonisolated func open(_ info: [AnyHashable: Any], completion: @escaping () -> Void) {
    let origin = NotificationOrigin(info)
    let occurrence = info["occurrence"] as? String
    nonisolated(unsafe) let completion = completion
    Task { @MainActor in
      switch origin {
      case .remote(let alert?): onOpenAlert(alert)
      case .session(let device, let session, _):
        if occurrence.map({ followsTap(device, $0) }) ?? true { onOpen(device, session) }
      case .task(let device, let task, _):
        if occurrence.map({ followsTap(device, $0) }) ?? true { onOpenTask(device, task) }
      case .remote(nil), nil: break
      }
      completion()
    }
  }

  private func showsBanner(_ origin: NotificationOrigin?) async -> Bool {
    switch origin {
    case .remote(let alert): await showsBanner(remote: alert)
    case .session(let device, let session, let delivery):
      showsBanner(delivery: delivery, device: device, session: session, task: nil)
    case .task(let device, let task, let delivery):
      showsBanner(delivery: delivery, device: device, session: nil, task: task)
    case nil: false
    }
  }
}

/// What a notification is about, read from what it carries.
private enum NotificationOrigin: Sendable {
  /// A remote alert, nil for one this build cannot read.
  case remote(RemoteAlert?)
  case session(device: String, String, delivery: String?)
  case task(device: String, String, delivery: String?)

  init?(_ info: [AnyHashable: Any]) {
    if info[RemoteAlert.payloadKey] != nil {
      self = .remote(RemoteAlert(userInfo: info))
      return
    }
    guard let device = info["device"] as? String else { return nil }
    let delivery = info["delivery"] as? String
    if let task = info["task"] as? String {
      self = .task(device: device, task, delivery: delivery)
    } else if let session = info["session"] as? String {
      self = .session(device: device, session, delivery: delivery)
    } else {
      return nil
    }
  }
}

@MainActor
protocol LocalNotificationCenter {
  func readAccess() async -> SystemNotifications.Access
  func askForAccess() async
  func add(_ request: UNNotificationRequest) async throws
  func setBadgeCount(_ count: Int) async throws
  func removeAllPendingNotificationRequests()
  func removePendingNotificationRequests(withIdentifiers identifiers: [String])
}

extension UNUserNotificationCenter: LocalNotificationCenter {
  func readAccess() async -> SystemNotifications.Access {
    let settings = await notificationSettings()
    switch settings.authorizationStatus {
    case .notDetermined: return .undecided
    case .denied: return .blocked
    default: return .allowed
    }
  }

  func askForAccess() async {
    _ = try? await requestAuthorization(options: [.alert, .badge, .sound])
  }
}
