import Foundation
import Observation
import OctoboardTransport

/// The devices the app is connected to, each with its own `DeviceClient` and store, all kept connected and current,
/// and the one the interface shows.
@MainActor
@Observable
public final class ConnectedDevices {
  public private(set) var devices: [DeviceClient] = []
  /// The device the interface shows; nil shows the device list.
  public var selectedID: String?
  /// Every device's failures, shown one at a time.
  public let errors = ErrorCenter()
  /// Every device's notices that need no answer.
  public let toasts = ToastCenter()
  /// The toast a device's notice about a session is shown as (`DeviceClient.showNotice`), worded in that device's
  /// language; set by the interface, which holds the wording.
  public var noticeToast: (@MainActor (DeviceClient, DaemonError, _ session: String) -> Toast)?
  /// The title of a device's alert for a refused change of a queued message no view started
  /// (`DeviceClient.queueChangeFailedTitle`), worded in that device's language; set by the interface.
  public var queueChangeFailedTitle: (@MainActor (DeviceClient) -> String)?

  public init() {
    errors.onRemedy = { [weak self] failure, remedy in
      guard let self, let id = failure.deviceID, let client = devices.first(where: { $0.id == id }) else { return }
      selectedID = id
      switch remedy {
      case .settings(let request): client.settingsRequest = request
      case .sessionModel: client.modelChangeRequest = failure.session
      }
    }
    errors.canChangeModel = { [weak self] failure in
      guard let self, let id = failure.deviceID, let client = devices.first(where: { $0.id == id }),
        let session = failure.session.flatMap({ client.store.sessions[$0] })
      else { return false }
      if case .unrecognized = session.status { return false }
      return true
    }
    errors.signInHintOf = { [weak self] failure in
      guard let self, let id = failure.deviceID, let client = devices.first(where: { $0.id == id }) else { return nil }
      return client.signInHintTarget(of: failure.error)
    }
  }

  public var selected: DeviceClient? {
    devices.first { $0.id == selectedID }
  }

  /// Adds a device and starts connecting to it. A device already added keeps its connection.
  @discardableResult
  public func add(id: String, name: String, link: any DaemonLink, heartbeat: HeartbeatPolicy = .standard)
    -> DeviceClient
  {
    if let existing = devices.first(where: { $0.id == id }) { return existing }
    let client = DeviceClient(id: id, name: name, link: link, errors: errors, heartbeat: heartbeat)
    client.onNotice = { [weak self, weak client] notice, session in
      guard let self, let client, let toast = noticeToast?(client, notice, session) else { return }
      toasts.show(toast)
    }
    client.queueChangeFailedTitle = { [weak self, weak client] in
      guard let self, let client else { return nil }
      return queueChangeFailedTitle?(client)
    }
    devices.append(client)
    client.start()
    return client
  }

  /// Disconnects a device and forgets it, with what was made for its client (`PerDevice`).
  public func remove(id: String) {
    guard let index = devices.firstIndex(where: { $0.id == id }) else { return }
    devices[index].stop()
    DeviceRegistries.forget(devices[index])
    devices.remove(at: index)
    if selectedID == id { selectedID = nil }
  }
}
