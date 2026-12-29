import Foundation
import OctoboardProtocol

/// A device's control and terminal connections over Direct or SSH. A link owns its retry policy
/// and supplies a fresh control stream after each reconnect.
public protocol DaemonLink: AnyObject, Sendable {
  var usesDirect: Bool { get }
  func suspendDirect(_ value: Bool, revision: UInt64) async
  func networkChanged() async

  /// The device this link reaches.
  var deviceID: Device.ID { get }

  /// The link's current state.
  var state: LinkState { get async }

  /// A paused Direct link will resume on unlock, so its page may wait for it.
  var loopbackState: LinkState { get async }

  /// The current state, then each change, for as long as the link exists. Every call gets its own stream.
  func states() -> AsyncStream<LinkState>

  /// Each control connection the link opens, one per connection made: read its events until they end (the link then
  /// reconnects and hands out the next). The `hello` has already been read and checked, so the first event is the
  /// `snapshot`. Every call gets its own stream, which receives the connections opened after the call, and the current
  /// one when there is one.
  func controlConnections() -> AsyncStream<any ControlConnection>

  /// Starts connecting, or retries at once when the link is waiting to retry or has stopped on a failure.
  func connect()

  /// An explicit retry may lift a remote delay. Launch, resume and network changes use ordinary connection attempts.
  func retry()

  /// Closes every connection and stops reconnecting until `connect()` is called again.
  func disconnect()

  /// Opens a terminal stream (`/ws/term/:target`) to a session or shell terminal, with the query parameters the
  /// request takes (`history`, ...). Throws when the link is not connected.
  func openTerminal(_ target: String, query: [URLQueryItem]) async throws -> any TerminalConnection

  /// Finds out whether something listens on `port` of the machine's own `host`, within a few seconds; throws the
  /// `LoopbackFailure` where nothing can be reached there.
  func probeLoopback(_ host: LoopbackHost, port: Int) async throws

  /// Connects to `port` of the machine's own `host`; throws a `LoopbackFailure`. The link is not connected again for it.
  func openLoopback(_ host: LoopbackHost, port: Int) async throws -> any LoopbackChannel
}

extension DaemonLink {
  public var loopbackState: LinkState { get async { await state } }
  public func retry() { connect() }
  public var usesDirect: Bool { false }
  public func suspendDirect(_ value: Bool, revision: UInt64) async {}
  public func networkChanged() async {}
}

/// Where a link stands.
public enum LinkState: Equatable, Sendable {
  /// Not connected and not trying: before the first `connect()`, or after `disconnect()`.
  case disconnected
  /// Connecting, or reconnecting after a drop.
  case connecting
  /// Connected to a daemon of this app's protocol generation.
  case connected(DaemonVersion)
  /// The last attempt failed with something that may pass; the link tries again at `retryAt`.
  case waitingToRetry(LinkFailure, retryAt: Date)
  /// The last attempt failed with something that does not pass by waiting; the link stays here until `connect()`.
  case stopped(LinkFailure)
}

/// The daemon a link reached.
public struct DaemonVersion: Equatable, Sendable {
  /// The daemon's release version.
  public var daemonVersion: String
  /// The protocol generation it speaks, which is `ProtocolGeneration.current` once connected.
  public var generation: Int

  public init(daemonVersion: String, generation: Int) {
    self.daemonVersion = daemonVersion
    self.generation = generation
  }
}

/// Why a link is not connected, each with its own message in the app.
public enum LinkFailure: Error, Equatable, Sendable {
  public enum SignIn: Equatable, Sendable {
    case password
    case privateKeyText
    case deviceKey(fallback: Device.Authentication)
  }

