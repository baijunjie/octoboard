import Foundation
import OctoboardTransport
import Synchronization

/// One in-memory connection to a loopback port of a `ScriptedLink`'s machine: what is written is handed to `respond`,
/// which answers with `deliver` and `finish`.
public final class ScriptedLoopback: LoopbackChannel, Sendable {
  private struct State {
    var received: [Data] = []
    var ended = false
    var reader: CheckedContinuation<Data?, Never>?
  }
  private let shared = Mutex(State())
  private let respond: @Sendable (Data, ScriptedLoopback) -> Void

  public init(respond: @escaping @Sendable (Data, ScriptedLoopback) -> Void) {
    self.respond = respond
  }

  /// Whether the connection ended, from either side.
  public var isClosed: Bool { shared.withLock { $0.ended } }

  public func deliver(_ data: Data) {
    let reader = shared.withLock { state -> CheckedContinuation<Data?, Never>? in
      guard !state.ended else { return nil }
      guard let reader = state.reader else {
        state.received.append(data)
        return nil
      }
      state.reader = nil
      return reader
    }
    reader?.resume(returning: data)
  }

  /// Ends what the machine sends, once what was delivered is read.
  public func finish() {
    let reader = shared.withLock { state in
      state.ended = true
      defer { state.reader = nil }
      return state.reader
    }
    reader?.resume(returning: nil)
  }

  public func read() async -> Data? {
    await withCheckedContinuation { continuation in
      let now: Data?? = shared.withLock { state in
        if !state.received.isEmpty { return .some(state.received.removeFirst()) }
        if state.ended { return .some(nil) }
        state.reader = continuation
        return nil
      }
      if let now { continuation.resume(returning: now) }
    }
  }

  public func write(_ data: Data) async throws {
    if isClosed { throw LoopbackFailure.failed(detail: "The connection is closed.") }
    respond(data, self)
  }

  public func finishWriting() async { finish() }

  public func close() async { finish() }
}
