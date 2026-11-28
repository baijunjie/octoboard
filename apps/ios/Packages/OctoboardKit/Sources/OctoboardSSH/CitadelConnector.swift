@preconcurrency import Citadel
import Crypto
import Foundation
import NIOConcurrencyHelpers
import NIOCore
@preconcurrency import NIOSSH
import OctoboardTransport

/// Signs in to a device's machine over SSH with Citadel: the host key checked against the pinned fingerprint (or
/// returned for the user to confirm), then a password or the device key. Keyboard-interactive sign-in is not supported
/// (SwiftNIO SSH has no such method). A server that accepts no password sign-in cannot be told apart from a refused
/// password: Citadel gives its authentication delegate one call, so the methods the server lists after refusing never
/// reach it; both come back as `authenticationFailed`.
public struct CitadelConnector: RemoteHostConnector {
  public var connectTimeout: Duration

  public init(connectTimeout: Duration = .seconds(20)) {
    self.connectTimeout = connectTimeout
  }

  public func connect(to device: Device, credential: Credential, hostKey: HostKeyPolicy) async throws
    -> any RemoteHost
  {
    let validator = HostKeyCheck(policy: hostKey)
    let user = device.user
    let pastedKey: ParsedSSHKey?
    if case .privateKeyText(let text, let passphrase) = credential {
      do {
        pastedKey = try Self.parsePrivateKey(text, passphrase: passphrase)
      } catch {
        throw ConnectError.authenticationFailed(
          "the pasted private key could not be decoded or its passphrase is incorrect")
      }
    } else {
      pastedKey = nil
    }
    if case .deviceKey(let raw) = credential, (try? Curve25519.Signing.PrivateKey(rawRepresentation: raw)) == nil {
      throw ConnectError.authenticationFailed("the device key could not be read")
    }
    // A method is used up as it is tried, so each attempt makes its own.
    let authentication: @Sendable () -> SSHAuthenticationMethod = {
      switch credential {
      case .password(let password):
        return .passwordBased(username: user, password: password)
      case .deviceKey(let raw):
        // Checked above.
        // swift-format-ignore: NeverUseForceTry
        return .ed25519(username: user, privateKey: try! Curve25519.Signing.PrivateKey(rawRepresentation: raw))
      case .privateKeyText:
        switch pastedKey! {
        case .ed25519(let key): return .ed25519(username: user, privateKey: key)
        case .rsa(let key): return .rsa(username: user, privateKey: key)
        }
      }
    }
    var settings = SSHClientSettings(
      host: device.host, port: device.port, authenticationMethod: authentication,
      hostKeyValidator: .custom(validator))
    settings.connectTimeout = .seconds(connectTimeout.components.seconds)
    do {
      let client = try await SSHClient.connect(to: settings)
      do {
        let connection = try await client.connection()
        return CitadelHost(client: client, connection: connection, fingerprint: validator.seen ?? "")
      } catch {
        try? await client.close()
        throw error
      }
    } catch {
      if let mismatch = validator.mismatch {
        throw ConnectError.hostKeyMismatch(expected: mismatch.0, actual: mismatch.1)
      }
      if let unknown = validator.unknown {
        throw ConnectError.hostKeyUnknown(unknown)
      }
      switch error {
      case SSHClientError.unsupportedPasswordAuthentication:
        throw ConnectError.passwordNotAccepted
      case SSHClientError.allAuthenticationOptionsFailed, SSHClientError.unsupportedPrivateKeyAuthentication:
        throw ConnectError.authenticationFailed("\(user)@\(device.host) refused the sign-in")
      default:
        throw ConnectError.unreachable("\(device.host):\(device.port): \(error)")
      }
    }
  }

  private enum ParsedSSHKey: @unchecked Sendable {
    case ed25519(Curve25519.Signing.PrivateKey)
    case rsa(Insecure.RSA.PrivateKey)
  }

  private static func parsePrivateKey(_ text: String, passphrase: String?) throws -> ParsedSSHKey {
    let normalized =
      text.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }
      .joined(separator: "\n") + "\n"
    let decryptionKey = passphrase.map { Data($0.utf8) }
    switch try SSHKeyDetection.detectPrivateKeyType(from: normalized).rawValue {
    case "ssh-ed25519":
      return .ed25519(try Curve25519.Signing.PrivateKey(sshEd25519: normalized, decryptionKey: decryptionKey))
    case "ssh-rsa":
      return .rsa(try Insecure.RSA.PrivateKey(sshRsa: normalized, decryptionKey: decryptionKey))
    default:
      throw ConnectError.authenticationFailed("unsupported private key type")
    }
  }
}

/// The OpenSSH fingerprint of a public key: `SHA256:` and the unpadded base64 of the SHA-256 of its wire form.
public func fingerprint(of key: NIOSSHPublicKey) -> String {
  let line = String(openSSHPublicKey: key)
  let blob = line.split(separator: " ").dropFirst().first.flatMap { Data(base64Encoded: String($0)) } ?? Data()
  let digest = Data(SHA256.hash(data: blob)).base64EncodedString().replacingOccurrences(of: "=", with: "")
  return "SHA256:\(digest)"
}

