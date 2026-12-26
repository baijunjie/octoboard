import Foundation

/// The saved devices, kept as one JSON file (`{"version": 1, "devices": [...]}`). Holds no secret: passwords are never stored and
/// device keys live in a `DeviceKeyStore`.
public struct DeviceRepository: Sendable {
  public var file: URL
  public var keys: any DeviceKeyStore

  public init(file: URL, keys: any DeviceKeyStore) {
    self.file = file
    self.keys = keys
  }

  /// The file in the app's Application Support directory, which the first save creates.
  public static var defaultFile: URL {
    URL.applicationSupportDirectory.appendingPathComponent("devices.json")
  }

  private struct Stored: Codable {
    static let currentVersion = 1
    var version: Int = currentVersion
    var devices: [Device]

    init(devices: [Device]) {
      self.devices = devices
    }

    init(from decoder: any Decoder) throws {
      let container = try decoder.container(keyedBy: CodingKeys.self)
      // Earlier unversioned lists use the same fields. Reject future formats before a save can lose their data.
      if container.contains(.version), try container.decode(Int.self, forKey: .version) != Self.currentVersion {
        throw DecodingError.dataCorruptedError(
          forKey: .version, in: container, debugDescription: "Unsupported device list version")
      }
      devices = try container.decode([Device].self, forKey: .devices)
    }
  }

  /// The saved devices; none only when the file does not exist yet. A file that cannot be read (the phone is locked,
  /// say) or understood throws, whole: until a load succeeds nothing may be saved, which would replace the devices the
  /// file still holds. Whether the file exists is taken from the read itself, since `fileExists` also says no of a file
  /// it cannot reach.
  public func load() throws -> [Device] {
    let data: Data
    do {
      data = try Data(contentsOf: file)
    } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
      return []
    }
    return try JSONDecoder().decode(Stored.self, from: data).devices
  }

  public func save(_ devices: [Device]) throws {
    try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    try encoder.encode(Stored(devices: devices)).write(to: file, options: [.atomic, .completeFileProtection])
  }

  /// Saves `devices` with `changed` in them (`applying`) and returns that list. A device key the change gives up
  /// (`Device.givesUpKey(of:)`) is deleted only once the list is saved, so a save that fails leaves both as they were.
  /// Asking the user first, and taking the key's line off its host (`DeviceKeyRemoval`) with the key read before, are
  /// the caller's.
  public func save(_ changed: Device, in devices: [Device]) throws -> [Device] {
    let old = devices.first { $0.id == changed.id }
    let updated = applying(
      changed, to: devices, holdsKey: old.map { DeviceKeyRemoval.hasKey($0, keys: keys) } ?? false)
    try save(updated)
    if let old, changed.givesUpKey(of: old) { try? keys.delete(for: changed.id) }
    return updated
  }

  /// Saves `devices` without `id` and returns that list; the device's key is deleted only once it is saved, as in
  /// `save(_:in:)`.
  public func remove(_ id: Device.ID, from devices: [Device]) throws -> [Device] {
    let remaining = devices.filter { $0.id != id }
    try save(remaining)
    try? keys.delete(for: id)
    return remaining
  }

  /// `changed` replacing the device of the same id in `devices`, or added after them. A change that gives the device
  /// key up clears its record, the user's no kept. Another address alone keeps the key, recording where it was last
  /// known good (`holdsKey`: a private key is held for the device). The pinned host key stays as `changed` has it: a
  /// new address is held to it.
  func applying(_ changed: Device, to devices: [Device], holdsKey: Bool = true) -> [Device] {
    var updated = changed
    if let old = devices.first(where: { $0.id == changed.id }) {
      if changed.givesUpKey(of: old) {
        if updated.authentication == .deviceKey {
          updated.authentication = old.authenticationWithoutDeviceKey
        }
        updated.deviceKey = DeviceKeyRecord(declined: old.deviceKey.declined)
      } else if holdsKey, old.identity != changed.identity, updated.deviceKey.target == nil,
        old.authentication == .deviceKey || old.fingerprint != nil
      {
        updated.deviceKey.target = old.keyTarget
      }
      // Back at the address the key was last known good at.
      if let target = updated.deviceKey.target, target.fingerprint != nil {
        var here = updated
        here.deviceKey.target = nil
        if here.keyTarget == target { updated = here }
      }
    }
    var result = devices.filter { $0.id != changed.id }
    if let index = devices.firstIndex(where: { $0.id == changed.id }) {
      result.insert(updated, at: index)
    } else {
      result.append(updated)
    }
    return result
  }
}
