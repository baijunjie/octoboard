@preconcurrency import Citadel
import Crypto
import Foundation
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
      }
    }
    var settings = SSHClientSettings(
      host: device.host, port: device.port, authenticationMethod: authentication,
      hostKeyValidator: .custom(validator))
    settings.connectTimeout = .seconds(connectTimeout.components.seconds)
    do {
      let client = try await SSHClient.connect(to: settings)
      return CitadelHost(client: client, fingerprint: validator.seen ?? "")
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
  let fingerprint: String

  init(client: SSHClient, fingerprint: String) {
    self.client = client
    self.fingerprint = fingerprint
  }

  var isConnected: Bool { get async { client.isConnected } }

  func run(_ command: String, timeout: Duration) async throws -> CommandResult {
    let client = client
    return try await withThrowingTaskGroup(of: CommandResult?.self) { group in
      group.addTask {
        var stdout = Data()
        var stderr = Data()
        var status: Int? = 0
        do {
          for try await chunk in try await client.executeCommandStream(command) {
            switch chunk {
            case .stdout(let buffer): stdout.append(contentsOf: buffer.readableBytesView)
            case .stderr(let buffer): stderr.append(contentsOf: buffer.readableBytesView)
            }
          }
        } catch let failed as SSHClient.CommandFailed {
          status = failed.exitCode
        }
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

  func close() async {
    try? await client.close()
  }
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
