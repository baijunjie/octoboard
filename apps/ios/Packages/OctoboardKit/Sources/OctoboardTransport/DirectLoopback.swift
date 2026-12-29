import Foundation

/// Keep the read side alive after the browser has finished sending a request.
public protocol DirectStream: ByteChannel {
  func finishWriting() async throws
}

actor DirectLoopback: LoopbackChannel {
  private static let upgrade = "octoboard-loopback-v1"
  private let stream: any DirectStream
  private var buffered: Data

  private init(_ stream: any DirectStream, buffered: Data) {
    self.stream = stream
    self.buffered = buffered
  }

  static func open(_ session: any DirectSession, host: LoopbackHost, port: Int) async throws -> DirectLoopback {
    guard (1...65535).contains(port) else { throw LoopbackFailure.failed(detail: "invalid loopback port") }
    let stream = try await session.open()
    do {
      let family = host == .ipv4 ? 4 : 6
      let request =
        "GET /loopback/\(family)/\(port) HTTP/1.1\r\nHost: \(WebSocket.host)\r\n"
        + "Connection: Upgrade\r\nUpgrade: \(upgrade)\r\n\r\n"
      try await stream.write(Data(request.utf8))
      var iterator = stream.incoming.makeAsyncIterator()
      let (head, rest) = try await HTTPHead.read(from: &iterator)
      switch head.status {
      case 101 where head.header("upgrade") == upgrade: return DirectLoopback(stream, buffered: rest)
      case 403, 404: throw LoopbackFailure.directUnsupported
      case 502: throw LoopbackFailure.nothingListening
      default: throw LoopbackFailure.failed(detail: "loopback upgrade failed (HTTP \(head.status))")
      }
    } catch {
      await stream.close()
      throw error
    }
  }

  func read() async throws -> Data? {
    if !buffered.isEmpty {
      defer { buffered = Data() }
      return buffered
    }
    var iterator = stream.incoming.makeAsyncIterator()
    return try await iterator.next()
  }

  func write(_ data: Data) async throws { try await stream.write(data) }
  func finishWriting() async throws { try await stream.finishWriting() }
  func close() async { await stream.close() }
}
