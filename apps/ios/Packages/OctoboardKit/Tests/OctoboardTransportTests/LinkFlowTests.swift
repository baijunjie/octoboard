import CryptoKit
import Foundation
import OctoboardProtocol
import OctoboardTestSupport
import Testing

@testable import OctoboardTransport

// MARK: - A scripted machine and daemon

/// The daemon side of one `octoboardd proxy` run: answers the WebSocket handshake (or refuses the key), then sends
/// `frames` as text frames.
final class ScriptedChannel: DirectStream, @unchecked Sendable {
  func finishWriting() async throws {}
  let incoming: AsyncThrowingStream<Data, any Error>
  private let continuation: AsyncThrowingStream<Data, any Error>.Continuation
  private let acceptedKey: String?
  private let frames: [String]
  /// Never answers the handshake: a proxy that started but does not answer.
  private let silent: Bool
  private let lock = NSLock()
  private var handshaken = false
  private(set) var written: [Data] = []
  private(set) var closed = false

  init(acceptedKey: String?, frames: [String], silent: Bool = false) {
    self.acceptedKey = acceptedKey
    self.frames = frames
    self.silent = silent
    (incoming, continuation) = AsyncThrowingStream.makeStream()
  }

  func write(_ data: Data) async throws {
    let first = lock.withLock { () -> Bool in
      written.append(data)
      defer { handshaken = true }
      return !handshaken
    }
    guard first, !silent, let request = String(data: data, encoding: .utf8) else { return }
    #expect(request.contains("Host: 127.0.0.1\r\n"))
    #expect(!request.lowercased().contains("origin:"))
    if acceptedKey == nil { #expect(!request.contains("key=")) }
    if let acceptedKey, !request.contains("key=\(acceptedKey)") {
      continuation.yield(Data("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n".utf8))
      continuation.finish()
      return
    }
    let key = request.components(separatedBy: "\r\n").first { $0.hasPrefix("Sec-WebSocket-Key: ") }?.dropFirst(19) ?? ""
    let accept = Data(Insecure.SHA1.hash(data: Data((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").utf8)))
      .base64EncodedString()
    var reply = Data(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: \(accept)\r\n\r\n"
        .utf8)
    for frame in frames { reply.append(serverFrame(frame)) }
    continuation.yield(reply)
  }

  func close() async {
    lock.withLock { closed = true }
    continuation.finish()
  }

  /// Ends the connection as a drop would.
  func drop() { continuation.finish(throwing: URLError(.networkConnectionLost)) }
}

/// An unmasked text frame, as a server sends one.
func serverFrame(_ text: String) -> Data {
  let payload = Data(text.utf8)
  var frame = Data([0x81])
  if payload.count < 126 {
    frame.append(UInt8(payload.count))
  } else {
    frame.append(126)
    frame.append(contentsOf: [UInt8(payload.count >> 8), UInt8(payload.count & 0xFF)])
  }
  frame.append(payload)
  return frame
}

/// A signed-in machine whose commands are answered by `answer`.
final class ScriptedHost: RemoteHost, @unchecked Sendable {
  let fingerprint: String
  private let answer: @Sendable (String) -> CommandResult
  private let channel: @Sendable (String) -> ScriptedChannel
  private let lock = NSLock()
  private(set) var commands: [String] = []
  private(set) var opened: [ScriptedChannel] = []
  var connected = true
  /// Awaited before a command is answered or a channel opened: a test holds a step there with a `Gate`.
  var gate: (@Sendable (String) async -> Void)?
  /// What running a command fails with, after its gate: a connection that is half-open still counts as connected.
  var failure: (@Sendable (String) -> (any Error)?)?
  /// Answers a connection to a port of the machine's loopback; without it nothing listens on any.
  var loopback: (@Sendable (LoopbackHost, Int) async throws -> any LoopbackChannel)?

  init(
    fingerprint: String, answer: @escaping @Sendable (String) -> CommandResult,
    channel: @escaping @Sendable (String) -> ScriptedChannel
  ) {
    self.fingerprint = fingerprint
    self.answer = answer
    self.channel = channel
  }

  var isConnected: Bool { get async { lock.withLock { connected } } }

  /// As an SSH host's: a command is not sent from a cancelled task.
  func run(_ command: String, timeout: Duration) async throws -> CommandResult {
    try Task.checkCancellation()
    lock.withLock { commands.append(command) }
    await gate?(command)
    if let failure = failure?(command) { throw failure }
    return answer(command)
  }

  func open(_ command: String) async throws -> any ByteChannel {
    try Task.checkCancellation()
    await gate?(command)
    let made = channel(command)
    lock.withLock {
      commands.append(command)
      opened.append(made)
    }
    return made
  }

  func openLoopback(_ host: LoopbackHost, port: Int) async throws -> any LoopbackChannel {
    guard let loopback else { throw LoopbackFailure.nothingListening }
    return try await loopback(host, port)
  }

  func close() async { lock.withLock { connected = false } }
}

final class ScriptedConnector: RemoteHostConnector, @unchecked Sendable {
  private let lock = NSLock()
  private var made: [(device: Device, credential: Credential, hostKey: HostKeyPolicy)] = []
  /// The attempts so far, in order. The link connects on its own task while a test reads them.
  var attempts: [(Credential, HostKeyPolicy)] { lock.withLock { made.map { ($0.credential, $0.hostKey) } } }
  /// The device each attempt was made to, in order.
  var targets: [Device] { lock.withLock { made.map(\.device) } }
  var result: @Sendable (Credential, HostKeyPolicy) throws -> any RemoteHost

  init(result: @escaping @Sendable (Credential, HostKeyPolicy) throws -> any RemoteHost) {
    self.result = result
  }

  /// What each attempt sent past the key exchange: none for one stopped there.
  private var sent: [Credential] = []

  /// Answers as an SSH connector does: under `confirmFirst` the host's key stops the attempt before the credential is
  /// sent, and a host that refuses the sign-in has received the credential it refuses.
  func connect(to device: Device, credential: Credential, hostKey: HostKeyPolicy) async throws -> any RemoteHost {
    lock.withLock { made.append((device, credential, hostKey)) }
    let host: any RemoteHost
    do {
      host = try result(credential, hostKey)
    } catch ConnectError.authenticationFailed(let detail) {
      if case .pinned = hostKey { lock.withLock { sent.append(credential) } }
      throw ConnectError.authenticationFailed(detail)
    }
    if case .confirmFirst = hostKey { throw ConnectError.hostKeyUnknown(host.fingerprint) }
    lock.withLock { sent.append(credential) }
    return host
  }

  /// The credentials the host received.
  var credentials: [String] {
    lock.withLock {
      sent.map {
        switch $0 {
        case .password(let password): "password:\(password)"
        case .deviceKey: "deviceKey"
        case .privateKeyText(let text, _): "privateKeyText:\(text)"
        }
      }
    }
  }
}

final class MemoryKeys: DeviceKeyStore, @unchecked Sendable {
  private let lock = NSLock()
  private var keys: [Device.ID: Data] = [:]
  func key(for device: Device.ID) throws -> Data? { lock.withLock { keys[device] } }
  func save(_ key: Data, for device: Device.ID) throws { lock.withLock { keys[device] = key } }
  func delete(for device: Device.ID) throws { _ = lock.withLock { keys.removeValue(forKey: device) } }
  func storedDevices() throws -> [Device.ID] { lock.withLock { Array(keys.keys) } }
}

struct FakeKeyMaker: DeviceKeyMaker {
  func makeKey() -> Data { Data(repeating: 7, count: 32) }
  func publicKey(of key: Data) throws -> String { "ssh-ed25519 PUBLICKEY" }
}

final class ScriptedPrompter: LinkPrompter, @unchecked Sendable {
  private let lock = NSLock()
  var passwordAnswer: String? = "secret"
  var confirms = true
  var startsDaemon = true
  var addsKey = true
  /// The answer to the device key's question; nil for none (the question cancelled).
  var keyAnswer: DeviceKeyAnswer?? = nil
  /// Awaited before the device key's question is answered.
  var beforeKeyAnswer: (@Sendable () async -> Void)?
  var keyTextAnswer: PrivateKeyText? = PrivateKeyText(key: "KEY")
  private(set) var asked: [String] = []
  /// The devices the password and the private key were asked for, in order.
  private(set) var secretDevices: [Device] = []

  func password(for device: Device) async -> String? {
    lock.withLock {
      asked.append("password")
      secretDevices.append(device)
      return passwordAnswer
    }
  }

  func privateKeyText(for device: Device) async -> PrivateKeyText? {
    lock.withLock {
      asked.append("privateKeyText")
      secretDevices.append(device)
      return keyTextAnswer
    }
  }

  func confirmHostKey(fingerprint: String, for device: Device) async -> Bool {
    lock.withLock {
      asked.append("hostKey:\(fingerprint)")
      return confirms
    }
  }

  func offerToStartDaemon(on device: Device) async -> Bool {
    lock.withLock {
      asked.append("start")
      return startsDaemon
    }
  }

  func offerDeviceKey(file: String, mark: String, for device: Device) async -> DeviceKeyAnswer? {
    lock.withLock { asked.append("deviceKey:\(file):\(mark)") }
    await beforeKeyAnswer?()
    return lock.withLock { keyAnswer ?? (addsKey ? .add : .decline) }
  }
}

/// Holds whoever waits on it until the test opens it.
final class Gate: @unchecked Sendable {
  private let lock = NSLock()
  private var opened = false
  private var waiters: [CheckedContinuation<Void, Never>] = []

  /// Whether someone waits on the gate.
  var isWaiting: Bool { lock.withLock { !waiters.isEmpty } }

  func wait() async {
    await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
      let pass = lock.withLock { () -> Bool in
        if opened { return true }
        waiters.append(continuation)
        return false
      }
      if pass { continuation.resume() }
    }
  }

  func open() {
    let waiting = lock.withLock { () -> [CheckedContinuation<Void, Never>] in
      opened = true
      defer { waiters = [] }
      return waiters
    }
    for waiter in waiting { waiter.resume() }
  }
}

final class Changes: @unchecked Sendable {
  private let lock = NSLock()
  private(set) var devices: [Device] = []
  func record(_ device: Device) { lock.withLock { devices.append(device) } }
  var last: Device? { lock.withLock { devices.last } }
}

let ownerKey = String(repeating: "a1", count: 32)
let hello = #"{"type":"hello","generation":\#(ProtocolGeneration.current),"daemon_version":"0.1.0-beta.7"}"#
/// An event that is not the snapshot.
let sessionDeleted = #"{"type":"session_deleted","session":"s-1"}"#
/// A snapshot of this protocol generation (`OctoboardProtocolTests/Fixtures`).
let snapshot: String = {
  let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
    .appendingPathComponent("OctoboardProtocolTests/Fixtures/control-output/snapshot.json")
  return (try? String(contentsOf: file, encoding: .utf8)) ?? ""
}()

func address(key: String = ownerKey, generation: Int = ProtocolGeneration.current) -> CommandResult {
  CommandResult(
    status: 0, stdout: #"{"owner_key":"\#(key)","generation":\#(generation),"daemon_version":"0.1.0-beta.7"}"#,
    stderr: "")
}

/// Waits until the link reaches a state `matching` accepts. It waits on the state itself, with no clock: a link that
/// never gets there is ended by the suite's `timeLimit`.
func reach(_ link: ManagedDaemonLink, _ matching: @escaping @Sendable (LinkState) -> Bool) async throws -> LinkState {
  for await state in link.states() where matching(state) { return state }
  Issue.record("the link did not reach the state; it is \(await link.state)")
  throw CancellationError()
}

/// Waits until `states`, a stream already registered with the link (its first state has been read), shows the link
/// connected again: it has to leave the connected state it started in first, so a state read just after the drop is not
/// mistaken for the new one.
func reconnected(_ states: inout AsyncStream<LinkState>.AsyncIterator) async throws {
  var dropped = false
  while let state = await states.next() {
    if isConnected(state) {
      if dropped { return }
    } else {
      dropped = true
    }
  }
  Issue.record("the link did not connect again")
  throw CancellationError()
}

@Sendable func isConnected(_ state: LinkState) -> Bool {
  if case .connected = state { return true }
  return false
}

// MARK: - Tests

@Suite(.timeLimit(.minutes(1))) struct LinkFlowTests {
  let device = Device(name: "Studio", user: "me", host: "studio.local", port: 22)

  private func environment(
    connector: ScriptedConnector, keys: any DeviceKeyStore = MemoryKeys(), prompter: ScriptedPrompter, changes: Changes,
    time: ManualTime = ManualTime()
  ) -> ManagedDaemonLink.Environment {
    var environment = ManagedDaemonLink.Environment(
      connector: connector, keys: keys, keyMaker: FakeKeyMaker(), prompter: prompter, deviceName: "Test Phone",
      appName: "Octoboard", deviceChanged: { _, changed in changes.record(changed) })
    environment.sleep = { await time.sleep($0) }
    environment.now = { time.date }
    return environment
  }

  @Test func theFirstConnectionSignsInWithThePasswordPinsTheKeyAndInstallsTheDeviceKey() async throws {
    let host = ScriptedHost(
      fingerprint: "SHA256:host",
      answer: { command in
        if command == RemoteShell.probe { return CommandResult(status: 0, stdout: "%OS% \n", stderr: "") }
        if command.hasPrefix("octoboardd ") || command.hasPrefix("'octoboardd'") {
          return CommandResult(status: 127, stdout: "", stderr: "not found")
        }
        if command.contains("address --json") { return address() }
        if command.hasPrefix("sh -c") { return CommandResult(status: 0, stdout: "", stderr: "") }
        return CommandResult(status: 1, stdout: "", stderr: "unexpected \(command)")
      },
      channel: { _ in ScriptedChannel(acceptedKey: ownerKey, frames: [hello, sessionDeleted]) })
    let connector = ScriptedConnector { _, _ in host }
    let prompter = ScriptedPrompter()
    let changes = Changes()
    let link = ManagedDaemonLink(
      device: device, environment: environment(connector: connector, prompter: prompter, changes: changes))
    let connections = link.controlConnections()
    link.connect()

    let state = try await reach(link, isConnected)
    #expect(state == .connected(DaemonVersion(daemonVersion: "0.1.0-beta.7", generation: ProtocolGeneration.current)))
    #expect(
      prompter.asked == ["password", "hostKey:SHA256:host", "deviceKey:~/.ssh/authorized_keys:Octoboard on Test Phone"])
    // The password goes only to the host whose key was confirmed: the first attempt stops at the key exchange.
    guard case .confirmFirst = connector.attempts.first?.1, case .pinned("SHA256:host") = connector.attempts[1].1 else {
      Issue.record("The first connection was not stopped for the host key to be confirmed")
      return
    }
    #expect(connector.credentials == ["password:secret", "deviceKey"])
    #expect(changes.last?.fingerprint == "SHA256:host")
    #expect(changes.last?.authentication == .deviceKey)
    #expect(
      changes.last?.deviceKey
        == DeviceKeyRecord(
          file: "~/.ssh/authorized_keys", mark: "Octoboard on Test Phone", previousAuthentication: .password,
          accepted: DeviceKeyTarget(
            user: device.user, host: device.host, port: device.port, fingerprint: "SHA256:host")))
    let installed = #"LC_ALL=C grep -a -qF -- '\''PUBLICKEY'\''"#
    #expect(host.commands.contains { $0.contains(installed) && $0.contains("Octoboard on Test Phone") })
    #expect(host.commands.contains(#""$HOME"/'.local/bin/octoboardd' address --json"#))
    #expect(host.commands.last == #""$HOME"/'.local/bin/octoboardd' proxy"#)

    // The connection handed out starts after the hello.
    var iterator = connections.makeAsyncIterator()
    let connection = try #require(await iterator.next())
    var events = connection.events.makeAsyncIterator()
    #expect(try await events.next() == .sessionDeleted(.init(session: "s-1")))
    link.disconnect()
  }

  @Test func aSecondConnectionSignsInWithTheDeviceKeyWithoutAskingAnything() async throws {
    var known = device
    known.fingerprint = "SHA256:host"
    known.authentication = .deviceKey
    let keys = MemoryKeys()
    try keys.save(Data(repeating: 1, count: 32), for: known.id)
    let host = ScriptedHost(
      fingerprint: "SHA256:host",
      answer: { $0 == RemoteShell.probe ? CommandResult(status: 0, stdout: "", stderr: "") : address() },
      channel: { _ in ScriptedChannel(acceptedKey: ownerKey, frames: [hello]) })
    let connector = ScriptedConnector { _, policy in
      guard case .pinned("SHA256:host") = policy else { throw ConnectError.hostKeyMismatch(expected: "?", actual: "?") }
      return host
    }
    let prompter = ScriptedPrompter()
    let link = ManagedDaemonLink(
      device: known, environment: environment(connector: connector, keys: keys, prompter: prompter, changes: Changes()))
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(prompter.asked.isEmpty)
    #expect(connector.credentials == ["deviceKey"])
    link.disconnect()
  }

  /// A device with its key added, given another address since.
  private var readdressed: Device {
    var moved = device
    moved.host = "studio.tailnet"
    moved.fingerprint = "SHA256:host"
    moved.authentication = .deviceKey
    moved.deviceKey = DeviceKeyRecord(
      file: "~/.ssh/authorized_keys", mark: "Octoboard on Test Phone",
      target: DeviceKeyTarget(user: device.user, host: device.host, port: device.port, fingerprint: "SHA256:host"))
    return moved
  }

  @Test func aNewAddressOfTheSameMachineIsSignedInToWithTheKeyAndTakenAsWhereItIs() async throws {
    let keys = MemoryKeys()
    try keys.save(Data(repeating: 1, count: 32), for: device.id)
    let host = keyHost()
    let connector = ScriptedConnector { _, _ in host }
    let prompter = ScriptedPrompter()
    let changes = Changes()
    let link = ManagedDaemonLink(
      device: readdressed,
      environment: environment(connector: connector, keys: keys, prompter: prompter, changes: changes))
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(prompter.asked.isEmpty)
    #expect(connector.credentials == ["deviceKey"])
    guard case .pinned("SHA256:host")? = connector.attempts.first?.1 else { Issue.record("not pinned"); return }
    var confirmed = readdressed
    confirmed.deviceKey.target = nil
    confirmed.deviceKey.accepted = confirmed.keyTarget
    #expect(changes.devices == [confirmed])
    link.disconnect()
  }

  @Test func anotherMachineAtTheNewAddressIsRefusedAndNothingIsSentOrForgotten() async throws {
    let keys = MemoryKeys()
    let key = Data(repeating: 1, count: 32)
    try keys.save(key, for: device.id)
    let connector = ScriptedConnector { _, _ in
      throw ConnectError.hostKeyMismatch(expected: "SHA256:host", actual: "SHA256:other")
    }
    let prompter = ScriptedPrompter()
    let changes = Changes()
    let link = ManagedDaemonLink(
      device: readdressed,
      environment: environment(connector: connector, keys: keys, prompter: prompter, changes: changes))
    link.connect()
    let state = try await reach(link) { if case .waitingToRetry = $0 { true } else { false } }
    guard case .waitingToRetry(let failure, _) = state else { return }
    #expect(failure == .hostKeyChanged(expected: "SHA256:host", actual: "SHA256:other"))
    link.disconnect()
    #expect(prompter.asked.isEmpty)
    #expect(connector.credentials.isEmpty)
    #expect(changes.devices.isEmpty)
    #expect(try keys.key(for: device.id) == key)
  }

  /// The pin was cleared and another confirmed since the key was added, as an earlier build allowed.
  @Test func aKeyOfAnotherHostKeyIsNeitherUsedNorAskedAboutNorDeleted() async throws {
    var other = readdressed
    other.deviceKey.target?.fingerprint = nil
    let keys = MemoryKeys()
    let key = Data(repeating: 1, count: 32)
    try keys.save(key, for: other.id)
    let host = keyHost()
    let connector = ScriptedConnector { _, _ in host }
    let prompter = ScriptedPrompter()
    let changes = Changes()
    let link = ManagedDaemonLink(
      device: other, environment: environment(connector: connector, keys: keys, prompter: prompter, changes: changes))
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(prompter.asked == ["password"])
    #expect(connector.credentials == ["password:secret"])
    #expect(changes.devices.isEmpty)
    #expect(try keys.key(for: other.id) == key)
    link.disconnect()
  }

  @Test func additionsOfOneDevicesKeyRunInTurn() async {
    let additions = DeviceKeyAdditions()
    let order = Changes()
    let first = Device(name: "first", user: "me", host: "h")
    let second = Device(name: "second", user: "me", host: "h")
    await additions.begin(device.id)
    let waiting = Task { [id = device.id] in
      await additions.run(for: id) { order.record(second) }
    }
    // Another device's addition does not wait.
    await additions.begin(first.id)
    await additions.end(first.id)
    order.record(first)
    await additions.end(device.id)
    await waiting.value
    #expect(order.devices.map(\.name) == ["first", "second"])
  }

  @Test(arguments: [ProtocolGeneration.current - 1, ProtocolGeneration.current + 1])
  func aDaemonOfAnotherGenerationIsRefusedWithoutReconnecting(other: Int) async throws {
    let host = ScriptedHost(
      fingerprint: "SHA256:host",
      answer: {
        $0 == RemoteShell.probe ? CommandResult(status: 0, stdout: "", stderr: "") : address(generation: other)
      },
      channel: { _ in ScriptedChannel(acceptedKey: ownerKey, frames: []) })
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(
        connector: ScriptedConnector { _, _ in host }, prompter: ScriptedPrompter(), changes: Changes()))
    link.connect()
    let state = try await reach(link) { if case .stopped = $0 { true } else { false } }
    #expect(
      state
        == .stopped(
          .generationMismatch(
            daemon: DaemonVersion(daemonVersion: "0.1.0-beta.7", generation: other),
            appGeneration: ProtocolGeneration.current)))
  }

