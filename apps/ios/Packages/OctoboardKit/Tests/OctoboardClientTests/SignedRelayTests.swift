import CryptoKit
import Foundation
import Testing

@testable import OctoboardClient

@Suite struct SignedRelayTests {
  /// The requests of the shared contract that a phone signs, with the key made of 32 bytes of 2. A signature may be
  /// randomized, so what it covers is compared rather than its bytes.
  struct Vector: Sendable {
    var path: String
    var nonce: UInt8
    var body: String
    var digest: String
    var signature: String
  }

  static let publicKey = "gTl3Dqh9F19Wo1Rmw0x-zMuNipG07jeiXfYPW4_Js5Q"
  static let origin = "https://push.example.test"
  static let zeros = String(repeating: "0", count: 64)
  static let vectors = [
    Vector(
      path: "/v1/enroll", nonce: 2, body: #"{"binding":"test-binding-0001","device_token":"\#(zeros)"}"#,
      digest: "_vhb4hl57P2RLzV0eKwPmeiEGRuQH-vVsr9Mt3JTK2o",
      signature: "oFo-KoeeWS7oM3SxZrrvkAkIjCakSmlIg2hWiU4dLGB-pLPLgPb2nPJvhODQpbIEkiFLkZJfLNnbBulNmV8xAw"),
    Vector(
      path: "/v1/revoke", nonce: 9, body: #"{"binding":"test-binding-0001"}"#,
      digest: "sRfoIsxxufDLXGM5Dy0Os7DwB6cnTTxTPZFc53df9ns",
      signature: "7d4Kyoy3LLNSm0sTjse3L5itWgS1kAEfQrFR_E2hu-IEYNK6w9mgojr-TMgJFvkS1Djv4e-gdq2crP9dAa4NDg"),
  ]

  private func relay(
    nonce: UInt8 = 2, origin: String = SignedRelayTests.origin,
    send: @escaping RelaySend = { _ in throw URLError(.notConnectedToInternet) }
  ) -> SignedRelay? {
    SignedRelay(
      origin: origin, key: Data(repeating: 2, count: 32), send: send,
      now: { Date(timeIntervalSince1970: 1_800_000_000) }, nonce: { Data(repeating: nonce, count: 16) })
  }

  private static func answer(_ request: URLRequest, _ status: Int, _ body: String, url: String? = nil)
    -> (body: Data, response: HTTPURLResponse)
  {
    let url = url.flatMap(URL.init(string:)) ?? request.url!
    return (Data(body.utf8), HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!)
  }

  @Test(arguments: SignedRelayTests.vectors) func requestsAreSignedAsTheContractSays(vector: Vector) async throws {
    let requests = Requests()
    let relay = try #require(
      relay(nonce: vector.nonce) { request in
        await requests.add(request)
        throw URLError(.timedOut)
      })
    let token = PushToken(Data(count: 32))
    if vector.path == "/v1/enroll" {
      _ = try? await relay.enroll(binding: "test-binding-0001", token: token)
    } else {
      _ = try? await relay.revoke(binding: "test-binding-0001")
    }
    let request = try #require(await requests.all.first)
    #expect(request.url?.absoluteString == Self.origin + vector.path)
    #expect(request.httpMethod == "POST")
    #expect(request.httpBody.map { String(decoding: $0, as: UTF8.self) } == vector.body)
    #expect(request.value(forHTTPHeaderField: "Octoboard-Key") == Self.publicKey)
    #expect(request.value(forHTTPHeaderField: "Octoboard-Timestamp") == "1800000000")
    let nonce = Data(repeating: vector.nonce, count: 16).base64URL
    #expect(request.value(forHTTPHeaderField: "Octoboard-Nonce") == nonce)

