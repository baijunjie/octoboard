import Foundation
import OctoboardTestSupport
import Testing

@testable import OctoboardTransport

private let pin = DirectGrant(
  origin: "wss://direct.example.org", computer: Data(repeating: 1, count: 32),
  device: Data(repeating: 2, count: 32), room: Data(repeating: 3, count: 32), version: 1, computerMax: 1, clientMax: 1)

private actor FakeClient: DirectClient {
  let failure: DirectFailure
  let expiry = Int64(Date().timeIntervalSince1970 * 1000) + 100_000
  var attempts = 0
  var manualAttempts: [Int] = []
  let ledger: URL?
  init(_ failure: DirectFailure, ledger: URL? = nil) { self.failure = failure; self.ledger = ledger }
  func inspect(_ uri: String) async throws -> DirectTarget {
    DirectTarget(name: "Studio", origin: pin.origin, computer: pin.computer, expiresAt: expiry, ssh: nil)
  }
  func pair(_ uri: String, name: String, kind: DirectDeviceKind) async throws -> any DirectProvisional {
    if let ledger {
      let entries = try JSONDecoder().decode([String: Int64].self, from: Data(contentsOf: ledger))
      #expect(entries.count == 1)
    }
    attempts += 1
    throw failure
  }
  func reconnect(_ grant: DirectGrant, manualRetry: Bool) async throws -> any DirectSession {
    attempts += 1
    if manualRetry { manualAttempts.append(attempts) }
    throw failure
  }
}

