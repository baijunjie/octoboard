import Foundation
import Security

/// A grant and its two private keys change as one item. The device list holds only the original
/// public pin. A signed upgrade is authoritative in the Keychain even after a crash.
public final class DirectKeychain: DirectKeyStore, @unchecked Sendable {
  private struct Record: Codable {
    let grant: DirectGrant
    let keys: Data
    var revoked: Bool?
  }

  public static let shared = DirectKeychain()
  private let lock = NSLock()
  private let service: String
  private var pendingRevocations: [Data: DirectGrant] = [:]

  public init(service: String = "dev.octoboard.ios.direct") { self.service = service }

  private func query(_ grant: DirectGrant) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
      kSecAttrAccount as String: grant.device.directString, kSecAttrSynchronizable as String: false,
    ]
  }

  private func read(_ grant: DirectGrant) throws -> Record {
    if let pending = pendingRevocations[grant.device] {
      try? writeMarker(pending)
      throw DirectFailure.revoked
    }
    return try stored(grant)
  }

  private func stored(_ grant: DirectGrant) throws -> Record {
    var item: CFTypeRef?
    var request = query(grant)
    request[kSecReturnData as String] = true
    guard SecItemCopyMatching(request as CFDictionary, &item) == errSecSuccess,
      let data = item as? Data, let record = try? JSONDecoder().decode(Record.self, from: data)
    else { throw DirectFailure.keyUnavailable }
    guard grant.matches(record.grant), record.grant.valid else { throw DirectFailure.mismatch }
    guard record.revoked != true else { throw DirectFailure.revoked }
    return record
  }

  public func current(_ grant: DirectGrant) throws -> DirectGrant {
    try lock.withLock { try read(grant).grant }
  }

  public func load(for grant: DirectGrant) throws -> Data {
    try lock.withLock {
      let record = try read(grant)
      guard grant == record.grant else { throw DirectFailure.keyUnavailable }
      return record.keys
    }
  }

  private func data(_ grant: DirectGrant, _ keys: Data) throws -> Data {
    guard grant.valid, (1...1024).contains(keys.count) else { throw DirectFailure.keyUnavailable }
    return try JSONEncoder().encode(Record(grant: grant, keys: keys))
  }

  public func save(_ keys: Data, for grant: DirectGrant) throws {
    try lock.withLock {
      var request = query(grant)
      request[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
      request[kSecValueData as String] = try data(grant, keys)
      guard SecItemAdd(request as CFDictionary, nil) == errSecSuccess else { throw DirectFailure.keyUnavailable }
    }
  }

  public func replace(_ previous: DirectGrant, with grant: DirectGrant, keys: Data) throws {
    try lock.withLock {
      guard previous.matches(grant), try read(previous).grant == previous else { throw DirectFailure.keyUnavailable }
      let changes = [kSecValueData as String: try data(grant, keys)]
      guard SecItemUpdate(query(previous) as CFDictionary, changes as CFDictionary) == errSecSuccess
      else { throw DirectFailure.keyUnavailable }
    }
  }

  /// Retain the authenticated denial even after restart. A late version update cannot restore the keys.
  public func revoke(_ grant: DirectGrant) throws {
    try lock.withLock {
      pendingRevocations[grant.device] = grant
      try writeMarker(grant)
    }
  }

  private func writeMarker(_ grant: DirectGrant) throws {
    let current: DirectGrant
    do { current = try stored(grant).grant } catch DirectFailure.revoked {
      pendingRevocations[grant.device] = nil
      return
    }
    let marker = try JSONEncoder().encode(Record(grant: current, keys: Data(), revoked: true))
    guard
      SecItemUpdate(query(current) as CFDictionary, [kSecValueData as String: marker] as CFDictionary)
        == errSecSuccess
    else { throw DirectFailure.keyUnavailable }
    pendingRevocations[grant.device] = nil
  }

  /// Run once after decoding the entire device list, before starting any pairing tasks.
  public func prune(keeping: Set<Data>) throws {
    try lock.withLock {
      let scope: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
        kSecAttrSynchronizable as String: false,
      ]
      var search = scope
      search[kSecReturnAttributes as String] = true
      search[kSecMatchLimit as String] = kSecMatchLimitAll
      var items: CFTypeRef?
      let status = SecItemCopyMatching(search as CFDictionary, &items)
      if status == errSecItemNotFound { return }
      guard status == errSecSuccess, let records = items as? [[String: Any]] else { throw DirectFailure.keyUnavailable }
      for record in records {
        guard let account = record[kSecAttrAccount as String] as? String, let device = try? Data(direct: account),
          !keeping.contains(device)
        else { continue }
        var item = scope
        item[kSecAttrAccount as String] = account
        let result = SecItemDelete(item as CFDictionary)
        guard result == errSecSuccess || result == errSecItemNotFound else { throw DirectFailure.keyUnavailable }
        pendingRevocations[device] = nil
      }
    }
  }

  public func delete(for grant: DirectGrant) throws {
    try lock.withLock {
      let status = SecItemDelete(query(grant) as CFDictionary)
      pendingRevocations[grant.device] = nil
      guard status == errSecSuccess || status == errSecItemNotFound else { throw DirectFailure.keyUnavailable }
    }
  }
}
