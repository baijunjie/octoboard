import Foundation

/// The seam between the link's logic and what carries it: an SSH implementation (`OctoboardSSH`) provides these, and
/// the tests provide scripted ones.

/// A duplex byte stream: one `octoboardd proxy` run, whose standard input and output carry one HTTP or WebSocket
/// connection to the daemon.
public protocol ByteChannel: AnyObject, Sendable {
  /// The bytes received, in order; ends when the other side closes.
  var incoming: AsyncThrowingStream<Data, any Error> { get }
  func write(_ data: Data) async throws
  func close() async
}

/// A signed-in connection to a device's machine.
public protocol RemoteHost: AnyObject, Sendable {
  /// The host key fingerprint the machine presented (`SHA256:…`).
  var fingerprint: String { get }
  /// Runs `command` to the end, within `timeout`.
  func run(_ command: String, timeout: Duration) async throws -> CommandResult
  /// Runs `command` with its standard input and output as a byte channel.
  func open(_ command: String) async throws -> any ByteChannel
  /// Connects to `port` of the machine's own `host`; throws a `LoopbackFailure`.
  func openLoopback(_ host: LoopbackHost, port: Int) async throws -> any LoopbackChannel
  /// Whether the connection is still up.
  var isConnected: Bool { get async }
  func close() async
}

/// How a device's machine is signed in to.
public enum Credential: Sendable {
  case password(String)
  /// A private key pasted for this connection, with its optional passphrase. Neither value is persisted.
  case privateKeyText(String, passphrase: String?)
  /// The device key's private key, raw Ed25519 bytes.
  case deviceKey(Data)
}

/// What deciding about a host key the connector asks.
public enum HostKeyPolicy: Sendable {
  /// Accept only a key with this fingerprint.
  case pinned(String)
  /// Accept no key: the connection stops at the key exchange, before any credential is sent, with
  /// `ConnectError.hostKeyUnknown` naming the fingerprint presented, for the caller to have it confirmed and connect
  /// again with it pinned. A first connection is made this way, so a password never reaches an unconfirmed host.
  case confirmFirst
}

/// Why signing in to a machine failed.
public enum ConnectError: Error, Equatable, Sendable {
  case unreachable(String)
  case hostKeyMismatch(expected: String, actual: String)
  /// The host presented this key under `HostKeyPolicy.confirmFirst`; nothing was sent to it.
  case hostKeyUnknown(String)
  case authenticationFailed(String)
  /// The server does not offer password sign-in (it may want keyboard-interactive, which the app does not support).
  case passwordNotAccepted
}

/// Signs in to devices' machines.
public protocol RemoteHostConnector: Sendable {
  func connect(to device: Device, credential: Credential, hostKey: HostKeyPolicy) async throws -> any RemoteHost
}

/// Where device keys are kept: one Ed25519 private key per device.
public protocol DeviceKeyStore: Sendable {
  /// The device's private key, raw Ed25519 bytes, or nil when there is none.
  func key(for device: Device.ID) throws -> Data?
  func save(_ key: Data, for device: Device.ID) throws
  func delete(for device: Device.ID) throws
  /// Every device the store holds a private key for, saved or not: a key kept for a device no longer saved (one the
  /// store refused to delete as it was removed) is found only this way.
  func storedDevices() throws -> [Device.ID]
}

/// Makes device key pairs, which the SSH layer knows how to write.
public protocol DeviceKeyMaker: Sendable {
  /// A new private key (raw Ed25519 bytes).
  func makeKey() -> Data
  /// The OpenSSH public key of `key`, `ssh-ed25519 <base64>`.
  func publicKey(of key: Data) throws -> String
}

/// The reconnection schedule after a drop: as the desktop remote window's, 1, 2, 4, 8, 16 then 30 seconds after
/// consecutive failures, and 5 minutes after a refusal (a host key or sign-in refused).
public enum Backoff {
  public static func delay(afterFailures failures: Int) -> Duration {
    guard failures > 0 else { return .zero }
    return .seconds(min(1 << min(failures - 1, 5), 30))
  }

  public static let afterRefusal: Duration = .seconds(300)
}