/// Checks the host key the server presents against the policy, keeping what it saw.
final class HostKeyCheck: NIOSSHClientServerAuthenticationDelegate, @unchecked Sendable {
  private let policy: HostKeyPolicy
  private let lock = NSLock()
  private var _seen: String?
  private var _mismatch: (String, String)?
  private var _unknown: String?

  init(policy: HostKeyPolicy) { self.policy = policy }

  var seen: String? { lock.withLock { _seen } }
  var mismatch: (String, String)? { lock.withLock { _mismatch } }
  /// The key refused under `confirmFirst`.
  var unknown: String? { lock.withLock { _unknown } }

  func validateHostKey(hostKey: NIOSSHPublicKey, validationCompletePromise: EventLoopPromise<Void>) {
    let presented = fingerprint(of: hostKey)
    lock.withLock { _seen = presented }
    switch policy {
    case .confirmFirst:
      lock.withLock { _unknown = presented }
      validationCompletePromise.fail(ConnectError.hostKeyUnknown(presented))
    case .pinned(let expected):
      if Fingerprint.same(expected, presented) {
        validationCompletePromise.succeed(())
      } else {
        lock.withLock { _mismatch = (expected, presented) }
        validationCompletePromise.fail(ConnectError.hostKeyMismatch(expected: expected, actual: presented))
      }
    }
  }
}

/// A signed-in SSH connection.
final class CitadelHost: RemoteHost, @unchecked Sendable {
  private let client: SSHClient
  /// The connection the client's channels run over.
  private let connection: any Channel
  let fingerprint: String

  init(client: SSHClient, connection: any Channel, fingerprint: String) {
    self.client = client
    self.connection = connection
    self.fingerprint = fingerprint
  }

  var isConnected: Bool { get async { client.isConnected } }

  func run(_ command: String, timeout: Duration) async throws -> CommandResult {
    let connection = connection
    return try await withThrowingTaskGroup(of: CommandResult?.self) { group in
      group.addTask {
        var stdout = Data()
        var stderr = Data()
        // Nil until the host states it: a command killed by a signal, or a channel closed early, did not succeed.
        var status: Int?
        for try await event in try await CommandOutput.events(of: command, over: connection) {
          switch event {
          case .stdout(let data): stdout.append(data)
          case .stderr(let data): stderr.append(data)
          case .exited(let code): status = code
          }
        }
        // A cancelled wait ends the events as a closed channel does, and is not the host's end of the command.
        if status == nil { try Task.checkCancellation() }
        return CommandResult(
          status: status, stdout: String(decoding: stdout, as: UTF8.self),
          stderr: String(decoding: stderr, as: UTF8.self))
      }
      group.addTask {
        try await Task.sleep(for: timeout)
        return nil
      }
      defer { group.cancelAll() }
      guard let result = try await group.next() ?? nil else {
        throw ConnectError.unreachable("the host did not answer within \(timeout.components.seconds) seconds")
      }
      return result
    }
  }

  func open(_ command: String) async throws -> any ByteChannel {
    let channel = ExecChannel()
    let client = client
    let ready = AsyncStream<Result<Void, any Error>>.makeStream()
    let task = Task {
      do {
        try await client.withExec(command) { inbound, outbound in
          await channel.attach(Unchecked(outbound))
          ready.continuation.yield(.success(()))
          for try await output in inbound {
            if case .stdout(let buffer) = output { channel.receive(Data(buffer.readableBytesView)) }
          }
        }
        channel.finish(nil)
      } catch {
        ready.continuation.yield(.failure(error))
        channel.finish(error)
      }
    }
    channel.onClose = { task.cancel() }
    for await outcome in ready.stream {
      try outcome.get()
      break
    }
    return channel
  }

  func openLoopback(_ host: LoopbackHost, port: Int) async throws -> any LoopbackChannel {
    let stream = LoopbackStream()
    do {
      let channel = try await client.createDirectTCPIPChannel(
        using: .init(
          targetHost: host.rawValue, targetPort: port,
          originatorAddress: SocketAddress(ipAddress: "127.0.0.1", port: 0))
      ) { channel in
        // Read on demand (`LoopbackStream.next`), so the window the host sends into is what holds it back.
        channel.setOption(ChannelOptions.autoRead, value: false).flatMapThrowing {
          try channel.pipeline.syncOperations.addHandler(stream)
        }
      }
      return SSHLoopbackChannel(channel: channel, stream: stream)
    } catch let error as NIOSSHError where error.type == .channelSetupRejected {
      throw LoopbackFailure(rejection: String(describing: error))
    } catch {
      throw client.isConnected ? LoopbackFailure.failed(detail: String(describing: error)) : .disconnected
    }
  }

  func close() async {
    try? await client.close()
  }
}

