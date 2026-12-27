import Foundation
import OctoboardProtocol

/// A control connection on a WebSocket: reads the `hello` first, then hands the events on. The heartbeat (pings, and
/// the connection taken as lost after a silence) is the client's, which closes the connection when it falls silent.
final class ControlSocket: ControlConnection, @unchecked Sendable {
  /// Why no `hello` came.
  enum NoHello: Error {
    /// The connection closed before any event.
    case closed
    /// The first event was another one: a daemon older than the hello.
    case otherEvent
  }

  private let socket: WebSocket
  let daemon: DaemonVersion
  let events: AsyncThrowingStream<ControlOutput.Event, any Error>
  private let continuation: AsyncThrowingStream<ControlOutput.Event, any Error>.Continuation
  private var reader: Task<DirectFailure?, Never>?
  /// Whether the snapshot came after the `hello`, which `ended()` tells the link.
  private let carried = Flag()

  private init(socket: WebSocket, daemon: DaemonVersion) {
    self.socket = socket
    self.daemon = daemon
    (events, continuation) = AsyncThrowingStream.makeStream()
  }

  /// Opens the control connection on `socket`, which carries the version the daemon's `hello` gives. A first event
  /// other than a `hello` is a daemon older than the hello, which counts as another generation.
  static func open(_ socket: WebSocket, appGeneration: Int) async throws -> ControlSocket {
    var iterator = socket.messages.makeAsyncIterator()
    var hello: ControlOutput.Event.Hello?
    while hello == nil {
      guard let message = try await iterator.next() else { throw NoHello.closed }
      guard case .text(let text) = message,
        let event = try? JSONDecoder().decode(ControlOutput.Event.self, from: Data(text.utf8))
      else { continue }
      guard case .hello(let received) = event else { throw NoHello.otherEvent }
      hello = received
    }
    _ = consume iterator
    guard let hello else { throw NoHello.closed }
    // The snapshot can arrive in the same read as hello. Check the generation before the event reader starts.
    if let failure = GenerationCheck.failure(
      generation: hello.generation, daemonVersion: hello.daemonVersion, appGeneration: appGeneration)
    {
      await socket.close()
      throw failure
    }
    let connection = ControlSocket(
      socket: socket, daemon: DaemonVersion(daemonVersion: hello.daemonVersion, generation: hello.generation))
    connection.start()
    return connection
  }

  private func start() {
    let continuation = continuation
    let messages = socket.messages
    let carried = carried
    reader = Task {
      var iterator = messages.makeAsyncIterator()
      do {
        while let message = try await iterator.next() {
          guard case .text(let text) = message, let event = Self.event(text) else { continue }
          // The snapshot says the connection worked, as the desktop counts it.
          if case .snapshot = event { carried.set() }
          continuation.yield(event)
        }
        continuation.finish()
        return nil
      } catch {
        continuation.finish(throwing: error)
        return error as? DirectFailure
      }
    }
  }

  /// The event `text` carries. One this build cannot read is dropped, unless it is the reply to a request (it carries
  /// an `id`): that request is answered with an `unexpected_error` naming what could not be read, so it fails rather
  /// than waiting for ever.
  static func event(_ text: String) -> ControlOutput.Event? {
    do {
      return try JSONDecoder().decode(ControlOutput.Event.self, from: Data(text.utf8))
    } catch {
      guard let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
        let id = object["id"] as? String
      else { return nil }
      let type = object["type"] as? String ?? "?"
      let detail = "the daemon's reply (\(type)) could not be read: \(error)"
      return .error(.init(id: id, code: "unexpected_error", params: ["detail": detail], message: detail))
    }
  }

  func send(_ request: ControlInput.Request) async throws {
    try await socket.send(.text(String(decoding: JSONEncoder().encode(request), as: UTF8.self)))
  }

  func send(_ request: ControlInput.BrowseRequest) async throws {
    try await socket.send(.text(String(decoding: JSONEncoder().encode(request), as: UTF8.self)))
  }

  func close() async {
    reader?.cancel()
    await socket.close()
    continuation.finish()
  }

  /// Returns once the connection has ended, without reading its events: the link waits on this to reconnect, while the
  /// client is the one reader of `events`. True when it carried the snapshot: the connection worked.
  func ended() async -> Bool {
    _ = await reader?.value
    return carried.value
  }

  func directFailure() async -> DirectFailure? { await reader?.value }

  deinit { reader?.cancel() }
}

/// A flag set once, read from another task.
final class Flag: @unchecked Sendable {
  private let lock = NSLock()
  private var flag = false
  func set() { lock.withLock { flag = true } }
  var value: Bool { lock.withLock { flag } }
}

/// A terminal stream on a WebSocket: binary frames are output, text frames JSON events.
final class TerminalSocket: TerminalConnection, @unchecked Sendable {
  private let socket: WebSocket
  let frames: AsyncThrowingStream<TerminalFrame, any Error>

  init(socket: WebSocket) {
    self.socket = socket
    let messages = socket.messages
    frames = AsyncThrowingStream { continuation in
      let task = Task {
        do {
          for try await message in messages {
            switch message {
            case .binary(let data): continuation.yield(.output(data))
            case .text(let text):
              if let event = try? JSONDecoder().decode(TerminalOutput.TermEvent.self, from: Data(text.utf8)) {
                continuation.yield(.event(event))
              }
            }
          }
          continuation.finish()
        } catch {
          continuation.finish(throwing: error)
        }
      }
      continuation.onTermination = { _ in task.cancel() }
    }
  }

  func send(input: Data) async throws {
    try await socket.send(.binary(input))
  }

  func send(_ control: TerminalInput.TermControl) async throws {
    try await socket.send(.text(String(decoding: JSONEncoder().encode(control), as: UTF8.self)))
  }

  func close() async {
    await socket.close()
  }
}