  case direct(DirectFailure)
  /// The host did not answer, or the network is down.
  case unreachable(detail: String)
  /// The host's key is not the one pinned for the device: the connection is refused.
  case hostKeyChanged(expected: String, actual: String)
  /// The host's key is not pinned yet and the user did not confirm it.
  case hostKeyNotConfirmed(fingerprint: String)
  /// The host refused the sign-in. Only the method is kept, never the credential.
  case authenticationFailed(method: SignIn = .password, detail: String)
  /// A password is needed and none was given.
  case passwordNeeded
  /// Private-key text is needed and none was given.
  case privateKeyNeeded
  /// The server does not accept password sign-in; it may ask for keyboard-interactive sign-in, which the app does not
  /// support yet.
  case passwordSignInNotOffered
  /// No `octoboardd` was found at any of the places tried.
  case octoboarddNotFound(tried: [String])
  /// No daemon runs on the host; one of the server form can be started (`LinkPrompter.offerToStartDaemon`).
  case noDaemon
  /// The daemon is the desktop application's, which runs only while the application does.
  case applicationNotRunning(detail: String)
  /// The daemon has no owner endpoint: remote access is off, or its build serves no browser.
  case noOwnerEndpoint(detail: String)
  /// The daemon's owner endpoint cannot be connected to.
  case endpointUnreachable(detail: String)
  /// Starting the daemon failed.
  case startFailed(detail: String)
  /// The daemon speaks another protocol generation; the link does not reconnect.
  case generationMismatch(daemon: DaemonVersion, appGeneration: Int)
  /// The daemon refused the owner key on the protocol connection.
  case keyRefused
  /// The key borrowed from the saved device named `lender` was not used, or not to the end.
  case borrowedKey(BorrowedKeyFailure, lender: String)
  /// Anything else.
  case failed(detail: String)

  /// Whether waiting may help: the link retries these on its own with a backoff.
  public var isTransient: Bool {
    switch self {
    case .unreachable, .endpointUnreachable, .failed: true
    default: false
    }
  }

  /// Whether this is a refusal (a sign-in, host key or owner key refused): the link tries again on its own only after
  /// a longer wait, as the desktop application does, and shows the failure meanwhile.
  public var isRefusal: Bool {
    switch self {
    case .authenticationFailed, .hostKeyChanged, .keyRefused: true
    default: false
    }
  }
}

/// What a link asks the user while connecting. The link calls these only during a `connect()` the user can see, and
/// each may take as long as the user does.
public protocol LinkPrompter: Sendable {
  /// The password of `user` on the device, or nil to cancel. Held for this link's reconnections only. A device that
  /// still signs in with its key is asked once the server refused that key.
  func password(for device: Device) async -> String?
  /// A private key pasted for the device, or nil to cancel. Held for this link's reconnections only, and never sent
  /// as a password. A device that still signs in with its key is asked once the server refused that key.
  func privateKeyText(for device: Device) async -> PrivateKeyText?
  /// Whether the host key with `fingerprint` (`SHA256:…`) is the device's, for a device with none pinned.
  func confirmHostKey(fingerprint: String, for device: Device) async -> Bool
  /// Whether to start the daemon of the server form on the device, where none runs.
  func offerToStartDaemon(on device: Device) async -> Bool
  /// Whether to add the app's own key for the device to the account's authorized keys: one line, marked `mark`, in
  /// `file` on the host. Asked after a sign-in with the password, until the user answers no; nil when no answer came
  /// (the question was cancelled, the device disconnected), which is remembered as nothing.
  func offerDeviceKey(file: String, mark: String, for device: Device) async -> DeviceKeyAnswer?
}

public struct PrivateKeyText: Sendable {
  public var key: String
  public var passphrase: String?

  public init(key: String, passphrase: String? = nil) {
    self.key = key
    self.passphrase = passphrase
  }
}

public extension LinkPrompter {
  func privateKeyText(for device: Device) async -> PrivateKeyText? { nil }
}

/// The user's answer to adding the device key.
public enum DeviceKeyAnswer: Sendable {
  case add
  /// No, remembered with the device until its key is turned on.
  case decline
}

/// One protocol connection on `/ws/control`.
public protocol ControlConnection: AnyObject, Sendable {
  /// The daemon's version, which its `hello` gave as the connection opened.
  var daemon: DaemonVersion { get }
  /// The daemon's events, in order; ends when the connection closes (by an error when it dropped).
  var events: AsyncThrowingStream<ControlOutput.Event, any Error> { get }
  /// Sends a request.
  func send(_ request: ControlInput.Request) async throws
  /// Sends a browse request.
  func send(_ request: ControlInput.BrowseRequest) async throws
  /// Closes the connection.
  func close() async
}

/// One terminal stream on `/ws/term/:target`.
public protocol TerminalConnection: AnyObject, Sendable {
  /// The daemon's frames, in order; ends when the stream closes.
  var frames: AsyncThrowingStream<TerminalFrame, any Error> { get }
  /// Sends raw input bytes (a binary frame).
  func send(input: Data) async throws
  /// Sends a control message (a text frame).
  func send(_ control: TerminalInput.TermControl) async throws
  /// Closes the stream.
  func close() async
}

/// A frame of a terminal stream.
public enum TerminalFrame: Equatable, Sendable {
  /// Raw terminal output.
  case output(Data)
  /// A JSON event, such as the `replay` mark.
  case event(TerminalOutput.TermEvent)
}
