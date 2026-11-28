import Foundation

/// What is made once per device's client and kept for as long as the device is added (a device's terminals, its
/// followed conversations): made on first use, and dropped with everything else made for the client when the device is
/// removed (`ConnectedDevices.remove`), so a removed device's client and all it holds are let go.
@MainActor
public final class PerDevice<Value: AnyObject>: DeviceForgetting {
  private var held: [ObjectIdentifier: (client: DeviceClient, value: Value)] = [:]
  private let make: @MainActor (DeviceClient) -> Value

  public init(make: @escaping @MainActor (DeviceClient) -> Value) {
    self.make = make
    DeviceRegistries.all.append(self)
  }

  /// What was made for `client`, made now on first use.
  public func of(_ client: DeviceClient) -> Value {
    let key = ObjectIdentifier(client)
    if let entry = held[key], entry.client === client { return entry.value }
    let value = make(client)
    held[key] = (client, value)
    return value
  }

  /// Whether something is held for `client`.
  func holds(_ client: DeviceClient) -> Bool {
    held[ObjectIdentifier(client)]?.client === client
  }

  func forget(_ client: DeviceClient) {
    let key = ObjectIdentifier(client)
    if held[key]?.client === client { held.removeValue(forKey: key) }
  }
}

/// A registry of what is made per device, told when a device goes.
@MainActor
protocol DeviceForgetting: AnyObject {
  func forget(_ client: DeviceClient)
}

/// Every `PerDevice` registry, so a removed device's client is dropped from all of them.
@MainActor
enum DeviceRegistries {
  static var all: [any DeviceForgetting] = []

  /// Drops what every registry made for `client`.
  static func forget(_ client: DeviceClient) {
    for registry in all { registry.forget(client) }
  }
}
