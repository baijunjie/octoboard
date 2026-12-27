import Foundation

/// A saved computer. Existing records keep their SSH account. A Direct-only record has no SSH user or host.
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
    /// With private-key text pasted at each connection; it is held in memory for this link's reconnections only.
    case privateKeyText
    /// With the key this app made for the device, kept in the Keychain and added to the account's authorized keys.
    case deviceKey
  }

  public var direct: DirectGrant?
  public var hasSSH: Bool { !user.isEmpty && !host.isEmpty }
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
    case direct, id, name, user, host, port, fingerprint, octoboarddPath, authentication, deviceKey
  }

  /// A saved device; `deviceKey` is absent from a file an earlier build wrote. Such a build could also clear the
  /// pinned host key and keep the device key: that is recorded as a target with no host key, so that a host key
  /// confirmed later is not taken for the one the key was added for.
  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    if container.contains(.direct) {
      let grant = try container.decode(DirectGrant.self, forKey: .direct)
      guard grant.valid else { throw DirectFailure.invalid }
      direct = grant
    }
    id = try container.decode(ID.self, forKey: .id)
    name = try container.decode(String.self, forKey: .name)
    user = try container.decode(String.self, forKey: .user)
    host = try container.decode(String.self, forKey: .host)
    port = try container.decode(Int.self, forKey: .port)
    fingerprint = try container.decodeIfPresent(String.self, forKey: .fingerprint)
    octoboarddPath = try container.decodeIfPresent(String.self, forKey: .octoboarddPath)
    authentication = try container.decode(Authentication.self, forKey: .authentication)
    deviceKey = try container.decodeIfPresent(DeviceKeyRecord.self, forKey: .deviceKey) ?? DeviceKeyRecord()
    if authentication == .deviceKey, fingerprint == nil, deviceKey.target == nil { deviceKey.target = keyTarget }
  }

  /// The name to show: the device's own, else its host.
  public var displayName: String {
    let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? host : trimmed
  }

  /// The SSH account and the address the device names. Another address may still be the same machine, which only its
  /// host key tells: what a change does to the device key is `givesUpKey(of:)`'s to say.
  public var identity: String { "ssh:\(user)@\(host):\(port)" }
}

/// Where a device key's line is: the account and address the key last signed in at, and the host key pinned there.
public struct DeviceKeyTarget: Codable, Equatable, Hashable, Sendable {
  public var user: String
  public var host: String
  public var port: Int
  /// Nil where no host key was pinned, so nothing can tell that machine from another.
  public var fingerprint: String?

  public init(user: String, host: String, port: Int, fingerprint: String?) {
    self.user = user
    self.host = host
    self.port = port
    self.fingerprint = fingerprint
  }
}

/// What a device keeps about the app's own key for it, as the desktop's saved remote daemon does (`DeviceKey` in
/// `apps/desktop/src-tauri/src/remote/entries.rs`).
public struct DeviceKeyRecord: Codable, Equatable, Hashable, Sendable {
  /// The user said no to adding the key, or turned it off: nothing is added and nothing asked until it is turned on.
  public var declined: Bool
  /// The file on the host the key's line was added to, as the user was told of it; nil with no key added. Set too,
  /// with `mark`, for a device that does not sign in with its key but whose line may be on the host.
  public var file: String?
  /// What the line is marked with there (`deviceKeyComment`); nil as `file` is.
  public var mark: String?

  /// How the device signed in before the key was added, which it signs in with again once the key is turned off,
  /// given up or no longer accepted (`Device.authenticationWithoutDeviceKey`); nil with no key added, and for a key an
  /// earlier build added, which signed in with a password. Only the method: never a password or a key.
  public let previousAuthentication: Device.Authentication?
  /// Where the key was last known good, kept while the device names an address no sign-in has confirmed yet, so that
  /// the key can still be taken back from there after a wrong address was saved; nil while that is the device's own
  /// address (`Device.keyTarget`).
  public var target: DeviceKeyTarget?
  /// Where a sign-in with this key itself was last accepted, with the host key it was accepted on: what another device
  /// may borrow the key for (`Device.lendableKey`). Nil for a key an earlier build added, until it has signed in once;
  /// an edit or a sign-in by another method never sets it.
  public var accepted: DeviceKeyTarget?

  public init(
    declined: Bool = false, file: String? = nil, mark: String? = nil,
    previousAuthentication: Device.Authentication? = nil, target: DeviceKeyTarget? = nil,
    accepted: DeviceKeyTarget? = nil
  ) {
    self.declined = declined
    self.file = file
    self.mark = mark
    self.previousAuthentication = previousAuthentication == .deviceKey ? nil : previousAuthentication
    self.target = target
    self.accepted = accepted
  }

  /// A saved record; a method this build does not know (one a later build wrote) reads as none.
  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    self.init(
      declined: try container.decode(Bool.self, forKey: .declined),
      file: try container.decodeIfPresent(String.self, forKey: .file),
      mark: try container.decodeIfPresent(String.self, forKey: .mark),
      previousAuthentication: try? container.decode(Device.Authentication.self, forKey: .previousAuthentication),
      target: try container.decodeIfPresent(DeviceKeyTarget.self, forKey: .target),
      accepted: try container.decodeIfPresent(DeviceKeyTarget.self, forKey: .accepted))
  }
}

extension Device {
  /// How the device signs in without its key: as it does, or for one whose key is added, as it did before
  /// (`DeviceKeyRecord.previousAuthentication`), a password where that is not recorded.
  public var authenticationWithoutDeviceKey: Authentication {
    authentication == .deviceKey ? deviceKey.previousAuthentication ?? .password : authentication
  }

  /// The device once its key was turned off: signing in as it did before the key, and not asked about a key again
  /// until the user turns it on. A key that was added is taken back too (`DeviceKeyRemoval`).
  public func keyTurnedOff() -> Device {
    var device = self
    device.authentication = authenticationWithoutDeviceKey
    // A key only kept for the device may still have to be taken back from there, its line named by its mark.
    let kept = authentication == .deviceKey ? nil : deviceKey
    device.deviceKey = DeviceKeyRecord(declined: true, file: kept?.file, mark: kept?.mark, target: kept?.target)
    return device
  }

  /// Whether a line of the device's key is on its host, or may be although the device does not sign in with the key.
  public var mayHaveKeyLine: Bool { authentication == .deviceKey || deviceKey.mark != nil }

  /// Where the device's key was last known good.
  public var keyTarget: DeviceKeyTarget {
    deviceKey.target ?? DeviceKeyTarget(user: user, host: host, port: port, fingerprint: fingerprint)
  }

  /// The device as it names where its key was last known good, for taking the key back from there.
  public var atKeyTarget: Device {
    let target = keyTarget
    var device = self
    device.user = target.user
    device.host = target.host
    device.port = target.port
    device.fingerprint = target.fingerprint
    return device
  }

  /// Whether the pinned host key is the one the device's key was added for: the key signs in to no other machine.
  public var keyIsForPinnedHost: Bool {
    guard let fingerprint, let known = keyTarget.fingerprint else { return false }
    return Fingerprint.same(fingerprint, known)
  }

  /// Whether this edit of `old` names another account, or no longer the host key pinned for it, neither of which the
  /// key of `old` may be used for. Another address alone is not that: the pinned host key tells whether it is the same
  /// machine.
  public func givesUpKey(of old: Device) -> Bool {
    if user != old.user { return true }
    guard let pinned = old.fingerprint else { return false }
    return fingerprint.map { !Fingerprint.same($0, pinned) } ?? true
  }
}
