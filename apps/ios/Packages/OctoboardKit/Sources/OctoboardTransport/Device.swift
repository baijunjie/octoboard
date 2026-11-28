import Foundation

/// A saved remote daemon: an SSH account on a machine whose `octoboardd` the app reaches, with the fields the desktop
/// application's saved remote daemon has.
public struct Device: Identifiable, Codable, Equatable, Hashable, Sendable {
  public struct ID: RawRepresentable, Codable, Hashable, Sendable {
    public var rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    /// A new, unique id.
    public static func make() -> ID { ID(rawValue: UUID().uuidString.lowercased()) }
  }

  /// How the app signs in to the device's SSH account.
  public enum Authentication: String, Codable, Sendable {
    /// With a password the user types at each connection; a connection the user can see offers to add a device key.
    case password
    /// With the key this app made for the device, kept in the Keychain and added to the account's authorized keys.
    case deviceKey
  }

  public var id: ID
  /// The name shown for the device; blank means the host.
  public var name: String
  public var user: String
  public var host: String
  public var port: Int
  /// The SSH host key fingerprint pinned for the device (`SHA256:<base64>`), from the connection details or confirmed
  /// at the first connection.
  public var fingerprint: String?
  /// Where `octoboardd` is on the device, when known; otherwise the usual places are tried.
  public var octoboarddPath: String?
  public var authentication: Authentication
  /// What the user answered about the device key, and where its line was added.
  public var deviceKey: DeviceKeyRecord

  public init(
    id: ID = .make(), name: String = "", user: String, host: String, port: Int = 22, fingerprint: String? = nil,
    octoboarddPath: String? = nil, authentication: Authentication = .password, deviceKey: DeviceKeyRecord = .init()
  ) {
    self.id = id
    self.name = name
    self.user = user
    self.host = host
    self.port = port
    self.fingerprint = fingerprint
    self.octoboarddPath = octoboarddPath
    self.authentication = authentication
    self.deviceKey = deviceKey
  }

  private enum CodingKeys: String, CodingKey {
    case id, name, user, host, port, fingerprint, octoboarddPath, authentication, deviceKey
  }

  /// A saved device; `deviceKey` is absent from a file an earlier build wrote.
  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(ID.self, forKey: .id)
    name = try container.decode(String.self, forKey: .name)
    user = try container.decode(String.self, forKey: .user)
    host = try container.decode(String.self, forKey: .host)
    port = try container.decode(Int.self, forKey: .port)
    fingerprint = try container.decodeIfPresent(String.self, forKey: .fingerprint)
    octoboarddPath = try container.decodeIfPresent(String.self, forKey: .octoboarddPath)
    authentication = try container.decode(Authentication.self, forKey: .authentication)
    deviceKey = try container.decodeIfPresent(DeviceKeyRecord.self, forKey: .deviceKey) ?? DeviceKeyRecord()
  }

  /// The name to show: the device's own, else its host.
  public var displayName: String {
    let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? host : trimmed
  }

  /// The SSH account and machine the device names; a change to it makes the device key and the pinned host key
  /// someone else's.
  public var identity: String { "ssh:\(user)@\(host):\(port)" }
}

/// What a device keeps about the app's own key for it, as the desktop's saved remote daemon does (`DeviceKey` in
/// `apps/desktop/src-tauri/src/remote/entries.rs`).
public struct DeviceKeyRecord: Codable, Equatable, Hashable, Sendable {
  /// The user said no to adding the key, or turned it off: nothing is added and nothing asked until it is turned on.
  public var declined: Bool
  /// The file on the host the key's line was added to, as the user was told of it; nil with no key added.
  public var file: String?
  /// What the line is marked with there (`deviceKeyComment`); nil as `file` is.
  public var mark: String?

  public init(declined: Bool = false, file: String? = nil, mark: String? = nil) {
    self.declined = declined
    self.file = file
    self.mark = mark
  }
}

extension Device {
  /// The device once its key was turned off: signing in with a password, and not asked about a key again until the
  /// user turns it on. A key that was added is taken back first (`DeviceKeyRemoval`).
  public func keyTurnedOff() -> Device {
    var device = self
    device.authentication = .password
    device.deviceKey = DeviceKeyRecord(declined: true)
    return device
  }
}
