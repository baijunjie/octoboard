import Citadel
import Crypto
import Foundation
import NIOCore
import NIOPosix
@preconcurrency import NIOSSH
import OctoboardProtocol
import OctoboardTransport
import Testing

@testable import OctoboardSSH

// MARK: - A scripted SSH server

/// Accepts the password `secret` for `me`, and any public key in `keys`, as the methods `methods` allow.
final class Authentication: NIOSSHServerUserAuthenticationDelegate, @unchecked Sendable {
  let supportedAuthenticationMethods: NIOSSHAvailableUserAuthenticationMethods
  let keys: [NIOSSHPublicKey]
  private let lock = NSLock()
  private var received = 0
  /// How many sign-in requests reached the server.
  var requests: Int { lock.withLock { received } }

  init(methods: NIOSSHAvailableUserAuthenticationMethods, keys: [NIOSSHPublicKey] = []) {
    supportedAuthenticationMethods = methods
    self.keys = keys
  }

  func requestReceived(
    request: NIOSSHUserAuthenticationRequest, responsePromise: EventLoopPromise<NIOSSHUserAuthenticationOutcome>
  ) {
    lock.withLock { received += 1 }
    switch request.request {
    case .password(let password)
    where supportedAuthenticationMethods.contains(.password) && request.username == "me"
      && password.password == "secret":
      responsePromise.succeed(.success)
    case .publicKey(let offer) where request.username == "me" && keys.contains(offer.publicKey):
      responsePromise.succeed(.success)
    default:
      responsePromise.succeed(.failure)
    }
  }
}

/// Answers commands as a machine with `octoboardd` and a daemon would: `address --json` with the owner key, the device
/// key installation, and `proxy` as the daemon's WebSocket, which sends a `hello`.
final class Machine: ExecDelegate, @unchecked Sendable {
  struct Context: ExecCommandContext { func terminate() async throws {} }

  static let ownerKey = String(repeating: "c3", count: 32)
  private let lock = NSLock()
  private(set) var commands: [String] = []
  private var proxyWaiters: [(count: Int, continuation: CheckedContinuation<Void, Never>)] = []

  /// Suspends until `count` proxies have been started on the machine; it resumes on the start itself, so no clock is
  /// involved. A test that waits on it takes a `timeLimit` to bound a hang.
  func proxies(reaching count: Int) async {
    await withCheckedContinuation { continuation in
      lock.lock()
      if commands.filter({ $0.hasSuffix(" proxy") }).count >= count {
        lock.unlock()
        continuation.resume()
      } else {
        proxyWaiters.append((count, continuation))
        lock.unlock()
      }
    }
  }

  func setEnvironmentValue(_ value: String, forKey key: String) async throws {}

  func start(command: String, outputHandler: ExecOutputHandler) async throws -> ExecCommandContext {
    let ready: [CheckedContinuation<Void, Never>] = lock.withLock {
      commands.append(command)
      let started = commands.filter { $0.hasSuffix(" proxy") }.count
      let ready = proxyWaiters.filter { $0.count <= started }.map(\.continuation)
      proxyWaiters.removeAll { $0.count <= started }
      return ready
    }
    for continuation in ready { continuation.resume() }
    let out = outputHandler.stdoutPipe.fileHandleForWriting
    let err = outputHandler.stderrPipe.fileHandleForWriting
    let finish = { (status: Int) in
      try? out.close()
      try? err.close()
      DispatchQueue.global().asyncAfter(deadline: .now() + 0.2) { outputHandler.succeed(exitCode: status) }
    }
    DispatchQueue.global().async {
      if command == RemoteShell.probe {
        out.write(Data("%OS% \n".utf8))
        finish(0)
      } else if command.hasSuffix("address --json") {
        out.write(
          Data(
            #"{"owner_key":"\#(Self.ownerKey)","generation":\#(ProtocolGeneration.current),"daemon_version":"0.1.0-test"}"#
              .utf8))
        finish(0)
      } else if command.hasPrefix("sh -c") {
        finish(0)
      } else if command.hasSuffix(" proxy") {
        Self.serveWebSocket(input: outputHandler.stdinPipe.fileHandleForReading, output: out)
      } else if command == "fail" {
        err.write(Data("it failed\n".utf8))
        finish(3)
      } else {
        finish(127)
      }
    }
    return Context()
  }

