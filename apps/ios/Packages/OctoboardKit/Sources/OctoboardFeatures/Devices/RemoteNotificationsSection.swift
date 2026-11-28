import OctoboardClient
import OctoboardTransport
import SwiftUI

/// The switch of a device's remote notifications, shown only where its daemon and this build support them, or while one
/// turned off is not confirmed yet. Turning it on asks first, naming who receives what.
struct RemoteNotificationsSection: View {
  let device: Device
  @Environment(\.remoteSubscriptions) private var subscriptions
  @Environment(\.systemNotifications) private var notifications
  @Environment(\.localizer) private var l
  @State private var offer: RemoteCapability?
  @State private var failed = false

  var body: some View {
    if let subscriptions {
      let id = device.id.rawValue
      let status = subscriptions.status(of: id)
      let capability = subscriptions.offer(for: id)
      if capability != nil || status != .off {
        section(subscriptions, id: id, status: status, capability: capability)
      }
    }
  }

  private func section(
    _ subscriptions: RemoteSubscriptions, id: String, status: RemoteSubscriptionStatus, capability: RemoteCapability?
  ) -> some View {
    let on = status == .on || status == .degraded || status == .turningOn
    let blocked = notifications?.access == .blocked
    let line = l.app(lineKey(status, blocked: blocked))
    return Section {
      Toggle(
        l.app("remoteNotifications.label"),
        isOn: Binding(
          get: { on },
          set: { enabled in
            failed = false
            if enabled { offer = capability } else { subscriptions.turnOff(id) }
          })
      )
      .disabled(!on && (capability == nil || blocked))
      .accessibilityHint(line)
      .accessibilityIdentifier("remote-notifications")
    } footer: {
      Text(verbatim: line).accessibilityHidden(true)
    }
    .alert(
      l.app("remoteNotifications.consent.title"),
      isPresented: Binding(get: { offer != nil }, set: { if !$0 { offer = nil } }), presenting: offer
    ) { _ in
      Button(l.app("remoteNotifications.consent.confirm")) { turnOn(subscriptions, id: id) }
      Button(l.shared("common.cancel"), role: .cancel) {}
    } message: { offer in
      Text(verbatim: l.app("remoteNotifications.consent.message", l.isolated(offer.origin)))
    }
  }

  private func lineKey(_ status: RemoteSubscriptionStatus, blocked: Bool) -> String {
    switch status {
    case .turningOn: "remoteNotifications.turningOn"
    case .on: "remoteNotifications.description"
    case .degraded: "remoteNotifications.degraded"
    case .turningOff: "remoteNotifications.turningOff"
    case .off where blocked: "remoteNotifications.blocked"
    case .off: failed ? "remoteNotifications.failed" : "remoteNotifications.description"
    }
  }

  private func turnOn(_ subscriptions: RemoteSubscriptions, id: String) {
    Task {
      await notifications?.requestAccessIfNeeded()
      guard notifications?.isEnabled == true else { return }
      guard await !subscriptions.turnOn(id) else { return }
      failed = true
      AccessibilityNotification.Announcement(l.app("remoteNotifications.failed")).post()
    }
  }
}
