import Crypto
import Foundation
@preconcurrency import NIOSSH
import OctoboardTransport
import Security

/// Device keys in the Keychain: one Ed25519 private key per device, readable only on this phone while it is unlocked,
/// and never synced.
public struct KeychainDeviceKeys: DeviceKeyStore {
  public var service: String

  public init(service: String = "dev.octoboard.ios.device-key") {
    self.service = service
  }

  private func query(_ device: Device.ID) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
      kSecAttrAccount as String: device.rawValue, kSecAttrSynchronizable as String: false,
    ]
  }

  public func key(for device: Device.ID) throws -> Data? {
    var item: CFTypeRef?
    var request = query(device)
    request[kSecReturnData as String] = true
    let status = SecItemCopyMatching(request as CFDictionary, &item)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess else { throw KeychainError(status: status) }
    return item as? Data
  }

  public func save(_ key: Data, for device: Device.ID) throws {
    try? delete(for: device)
    var request = query(device)
    request[kSecValueData as String] = key
    request[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    let status = SecItemAdd(request as CFDictionary, nil)
    guard status == errSecSuccess else { throw KeychainError(status: status) }
  }

  public func storedDevices() throws -> [Device.ID] {
    var items: CFTypeRef?
    let request: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
      kSecAttrSynchronizable as String: false, kSecMatchLimit as String: kSecMatchLimitAll,
      kSecReturnAttributes as String: true,
    ]
    let status = SecItemCopyMatching(request as CFDictionary, &items)
    if status == errSecItemNotFound { return [] }
    guard status == errSecSuccess else { throw KeychainError(status: status) }
    let found = items as? [[String: Any]] ?? []
    return found.compactMap { ($0[kSecAttrAccount as String] as? String).map(Device.ID.init(rawValue:)) }
  }

  public func delete(for device: Device.ID) throws {
    let status = SecItemDelete(query(device) as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else { throw KeychainError(status: status) }
  }
}

public struct KeychainError: Error, Equatable {
  public var status: OSStatus
}

/// Makes Ed25519 device keys and writes their OpenSSH public keys.
public struct Ed25519KeyMaker: DeviceKeyMaker {
  public init() {}

  public func makeKey() -> Data {
    Curve25519.Signing.PrivateKey().rawRepresentation
  }

  public func publicKey(of key: Data) throws -> String {
    let privateKey = try Curve25519.Signing.PrivateKey(rawRepresentation: key)
    return String(openSSHPublicKey: NIOSSHPrivateKey(ed25519Key: privateKey).publicKey)
  }
}
