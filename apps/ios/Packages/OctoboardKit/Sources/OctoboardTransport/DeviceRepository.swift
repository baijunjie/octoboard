import Foundation

/// The saved devices, kept as one JSON file (`{"devices": [...]}`). Holds no secret: passwords are never stored and
/// device keys live in a `DeviceKeyStore`.
public struct DeviceRepository: Sendable {
  public var file: URL
  public var keys: any DeviceKeyStore

  public init(file: URL, keys: any DeviceKeyStore) {
    self.file = file
    self.keys = keys
  }

  /// The file in the app's Application Support directory.
  public static func defaultFile() throws -> URL {
    try FileManager.default.url(
      for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
    )
    .appendingPathComponent("devices.json")
  }

  private struct Stored: Codable {
    var devices: [Device]
  }

  /// The saved devices; none when the file does not exist yet.
  public func load() throws -> [Device] {
    guard FileManager.default.fileExists(atPath: file.path) else { return [] }
    return try JSONDecoder().decode(Stored.self, from: Data(contentsOf: file)).devices
  }

  public func save(_ devices: [Device]) throws {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    try encoder.encode(Stored(devices: devices)).write(to: file, options: [.atomic, .completeFileProtection])
  }

  /// `changed` replacing the device of the same id in `devices`; a change of its account or machine forgets its
  /// device key (deleted from the key store, its record cleared, the user's no kept) and its pinned host key, which
  /// belong to the old one. Taking the key's line off the old host is the caller's (`DeviceKeyRemoval`), with the key
  /// it read before.
  public func applying(_ changed: Device, to devices: [Device]) -> [Device] {
    var updated = changed
    if let old = devices.first(where: { $0.id == changed.id }), old.identity != changed.identity {
      try? keys.delete(for: changed.id)
      updated.authentication = .password
      updated.deviceKey = DeviceKeyRecord(declined: old.deviceKey.declined)
      if old.fingerprint == changed.fingerprint { updated.fingerprint = nil }
    }
    var result = devices.filter { $0.id != changed.id }
    if let index = devices.firstIndex(where: { $0.id == changed.id }) {
      result.insert(updated, at: index)
    } else {
      result.append(updated)
    }
    return result
  }

  /// `devices` without `id`, whose device key is deleted.
  public func removing(_ id: Device.ID, from devices: [Device]) -> [Device] {
    try? keys.delete(for: id)
    return devices.filter { $0.id != id }
  }
}