    let signed = Data(
      ["octoboard-push-v1", Self.origin, vector.path, "1800000000", nonce, vector.digest].joined(separator: "\n").utf8)
    let key = try Curve25519.Signing.PrivateKey(rawRepresentation: Data(repeating: 2, count: 32)).publicKey
    let signature = try #require(request.value(forHTTPHeaderField: "Octoboard-Signature").flatMap(Self.decoded))
    #expect(key.isValidSignature(signature, for: signed))
    #expect(key.isValidSignature(try #require(Self.decoded(vector.signature)), for: signed))
  }

  @Test(arguments: [
    #"{"binding":"other","generation":1,"expires_at":1800003600}"#,
    #"{"binding":"b","generation":1,"expires_at":9223372036854775807}"#,
    #"{"binding":"b","generation":0,"expires_at":1800003600}"#,
  ])
  func wrongRecipientOrInvalidTermIsNotAnEnrollment(body: String) async throws {
    let relay = try #require(relay { Self.answer($0, 200, body) })
    await #expect(throws: RelayFailure.unanswered) {
      try await relay.enroll(binding: "b", token: PushToken(Data(count: 32)))
    }
  }

  @Test func aRefreshNamesItsGeneration() async throws {
    let requests = Requests()
    let relay = try #require(
      relay(nonce: 3) { request in
        await requests.add(request)
        return Self.answer(request, 200, #"{"binding":"test-binding-0001","generation":2,"expires_at":1800003600}"#)
      })
    let state = try await relay.refresh(binding: "test-binding-0001", generation: 1, token: PushToken(Data(count: 32)))
    #expect(state == RelayBinding(generation: 2, expiresAt: Date(timeIntervalSince1970: 1_800_003_600)))
    // The order of the members is the sender's: the signature covers the bytes sent.
    let body = try #require(await requests.all.first?.httpBody)
    let sent = try #require(try JSONSerialization.jsonObject(with: body) as? NSDictionary)
    #expect(sent == ["binding": "test-binding-0001", "generation": 1, "device_token": Self.zeros] as NSDictionary)
  }

  @Test(arguments: [
    "http://push.example.test", "https://push.example.test/", "https://push.example.test/v1", "https://",
    "https://user@push.example.test", "https://push.example.test?x=1", "https://push.example.test#x",
    "https://push.example.test:443", "https://push.example.test:0", "https://push.example.test:65536",
    "https://Push.example.test", "push.example.test", "",
  ])
  func onlyAPlainOriginIsUsed(origin: String) {
    #expect(relay(origin: origin) == nil)
  }

  @Test(
    arguments: [
      (404, #"{"error":"unknown_binding"}"#, RelayFailure.unknownBinding),
      (410, #"{"error":"revoked"}"#, .revoked), (410, #"{"error":"expired"}"#, .expired),
      (409, #"{"error":"stale_generation"}"#, .staleGeneration),
      (409, #"{"error":"already_enrolled"}"#, .alreadyEnrolled),
      (400, #"{"error":"private-value"}"#, .refused("unknown")),
      (401, #"{"error":"stale_timestamp"}"#, .refused("stale_timestamp")),
      (429, #"{"error":"rate_limited","retry_after":60}"#, .unavailable(retryAfter: 60)),
      (503, "gateway", .unavailable(retryAfter: nil)), (404, "gateway", .unanswered), (200, "gateway", .unanswered),
      // A redirect says nothing about the binding, whatever comes with it.
      (307, #"{"error":"unknown_binding"}"#, .unanswered), (302, #"{"state":"revoked"}"#, .unanswered),
    ] as [(Int, String, RelayFailure)])
  func refusalsAreToldApart(status: Int, body: String, failure: RelayFailure) async throws {
    let relay = try #require(relay { Self.answer($0, status, body) })
    await #expect(throws: failure) { try await relay.revoke(binding: "b") }
  }

  @Test func anAnswerFromAnotherAddressIsNotTheServices() async throws {
    let relay = try #require(
      relay {
        Self.answer($0, 200, #"{"state":"revoked"}"#, url: "https://evil.example.test/v1/revoke")
      })
    await #expect(throws: RelayFailure.unanswered) { try await relay.revoke(binding: "b") }
  }

  @Test func theSessionFollowsNoRedirect() async throws {
    let session = RelaySession()
    let from = try #require(URL(string: Self.origin + "/v1/enroll"))
    let to = try #require(URL(string: "https://evil.example.test/v1/enroll"))
    // Never resumed, so nothing is sent.
    let task = URLSession.shared.dataTask(with: from)
    defer { task.cancel() }
    let response = try #require(
      HTTPURLResponse(url: from, statusCode: 307, httpVersion: nil, headerFields: ["Location": to.absoluteString]))
    let next = await withCheckedContinuation { answer in
      session.urlSession(
        .shared, task: task, willPerformHTTPRedirection: response, newRequest: URLRequest(url: to)
      ) { answer.resume(returning: $0) }
    }
    #expect(next == nil)
  }

  private static func decoded(_ text: String) -> Data? {
    let base64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    return Data(base64Encoded: base64 + String(repeating: "=", count: (4 - base64.count % 4) % 4))
  }

  private actor Requests {
    private(set) var all: [URLRequest] = []
    func add(_ request: URLRequest) { all.append(request) }
  }
}
