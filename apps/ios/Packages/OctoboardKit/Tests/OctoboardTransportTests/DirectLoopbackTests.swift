import Foundation
import Testing

@testable import OctoboardTransport

@Suite(.timeLimit(.minutes(1))) struct DirectLoopbackTests {
  @Test(arguments: [LoopbackHost.ipv4, .ipv6])
  func upgradePreservesPayloadAndEndsTheWriteSideIndependently(host: LoopbackHost) async throws {
    let peer = PreviewPeer([
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUp",
      "grade: octoboard-loopback-v1\r\n\r\nfirst",
      "second",
    ])
    let channel = try await DirectLoopback.open(peer, host: host, port: 3000)
    let family = host == .ipv4 ? 4 : 6
    let handshake = try #require(await peer.writes.first)
    #expect(
      String(decoding: handshake, as: UTF8.self)
        == "GET /loopback/\(family)/3000 HTTP/1.1\r\nHost: 127.0.0.1\r\n"
        + "Connection: Upgrade\r\nUpgrade: octoboard-loopback-v1\r\n\r\n")
    let request = Data("preview request".utf8)
    try await channel.write(request)
    try await channel.finishWriting()
    #expect(Array(await peer.writes.dropFirst()) == [request])
    #expect(await peer.finishedWriting)
    #expect(!(await peer.closed))
    #expect(try await channel.read() == Data("first".utf8))
    #expect(try await channel.read() == Data("second".utf8))
    #expect(try await channel.read() == nil)
    await channel.close()
    #expect(await peer.closed)
  }

  @Test(arguments: [
    Reply(status: "403 Forbidden", failure: .directUnsupported),
    Reply(status: "404 Not Found", failure: .directUnsupported),
    Reply(status: "502 Bad Gateway", failure: .nothingListening),
  ])
  func refusalClosesTheStreamAndReportsTheProblem(reply: Reply) async throws {
    let peer = PreviewPeer(["HTTP/1.1 \(reply.status)\r\nConnection: close\r\n\r\n"])
    await #expect(throws: reply.failure) {
      _ = try await DirectLoopback.open(peer, host: .ipv4, port: 3000)
    }
    #expect(await peer.closed)
  }

  struct Reply: Sendable {
    let status: String
    let failure: LoopbackFailure
  }
}

private actor PreviewPeer: DirectSession, DirectStream {
  nonisolated let incoming: AsyncThrowingStream<Data, any Error>
  private(set) var writes: [Data] = []
  private(set) var finishedWriting = false
  private(set) var closed = false

  init(_ chunks: [String]) {
    let (stream, source) = AsyncThrowingStream<Data, any Error>.makeStream()
    for chunk in chunks { source.yield(Data(chunk.utf8)) }
    source.finish()
    incoming = stream
  }

  func open() async throws -> any DirectStream { self }
  func write(_ data: Data) async throws { writes.append(data) }
  func finishWriting() async throws { finishedWriting = true }
  func close() async { closed = true }
}