@Suite(.timeLimit(.minutes(1))) struct DirectTests {
  @Test func oldDevicesKeepSSHAndNewRoutesRoundTrip() throws {
    let old = Data(
      #"{"id":"saved","name":"Studio","host":"example.org","user":"alex","port":2222,"authentication":"password","fingerprint":"SHA256:old"}"#
        .utf8)
    var device = try JSONDecoder().decode(Device.self, from: old)
    #expect(device.direct == nil && device.hasSSH)
    device.direct = pin
    let restored = try JSONDecoder().decode(Device.self, from: JSONEncoder().encode(device))
    #expect(restored == device)
    #expect(restored.fingerprint == "SHA256:old")
    #expect(restored.port == 2222)
  }

  @Test func aFailedAttemptSurvivesRestart() async throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: file) }
    let client = FakeClient(.offline, ledger: file)
    let raw = try JSONEncoder().encode(["issued_at": client.expiry - 120_000, "expires_at": client.expiry])
    let link = "octoboard+direct://v1/" + raw.directString
    let invitation = try await DirectInvitation.inspect(link, client: client, ledger: DirectInvitations(file: file))
    #expect(!String(reflecting: invitation).contains(link))
    await #expect(throws: DirectFailure.offline) { _ = try await invitation.start(name: "Phone", kind: .phone) }
    await #expect(throws: DirectFailure.spent) {
      _ = try await DirectInvitation.inspect(link, client: client, ledger: DirectInvitations(file: file))
    }
    #expect(await client.attempts == 1)
    #expect(try !String(contentsOf: file, encoding: .utf8).contains(link))
  }

  @Test(arguments: [DirectFailure.cancelled, .closed, .revoked, .internalError])
  func failedReadsAreTerminal(_ failure: DirectFailure) async throws {
    let (events, sink) = AsyncStream<String>.makeStream()
    let reader = DirectReader(
      read: {
        sink.yield("read")
        throw failure
      }, close: { sink.yield("close") })
    await #expect(throws: failure) { _ = try await reader.next() }
    #expect(try await reader.next() == nil)
    sink.finish()
    var recorded: [String] = []
    for await event in events { recorded.append(event) }
    #expect(recorded == ["read", "close"])
  }

  @Test func manualDialDoesNotConsumeTheScheduledRetry() async throws {
    let clock = ManualTime()
    let client = FakeClient(.offline)
    var device = Device(user: "", host: "")
    device.direct = pin
    var environment = ManagedDaemonLink.Environment(
      connector: ScriptedConnector { _, _ in throw CancellationError() }, keys: MemoryKeys(),
      keyMaker: FakeKeyMaker(), prompter: ScriptedPrompter(), deviceName: "Phone", appName: "App",
      deviceChanged: { _, _ in })
    environment.sleep = { await clock.sleep($0) }
    environment.directClient = client
    let link = ManagedDaemonLink(device: device, environment: environment)
    defer { link.disconnect() }
    link.connect()
    await eventually { clock.sleeping == 1 }
    link.retry()
    await eventually { await client.attempts == 2 && clock.sleeping == 1 }
    let start = clock.now
    for _ in 0..<4 { await clock.fireNext() }
    _ = try await reach(link) { $0 == .stopped(.direct(.offline)) }
    #expect(await client.attempts == 6)
    #expect(await client.manualAttempts == [2])
    link.retry()
    await eventually { await client.attempts == 7 && clock.sleeping == 1 }
    #expect(await client.manualAttempts == [2, 7])
    #expect(clock.now - start >= .seconds(60))
  }

  @Test func onlyReachabilityOffersSSH() {
    #expect((UInt32(0)...100).filter { DirectFailure(abi: $0).offersSSH } == [3, 4])
    #expect(DirectFailure(abi: .max) == .internalError)
  }

  @Test(arguments: [
    DirectFailure.offline, .unreachable, .mismatch, .revoked, .incompatible, .permission, .keyUnavailable,
  ])
  func finiteRetriesNeverDialSSH(_ error: DirectFailure) async throws {
    let connector = ScriptedConnector { _, _ in throw CancellationError() }
    let client = FakeClient(error)
    var device = Device(user: "alex", host: "studio.local")
    device.direct = pin
    var environment = ManagedDaemonLink.Environment(
      connector: connector, keys: MemoryKeys(),
      keyMaker: FakeKeyMaker(), prompter: ScriptedPrompter(), deviceName: "Phone", appName: "App",
      deviceChanged: { _, _ in })
    environment.sleep = { delay in #expect(delay > .zero && delay <= .seconds(60)) }
    environment.directClient = client
    let link = ManagedDaemonLink(device: device, environment: environment)
    link.connect()
    _ = try await reach(link) { $0 == .stopped(.direct(error)) }
    #expect(await client.attempts == (error.offersSSH ? 5 : 1))
    await link.networkChanged()
    if error.offersSSH {
      await eventually { await client.attempts == 10 }
      _ = try await reach(link) { $0 == .stopped(.direct(error)) }
    }
    await link.suspendDirect(true, revision: 1)
    await link.suspendDirect(false, revision: 2)
    _ = try await reach(link) { $0 == .stopped(.direct(error)) }
    #expect(await client.attempts == (error.offersSSH ? 15 : 1))
    #expect(await client.manualAttempts.isEmpty)
    #expect(connector.attempts.isEmpty)
  }
}

private actor LiveFixture: DirectClient, DirectSession, DirectProvisional {
  nonisolated let code = "004567"
  var channels: [ScriptedChannel] = []
  var redials = 0
  func inspect(_ uri: String) async throws -> DirectTarget {
    DirectTarget(name: "Studio", origin: pin.origin, computer: pin.computer, expiresAt: 0, ssh: nil)
  }
  func pair(_ uri: String, name: String, kind: DirectDeviceKind) async throws -> any DirectProvisional { self }
  func waitForApproval() async throws -> (DirectGrant, any DirectSession) { (pin, self) }
  nonisolated func cancel() {}
  func reconnect(_ grant: DirectGrant, manualRetry: Bool) async throws -> any DirectSession {
    #expect(grant == pin)
    redials += 1
    return self
  }
  func open() async throws -> any DirectStream {
    let channel = ScriptedChannel(acceptedKey: nil, frames: [hello])
    channels.append(channel)
    return channel
  }
  func close() async {}
}

