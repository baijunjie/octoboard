import Foundation

@testable import OctoboardTransport

/// A connection to a port of the device, played by the test: what it is written is kept, `deliver` and `finish` are what
/// the device sends, and by default it sends back what it gets.
final class FakeLoopback: LoopbackChannel, @unchecked Sendable {
  private let lock = NSLock()
  private var queued: [Data] = []
  private var finished = false
  private var reader: CheckedContinuation<Data?, Never>?
  private var got = Data()
  private var done = false
  private let onWrite: @Sendable (Data, FakeLoopback) -> Void
  private let onEnd: @Sendable (FakeLoopback) -> Void

  init(
    onWrite: @escaping @Sendable (Data, FakeLoopback) -> Void = { data, channel in channel.deliver(data) },
    onEnd: @escaping @Sendable (FakeLoopback) -> Void = { $0.finish() }
  ) {
    self.onWrite = onWrite
    self.onEnd = onEnd
  }

  /// One that sends `greeting` at once, and then what it gets.
  static func greeting(_ greeting: String) -> FakeLoopback {
    let channel = FakeLoopback()
    channel.deliver(Data(greeting.utf8))
    return channel
  }

  /// One the device ends at once with nothing sent.
  static func ended() -> FakeLoopback {
    let channel = FakeLoopback()
    channel.finish()
    return channel
  }

  var received: Data { lock.withLock { got } }
  var isClosed: Bool { lock.withLock { done } }

  func deliver(_ data: Data) {
    let waiting = lock.withLock { () -> CheckedContinuation<Data?, Never>? in
      guard !finished else { return nil }
      guard let reader else {
        queued.append(data)
        return nil
      }
      self.reader = nil
      return reader
    }
    waiting?.resume(returning: data)
  }

  func finish() {
    let waiting = lock.withLock { () -> CheckedContinuation<Data?, Never>? in
      finished = true
      defer { reader = nil }
      return reader
    }
    waiting?.resume(returning: nil)
  }

  func read() async -> Data? {
    await withCheckedContinuation { continuation in
      let now: Data?? = lock.withLock {
        if !queued.isEmpty { return .some(queued.removeFirst()) }
        if finished { return .some(nil) }
        reader = continuation
        return nil
      }
      if let now { continuation.resume(returning: now) }
    }
  }

  func write(_ data: Data) async throws {
    if isClosed { throw LoopbackFailure.failed(detail: "closed") }
    lock.withLock { got.append(data) }
    onWrite(data, self)
  }

  func finishWriting() async { onEnd(self) }

  func close() async {
    lock.withLock { done = true }
    finish()
  }
}
