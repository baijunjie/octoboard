import Foundation
import Network

/// The listening sockets of a forward on this phone's `127.0.0.1` and `::1`, at one port. No other interface is ever
/// listened on.
final class LoopbackListeners: Sendable {
  typealias Accept = @Sendable (LocalConnection) -> Void

  /// How many ports the system is asked for before a free pair is given up on.
  private static let tries = 8
  /// How long a port of this phone is given to answer when finding out whether something listens at it.
  private static let probeTime: Duration = .milliseconds(500)
  private static let queue = DispatchQueue(label: "octoboard.loopback")

  let port: Int
  private let sockets: [Socket]

  private init(port: Int, sockets: [Socket]) {
    self.port = port
    self.sockets = sockets
  }

  /// Listens at `preferred` where nothing on this phone answers there and both addresses can be had, else at a port the
  /// system gives.
  static func bind(preferring preferred: Int, accept: @escaping Accept) async throws -> LoopbackListeners {
    if let bound = try? await bind(exactly: preferred, accept: accept) { return bound }
    var last: (any Error)?
    for _ in 0..<tries {
      do { return try await pair(0, accept: accept) } catch { last = error }
    }
    throw last ?? NWError.posix(.EADDRINUSE)
  }

  /// Listens at `port` or fails. A connection is tried first, since a bind alone does not show that nothing is there: a
  /// program listening on every interface can leave the loopback address free to bind.
  static func bind(exactly port: Int, accept: @escaping Accept) async throws -> LoopbackListeners {
    for host in [LoopbackHost.ipv4, .ipv6] where await answers(host, port) { throw NWError.posix(.EADDRINUSE) }
    return try await pair(port, accept: accept)
  }

  /// Closes the sockets, returning once the port is let go. Connections already accepted go on.
  func close() async {
    for socket in sockets { await socket.close() }
  }

  /// Both addresses at `port`, 0 for one the system gives. `::1` is left out only where the system has none.
  private static func pair(_ port: Int, accept: @escaping Accept) async throws -> LoopbackListeners {
    let first = try await Socket.open(.ipv4, port, on: queue, accept: accept)
    do {
      let second = try await Socket.open(.ipv6, first.port, on: queue, accept: accept)
      return LoopbackListeners(port: first.port, sockets: [first, second])
    } catch NWError.posix(.EADDRNOTAVAIL) {
      return LoopbackListeners(port: first.port, sockets: [first])
    } catch {
      await first.close()
      throw error
    }
  }

  /// Whether anything on this phone answers at `port` of `host`.
  private static func answers(_ host: LoopbackHost, _ port: Int) async -> Bool {
    guard let endpoint = NWEndpoint.Port(rawValue: UInt16(clamping: port)) else { return false }
    let connection = NWConnection(host: host.endpoint, port: endpoint, using: .tcp)
    let answer = Once<Bool>()
    connection.stateUpdateHandler = { state in
      switch state {
      case .ready: answer.give(true)
      case .waiting, .failed, .cancelled: answer.give(false)
      case .setup, .preparing: break
      @unknown default: break
      }
    }
    connection.start(queue: queue)
    let limit = Task {
      try? await Task.sleep(for: probeTime)
      answer.give(false)
    }
    defer {
      limit.cancel()
      connection.cancel()
    }
    return await answer.value()
  }

  /// One listening socket.
  private final class Socket: Sendable {
    let port: Int
    private let listener: NWListener
    private let ended: Once<Void>

    private init(port: Int, listener: NWListener, ended: Once<Void>) {
      self.port = port
      self.listener = listener
      self.ended = ended
    }

    static func open(_ host: LoopbackHost, _ port: Int, on queue: DispatchQueue, accept: @escaping Accept) async throws
      -> Socket
    {
      let options = NWProtocolTCP.Options()
      options.noDelay = true
      let parameters = NWParameters(tls: nil, tcp: options)
      parameters.requiredLocalEndpoint = .hostPort(
        host: host.endpoint, port: NWEndpoint.Port(rawValue: UInt16(clamping: port)) ?? .any)
      // Lets the port be had again right after a listener of the app's own let it go.
      parameters.allowLocalEndpointReuse = true
      let listener = try NWListener(using: parameters)
      let opened = Once<Result<Int, NWError>>()
      let ended = Once<Void>()
      listener.newConnectionHandler = { connection in
        accept(LocalConnection(connection, queue: queue))
      }
      listener.stateUpdateHandler = { [weak listener] state in
        switch state {
        case .ready: opened.give(.success(Int(listener?.port?.rawValue ?? 0)))
        case .waiting(let error), .failed(let error):
          opened.give(.failure(error))
          listener?.cancel()
        case .cancelled:
          opened.give(.failure(.posix(.ECANCELED)))
          ended.give(())
        case .setup: break
        @unknown default: break
        }
      }
      listener.start(queue: queue)
      return Socket(port: try await opened.value().get(), listener: listener, ended: ended)
    }

    func close() async {
      listener.cancel()
      await ended.value()
    }
  }
}

extension LoopbackHost {
  fileprivate var endpoint: NWEndpoint.Host {
    switch self {
    case .ipv4: .ipv4(.loopback)
    case .ipv6: .ipv6(.loopback)
    }
  }
}

/// A connection made to a forward's port on this phone.
final class LocalConnection: LoopbackChannel {
  /// The most read at a time.
  private static let chunk = 64 * 1024
  private let connection: NWConnection
  private let finished = Flag()

  init(_ connection: NWConnection, queue: DispatchQueue) {
    self.connection = connection
    connection.start(queue: queue)
  }

  func read() async throws -> Data? {
    if finished.value { return nil }
    return try await withCheckedThrowingContinuation { continuation in
      connection.receive(minimumIncompleteLength: 1, maximumLength: Self.chunk) { [finished] data, _, isLast, error in
        if isLast { finished.set() }
        if let data, !data.isEmpty {
          continuation.resume(returning: data)
        } else if let error {
          continuation.resume(throwing: error)
        } else {
          continuation.resume(returning: nil)
        }
      }
    }
  }

  func write(_ data: Data) async throws { try await send(data, last: false) }

  func finishWriting() async throws { try await send(nil, last: true) }

  private func send(_ data: Data?, last: Bool) async throws {
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
      connection.send(
        content: data, contentContext: last ? .finalMessage : .defaultMessage, isComplete: last,
        completion: .contentProcessed { error in
          if let error { continuation.resume(throwing: error) } else { continuation.resume() }
        })
    }
  }

  func close() { connection.cancel() }
}

/// A value given once, later ones dropped, and waited for by one task or more.
private final class Once<Value: Sendable>: @unchecked Sendable {
  private let lock = NSLock()
  private var given: Value?
  private var waiting: [CheckedContinuation<Value, Never>] = []

  func give(_ value: Value) {
    let waiters = lock.withLock {
      guard given == nil else { return [CheckedContinuation<Value, Never>]() }
      given = value
      defer { waiting = [] }
      return waiting
    }
    for waiter in waiters { waiter.resume(returning: value) }
  }

  func value() async -> Value {
    await withCheckedContinuation { continuation in
      let known: Value? = lock.withLock {
        if given == nil { waiting.append(continuation) }
        return given
      }
      if let known { continuation.resume(returning: known) }
    }
  }
}
