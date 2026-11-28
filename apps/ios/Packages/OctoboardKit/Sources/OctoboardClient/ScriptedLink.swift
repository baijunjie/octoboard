import Foundation
import OctoboardProtocol
import OctoboardTransport
import Synchronization

/// A `DaemonLink` played from a script, in memory: the test double of the transport, also behind previews and the demo
/// devices. Like the real link it keeps itself connected: `connect()` makes an attempt, a dropped or closed connection
/// is followed by another, a transient failure is retried after `retryDelay` and any other stops the link. Each
/// connection it opens is handed to `onOpen`, which sends what the daemon would (the snapshot first).
public final class ScriptedLink: DaemonLink, Sendable {
  public let deviceID: Device.ID

  private struct State {
    var state: LinkState = .disconnected
    var stateListeners: [UUID: AsyncStream<LinkState>.Continuation] = [:]
    var connectionListeners: [UUID: AsyncStream<any ControlConnection>.Continuation] = [:]
    var current: ScriptedConnection?
    var connections: [ScriptedConnection] = []
    var failures: [LinkFailure] = []
    var onOpen: (@Sendable (ScriptedConnection) -> Void)?
    var terminals: (@Sendable (String, [URLQueryItem]) throws -> any TerminalConnection)?
    var loopback: (@Sendable (LoopbackHost, Int) throws -> any LoopbackChannel)?
    var active = false
    var attempts = 0
  }

  private let shared = Mutex(State())
  private let retryDelay: Duration
  private let version: DaemonVersion

  public init(
    deviceID: String, version: String = "0.1.0", retryDelay: Duration = .milliseconds(10),
    onOpen: (@Sendable (ScriptedConnection) -> Void)? = nil
  ) {
    self.deviceID = Device.ID(rawValue: deviceID)
    self.retryDelay = retryDelay
    self.version = DaemonVersion(daemonVersion: version, generation: ProtocolGeneration.current)
    shared.withLock { $0.onOpen = onOpen }
  }

  /// Replaces what each new connection is sent first.
  public func setOnOpen(_ onOpen: (@Sendable (ScriptedConnection) -> Void)?) {
    shared.withLock { $0.onOpen = onOpen }
  }

  /// Answers `openTerminal` with what `open` returns for the target and query (a `ScriptedTerminal`, say).
  public func setTerminals(_ open: (@Sendable (String, [URLQueryItem]) throws -> any TerminalConnection)?) {
    shared.withLock { $0.terminals = open }
  }

  /// Answers a connection to a port of the machine's loopback with what `open` returns (a `ScriptedLoopback`, say) or
  /// throws; without it nothing listens on any port.
  public func setLoopback(_ open: (@Sendable (LoopbackHost, Int) throws -> any LoopbackChannel)?) {
    shared.withLock { $0.loopback = open }
  }

  /// Makes the next attempts fail with `failures`, in order.
  public func failNextAttempts(_ failures: [LinkFailure]) {
    shared.withLock { $0.failures += failures }
  }

  /// Every connection opened so far, the newest last.
  public var connections: [ScriptedConnection] { shared.withLock { $0.connections } }

  /// The connection open now.
  public var current: ScriptedConnection? { shared.withLock { $0.current } }

  /// How many attempts to connect were made.
  public var attempts: Int { shared.withLock { $0.attempts } }

  /// Drops the open connection from the daemon's side, as `failure` when given; the link reconnects.
  public func dropCurrent(_ failure: LinkFailure? = nil) {
    current?.end(failure)
  }

  // MARK: DaemonLink

  public var state: LinkState {
    get async { shared.withLock { $0.state } }
  }

  public func states() -> AsyncStream<LinkState> {
    let (stream, continuation) = AsyncStream.makeStream(of: LinkState.self)
    let key = UUID()
    shared.withLock { state in
      continuation.yield(state.state)
      state.stateListeners[key] = continuation
    }
    continuation.onTermination = { [weak self] _ in
      self?.shared.withLock { _ = $0.stateListeners.removeValue(forKey: key) }
    }
    return stream
  }

