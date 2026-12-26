import CryptoKit
import Foundation

/// The key this installation signs its requests to the relay with. The private half stays in the Keychain of this
/// phone, so a backup restored on another phone holds none and has to be enrolled again on a new eligible connection.
public protocol InstallationKeyStore: Sendable {
  /// The private key, nil when none was made yet.
  func load() throws -> Data?
  func save(_ key: Data) throws
  func delete() throws
}

/// Why a request to the relay gave no usable answer.
public enum RelayFailure: Error, Equatable, Sendable {
  /// No answer arrived, or one that says nothing about the request: it may or may not have been carried out.
  case unanswered
  /// The relay takes no such requests for now: it is turned off, unavailable or over a limit.
  case unavailable(retryAfter: Int?)
  /// The relay holds no such binding.
  case unknownBinding
  case revoked
  case expired
  case staleGeneration
  case alreadyEnrolled
  /// Any other refusal, by its code.
  case refused(String)
}

/// Where a binding stands at the relay.
public struct RelayBinding: Equatable, Sendable {
  public var generation: Int
  /// When the binding ends unless it is refreshed.
  public var expiresAt: Date

  public init(generation: Int, expiresAt: Date) {
    self.generation = generation
    self.expiresAt = expiresAt
  }
}

/// How a revocation ended, once the relay said so.
public enum RelayRevocation: Equatable, Sendable { case revoked, expired }

/// The relay as the phone uses it.
public protocol RemoteRelay: Sendable {
  func enroll(binding: String, token: PushToken) async throws(RelayFailure) -> RelayBinding
  func refresh(binding: String, generation: Int, token: PushToken) async throws(RelayFailure) -> RelayBinding
  func generation(of binding: String) async throws(RelayFailure) -> Int
  func revoke(binding: String) async throws(RelayFailure) -> RelayRevocation
}

/// What carries a signed request: the answer, or a thrown error where none came. It must follow no redirect, which would
/// hand the push token to an address nobody approved (`RelaySession`).
public typealias RelaySend = @Sendable (URLRequest) async throws -> (body: Data, response: HTTPURLResponse)

/// The relay's requests, signed with the installation's key. Every attempt is signed anew, since the relay takes a
/// nonce once and a timestamp only for a few minutes.
public struct SignedRelay: RemoteRelay {
  static let version = "octoboard-push-v1"

  private let origin: String
  private let key: Curve25519.Signing.PrivateKey
  private let send: RelaySend
  private let now: @Sendable () -> Date
  private let nonce: @Sendable () -> Data

  public static func validOrigin(_ origin: String) -> Bool {
    guard let parts = URLComponents(string: origin), parts.scheme == "https", let host = parts.host, !host.isEmpty,
      parts.string == origin, origin == origin.lowercased(), parts.user == nil, parts.password == nil,
      parts.path.isEmpty, parts.query == nil, parts.fragment == nil, parts.port != 443,
      (parts.port.map { (1...65535).contains($0) } ?? true),
      origin == "https://" + host + (parts.port.map { ":\($0)" } ?? "")
    else { return false }
    return true
  }