extension SSHClient {
  /// The connection the client runs over, which Citadel keeps to itself: the parent of a channel it makes. That
  /// channel fails before it is opened, so the host is sent nothing.
  fileprivate func connection() async throws -> any Channel {
    struct NotOpened: Error {}
    let found = NIOLockedValueBox<(any Channel)?>(nil)
    do {
      _ = try await createDirectTCPIPChannel(
        using: .init(targetHost: "", targetPort: 0, originatorAddress: SocketAddress(ipAddress: "127.0.0.1", port: 0))
      ) { channel in
        found.withLockedValue { $0 = channel.parent }
        return channel.eventLoop.makeFailedFuture(NotOpened())
      }
    } catch is NotOpened {}
    guard let connection = found.withLockedValue({ $0 }) else {
      throw ConnectError.unreachable("the connection has no channel")
    }
    return connection
  }
}

/// What the host sends of one command. Citadel's own (`executeCommandStream`) ends the same way for a command that
/// exited with 0 and for one whose exit status never came, which a change to a host's files must tell apart.
private final class CommandOutput: ChannelInboundHandler {
  typealias InboundIn = SSHChannelData

  enum Event: Sendable {
    case stdout(Data)
    case stderr(Data)
    case exited(Int)
  }

  private let events: AsyncThrowingStream<Event, any Error>.Continuation

  private init(_ events: AsyncThrowingStream<Event, any Error>.Continuation) { self.events = events }

  /// Runs `command` in a session channel of its own over `connection`, and gives what comes of it until the channel
  /// closes; it fails where the connection does.
  static func events(of command: String, over connection: any Channel) async throws
    -> AsyncThrowingStream<Event, any Error>
  {
    let (stream, events) = AsyncThrowingStream<Event, any Error>.makeStream()
    let loop = connection.eventLoop
    let channel = try await loop.flatSubmit { () -> EventLoopFuture<any Channel> in
      let opened = loop.makePromise(of: (any Channel).self)
      do {
        let ssh = try connection.pipeline.syncOperations.handler(type: NIOSSHHandler.self)
        ssh.createChannel(opened) { channel, _ in
          // The host ends its output before it states the status, which must not close the channel.
          channel.setOption(ChannelOptions.allowRemoteHalfClosure, value: true).flatMapThrowing {
            try channel.pipeline.syncOperations.addHandler(CommandOutput(events))
          }
        }
      } catch {
        opened.fail(error)
      }
      let limit = loop.scheduleTask(in: .seconds(15)) {
        opened.fail(ConnectError.unreachable("the host did not open a channel within 15 seconds"))
      }
      opened.futureResult.whenComplete { _ in limit.cancel() }
      return opened.futureResult
    }.get()
    guard !Task.isCancelled else {
      channel.close(promise: nil)
      throw CancellationError()
    }
    try await channel.triggerUserOutboundEvent(SSHChannelRequestEvent.ExecRequest(command: command, wantReply: true))
    return stream
  }

  func userInboundEventTriggered(context: ChannelHandlerContext, event: Any) {
    switch event {
    case let status as SSHChannelRequestEvent.ExitStatus: events.yield(.exited(status.exitStatus))
    case is ChannelFailureEvent:
      events.finish(throwing: ConnectError.unreachable("the host refused to run a command"))
      context.close(promise: nil)
    default: context.fireUserInboundEventTriggered(event)
    }
  }

  func channelRead(context: ChannelHandlerContext, data: NIOAny) {
    let data = unwrapInboundIn(data)
    guard case .byteBuffer(let buffer) = data.data else { return }
    switch data.type {
    case .channel: events.yield(.stdout(Data(buffer.readableBytesView)))
    case .stdErr: events.yield(.stderr(Data(buffer.readableBytesView)))
    default: break
    }
  }

  func errorCaught(context: ChannelHandlerContext, error: any Error) { events.finish(throwing: error) }

  func handlerRemoved(context: ChannelHandlerContext) { events.finish() }
}

/// One `withExec` run as a byte channel: its standard output as `incoming`, writes to its standard input.
final class ExecChannel: ByteChannel, @unchecked Sendable {
  let incoming: AsyncThrowingStream<Data, any Error>
  private let continuation: AsyncThrowingStream<Data, any Error>.Continuation
  private let writer = Writer()
  var onClose: (@Sendable () -> Void)?

  init() {
    (incoming, continuation) = AsyncThrowingStream.makeStream()
  }

  func attach(_ outbound: Unchecked<TTYStdinWriter>) async { await writer.attach(outbound) }
  func receive(_ data: Data) { continuation.yield(data) }
  func finish(_ error: (any Error)?) { continuation.finish(throwing: error) }

  func write(_ data: Data) async throws {
    try await writer.write(data)
  }

  func close() async {
    continuation.finish()
    onClose?()
  }

  private actor Writer {
    private var outbound: Unchecked<TTYStdinWriter>?
    func attach(_ outbound: Unchecked<TTYStdinWriter>) { self.outbound = outbound }
    func write(_ data: Data) async throws {
      guard let outbound else { throw ConnectError.unreachable("the channel is not open") }
      try await outbound.value.write(ByteBuffer(bytes: data))
    }
  }
}

/// A value of a type the library does not mark `Sendable` but which is safe to hand to another task here: a channel
/// writer, used by one actor at a time.
struct Unchecked<Value>: @unchecked Sendable {
  let value: Value
  init(_ value: Value) { self.value = value }
}