  public func controlConnections() -> AsyncStream<any ControlConnection> {
    let (stream, continuation) = AsyncStream.makeStream(of: (any ControlConnection).self)
    let key = UUID()
    shared.withLock { state in
      if let current = state.current { continuation.yield(current) }
      state.connectionListeners[key] = continuation
    }
    continuation.onTermination = { [weak self] _ in
      self?.shared.withLock { _ = $0.connectionListeners.removeValue(forKey: key) }
    }
    return stream
  }

  public func connect() {
    shared.withLock { $0.active = true }
    attempt()
  }

  public func disconnect() {
    let current = shared.withLock { state -> ScriptedConnection? in
      state.active = false
      defer { state.current = nil }
      return state.current
    }
    current?.end(nil)
    set(.disconnected)
  }

  public func openTerminal(_ target: String, query: [URLQueryItem]) async throws -> any TerminalConnection {
    guard let open = shared.withLock({ $0.terminals }) else {
      throw LinkFailure.failed(detail: "The scripted link has no terminals.")
    }
    return try open(target, query)
  }

  public func probeLoopback(_ host: LoopbackHost, port: Int) async throws {
    await (try openLoopback(host, port: port)).close()
  }

  public func openLoopback(_ host: LoopbackHost, port: Int) throws -> any LoopbackChannel {
    let (open, connected) = shared.withLock { ($0.loopback, $0.current != nil) }
    guard connected else { throw LoopbackFailure.disconnected }
    guard let open else { throw LoopbackFailure.nothingListening }
    return try open(host, port)
  }

  // MARK: Attempts

  private func set(_ newState: LinkState) {
    let listeners = shared.withLock { state in
      state.state = newState
      return Array(state.stateListeners.values)
    }
    for listener in listeners { listener.yield(newState) }
  }

  private func attempt() {
    let (failure, active) = shared.withLock { state -> (LinkFailure?, Bool) in
      guard state.active else { return (nil, false) }
      state.attempts += 1
      return (state.failures.isEmpty ? nil : state.failures.removeFirst(), true)
    }
    guard active else { return }
    set(.connecting)
    if let failure {
      if failure.isTransient {
        set(.waitingToRetry(failure, retryAt: Date().addingTimeInterval(0.01)))
        scheduleAttempt()
      } else {
        shared.withLock { $0.active = false }
        set(.stopped(failure))
      }
      return
    }
    let connection = ScriptedConnection(daemon: version) { [weak self] connection in self?.ended(connection) }
    let (listeners, onOpen) = shared.withLock { state in
      state.current = connection
      state.connections.append(connection)
      return (Array(state.connectionListeners.values), state.onOpen)
    }
    set(.connected(version))
    for listener in listeners { listener.yield(connection) }
    onOpen?(connection)
  }

  private func ended(_ connection: ScriptedConnection) {
    let wasCurrent = shared.withLock { state -> Bool in
      guard state.current === connection else { return false }
      state.current = nil
      return state.active
    }
    if wasCurrent {
      set(.connecting)
      scheduleAttempt()
    }
  }

  private func scheduleAttempt() {
    let delay = retryDelay
    Task { [weak self] in
      try? await Task.sleep(for: delay)
      self?.attempt()
    }
  }
}

/// One in-memory control connection of a `ScriptedLink`.
public final class ScriptedConnection: ControlConnection, Sendable {
  public let daemon: DaemonVersion
  public let events: AsyncThrowingStream<ControlOutput.Event, any Error>
  private let continuation: AsyncThrowingStream<ControlOutput.Event, any Error>.Continuation
  private struct State {
    var sent: [ControlInput.Request] = []
    var browsed: [ControlInput.BrowseRequest] = []
    var closed = false
    var onSend: (@Sendable (ControlInput.Request, ScriptedConnection) -> Void)?
    var onBrowse: (@Sendable (ControlInput.BrowseRequest, ScriptedConnection) -> Void)?
  }
  private let shared = Mutex(State())
  private let onEnd: @Sendable (ScriptedConnection) -> Void

  init(daemon: DaemonVersion, onEnd: @escaping @Sendable (ScriptedConnection) -> Void) {
    self.daemon = daemon
    self.onEnd = onEnd
    (events, continuation) = AsyncThrowingStream.makeStream(of: ControlOutput.Event.self, throwing: (any Error).self)
  }

  /// The requests the client sent, oldest first.
  public var sent: [ControlInput.Request] { shared.withLock { $0.sent } }