  /// Nil unless `origin` is a plain lowercase `https` origin (a scheme, a host and at most a port).
  public init?(
    origin: String, key: Data, send: @escaping RelaySend, now: @escaping @Sendable () -> Date = { .now },
    nonce: @escaping @Sendable () -> Data = { Data((0..<16).map { _ in UInt8.random(in: .min ... .max) }) }
  ) {
    guard Self.validOrigin(origin),
      let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: key)
    else { return nil }
    self.origin = origin
    self.key = key
    self.send = send
    self.now = now
    self.nonce = nonce
  }

  public static func makeKey() -> Data { Curve25519.Signing.PrivateKey().rawRepresentation }

  /// The installation's public key as the daemon passes it on when it pairs the phone.
  public static func publicKey(of key: Data) -> String? {
    (try? Curve25519.Signing.PrivateKey(rawRepresentation: key))?.publicKey.rawRepresentation.base64URL
  }

  public func enroll(binding: String, token: PushToken) async throws(RelayFailure) -> RelayBinding {
    try await bind("/v1/enroll", binding: binding, minimum: 1, Enroll(binding: binding, deviceToken: token.hex))
  }

  public func refresh(binding: String, generation: Int, token: PushToken) async throws(RelayFailure) -> RelayBinding {
    try await bind(
      "/v1/refresh", binding: binding, minimum: generation,
      Refresh(binding: binding, generation: generation, deviceToken: token.hex))
  }

  public func generation(of binding: String) async throws(RelayFailure) -> Int {
    let status: Status = try await post("/v1/status", Named(binding: binding))
    switch status.state {
    case "revoked": throw .revoked
    case "expired": throw .expired
    default: return status.generation
    }
  }

  public func revoke(binding: String) async throws(RelayFailure) -> RelayRevocation {
    let answer: Revoked = try await post("/v1/revoke", Named(binding: binding))
    switch answer.state {
    case "revoked": return .revoked
    case "expired": return .expired
    default: throw .unanswered
    }
  }

  private func bind(_ path: String, binding: String, minimum: Int, _ body: some Encodable) async throws(RelayFailure)
    -> RelayBinding
  {
    let answer: Bound = try await post(path, body)
    guard answer.binding == binding, answer.generation >= max(1, minimum),
      UInt32(exactly: answer.generation) != nil, (1...253_402_300_799).contains(answer.expiresAt)
    else { throw .unanswered }
    return RelayBinding(
      generation: answer.generation, expiresAt: Date(timeIntervalSince1970: TimeInterval(answer.expiresAt)))
  }

  private func post<Answer: Decodable>(_ path: String, _ body: some Encodable) async throws(RelayFailure) -> Answer {
    let answer: (body: Data, response: HTTPURLResponse)
    do {
      let request = try request(path, body)
      answer = try await send(request)
      // An answer from another address, or one that points to it, is not the service's.
      guard answer.response.url == request.url, !(300..<400).contains(answer.response.statusCode) else {
        throw RelayFailure.unanswered
      }
    } catch { throw .unanswered }
    guard answer.response.statusCode == 200 else { throw Self.failure(answer.response.statusCode, answer.body) }
    guard let decoded = try? Self.decoder.decode(Answer.self, from: answer.body) else { throw .unanswered }
    return decoded
  }

  func request(_ path: String, _ body: some Encodable) throws -> URLRequest {
    guard let url = URL(string: origin + path) else { throw RelayFailure.unanswered }
    let content = try Self.encoder.encode(body)
    let timestamp = String(Int(now().timeIntervalSince1970))
    let nonce = nonce().base64URL
    let signed = [Self.version, origin, path, timestamp, nonce, Data(SHA256.hash(data: content)).base64URL]
      .joined(separator: "\n")
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData)
    request.httpMethod = "POST"
    request.httpBody = content
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue(key.publicKey.rawRepresentation.base64URL, forHTTPHeaderField: "Octoboard-Key")
    request.setValue(timestamp, forHTTPHeaderField: "Octoboard-Timestamp")
    request.setValue(nonce, forHTTPHeaderField: "Octoboard-Nonce")
    request.setValue(
      try key.signature(for: Data(signed.utf8)).base64URL, forHTTPHeaderField: "Octoboard-Signature")
    return request
  }

  static func failure(_ status: Int, _ body: Data) -> RelayFailure {
    let refusal = try? decoder.decode(Refusal.self, from: body)
    switch refusal?.error {
    case "unknown_binding": return .unknownBinding
    case "revoked": return .revoked
    case "expired": return .expired
    case "stale_generation": return .staleGeneration
    case "already_enrolled": return .alreadyEnrolled
    case "rate_limited", "disabled", "unavailable": return .unavailable(retryAfter: refusal?.retryAfter)
    case "stale_timestamp": return .refused("stale_timestamp")
    case .some: return .refused("unknown")
    case nil: return status == 429 || status >= 500 ? .unavailable(retryAfter: nil) : .unanswered
    }
  }

  private static var encoder: JSONEncoder {
    let encoder = JSONEncoder()
    encoder.keyEncodingStrategy = .convertToSnakeCase
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return encoder
  }

  private static var decoder: JSONDecoder {
    let decoder = JSONDecoder()
    decoder.keyDecodingStrategy = .convertFromSnakeCase
    return decoder
  }

  struct Named: Encodable { var binding: String }
  private struct Enroll: Encodable { var binding: String, deviceToken: String }
  private struct Refresh: Encodable { var binding: String, generation: Int, deviceToken: String }
  private struct Bound: Decodable { var binding: String, generation: Int, expiresAt: Int }
  private struct Status: Decodable { var state: String, generation: Int }
  private struct Revoked: Decodable { var state: String }
  private struct Refusal: Decodable { var error: String, retryAfter: Int? }
}

extension PushToken {
  var hex: String { bytes.map { String(format: "%02x", $0) }.joined() }
}

extension Data {
  /// Base64 for URLs, without padding.
  var base64URL: String {
    base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }
}