  @Test(arguments: [true, false])
  func aHelloOfAnotherGenerationIsRefusedToo(released: Bool) async throws {
    // The daemon may have been replaced between the address probe and the first control frame.
    let fixtures = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("OctoboardProtocolTests/Fixtures/generation-8")
    let frames =
      released
      ? try ["hello.json", "released-snapshot.json"].map {
        try String(contentsOf: fixtures.appendingPathComponent($0), encoding: .utf8)
      }
      : [#"{"type":"hello","generation":99,"daemon_version":"9.0.0"}"#]
    let socket = ScriptedChannel(acceptedKey: ownerKey, frames: frames)
    let host = ScriptedHost(
      fingerprint: "SHA256:host",
      answer: { $0 == RemoteShell.probe ? CommandResult(status: 0, stdout: "", stderr: "") : address() },
      channel: { _ in socket })
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(
        connector: ScriptedConnector { _, _ in host }, prompter: ScriptedPrompter(), changes: Changes()))
    link.connect()
    let state = try await reach(link) { if case .stopped = $0 { true } else { false } }
    guard case .stopped(.generationMismatch(let daemon, _)) = state else { Issue.record("\(state)"); return }
    #expect(daemon.daemonVersion == (released ? "0.2.5" : "9.0.0"))
    #expect(daemon.generation == (released ? 8 : 99))
    #expect(socket.written.dropFirst().allSatisfy { $0.first == 0x88 })
  }