  /// The browse requests the client sent, oldest first.
  public var browsed: [ControlInput.BrowseRequest] { shared.withLock { $0.browsed } }

  /// Called with each browse request the client sends, to answer it.
  public func setOnBrowse(_ onBrowse: (@Sendable (ControlInput.BrowseRequest, ScriptedConnection) -> Void)?) {
    shared.withLock { $0.onBrowse = onBrowse }
  }

  /// Whether the connection ended, from either side.
  public var isClosed: Bool { shared.withLock { $0.closed } }

  /// Called with each request the client sends, to answer it.
  public func setOnSend(_ onSend: (@Sendable (ControlInput.Request, ScriptedConnection) -> Void)?) {
    shared.withLock { $0.onSend = onSend }
  }

  /// Sends the client an event.
  public func deliver(_ event: ControlOutput.Event) {
    continuation.yield(event)
  }

  /// Sends the client an event written as the daemon writes it (`ProtocolFixtures`).
  public func deliver(_ frame: String) {
    guard let event = try? JSONDecoder().decode(ControlOutput.Event.self, from: Data(frame.utf8)) else {
      preconditionFailure("Not an event: \(frame)")
    }
    deliver(event)
  }

  /// Ends the connection, as `failure` when given.
  func end(_ failure: LinkFailure?) {
    let first = shared.withLock { state -> Bool in
      defer { state.closed = true }
      return !state.closed
    }
    guard first else { return }
    if let failure {
      continuation.finish(throwing: failure)
    } else {
      continuation.finish()
    }
    onEnd(self)
  }

  public func send(_ request: ControlInput.Request) async throws {
    let onSend = try shared.withLock { state -> (@Sendable (ControlInput.Request, ScriptedConnection) -> Void)? in
      if state.closed { throw LinkFailure.failed(detail: "The connection is closed.") }
      state.sent.append(request)
      return state.onSend
    }
    onSend?(request, self)
  }

  public func send(_ request: ControlInput.BrowseRequest) async throws {
    let onBrowse = try shared.withLock {
      state -> (@Sendable (ControlInput.BrowseRequest, ScriptedConnection) -> Void)? in
      if state.closed { throw LinkFailure.failed(detail: "The connection is closed.") }
      state.browsed.append(request)
      return state.onBrowse
    }
    onBrowse?(request, self)
  }

  public func close() async {
    end(nil)
  }
}

/// One in-memory terminal stream: what the daemon sends is delivered by the script, what the client sends is recorded
/// and handed to `onSend`.
public final class ScriptedTerminal: TerminalConnection, Sendable {
  /// Something the client sent.
  public enum Sent: Equatable, Sendable {
    case control(TerminalInput.TermControl)
    case input(Data)
  }

  public let frames: AsyncThrowingStream<TerminalFrame, any Error>
  private let continuation: AsyncThrowingStream<TerminalFrame, any Error>.Continuation
  private struct State {
    var sent: [Sent] = []
    var closed = false
    var onSend: (@Sendable (Sent, ScriptedTerminal) -> Void)?
  }
  private let shared = Mutex(State())

  public init(onSend: (@Sendable (Sent, ScriptedTerminal) -> Void)? = nil) {
    (frames, continuation) = AsyncThrowingStream.makeStream()
    shared.withLock { $0.onSend = onSend }
  }

  /// What the client sent, oldest first.
  public var sent: [Sent] { shared.withLock { $0.sent } }
  /// Whether the stream was closed, from either side.
  public var isClosed: Bool { shared.withLock { $0.closed } }

  /// Sends the client a frame.
  public func deliver(_ frame: TerminalFrame) { continuation.yield(frame) }
  /// Sends the client output.
  public func deliver(output: String) { continuation.yield(.output(Data(output.utf8))) }
  /// Ends the stream from the daemon's side.
  public func end() {
    shared.withLock { $0.closed = true }
    continuation.finish()
  }

  public func send(input: Data) async throws { record(.input(input)) }
  public func send(_ control: TerminalInput.TermControl) async throws { record(.control(control)) }
  public func close() async { end() }

  private func record(_ sent: Sent) {
    let onSend = shared.withLock { state in
      state.sent.append(sent)
      return state.onSend
    }
    onSend?(sent, self)
  }
}