extension DirectTests {
  @Test(arguments: [true, false])
  func approvedSessionIsUsedOnceAndForegroundRedials(compatible: Bool) async throws {
    let fixture = LiveFixture()
    let connector = ScriptedConnector { _, _ in throw CancellationError() }
    var env = ManagedDaemonLink.Environment(
      connector: connector, keys: MemoryKeys(), keyMaker: FakeKeyMaker(),
      prompter: ScriptedPrompter(), deviceName: "Phone", appName: "App", deviceChanged: { _, _ in })
    env.directClient = fixture
    if !compatible { env.appGeneration += 1 }
    let provisional = try await fixture.pair("test", name: "Phone", kind: .phone)
    #expect(provisional.code == "004567")
    let (grant, session) = try await provisional.waitForApproval()
    var device = Device(name: "Studio", user: "", host: "")
    device.direct = grant
    let link = ManagedDaemonLink(device: device, environment: env, approved: session)
    defer { link.disconnect() }
    link.connect()
    if !compatible {
      _ = try await reach(link) { $0 == .stopped(.direct(.incompatible)) }
      #expect(await fixture.redials == 0)
      return
    }
    _ = try await reach(link, isConnected)
    #expect(await fixture.redials == 0)
    await link.suspendDirect(true, revision: 2)
    await link.suspendDirect(false, revision: 1)
    #expect(await link.state == .disconnected)
    #expect(await link.loopbackState == .connecting)
    await link.suspendDirect(false, revision: 3)
    _ = try await reach(link, isConnected)
    #expect(await fixture.redials == 1)
    #expect(await fixture.channels.count == 2)
    #expect(connector.attempts.isEmpty)
    link.disconnect()
    _ = try await reach(link) { $0 == .disconnected }
    #expect(await link.loopbackState == .disconnected)
  }

  @Test func oldScanCannotStartEvenWithValidWallClock() async throws {
    let client = FakeClient(.offline)
    let raw = try JSONEncoder().encode(["issued_at": client.expiry - 120_000, "expires_at": client.expiry])
    let link = "octoboard+direct://v1/" + raw.directString
    await #expect(throws: DirectFailure.expired) {
      _ = try await DirectInvitation.inspect(
        link, client: client, ledger: DirectInvitations(file: .temporaryDirectory.appending(path: UUID().uuidString)),
        scanned: .now - .seconds(121))
    }
    #expect(await client.attempts == 0)
  }
}

#if os(iOS) && targetEnvironment(simulator)
  import CryptoKit

  extension DirectTests {
    private func signedLink(now: Int64, name: String = "Studio") throws -> String {
      let computer = Curve25519.Signing.PrivateKey()
      let admission = Curve25519.Signing.PrivateKey()
      let room = Curve25519.Signing.PrivateKey()
      var fields: [String: Any] = [
        "v": 1, "name": name, "issued_at": now, "expires_at": now + 120_000,
        "computer": computer.publicKey.rawRepresentation.directString, "origin": pin.origin,
        "room": room.publicKey.rawRepresentation.directString,
        "admission_seed": admission.rawRepresentation.directString,
        "secret": Data(repeating: 7, count: 32).directString, "ssh": NSNull(),
      ]
      func json() throws -> Data {
        try JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys, .withoutEscapingSlashes])
      }
      let frame = Data("octoboard-direct/v1/invitation\0".utf8)
      fields["signature"] = try computer.signature(for: frame + json()).directString
      return try "octoboard+direct://v1/" + json().directString
    }

    @Test func nativeOfflineInspection() async throws {
      let bridge = try #require(DirectBridge.available)
      let now = Int64(Date().timeIntervalSince1970 * 1000)
      let link = try signedLink(now: now)
      let target = try await bridge.inspect(link)
      #expect(target.name == "Studio")
      #expect(target.expiresAt == now + 120_000)
      #expect(target.origin == pin.origin)
      #expect(target.ssh == nil)
      let ledger = DirectInvitations(file: .temporaryDirectory.appending(path: UUID().uuidString))
      let future = try signedLink(now: now + 90_000)
      await #expect(throws: DirectFailure.clock) {
        _ = try await DirectInvitation.inspect(future, client: bridge, ledger: ledger)
      }
      await #expect(throws: DirectFailure.mismatch) {
        _ = try await DirectInvitation.inspect(link, client: bridge, ledger: ledger, pin: pin)
      }
    }
  }
#endif
