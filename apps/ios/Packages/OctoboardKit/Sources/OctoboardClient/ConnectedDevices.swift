import Foundation
import Observation
import OctoboardTransport

/// The devices the app is connected to, each with its own `DeviceClient` and store, all kept connected and current,
/// and the one the interface shows.
@MainActor
@Observable
public final class ConnectedDevices {
  public private(set) var devices: [DeviceClient] = []
  /// The device selected for the device tabs.
  public var selectedID: String?
  /// Every device's failures, shown one at a time.
  public let errors = ErrorCenter()
  /// Every device's notices that need no answer.
  public let toasts = ToastCenter()
  /// The toast a device's notice about a session is shown as (`DeviceClient.showNotice`), worded in that device's
  /// language; set by the interface, which holds the wording.
  public var noticeToast: (@MainActor (DeviceClient, DaemonError, _ session: String) -> Toast)?

  public struct PairingNotice: Identifiable {
    public let id = UUID()
    public let computer: String
    public let peer: String
  }
  public var pairings: [PairingNotice] = []

  public init() {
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
    _ = client.addObserver { [weak self, weak client] event in
      guard case .directDevicePaired(let notice) = event, let client, let self,
        self.devices.contains(where: { $0 === client })
      else { return }
      self.pairings.append(PairingNotice(computer: client.name, peer: notice.device.name))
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
