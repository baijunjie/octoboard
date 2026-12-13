import Foundation
import Observation
import OctoboardClient

#if canImport(UserNotifications)
  import UserNotifications
#endif

/// The system's notifications for the raised hand: a local notification naming the device for each session that
/// starts waiting for the user on any connected device, and the app icon's badge at the count across devices; and for
/// the outcome of a scheduled task's run whose switch is on (`RunWatcher`). They fire only while the app runs; a
/// suspended app learns nothing until it is brought forward. Tapping one shows that device and session (`onOpen`), or
/// that device's Scheduled tasks page on the task (`onOpenTask`). A notification that cannot be shown is not reported:
/// the sidebar's marker and the run history carry the same signal.
@MainActor
@Observable
public final class SystemNotifications: NSObject, WaitingNotificationSink, RunNotificationSink {
  /// Where the app's permission to notify stands, as the Notifications row shows it.
  public enum Access: Equatable, Sendable { case undecided, allowed, blocked, unavailable }

  public private(set) var access: Access = .undecided
  /// Called with the device and the session of a notification the user tapped.
  @ObservationIgnored public var onOpen: (_ device: String, _ session: String) -> Void = { _, _ in }
  /// Called with the device and the scheduled task of a run's notification the user tapped.
  @ObservationIgnored public var onOpenTask: (_ device: String, _ task: String) -> Void = { _, _ in }
  /// Whether a session is the one on screen, whose wait the user sees without a banner.
  @ObservationIgnored public var isOnScreen: (_ device: String, _ session: String) -> Bool = { _, _ in false }
  /// The badge wanted, held until the app may set it.
  @ObservationIgnored private var badge = HeldBadge()

  public override init() {
    super.init()
    #if canImport(UserNotifications)
      UNUserNotificationCenter.current().delegate = self
    #endif
  }

  /// Reads the permission again, since it can be changed in the system's Settings meanwhile.
  public func refresh() async {
    #if canImport(UserNotifications)
      let settings = await UNUserNotificationCenter.current().notificationSettings()
      access =
        switch settings.authorizationStatus {
        case .notDetermined: .undecided
        case .denied: .blocked
        default: .allowed
        }
      if let count = badge.permission(allowed: access == .allowed) {
        try? await UNUserNotificationCenter.current().setBadgeCount(count)
      }
    #else
      access = .unavailable
    #endif
  }

  /// Asks the system for permission; the system asks the user once, and answers at once after that.
  @discardableResult
  public func requestAccess() async -> Bool {
    #if canImport(UserNotifications)
      let granted =
        (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound]))
        ?? false
      await refresh()
      return granted
    #else
      return false
    #endif
  }

  public func notify(_ notice: WaitingNotice) {
    #if canImport(UserNotifications)
      Task {
        // Read again rather than asked for: the user may have allowed it in the system's Settings meanwhile.
        if access == .undecided { await refresh() }
        guard access == .allowed else { return }
        let l = Localizer(daemonLanguage: notice.language)
        let content = UNMutableNotificationContent()
        content.title = l.shared("notification.waiting.title")
        content.subtitle = notice.deviceName
        content.body = Self.line(notice, l)
        content.sound = .default
        content.threadIdentifier = notice.deviceID
        content.userInfo = ["device": notice.deviceID, "session": notice.sessionID]
        let request = UNNotificationRequest(
          identifier: "\(notice.deviceID)/\(notice.sessionID)/\(UUID().uuidString)", content: content, trigger: nil)
        try? await UNUserNotificationCenter.current().add(request)
      }
    #endif
  }

  public func notify(_ notice: RunNotice) {
    #if canImport(UserNotifications)
      Task {
        if access == .undecided { await refresh() }
        guard access == .allowed else { return }
        let l = Localizer(daemonLanguage: notice.language, host: notice.host, providers: notice.providers)
        let words = Self.words(notice, l)
        let content = UNMutableNotificationContent()
        content.title = words.title
        content.subtitle = notice.deviceName
        content.body = words.body
        content.sound = .default
        content.threadIdentifier = notice.deviceID
        content.userInfo = ["device": notice.deviceID, "task": notice.taskID]
        let request = UNNotificationRequest(
          identifier: "\(notice.deviceID)/task/\(notice.taskID)/\(UUID().uuidString)", content: content, trigger: nil)
        try? await UNUserNotificationCenter.current().add(request)
      }
    #endif
  }

  /// A run's notification, as the desktop window words it (`notifyRun`): titled by its outcome, its body the task's
  /// name followed by the detail where there is one (a failure's reason, the session the run started); a task the
  /// device does not hold gives the detail alone, else the outcome's own words.
  static func words(_ notice: RunNotice, _ l: Localizer) -> (title: String, body: String) {
    let title: String
    let detail: String?
    let fallback: String
    switch notice.outcome {
    case .failed(let error):
      title = l.shared("scheduledTasks.notification.failedTitle")
      detail = l.message(error)
      fallback = ""
    case .conditionNotMet:
      title = l.shared("scheduledTasks.notification.conditionNotMetTitle")
      detail = nil
      fallback = l.shared("scheduledTasks.runs.conditionNotMet")
    case .started(let session):
      title = l.shared("scheduledTasks.notification.startedTitle")
      detail = session.map { l.isolated($0) }
      fallback = l.shared("scheduledTasks.notification.startedReason")
    }
    let name = notice.taskName.map { l.isolated($0) }
    let body: String =
      switch (name, detail) {
      case (let name?, let detail?): l.shared("scheduledTasks.notification.body", name, detail)
      case (let name?, nil): name
      case (nil, let detail?): detail
      case (nil, nil): fallback
      }
    return (title, body)
  }

  public func setBadge(_ count: Int) {
    #if canImport(UserNotifications)
      Task {
        if access == .undecided { await refresh() }
        // Held while notifications are not allowed, and set by `refresh` once they are.
        guard let count = badge.want(count, allowed: access == .allowed) else { return }
        try? await UNUserNotificationCenter.current().setBadgeCount(count)
      }
    #endif
  }

  /// The session's title with where it is (the desktop window's `sessionWithLocation`).
  static func line(_ notice: WaitingNotice, _ l: Localizer) -> String {
    guard let location = notice.location else { return notice.title }
    return l.shared(
      "session.withLocation", l.isolated(notice.title), l.sessionLocation(location, inSentence: true))
  }
}

#if canImport(UserNotifications)
  extension SystemNotifications: UNUserNotificationCenterDelegate {
    /// While the app is in front, a banner shows unless the waiting session is the one on screen.
    public nonisolated func userNotificationCenter(
      _ center: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
      let info = notification.request.content.userInfo
      // A run's outcome is shown whatever is on screen.
      if info["task"] != nil { return [.banner, .list, .sound] }
      let device = info["device"] as? String ?? ""
      let session = info["session"] as? String ?? ""
      let onScreen = await MainActor.run { isOnScreen(device, session) }
      return onScreen ? [] : [.banner, .list, .sound]
    }

    public nonisolated func userNotificationCenter(
      _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse
    ) async {
      let info = response.notification.request.content.userInfo
      guard let device = info["device"] as? String else { return }
      if let task = info["task"] as? String {
        await MainActor.run { onOpenTask(device, task) }
      } else if let session = info["session"] as? String {
        await MainActor.run { onOpen(device, session) }
      }
    }
  }
#endif