  /// Reads the handshake from `input`, answers it and sends a `hello`; then keeps the connection open.
  static func serveWebSocket(input: FileHandle, output: FileHandle) {
    var request = Data()
    while !request.contains(Data("\r\n\r\n".utf8)) {
      let chunk = input.availableData
      if chunk.isEmpty { return }
      request.append(chunk)
    }
    let text = String(decoding: request, as: UTF8.self)
    guard text.contains("key=\(ownerKey)") else {
      output.write(Data("HTTP/1.1 401 Unauthorized\r\n\r\n".utf8))
      return
    }
    let key = text.components(separatedBy: "\r\n").first { $0.hasPrefix("Sec-WebSocket-Key: ") }?.dropFirst(19) ?? ""
    let accept = Data(Insecure.SHA1.hash(data: Data((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").utf8)))
      .base64EncodedString()
    output.write(
      Data(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: \(accept)\r\n\r\n"
          .utf8))
    let hello = Data(
      #"{"type":"hello","generation":\#(ProtocolGeneration.current),"daemon_version":"0.1.0-test"}"#.utf8)
    output.write(Data([0x81, UInt8(hello.count)]) + hello)
  }
}

struct Server {
  let server: SSHServer
  let port: Int
  let hostKey: NIOSSHPrivateKey
  let machine: Machine
  let authentication: Authentication

  static func start(methods: NIOSSHAvailableUserAuthenticationMethods, keys: [NIOSSHPublicKey] = []) async throws
    -> Server
  {
    let hostKey = NIOSSHPrivateKey(ed25519Key: .init())
    // Citadel does not say which port it bound, so a free one is picked here.
    var attempt = 0
    while true {
      let port = Int.random(in: 41000...48999)
      do {
        let authentication = Authentication(methods: methods, keys: keys)
        let server = try await SSHServer.host(
          host: "127.0.0.1", port: port, hostKeys: [hostKey], authenticationDelegate: authentication)
        let machine = Machine()
        server.enableExec(withDelegate: machine)
        return Server(server: server, port: port, hostKey: hostKey, machine: machine, authentication: authentication)
      } catch {
        attempt += 1
        if attempt > 20 { throw error }
      }
    }
  }

  var device: Device { Device(user: "me", host: "127.0.0.1", port: port) }
  var fingerprint: String { OctoboardSSH.fingerprint(of: hostKey.publicKey) }
}

/// Runs no command, and ends each as its text says: with that exit status, or, as Citadel's server never does, with a
/// signal, with nothing at all, with the end of its output alone, by refusing it or by dropping the connection.
private final class CommandEnds: ChannelInboundHandler {
  typealias InboundIn = SSHChannelData

  func userInboundEventTriggered(context: ChannelHandlerContext, event: Any) {
    guard let request = event as? SSHChannelRequestEvent.ExecRequest else {
      context.fireUserInboundEventTriggered(event)
      return
    }
    let channel = context.channel
    if request.command == "refuse" {
      channel.triggerUserOutboundEvent(ChannelFailureEvent(), promise: nil)
      return
    }
    channel.triggerUserOutboundEvent(ChannelSuccessEvent(), promise: nil)
    channel.writeAndFlush(
      SSHChannelData(type: .channel, data: .byteBuffer(ByteBuffer(string: "partly"))), promise: nil)
    if request.command == "output ends" {
      channel.close(mode: .output, promise: nil)
      return
    }
    if request.command == "drop" {
      channel.parent?.close(promise: nil)
      return
    }
    if let status = Int(request.command) {
      channel.triggerUserOutboundEvent(SSHChannelRequestEvent.ExitStatus(exitStatus: status), promise: nil)
    } else if request.command == "signal" {
      channel.triggerUserOutboundEvent(
        SSHChannelRequestEvent.ExitSignal(signalName: "KILL", errorMessage: "", language: "", dumpedCore: false),
        promise: nil)
    }
    channel.close(promise: nil)
  }

  /// A server on a port of its own, which takes the password `secret` for `me`.
  static func serve(hostKey: NIOSSHPrivateKey) async throws -> any Channel {
    try await ServerBootstrap(group: MultiThreadedEventLoopGroup.singleton)
      .childChannelInitializer { channel in
        channel.eventLoop.makeCompletedFuture {
          try channel.pipeline.syncOperations.addHandler(
            NIOSSHHandler(
              role: .server(.init(hostKeys: [hostKey], userAuthDelegate: Authentication(methods: .password))),
              allocator: channel.allocator,
              inboundChildChannelInitializer: { child, _ in
                child.eventLoop.makeCompletedFuture {
                  try child.pipeline.syncOperations.addHandler(CommandEnds())
                }
              }))
        }
      }
      .bind(host: "127.0.0.1", port: 0).get()
  }
}

// MARK: - Tests

@Suite(.serialized) struct ScriptedServerTests {
  /// A change to a host's files that ended without a status is not one that was made.
  @Test func aCommandThatEndsWithoutAnExitStatusHasNone() async throws {
    let (server, host) = try await commandEnds()
    defer { server.close(promise: nil) }
    for (command, status) in [("0", 0), ("5", 5), ("signal", nil), ("silence", nil)] as [(String, Int?)] {
      let result = try await host.run(command, timeout: .seconds(10))
      #expect(result == CommandResult(status: status, stdout: "partly", stderr: ""), "\(command)")
      #expect((AuthorizedKeys.failure(of: .remove(body: "KEY"), result) == nil) == (status == 0), "\(command)")
    }
    await host.close()
  }

  /// None of these is an end the host gave the command. The dropped connection comes last, being the one they share.
  @Test(.timeLimit(.minutes(1))) func aCommandWhoseEndNeverComesFails() async throws {
    let (server, host) = try await commandEnds()
    defer { server.close(promise: nil) }
    for (command, timeout) in [("output ends", 1), ("refuse", 30), ("drop", 30)] {
      await #expect(throws: (any Error).self, "\(command)") {
        _ = try await host.run(command, timeout: .seconds(timeout))
      }
    }
    await host.close()
  }

  private func commandEnds() async throws -> (any Channel, any RemoteHost) {
    let hostKey = NIOSSHPrivateKey(ed25519Key: .init())
    let server = try await CommandEnds.serve(hostKey: hostKey)
    let port = try #require(server.localAddress?.port)
    let host = try await CitadelConnector().connect(
      to: Device(user: "me", host: "127.0.0.1", port: port), credential: .password("secret"),
      hostKey: .pinned(fingerprint(of: hostKey.publicKey)))
    return (server, host)
  }

  @Test func aPasswordSignInRunsCommandsWithTheirStatusAndOutput() async throws {
    let server = try await Server.start(methods: .password)
    defer { Task { try? await server.server.close() } }
    let host = try await CitadelConnector().connect(
      to: server.device, credential: .password("secret"), hostKey: .pinned(server.fingerprint))
    #expect(host.fingerprint == server.fingerprint)
    #expect(host.fingerprint.hasPrefix("SHA256:"))
    let probe = try await host.run(RemoteShell.probe, timeout: .seconds(10))
    #expect(probe == CommandResult(status: 0, stdout: "%OS% \n", stderr: ""))
    let failed = try await host.run("fail", timeout: .seconds(10))
    #expect(failed.status == 3)
    #expect(failed.stderr == "it failed\n")
    await host.close()
  }

  @Test func aWrongPasswordIsRefused() async throws {
    let server = try await Server.start(methods: .password)
    defer { Task { try? await server.server.close() } }
    await #expect(throws: ConnectError.self) {
      _ = try await CitadelConnector().connect(
        to: server.device, credential: .password("wrong"), hostKey: .pinned(server.fingerprint))
    }
  }

  @Test func aChangedHostKeyIsRefusedWithBothFingerprints() async throws {
    let server = try await Server.start(methods: .password)
    defer { Task { try? await server.server.close() } }
    do {
      _ = try await CitadelConnector().connect(
        to: server.device, credential: .password("secret"), hostKey: .pinned("SHA256:someoneelse"))
      Issue.record("connected")
    } catch let error as ConnectError {
      #expect(error == .hostKeyMismatch(expected: "SHA256:someoneelse", actual: server.fingerprint))
    }
  }

  @Test func anUnpinnedHostKeyStopsTheConnectionBeforeSigningIn() async throws {
    let server = try await Server.start(methods: .password)
    defer { Task { try? await server.server.close() } }
    do {
      _ = try await CitadelConnector().connect(
        to: server.device, credential: .password("secret"), hostKey: .confirmFirst)
      Issue.record("connected")
    } catch let error as ConnectError {
      #expect(error == .hostKeyUnknown(server.fingerprint))
    }
    #expect(server.authentication.requests == 0)
  }

  /// Citadel cannot tell a server that accepts no password apart from a refused password (see `CitadelConnector`).
  @Test func aServerWithoutPasswordSignInIsARefusedSignIn() async throws {
    let server = try await Server.start(methods: .publicKey)
    defer { Task { try? await server.server.close() } }
    do {
      _ = try await CitadelConnector().connect(
        to: server.device, credential: .password("secret"), hostKey: .pinned(server.fingerprint))
      Issue.record("connected")
    } catch let error as ConnectError {
      guard case .authenticationFailed = error else { Issue.record("\(error)"); return }
    }
  }

  /// The link over real SSH up to the protocol connection: password sign-in, the shell probe, `address --json`, the
  /// device key installed and a sign-in with it, then a second link that signs in with the key asking nothing. The
  /// protocol connection itself is covered over a scripted channel (`LinkFlowTests`) and against OpenSSH: this
  /// server attaches an exec's standard input only once the command has started, so a handshake written right after
  /// the exec request can be lost here, which OpenSSH buffers.
  @Test(.timeLimit(.minutes(1))) func theLinkSignsInInstallsTheDeviceKeyAndSignsInWithItOverSSH() async throws {
    let keys = MemoryKeys()
    let maker = Ed25519KeyMaker()
    let deviceKey = maker.makeKey()
    let publicKey = NIOSSHPrivateKey(ed25519Key: try Curve25519.Signing.PrivateKey(rawRepresentation: deviceKey))
      .publicKey
    let server = try await Server.start(methods: [.password, .publicKey], keys: [publicKey])
    defer { Task { try? await server.server.close() } }
    let changes = Recorded()
    let device = server.device
    try keys.save(deviceKey, for: device.id)
    let prompter = Prompter()
    var environment = ManagedDaemonLink.Environment(
      connector: CitadelConnector(connectTimeout: .seconds(4)), keys: keys, keyMaker: maker, prompter: prompter,
      deviceName: "Test Phone", appName: "Octoboard", deviceChanged: { _, changed in changes.record(changed) })
    environment.commandTimeout = .seconds(2)

    let first = ManagedDaemonLink(device: device, environment: environment)
    first.connect()
    await server.machine.proxies(reaching: 1)
    first.disconnect()
    // The password, the host key, and adding the device key.
    #expect(prompter.count == 3)
    #expect(server.machine.commands.contains { $0.hasPrefix("sh -c") && $0.contains("Octoboard on Test Phone") })
    #expect(server.machine.commands.contains("'octoboardd' address --json"))
    let saved = try #require(changes.last)
    #expect(saved.fingerprint == server.fingerprint)
    #expect(saved.authentication == .deviceKey)

    let second = ManagedDaemonLink(device: saved, environment: environment)
    second.connect()
    await server.machine.proxies(reaching: 2)
    second.disconnect()
    #expect(prompter.count == 3)
  }
}

// MARK: - Helpers

final class MemoryKeys: DeviceKeyStore, @unchecked Sendable {
  private let lock = NSLock()
  private var keys: [Device.ID: Data] = [:]
  func key(for device: Device.ID) throws -> Data? { lock.withLock { keys[device] } }
  func save(_ key: Data, for device: Device.ID) throws { lock.withLock { keys[device] = key } }
  func delete(for device: Device.ID) throws { _ = lock.withLock { keys.removeValue(forKey: device) } }
  func storedDevices() throws -> [Device.ID] { lock.withLock { Array(keys.keys) } }
}

final class Prompter: LinkPrompter, @unchecked Sendable {
  private let lock = NSLock()
  private var asked = 0
  var count: Int { lock.withLock { asked } }
  func password(for device: Device) async -> String? {
    lock.withLock { asked += 1 }
    return "secret"
  }
  func confirmHostKey(fingerprint: String, for device: Device) async -> Bool {
    lock.withLock { asked += 1 }
    return true
  }
  func offerToStartDaemon(on device: Device) async -> Bool { false }
  func offerDeviceKey(file: String, mark: String, for device: Device) async -> DeviceKeyAnswer? {
    lock.withLock { asked += 1 }
    return .add
  }
}

final class Recorded: @unchecked Sendable {
  private let lock = NSLock()
  private var devices: [Device] = []
  func record(_ device: Device) { lock.withLock { devices.append(device) } }
  var last: Device? { lock.withLock { devices.last } }
}