  @Test func whereNoDaemonRunsTheUserIsOfferedToStartIt() async throws {
    let started = Changes()
    let host = ScriptedHost(
      fingerprint: "SHA256:host",
      answer: { command in
        if command == RemoteShell.probe { return CommandResult(status: 0, stdout: "", stderr: "") }
        if command.hasSuffix(" start") {
          started.record(Device(user: "x", host: "y"))
          return CommandResult(status: 0, stdout: "", stderr: "")
        }
        return started.last == nil ? CommandResult(status: 3, stdout: "", stderr: "no daemon") : address()
      },
      channel: { _ in ScriptedChannel(acceptedKey: ownerKey, frames: [hello]) })
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    pinned.octoboarddPath = "/opt/octoboardd"
    let prompter = ScriptedPrompter()
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(connector: ScriptedConnector { _, _ in host }, prompter: prompter, changes: Changes()))
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(prompter.asked.contains("start"))
    #expect(host.commands.contains("'/opt/octoboardd' start"))
    link.disconnect()
  }

  @Test func aRotatedOwnerKeyIsReadAgain() async throws {
    let newKey = String(repeating: "b2", count: 32)
    let reads = Changes()
    let host = ScriptedHost(
      fingerprint: "SHA256:host",
      answer: { command in
        if command == RemoteShell.probe { return CommandResult(status: 0, stdout: "", stderr: "") }
        reads.record(Device(user: "x", host: "y"))
        // The first read gives the key the daemon has since replaced.
        return reads.devices.count == 1 ? address() : address(key: newKey)
      },
      channel: { _ in ScriptedChannel(acceptedKey: newKey, frames: [hello]) })
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(
        connector: ScriptedConnector { _, _ in host }, prompter: ScriptedPrompter(), changes: Changes()))
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(host.opened.count == 2)
    link.disconnect()
  }

  @Test(arguments: [
    (
      ConnectError.hostKeyMismatch(expected: "SHA256:a", actual: "SHA256:b"),
      LinkFailure.hostKeyChanged(expected: "SHA256:a", actual: "SHA256:b"), Backoff.afterRefusal
    ),
    (ConnectError.unreachable("down"), LinkFailure.unreachable(detail: "down"), Backoff.delay(afterFailures: 1)),
  ])
  func aRefusalOrAnOutageWaitsToRetry(error: ConnectError, failure: LinkFailure, delay: Duration) async throws {
    var pinned = device
    pinned.fingerprint = "SHA256:a"
    let time = ManualTime()
    let connector = ScriptedConnector { _, _ in throw error }
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(connector: connector, prompter: ScriptedPrompter(), changes: Changes(), time: time))
    link.connect()
    let state = try await reach(link) { if case .waitingToRetry = $0 { true } else { false } }
    guard case .waitingToRetry(let seen, let at) = state else { return }
    #expect(seen == failure)
    #expect(at == time.date.addingTimeInterval(ManagedDaemonLink.seconds(delay)))
    // Nothing is tried again until the wait is over.
    #expect(connector.attempts.count == 1)
    await time.fireNext()
    await eventually { connector.attempts.count == 2 }
    link.disconnect()
  }

  @Test func tryAgainDuringTheWaitAfterARefusalConnectsAtOnceAndAsksForThePassword() async throws {
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let host = ScriptedHost(
      fingerprint: "SHA256:host",
      answer: { $0 == RemoteShell.probe ? CommandResult(status: 0, stdout: "", stderr: "") : address() },
      channel: { _ in ScriptedChannel(acceptedKey: ownerKey, frames: [hello]) })
    let refused = Changes()
    let connector = ScriptedConnector { _, _ in
      if refused.devices.isEmpty {
        refused.record(Device(user: "x", host: "y"))
        throw ConnectError.authenticationFailed("denied")
      }
      return host
    }
    let prompter = ScriptedPrompter()
    prompter.addsKey = false
    let link = ManagedDaemonLink(
      device: pinned, environment: environment(connector: connector, prompter: prompter, changes: Changes()))
    link.connect()
    _ = try await reach(link) { if case .waitingToRetry(.authenticationFailed, _) = $0 { true } else { false } }
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(prompter.asked.filter { $0 == "password" }.count == 2)
    link.disconnect()
  }

  /// The host's key changed after this link had confirmed the earlier one: once the pin is cleared, the link asks about
  /// the new key rather than going by the one it confirmed.
  @Test func aPinClearedAfterThisLinkConfirmedItIsAskedAboutAgain() async throws {
    let answer = { @Sendable (command: String) in
      command == RemoteShell.probe ? CommandResult(status: 0, stdout: "", stderr: "") : address()
    }
    let channel = { @Sendable (_: String) in ScriptedChannel(acceptedKey: ownerKey, frames: [hello]) }
    let earlier = ScriptedHost(fingerprint: "SHA256:old", answer: answer, channel: channel)
    let renewed = ScriptedHost(fingerprint: "SHA256:new", answer: answer, channel: channel)
    let reinstalled = Changes()
    let connector = ScriptedConnector { _, policy in
      let host = reinstalled.devices.isEmpty ? earlier : renewed
      if case .pinned(let pinned) = policy, pinned != host.fingerprint {
        throw ConnectError.hostKeyMismatch(expected: pinned, actual: host.fingerprint)
      }
      return host
    }
    let prompter = ScriptedPrompter()
    prompter.addsKey = false
    let (changes, time) = (Changes(), ManualTime())
    let link = ManagedDaemonLink(
      device: device, environment: environment(connector: connector, prompter: prompter, changes: changes, time: time))
    link.connect()
    _ = try await reach(link, isConnected)
    let pinned = try #require(changes.last)
    #expect(pinned.fingerprint == "SHA256:old")

    reinstalled.record(device)
    await earlier.close()
    earlier.opened.first?.drop()
    await time.fireNext()
    _ = try await reach(link) { if case .waitingToRetry(.hostKeyChanged, _) = $0 { true } else { false } }
    var cleared = pinned
    cleared.fingerprint = nil
    await link.update(cleared, replacing: pinned)
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(prompter.asked.filter { $0.hasPrefix("hostKey:") } == ["hostKey:SHA256:old", "hostKey:SHA256:new"])
    #expect(changes.last?.fingerprint == "SHA256:new")
    link.disconnect()
  }

  @Test func aPinClearedWhileAnAttemptRunsIsNotPutBackByIt() async throws {
    let host = keyHost()
    let gate = Gate()
    host.gate = { command in
      if command == RemoteShell.probe { await gate.wait() }
    }
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let prompter = ScriptedPrompter()
    let changes = Changes()
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(connector: ScriptedConnector { _, _ in host }, prompter: prompter, changes: changes))
    link.connect()
    await eventually { gate.isWaiting }
    await link.update(device, replacing: pinned)
    gate.open()
    _ = try await reach(link, isConnected)
    #expect(prompter.asked == ["password"])
    #expect(changes.devices.isEmpty)
    link.disconnect()
  }

  @Test func refusalAfterDeviceKeyFallbackIdentifiesThePastedKey() async throws {
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    pinned.authentication = .deviceKey
    pinned.deviceKey = DeviceKeyRecord(previousAuthentication: .privateKeyText)
    let keys = MemoryKeys()
    try keys.save(Data(repeating: 9, count: 32), for: pinned.id)
    let connector = ScriptedConnector { _, _ in throw ConnectError.authenticationFailed("denied") }
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(connector: connector, keys: keys, prompter: ScriptedPrompter(), changes: Changes()))
    link.connect()
    defer { link.disconnect() }
    let state = try await reach(link) { if case .waitingToRetry = $0 { true } else { false } }
    guard case .waitingToRetry(let failure, _) = state else { return }
    #expect(failure == .authenticationFailed(method: .privateKeyText, detail: "denied"))
    #expect(connector.credentials == ["deviceKey", "privateKeyText:KEY"])
  }

  @Test func aServerWithoutPasswordSignInGetsItsOwnFailure() async throws {
    let link = ManagedDaemonLink(
      device: device,
      environment: environment(
        connector: ScriptedConnector { _, _ in throw ConnectError.passwordNotAccepted }, prompter: ScriptedPrompter(),
        changes: Changes()))
    link.connect()
    let state = try await reach(link) { if case .stopped = $0 { true } else { false } }
    #expect(state == .stopped(.passwordSignInNotOffered))
  }

  @Test func aDeclinedHostKeyStopsWithItsFingerprintAndThePasswordNeverReachesTheHost() async throws {
    let host = ScriptedHost(
      fingerprint: "SHA256:new", answer: { _ in address() },
      channel: { _ in ScriptedChannel(acceptedKey: "", frames: []) })
    let prompter = ScriptedPrompter()
    prompter.confirms = false
    let connector = ScriptedConnector { _, _ in host }
    let link = ManagedDaemonLink(
      device: device, environment: environment(connector: connector, prompter: prompter, changes: Changes()))
    link.connect()
    let state = try await reach(link) { if case .stopped = $0 { true } else { false } }
    #expect(state == .stopped(.hostKeyNotConfirmed(fingerprint: "SHA256:new")))
    #expect(connector.credentials.isEmpty)
  }

  @Test func afterADropTheLinkReconnectsWithoutAskingAgain() async throws {
    let host = ScriptedHost(
      fingerprint: "SHA256:host",
      answer: { $0 == RemoteShell.probe ? CommandResult(status: 0, stdout: "", stderr: "") : address() },
      channel: { _ in ScriptedChannel(acceptedKey: ownerKey, frames: [hello]) })
    let prompter = ScriptedPrompter()
    let time = ManualTime()
    let link = ManagedDaemonLink(
      device: device,
      environment: environment(
        connector: ScriptedConnector { _, _ in host }, prompter: prompter, changes: Changes(), time: time))
    link.connect()
    _ = try await reach(link, isConnected)
    let askedBefore = prompter.asked
    // `states()` registers its listener in a task of its own: the first state is read before the drop, so that the
    // listener is there to see the link leave it, however fast the link reconnects.
    var states = link.states().makeAsyncIterator()
    let current = await states.next()
    #expect(current.map(isConnected) == true)
    host.opened.first?.drop()
    await time.fireNext()
    try await reconnected(&states)
    #expect(host.opened.count >= 2)
    #expect(prompter.asked == askedBefore)
    link.disconnect()
  }

  /// Hosts handed out one per sign-in, in order.
  private func signingIn(to hosts: [ScriptedHost]) -> ScriptedConnector {
    let signedIn = Changes()
    return ScriptedConnector { _, _ in
      defer { signedIn.record(Device(user: "x", host: "y")) }
      guard signedIn.devices.count < hosts.count else { throw ConnectError.unreachable("no more hosts") }
      return hosts[signedIn.devices.count]
    }
  }

  @Test func aHeldHostThatNoLongerAnswersIsClosedAndTheNextAttemptSignsInAgain() async throws {
    let (stale, fresh) = (keyHost(), keyHost())
    let connector = signingIn(to: [stale, fresh])
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let prompter = ScriptedPrompter()
    prompter.addsKey = false
    let time = ManualTime()
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(connector: connector, prompter: prompter, changes: Changes(), time: time))
    link.connect()
    _ = try await reach(link, isConnected)
    let askedBefore = prompter.asked
    // Half-open: the host still counts as connected, and no command over it is answered.
    stale.failure = { _ in ConnectError.unreachable("the host did not answer within 30 seconds") }
    #expect(await stale.isConnected)
    stale.opened.first?.drop()
    await time.fireNext()
    _ = try await reach(link) { if case .waitingToRetry(.unreachable, _) = $0 { true } else { false } }
    await eventually { !(await stale.isConnected) }
    #expect(connector.attempts.count == 1)
    await time.fireNext()
    _ = try await reach(link, isConnected)
    #expect(fresh.opened.count == 1)
    // The new sign-in uses the held password and accepts only the pinned host key, asking nothing.
    #expect(connector.credentials == ["password:secret", "password:secret"])
    #expect(
      connector.attempts.allSatisfy { if case .pinned("SHA256:host") = $0.1 { true } else { false } })
    #expect(prompter.asked == askedBefore)
    link.disconnect()
  }

  @Test func aFailureTheHeldHostAnswersWithKeepsItsConnection() async throws {
    let refusing = Changes()
    let host = ScriptedHost(
      fingerprint: "SHA256:host",
      answer: { command in
        if command == RemoteShell.probe { return CommandResult(status: 0, stdout: "", stderr: "") }
        // Once: the daemon's endpoint cannot be connected to, which the host itself reports.
        return refusing.devices.count == 1
          ? CommandResult(status: 5, stdout: "", stderr: "connection refused") : address()
      },
      channel: { _ in ScriptedChannel(acceptedKey: ownerKey, frames: [hello]) })
    let connector = signingIn(to: [host])
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let prompter = ScriptedPrompter()
    prompter.addsKey = false
    let time = ManualTime()
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(connector: connector, prompter: prompter, changes: Changes(), time: time))
    link.connect()
    _ = try await reach(link, isConnected)
    refusing.record(device)
    host.opened.first?.drop()
    await time.fireNext()
    _ = try await reach(link) { if case .waitingToRetry(.endpointUnreachable, _) = $0 { true } else { false } }
    refusing.record(device)
    await time.fireNext()
    _ = try await reach(link, isConnected)
    #expect(await host.isConnected)
    #expect(host.opened.count == 2)
    #expect(connector.attempts.count == 1)
    link.disconnect()
  }

  @Test func aHeldHostFailingAfterADisconnectLeavesTheNewSessionAlone() async throws {
    let (stale, fresh) = (keyHost(), keyHost())
    let connector = signingIn(to: [stale, fresh])
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let prompter = ScriptedPrompter()
    prompter.addsKey = false
    let time = ManualTime()
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(connector: connector, prompter: prompter, changes: Changes(), time: time))
    link.connect()
    _ = try await reach(link, isConnected)
    let gate = Gate()
    stale.gate = { _ in await gate.wait() }
    stale.failure = { _ in ConnectError.unreachable("the connection closed") }
    stale.opened.first?.drop()
    await time.fireNext()
    await eventually { gate.isWaiting }
    // Disconnected and connected again while the old attempt still waits for the old host.
    link.disconnect()
    _ = try await reach(link) { $0 == .disconnected }
    await eventually { !(await stale.isConnected) }
    link.connect()
    _ = try await reach(link, isConnected)
    var states = link.states().makeAsyncIterator()
    let current = await states.next()
    #expect(current.map(isConnected) == true)
    gate.open()
    // A drop of the new control connection reconnects over the new host: the old attempt's failure did not take it.
    fresh.opened.first?.drop()
    await time.fireNext()
    try await reconnected(&states)
    #expect(await fresh.isConnected)
    #expect(fresh.opened.count == 2)
    #expect(connector.attempts.count == 2)
    link.disconnect()
  }

  @Test func aDropWaitsTheBackoffWhichStartsOverOnlyOnceASnapshotCame() async throws {
    let opened = Changes()
    let host = ScriptedHost(
      fingerprint: "SHA256:host",
      answer: { $0 == RemoteShell.probe ? CommandResult(status: 0, stdout: "", stderr: "") : address() },
      channel: { _ in
        // The first connection carries the snapshot; the second ends before its own.
        defer { opened.record(Device(user: "x", host: "y")) }
        return ScriptedChannel(
          acceptedKey: ownerKey, frames: [hello, opened.devices.isEmpty ? snapshot : sessionDeleted])
      })
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let prompter = ScriptedPrompter()
    prompter.addsKey = false
    let time = ManualTime()
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(
        connector: ScriptedConnector { _, _ in host }, prompter: prompter, changes: Changes(), time: time))
    let connections = link.controlConnections()
    link.connect()
    var iterator = connections.makeAsyncIterator()
    for (index, step) in [1, 2].enumerated() {
      let connection = try #require(await iterator.next())
      var events = connection.events.makeAsyncIterator()
      _ = try await events.next()
      host.opened[index].drop()
      // The drop waits; nothing is opened until the wait is fired, and it lasts the backoff's step.
      await eventually { time.sleeping == 1 }
      #expect(host.opened.count == index + 1)
      let before = time.date
      await time.fireNext()
      #expect(
        time.date.timeIntervalSince(before) == ManagedDaemonLink.seconds(Backoff.delay(afterFailures: step)),
        "drop \(index + 1)")
      await eventually { host.opened.count == index + 2 }
    }
    link.disconnect()
  }

  @Test func aDisconnectWhileConnectingLeavesNothingConnected() async throws {
    let host = ScriptedHost(
      fingerprint: "SHA256:host",
      answer: { $0 == RemoteShell.probe ? CommandResult(status: 0, stdout: "", stderr: "") : address() },
      channel: { _ in ScriptedChannel(acceptedKey: ownerKey, frames: [hello], silent: true) })
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    // No key is added: its check would sign in to, and close, this same scripted host.
    let prompter = ScriptedPrompter()
    prompter.addsKey = false
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(connector: ScriptedConnector { _, _ in host }, prompter: prompter, changes: Changes()))
    let connections = link.controlConnections()
    link.connect()
    // The proxy started and its handshake is out, unanswered.
    await eventually { host.opened.first?.written.isEmpty == false }
    link.disconnect()
    await eventually { !(await host.isConnected) }
    let state = await link.state
    #expect(state == .disconnected, "\(state)")
    #expect(host.opened.first?.closed == true)
    // No connection was handed out, and none will be.
    let handed = Task {
      var iterator = connections.makeAsyncIterator(); return await iterator.next()
    }
    await eventually { await link.state == .disconnected }
    handed.cancel()
    #expect(await handed.value == nil)
  }

  @Test func aDisconnectForgetsThePasswordSoTheNextConnectAsksAgain() async throws {
    let host = ScriptedHost(
      fingerprint: "SHA256:host",
      answer: { $0 == RemoteShell.probe ? CommandResult(status: 0, stdout: "", stderr: "") : address() },
      channel: { _ in ScriptedChannel(acceptedKey: ownerKey, frames: [hello]) })
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let prompter = ScriptedPrompter()
    prompter.addsKey = false
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(connector: ScriptedConnector { _, _ in host }, prompter: prompter, changes: Changes()))
    link.connect()
    _ = try await reach(link, isConnected)
    link.disconnect()
    _ = try await reach(link) { $0 == .disconnected }
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(prompter.asked.filter { $0 == "password" }.count == 2)
    link.disconnect()
  }

  @Test func anotherAccountOrMachineDisconnectsAndForgetsWhatWasConfirmed() async throws {
    let host = ScriptedHost(
      fingerprint: "SHA256:host",
      answer: { $0 == RemoteShell.probe ? CommandResult(status: 0, stdout: "", stderr: "") : address() },
      channel: { _ in ScriptedChannel(acceptedKey: ownerKey, frames: [hello]) })
    let prompter = ScriptedPrompter()
    prompter.addsKey = false
    let link = ManagedDaemonLink(
      device: device,
      environment: environment(connector: ScriptedConnector { _, _ in host }, prompter: prompter, changes: Changes()))
    link.connect()
    _ = try await reach(link, isConnected)
    var renamed = device
    renamed.name = "Studio Mac"
    await link.update(renamed)
    #expect(isConnected(await link.state))
    var moved = device
    moved.host = "other.local"
    await link.update(moved)
    #expect(await link.state == .disconnected)
    link.connect()
    _ = try await reach(link, isConnected)
    // The password and the host key are asked for again, for the new machine.
    #expect(prompter.asked.filter { $0 == "password" }.count == 2)
    #expect(prompter.asked.filter { $0.hasPrefix("hostKey:") }.count == 2)
    link.disconnect()
  }

  @Test func aNoToTheKeyIsRememberedAndNothingIsWritten() async throws {
    let host = ScriptedHost(
      fingerprint: "SHA256:host",
      answer: { $0 == RemoteShell.probe ? CommandResult(status: 0, stdout: "", stderr: "") : address() },
      channel: { _ in ScriptedChannel(acceptedKey: ownerKey, frames: [hello]) })
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let prompter = ScriptedPrompter()
    prompter.addsKey = false
    let changes = Changes()
    let keys = MemoryKeys()
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(
        connector: ScriptedConnector { _, _ in host }, keys: keys, prompter: prompter, changes: changes))
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(changes.last?.deviceKey.declined == true)
    #expect(changes.last?.authentication == .password)
    #expect(!host.commands.contains { $0.hasPrefix("sh -c") })
    #expect(try keys.key(for: pinned.id) == nil)
    link.disconnect()

    // Declined: the next connection with the password asks nothing about it, and takes back a key kept from before.
    var declined = pinned
    declined.deviceKey.declined = true
    try keys.save(Data(repeating: 1, count: 32), for: declined.id)
    let again = ScriptedPrompter()
    let second = ManagedDaemonLink(
      device: declined,
      environment: environment(
        connector: ScriptedConnector { _, _ in host }, keys: keys, prompter: again, changes: Changes()))
    second.connect()
    _ = try await reach(second, isConnected)
    #expect(again.asked == ["password"])
    #expect(host.commands.contains { $0.contains(#"LC_ALL=C grep -a -vF -- '\''PUBLICKEY'\''"#) })
    #expect(try keys.key(for: declined.id) == nil)
    second.disconnect()
  }

  /// After the key is turned off and then turned back on in the device's settings, the next
  /// connection asks and adds it once more, as on the first.
  @Test func aKeyTurnedOffIsAddedAgainOnceTurnedBackOn() async throws {
    let host = ScriptedHost(
      fingerprint: "SHA256:host",
      answer: { command in
        if command == RemoteShell.probe { return CommandResult(status: 0, stdout: "", stderr: "") }
        if command.hasPrefix("sh -c") { return CommandResult(status: 0, stdout: "", stderr: "") }
        return address()
      },
      channel: { _ in ScriptedChannel(acceptedKey: ownerKey, frames: [hello]) })
    var installed = device
    installed.fingerprint = "SHA256:host"
    installed.authentication = .deviceKey
    installed.deviceKey = DeviceKeyRecord(file: "~/.ssh/authorized_keys", mark: "Octoboard on Test Phone")
    // What the clean-up leaves, then the switch turned on again (`declined` cleared, as the device form does).
    var turnedOn = installed.keyTurnedOff()
    #expect(turnedOn.authentication == .password && turnedOn.deviceKey.declined)
    turnedOn.deviceKey.declined = false
    let prompter = ScriptedPrompter()
    let changes = Changes()
    let keys = MemoryKeys()
    let link = ManagedDaemonLink(
      device: turnedOn,
      environment: environment(
        connector: ScriptedConnector { _, _ in host }, keys: keys, prompter: prompter, changes: changes))
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(prompter.asked == ["password", "deviceKey:~/.ssh/authorized_keys:Octoboard on Test Phone"])
    #expect(changes.last?.authentication == .deviceKey)
    #expect(changes.last?.deviceKey.declined == false)
    #expect(try keys.key(for: turnedOn.id) != nil)
    #expect(host.commands.contains { $0.contains(#"LC_ALL=C grep -a -qF -- '\''PUBLICKEY'\''"#) })
    link.disconnect()
  }

  @Test func aKeyTheHostDoesNotAcceptIsTakenOutAgainAndForgotten() async throws {
    let host = ScriptedHost(
      fingerprint: "SHA256:host",
      answer: { command in
        if command == RemoteShell.probe { return CommandResult(status: 0, stdout: "", stderr: "") }
        if command.hasPrefix("sh -c") { return CommandResult(status: 0, stdout: "", stderr: "") }
        return address()
      },
      channel: { _ in ScriptedChannel(acceptedKey: ownerKey, frames: [hello]) })
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let changes = Changes()
    let keys = MemoryKeys()
    let connector = ScriptedConnector { credential, _ in
      if case .deviceKey = credential { throw ConnectError.authenticationFailed("key refused") }
      return host
    }
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(connector: connector, keys: keys, prompter: ScriptedPrompter(), changes: changes))
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(host.commands.contains { $0.contains("LC_ALL=C grep -a -vF") })
    #expect(try keys.key(for: pinned.id) == nil)
    #expect(changes.devices.allSatisfy { $0.authentication == .password })
    link.disconnect()
  }

  /// A key the host stopped accepting: the user signs in as the device did before the key, and adding it again keeps
  /// that, while saying no goes back to it.
  @Test func aKeyTheHostStoppedAcceptingIsAskedAboutAgainKeepingHowTheDeviceSignedInBefore() async throws {
    for adds in [true, false] {
      let host = keyHost()
      var refused = device
      refused.fingerprint = "SHA256:host"
      refused.authentication = .deviceKey
      refused.deviceKey = DeviceKeyRecord(
        file: "~/.ssh/authorized_keys", mark: "Octoboard on Test Phone", previousAuthentication: .password)
      let keys = MemoryKeys()
      try keys.save(Data(repeating: 9, count: 32), for: refused.id)
      // The host refuses the key until its line is added again.
      let readded = Changes()
      let connector = ScriptedConnector { credential, _ in
        if case .deviceKey = credential, readded.devices.isEmpty {
          readded.record(Device(user: "x", host: "y"))
          throw ConnectError.authenticationFailed("key refused")
        }
        return host
      }
      let prompter = ScriptedPrompter()
      prompter.addsKey = adds
      let changes = Changes()
      let link = ManagedDaemonLink(
        device: refused,
        environment: environment(connector: connector, keys: keys, prompter: prompter, changes: changes))
      link.connect()
      _ = try await reach(link, isConnected)
      #expect(prompter.asked == ["password", "deviceKey:~/.ssh/authorized_keys:Octoboard on Test Phone"])
      if adds {
        #expect(changes.last?.authentication == .deviceKey)
        #expect(changes.last?.deviceKey.previousAuthentication == .password)
      } else {
        #expect(changes.last?.authentication == .password)
        #expect(changes.last?.deviceKey == DeviceKeyRecord(declined: true))
        #expect(try keys.key(for: refused.id) == nil)
      }
      link.disconnect()
    }
  }

  /// Once the key is added, the password given for it is forgotten: a reconnection the key no longer signs in asks for
  /// it again rather than sending the one held.
  @Test func thePasswordIsForgottenOnceTheKeyIsAdded() async throws {
    let host = keyHost()
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let refusesKey = Changes()
    let connector = ScriptedConnector { credential, _ in
      if case .deviceKey = credential, !refusesKey.devices.isEmpty {
        throw ConnectError.authenticationFailed("key refused")
      }
      return host
    }
    let prompter = ScriptedPrompter()
    let changes = Changes()
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(connector: connector, prompter: prompter, changes: changes))
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(changes.last?.authentication == .deviceKey)
    #expect(changes.last?.deviceKey.previousAuthentication == .password)
    link.disconnect()
    _ = try await reach(link) { $0 == .disconnected }
    refusesKey.record(pinned)
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(prompter.asked.filter { $0 == "password" }.count == 2)
    // The first prompt is a plain one; the second says the server refused the key.
    #expect(prompter.secretDevices.map(\.authentication) == [.password, .deviceKey])
    #expect(!prompter.asked.contains("privateKeyText"))
    link.disconnect()
  }

  /// Signed in with pasted private key text, the key is added remembering it; once the server refuses the key, the
  /// pasted key is asked for again, saying why, and never a password; the key added again keeps that.
  @Test func aPastedKeyDeviceGoesBackToThePastedKeyOnceTheServerRefusesItsKey() async throws {
    let host = keyHost()
    var pasted = device
    pasted.fingerprint = "SHA256:host"
    pasted.authentication = .privateKeyText
    let refuses = Changes()
    let refusedOnce = Changes()
    let connector = ScriptedConnector { credential, _ in
      if case .deviceKey = credential, !refuses.devices.isEmpty, refusedOnce.devices.isEmpty {
        refusedOnce.record(Device(user: "x", host: "y"))
        throw ConnectError.authenticationFailed("key refused")
      }
      return host
    }
    let prompter = ScriptedPrompter()
    prompter.passwordAnswer = nil
    let changes = Changes()
    let link = ManagedDaemonLink(
      device: pasted, environment: environment(connector: connector, prompter: prompter, changes: changes))
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(changes.last?.authentication == .deviceKey)
    #expect(changes.last?.deviceKey.previousAuthentication == .privateKeyText)
    link.disconnect()
    _ = try await reach(link) { $0 == .disconnected }
    refuses.record(pasted)
    prompter.keyTextAnswer = PrivateKeyText(key: "KEY2")
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(prompter.asked.filter { $0 == "privateKeyText" }.count == 2)
    #expect(!prompter.asked.contains("password"))
    #expect(prompter.secretDevices.map(\.authentication) == [.privateKeyText, .deviceKey])
    #expect(
      connector.credentials.filter { $0.hasPrefix("privateKeyText") } == ["privateKeyText:KEY", "privateKeyText:KEY2"])
    #expect(!connector.credentials.contains { $0.hasPrefix("password") })
    #expect(changes.last?.authentication == .deviceKey)
    #expect(changes.last?.deviceKey.previousAuthentication == .privateKeyText)
    link.disconnect()
  }

  /// A refused key the user says no to adding again: the device signs in with pasted key text again, its key taken
  /// back, and no password is asked for or sent.
  @Test func aPastedKeyDeviceThatDeclinesTheKeyAgainSignsInWithThePastedKey() async throws {
    let host = keyHost()
    var refused = device
    refused.fingerprint = "SHA256:host"
    refused.authentication = .deviceKey
    refused.deviceKey = DeviceKeyRecord(
      file: "~/.ssh/authorized_keys", mark: "Octoboard on Test Phone", previousAuthentication: .privateKeyText)
    let keys = MemoryKeys()
    try keys.save(Data(repeating: 9, count: 32), for: refused.id)
    let connector = ScriptedConnector { credential, _ in
      if case .deviceKey = credential { throw ConnectError.authenticationFailed("key refused") }
      return host
    }
    let prompter = ScriptedPrompter()
    prompter.addsKey = false
    let changes = Changes()
    let link = ManagedDaemonLink(
      device: refused,
      environment: environment(connector: connector, keys: keys, prompter: prompter, changes: changes))
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(prompter.asked == ["privateKeyText", "deviceKey:~/.ssh/authorized_keys:Octoboard on Test Phone"])
    #expect(prompter.secretDevices.first?.authentication == .deviceKey)
    #expect(changes.last?.authentication == .privateKeyText)
    #expect(changes.last?.deviceKey == DeviceKeyRecord(declined: true))
    #expect(try keys.key(for: refused.id) == nil)
    #expect(!connector.credentials.contains { $0.hasPrefix("password") })
    link.disconnect()
  }

  /// A device whose key is gone from this app (not refused by the server) asks for the pasted key plainly.
  @Test func aPastedKeyDeviceWhoseKeyIsGoneFromTheAppAsksForThePastedKeyPlainly() async throws {
    let host = keyHost()
    var gone = device
    gone.fingerprint = "SHA256:host"
    gone.authentication = .deviceKey
    gone.deviceKey = DeviceKeyRecord(
      file: "~/.ssh/authorized_keys", mark: "Octoboard on Test Phone", previousAuthentication: .privateKeyText)
    let prompter = ScriptedPrompter()
    prompter.addsKey = false
    let connector = ScriptedConnector { _, _ in host }
    let link = ManagedDaemonLink(
      device: gone, environment: environment(connector: connector, prompter: prompter, changes: Changes()))
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(prompter.secretDevices.map(\.authentication) == [.privateKeyText])
    #expect(connector.credentials == ["privateKeyText:KEY"])
    link.disconnect()
  }

  /// A device saved with a key added after pasted key text, read back and its key turned off, asks for the pasted key
  /// on the next connection, once.
  @Test func aSavedPastedKeyDeviceWhoseKeyIsTurnedOffAsksForThePastedKeyNextTime() async throws {
    let host = keyHost()
    var added = device
    added.fingerprint = "SHA256:host"
    added.authentication = .deviceKey
    added.deviceKey = DeviceKeyRecord(
      file: "~/.ssh/authorized_keys", mark: "Octoboard on Test Phone", previousAuthentication: .privateKeyText)
    let read = try JSONDecoder().decode(Device.self, from: JSONEncoder().encode(added))
    #expect(read == added)
    let off = read.keyTurnedOff()
    #expect(off.authentication == .privateKeyText)
    #expect(off.deviceKey == DeviceKeyRecord(declined: true))
    let prompter = ScriptedPrompter()
    let connector = ScriptedConnector { _, _ in host }
    let link = ManagedDaemonLink(
      device: off, environment: environment(connector: connector, prompter: prompter, changes: Changes()))
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(prompter.asked == ["privateKeyText"])
    #expect(connector.credentials == ["privateKeyText:KEY"])
    link.disconnect()
  }

  @Test func aDaemonWithNoHelloIsAnotherGenerationAndOneThatClosesFirstIsRetried() async throws {
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let older = ScriptedHost(
      fingerprint: "SHA256:host",
      answer: { $0 == RemoteShell.probe ? CommandResult(status: 0, stdout: "", stderr: "") : address() },
      channel: { _ in ScriptedChannel(acceptedKey: ownerKey, frames: [sessionDeleted]) })
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(
        connector: ScriptedConnector { _, _ in older }, prompter: ScriptedPrompter(), changes: Changes()))
    link.connect()
    let state = try await reach(link) { if case .stopped = $0 { true } else { false } }
    guard case .stopped(.generationMismatch(let daemon, _)) = state else { Issue.record("\(state)"); return }
    #expect(daemon.generation == 0)

    let closing = ScriptedHost(
      fingerprint: "SHA256:host",
      answer: { $0 == RemoteShell.probe ? CommandResult(status: 0, stdout: "", stderr: "") : address() },
      channel: { _ in
        let channel = ScriptedChannel(acceptedKey: ownerKey, frames: [])
        Task {
          await eventually { !channel.written.isEmpty }; await channel.close()
        }
        return channel
      })
    let retried = ManagedDaemonLink(
      device: pinned,
      environment: environment(
        connector: ScriptedConnector { _, _ in closing }, prompter: ScriptedPrompter(), changes: Changes()))
    retried.connect()
    let waiting = try await reach(retried) { if case .waitingToRetry = $0 { true } else { false } }
    guard case .waitingToRetry(.endpointUnreachable, _) = waiting else { Issue.record("\(waiting)"); return }
    retried.disconnect()
  }

  @Test func aTerminalWhoseHandshakeFailsClosesItsChannel() async throws {
    let terminals = Changes()
    let host = ScriptedHost(
      fingerprint: "SHA256:host",
      answer: { $0 == RemoteShell.probe ? CommandResult(status: 0, stdout: "", stderr: "") : address() },
      channel: { _ in
        // The control connection is accepted; a terminal's owner key is refused.
        defer { terminals.record(Device(user: "x", host: "y")) }
        return ScriptedChannel(acceptedKey: terminals.devices.isEmpty ? ownerKey : "other", frames: [hello])
      })
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(
        connector: ScriptedConnector { _, _ in host }, prompter: ScriptedPrompter(), changes: Changes()))
    link.connect()
    _ = try await reach(link, isConnected)
    await #expect(throws: WebSocket.HandshakeError.keyRefused) { _ = try await link.openTerminal("s-1", query: []) }
    #expect(host.opened.last?.closed == true)
    link.disconnect()
  }

  /// A machine answering the probe and `address --json`, and every key change with success.
  private func keyHost() -> ScriptedHost {
    ScriptedHost(
      fingerprint: "SHA256:host",
      answer: { command in
        if command == RemoteShell.probe || command.hasPrefix("sh -c") {
          return CommandResult(status: 0, stdout: "", stderr: "")
        }
        return address()
      },
      channel: { _ in ScriptedChannel(acceptedKey: ownerKey, frames: [hello]) })
  }

  @Test func aDisconnectWhileTheKeyIsAskedAboutAddsNothing() async throws {
    let host = keyHost()
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let gate = Gate()
    let prompter = ScriptedPrompter()
    prompter.beforeKeyAnswer = { await gate.wait() }
    let keys = MemoryKeys()
    let changes = Changes()
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(
        connector: ScriptedConnector { _, _ in host }, keys: keys, prompter: prompter, changes: changes))
    link.connect()
    await eventually { gate.isWaiting }
    link.disconnect()
    await eventually { await link.state == .disconnected }
    // The answer comes after the disconnect: it is no one's to carry out.
    gate.open()
    await eventually { !(await host.isConnected) }
    #expect(!host.commands.contains { $0.hasPrefix("sh -c") })
    #expect(try keys.key(for: pinned.id) == nil)
    #expect(!changes.devices.contains { $0.deviceKey != DeviceKeyRecord() })
  }

  @Test func anotherMachineWhileTheKeyIsBeingAddedTakesTheLineOutAgain() async throws {
    let host = keyHost()
    let gate = Gate()
    host.gate = { command in
      if command.contains("LC_ALL=C grep -a -qF") { await gate.wait() }
    }
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let keys = MemoryKeys()
    let changes = Changes()
    let connector = ScriptedConnector { _, _ in host }
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(connector: connector, keys: keys, prompter: ScriptedPrompter(), changes: changes))
    link.connect()
    await eventually { gate.isWaiting }
    var moved = pinned
    moved.host = "other.local"
    await link.update(moved)
    // The add the old machine was running ends: its line is taken out again, the key made for it deleted, and no
    // sign-in with it is tried, on either machine.
    gate.open()
    await eventually { host.commands.contains { $0.contains("LC_ALL=C grep -a -vF") } }
    await eventually { !(await host.isConnected) }
    #expect(try keys.key(for: pinned.id) == nil)
    #expect(!connector.credentials.contains("deviceKey"))
    #expect(!changes.devices.contains { $0.authentication == .deviceKey })
  }

  @Test func aDisconnectWhileTheKeyIsBeingAddedTakesTheLineOutAgain() async throws {
    let host = keyHost()
    let gate = Gate()
    host.gate = { command in
      if command.contains("LC_ALL=C grep -a -qF") { await gate.wait() }
    }
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let keys = MemoryKeys()
    let changes = Changes()
    let connector = ScriptedConnector { _, _ in host }
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(connector: connector, keys: keys, prompter: ScriptedPrompter(), changes: changes))
    link.connect()
    await eventually { gate.isWaiting }
    link.disconnect()
    await eventually { await link.state == .disconnected }
    // The add runs to its end although the attempt was cancelled; its line is then taken out, over the same
    // connection, before it closes.
    gate.open()
    await eventually { !(await host.isConnected) }
    let add = try #require(host.commands.firstIndex { $0.contains("LC_ALL=C grep -a -qF") })
    let remove = try #require(host.commands.firstIndex { $0.contains("LC_ALL=C grep -a -vF") })
    #expect(add < remove)
    #expect(try keys.key(for: pinned.id) == nil)
    #expect(!connector.credentials.contains("deviceKey"))
    #expect(!changes.devices.contains { $0.authentication == .deviceKey })
  }

  /// A connection takes back a key's line if the key disappears during installation.
  @Test func aKeyRemovedWhileItIsBeingAddedIsNotRecorded() async throws {
    let host = keyHost()
    let gate = Gate()
    host.gate = { command in
      if command.contains("LC_ALL=C grep -a -qF") { await gate.wait() }
    }
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let keys = MemoryKeys()
    let changes = Changes()
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(
        connector: ScriptedConnector { _, _ in host }, keys: keys, prompter: ScriptedPrompter(), changes: changes))
    link.connect()
    await eventually { gate.isWaiting }
    #expect(try keys.key(for: pinned.id) != nil)
    try keys.delete(for: pinned.id)
    gate.open()
    _ = try await reach(link, isConnected)
    await eventually { host.commands.contains { $0.contains("LC_ALL=C grep -a -vF") } }
    #expect(!changes.devices.contains { $0.authentication == .deviceKey })
    #expect(try keys.key(for: pinned.id) == nil)
    link.disconnect()
  }

  @Test func aKeyThatCannotBeReadIsNotReplacedByANewOne() async throws {
    let host = keyHost()
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let keys = UnreadableKeys()
    let earlier = Data(repeating: 1, count: 32)
    try keys.save(earlier, for: pinned.id)
    let (prompter, changes) = (ScriptedPrompter(), Changes())
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(
        connector: ScriptedConnector { _, _ in host }, keys: keys, prompter: prompter, changes: changes))
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(prompter.asked.contains { $0.hasPrefix("deviceKey:") })
    #expect(try keys.held.key(for: pinned.id) == earlier)
    #expect(!host.commands.contains { $0.contains("PUBLICKEY") })
    #expect(!changes.devices.contains { $0.authentication == .deviceKey })
    link.disconnect()
  }

  @Test func aKeyWhoseLineCouldNotBeTakenOutIsKept() async throws {
    let gate = Gate()
    let host = ScriptedHost(
      fingerprint: "SHA256:host",
      answer: { command in
        if command.contains("LC_ALL=C grep -a -vF") { return CommandResult(status: 1, stdout: "", stderr: "denied") }
        if command == RemoteShell.probe || command.hasPrefix("sh -c") {
          return CommandResult(status: 0, stdout: "", stderr: "")
        }
        return address()
      },
      channel: { _ in ScriptedChannel(acceptedKey: ownerKey, frames: [hello]) })
    host.gate = { command in
      if command.contains("LC_ALL=C grep -a -qF") && !command.contains("grep -a -vF") { await gate.wait() }
    }
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let keys = MemoryKeys()
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(
        connector: ScriptedConnector { _, _ in host }, keys: keys, prompter: ScriptedPrompter(), changes: Changes()))
    link.connect()
    await eventually { gate.isWaiting }
    link.disconnect()
    gate.open()
    await eventually { !(await host.isConnected) }
    #expect(host.commands.contains { $0.contains("LC_ALL=C grep -a -vF") })
    // Its line may still be on the host: the key stays, for the next add to reuse and for taking every key back.
    #expect(try keys.key(for: pinned.id) != nil)
  }

  @Test func aQuestionLeftUnansweredIsRememberedAsNothing() async throws {
    let host = keyHost()
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let prompter = ScriptedPrompter()
    prompter.keyAnswer = .some(nil)
    let changes = Changes()
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(connector: ScriptedConnector { _, _ in host }, prompter: prompter, changes: changes))
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(prompter.asked.contains { $0.hasPrefix("deviceKey:") })
    #expect(!changes.devices.contains { $0.deviceKey.declined })
    #expect(!host.commands.contains { $0.hasPrefix("sh -c") })
    link.disconnect()
  }

  @Test func aChannelOpenedAfterItsTimeoutIsClosed() async throws {
    let gate = Gate()
    let host = keyHost()
    host.gate = { command in
      if command.hasSuffix(" proxy") { await gate.wait() }
    }
    var pinned = device
    pinned.fingerprint = "SHA256:host"
    let prompter = ScriptedPrompter()
    prompter.addsKey = false
    let time = ManualTime()
    let link = ManagedDaemonLink(
      device: pinned,
      environment: environment(
        connector: ScriptedConnector { _, _ in host }, prompter: prompter, changes: Changes(), time: time))
    link.connect()
    await eventually { gate.isWaiting }
    // The proxy does not start in time: the attempt fails, and the channel it opens later is closed.
    await time.fireNext()
    _ = try await reach(link) { if case .waitingToRetry(.unreachable, _) = $0 { true } else { false } }
    gate.open()
    await eventually { host.opened.first?.closed == true }
    link.disconnect()
  }
}
