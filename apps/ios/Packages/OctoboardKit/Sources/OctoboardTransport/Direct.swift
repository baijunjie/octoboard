import CryptoKit
import Foundation

public struct DirectTarget: Sendable, Decodable {
  public let name: String, origin: String, computer: Data, expiresAt: Int64, ssh: String?
}

public struct DirectGrant: Sendable, Hashable, Codable {
  public let origin: String, computer: Data, device: Data, room: Data
  public let version: UInt16, computerMax: UInt16, clientMax: UInt16

  public func matches(_ other: Self) -> Bool {
    origin == other.origin && computer == other.computer && device == other.device && room == other.room
      && version <= other.version && computerMax <= other.computerMax && clientMax <= other.clientMax
  }

  public var valid: Bool {
    computer.count == 32 && device.count == 32 && room.count == 32 && version > 0
      && version == min(computerMax, clientMax) && origin.hasPrefix("wss://")
  }
}

public enum DirectDeviceKind: String, Sendable { case phone, tablet, computer, unknown }

public protocol DirectClient: Sendable {
  func inspect(_ uri: String) async throws -> DirectTarget
  func pair(_ uri: String, name: String, kind: DirectDeviceKind) async throws -> any DirectProvisional
  func reconnect(_ grant: DirectGrant, manualRetry: Bool) async throws -> any DirectSession
}

public protocol DirectProvisional: AnyObject, Sendable {
  var code: String { get }
  func waitForApproval() async throws -> (DirectGrant, any DirectSession)
  func cancel()
}

public protocol DirectSession: AnyObject, Sendable {
  func open() async throws -> any DirectStream
  func close() async
}

public protocol DirectKeyStore: Sendable {
  func load(for grant: DirectGrant) throws -> Data
  func save(_ keys: Data, for grant: DirectGrant) throws
  func delete(for grant: DirectGrant) throws
  func prune(keeping: Set<Data>) throws
  func revoke(_ grant: DirectGrant) throws
  func current(_ grant: DirectGrant) throws -> DirectGrant
  func replace(_ previous: DirectGrant, with grant: DirectGrant, keys: Data) throws
}

public enum DirectFailure: UInt32, Error, CaseIterable, Sendable {
  case invalid = 1, incompatible, offline, unreachable, permission, keyUnavailable, mismatch, expired,
    rejected, revoked, cancelled, closed, limit, disabled, internalError
  case spent = 100, clock, deviceChanged, duplicate

  public init(abi: UInt32) {
    self = abi <= 15 ? Self(rawValue: abi) ?? .internalError : .internalError
  }

  public var offersSSH: Bool { self == .offline || self == .unreachable }

  public var messageKey: String {
    switch self {
    case .invalid: "invalid"
    case .incompatible: "version"
    case .offline: "offline"
    case .unreachable: "timeout"
    case .permission: "permission"
    case .keyUnavailable: "keys"
    case .mismatch: "mismatch"
    case .expired: "expired"
    case .rejected: "rejected"
    case .revoked: "revoked"
    case .cancelled: "cancelled"
    case .closed: "closed"
    case .limit: "limit"
    case .disabled: "disabled"
    case .internalError: "failed"
    case .spent: "spent"
    case .clock: "clock"
    case .deviceChanged: "deviceChanged"
    case .duplicate: "duplicate"
    }
  }
}

extension Data {
  init(direct text: String) throws {
    let base = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    guard let data = Data(base64Encoded: base + String(repeating: "=", count: (4 - base.utf8.count % 4) % 4)),
      data.directString == text
    else { throw DirectFailure.invalid }
    self = data
  }

  var directString: String {
    base64EncodedString().replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  }
}

/// Only the digest survives a completed attempt. All scenes and all input methods share this writer.
public actor DirectInvitations {
  public static let shared = DirectInvitations(
    file: URL.applicationSupportDirectory.appending(path: "direct-spent.json"))
  private let file: URL
  public init(file: URL) { self.file = file }

  private func active(now: Int64) throws -> [String: Int64] {
    var entries: [String: Int64]
    do {
      entries = try JSONDecoder().decode([String: Int64].self, from: Data(contentsOf: file))
    } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
      entries = [:]
    } catch { throw DirectFailure.keyUnavailable }
    return entries.filter { $0.value > now }
  }

  func check(_ digest: String) throws {
    guard try active(now: Int64(Date().timeIntervalSince1970 * 1000))[digest] == nil else {
      throw DirectFailure.spent
    }
  }

  func spend(_ invitation: DirectInvitation, now: Int64) throws {
    try invitation.validate(now: now)
    var entries = try active(now: now)
    guard entries[invitation.digest] == nil else { throw DirectFailure.spent }
    entries[invitation.digest] = invitation.target.expiresAt + DirectInvitation.toleranceMS
    do {
      try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
      try JSONEncoder().encode(entries).write(to: file, options: [.atomic, .completeFileProtection])
    } catch { throw DirectFailure.keyUnavailable }
  }
}

public struct DirectInvitation: Sendable, CustomStringConvertible, CustomReflectable {
  public let target: DirectTarget
  public let deadline: ContinuousClock.Instant
  public var description: String { "DirectInvitation(<redacted>)" }
  public var customMirror: Mirror { Mirror(self, children: [:]) }
  fileprivate let digest: String
  private let uri: String
  private let issued: Int64
  private let client: any DirectClient
  private let ledger: DirectInvitations

  private struct Times: Decodable { let issued_at: Int64, expires_at: Int64 }

  public static let scheme = "octoboard+direct://"
  public static let maxBytes = 2048
  public static let clockTolerance = 30
  fileprivate static let toleranceMS = Int64(clockTolerance) * 1000
  public static func inspect(
    _ uri: String, client: any DirectClient, ledger: DirectInvitations = .shared,
    scanned: ContinuousClock.Instant = .now, pin: DirectGrant? = nil
  ) async throws -> Self {
    let prefix = scheme + "v1/"
    guard uri.utf8.count <= maxBytes, uri.hasPrefix(prefix) else { throw DirectFailure.invalid }
    let bytes = try Data(direct: String(uri.dropFirst(prefix.count)))
    let digest = Data(SHA256.hash(data: bytes)).directString
    // A second native inspection of a consumed link returns the generic invalid code.
    try await ledger.check(digest)
    let target: DirectTarget
    do { target = try await client.inspect(uri) } catch DirectFailure.expired {
      if let times = try? JSONDecoder().decode(Times.self, from: bytes),
        times.issued_at > Int64(Date().timeIntervalSince1970 * 1000) + DirectInvitation.toleranceMS
      {
        throw DirectFailure.clock
      }
      throw DirectFailure.expired
    }
    guard let times = try? JSONDecoder().decode(Times.self, from: bytes),
      times.issued_at > 0, times.expires_at <= 9_007_199_254_740_991,
      times.expires_at == target.expiresAt, times.expires_at > times.issued_at,
      times.expires_at - times.issued_at <= 120_000
    else { throw DirectFailure.invalid }
    if let pin, pin.computer != target.computer { throw DirectFailure.mismatch }
    let now = Int64(Date().timeIntervalSince1970 * 1000)
    let deadline = min(
      scanned + .milliseconds(times.expires_at - times.issued_at),
      ContinuousClock.now + .milliseconds(times.expires_at + DirectInvitation.toleranceMS - now))
    let invitation = Self(
      target: target, deadline: deadline, digest: digest,
      uri: uri, issued: times.issued_at, client: client, ledger: ledger)
    try invitation.validate(now: now)
    return invitation
  }

  fileprivate func validate(now: Int64) throws {
    guard now >= issued - DirectInvitation.toleranceMS else { throw DirectFailure.clock }
    guard now < target.expiresAt + DirectInvitation.toleranceMS, ContinuousClock.now < deadline else {
      throw DirectFailure.expired
    }
  }

  public func start(name: String, kind: DirectDeviceKind) async throws -> any DirectProvisional {
    try Task.checkCancellation()
    try await ledger.spend(self, now: Int64(Date().timeIntervalSince1970 * 1000))
    try Task.checkCancellation()
    try validate(now: Int64(Date().timeIntervalSince1970 * 1000))
    return try await client.pair(uri, name: name, kind: kind)
  }
}
