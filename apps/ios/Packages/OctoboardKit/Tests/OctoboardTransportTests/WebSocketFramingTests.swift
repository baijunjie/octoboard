import CryptoKit
import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardTransport

/// The server side of a WebSocket the test feeds by hand: it accepts the handshake, then sends what the test gives it,
/// split however the test splits it, and records what the client wrote after the handshake.
final class FeedChannel: ByteChannel, @unchecked Sendable {
  let incoming: AsyncThrowingStream<Data, any Error>
  private let continuation: AsyncThrowingStream<Data, any Error>.Continuation
  private let lock = NSLock()
  private var handshaken = false
  private var sent: [Data] = []
  private var waiters: [(count: Int, continuation: CheckedContinuation<Void, Never>)] = []

  init() {
    (incoming, continuation) = AsyncThrowingStream.makeStream()
  }

  func write(_ data: Data) async throws {
    let first = lock.withLock { () -> Bool in
      defer { handshaken = true }
      return !handshaken
    }
    if first {
      let request = String(decoding: data, as: UTF8.self)
      let key =
        request.components(separatedBy: "\r\n").first { $0.hasPrefix("Sec-WebSocket-Key: ") }?.dropFirst(19) ?? ""
      let accept = Data(Insecure.SHA1.hash(data: Data((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").utf8)))
        .base64EncodedString()
      continuation.yield(
        Data(
          "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: \(accept)\r\n\r\n"
            .utf8))
      return
    }
    let ready = lock.withLock { () -> [CheckedContinuation<Void, Never>] in
      sent.append(data)
      let met = waiters.filter { $0.count <= sent.count }
      waiters.removeAll { $0.count <= sent.count }
      return met.map(\.continuation)
    }
    for waiter in ready { waiter.resume() }
  }

  func close() async { continuation.finish() }

  /// Sends `data` to the client.
  func feed(_ data: Data) { continuation.yield(data) }

  /// The frames the client wrote after the handshake, once there are `count` of them, decoded.
  func written(_ count: Int) async -> [Frame] {
    await withCheckedContinuation { (waiter: CheckedContinuation<Void, Never>) in
      let met = lock.withLock { () -> Bool in
        if sent.count >= count { return true }
        waiters.append((count, waiter))
        return false
      }
      if met { waiter.resume() }
    }
    var parser = FrameParser()
    lock.withLock { for data in sent { parser.append(data) } }
    var frames: [Frame] = []
    while let frame = try? parser.next() { frames.append(frame) }
    return frames
  }
}

/// A server frame: unmasked, `fin` and `opcode` as given.
private func frame(_ opcode: UInt8, _ payload: Data, fin: Bool = true) -> Data {
  var data = Data([(fin ? 0x80 : 0) | opcode])
  switch payload.count {
  case ..<126: data.append(UInt8(payload.count))
  case ..<65536:
    data.append(126)
    data.append(contentsOf: [UInt8(payload.count >> 8), UInt8(payload.count & 0xFF)])
  default:
    data.append(127)
    data.append(contentsOf: (0..<8).reversed().map { UInt8((UInt64(payload.count) >> ($0 * 8)) & 0xFF) })
  }
  return data + payload
}

@Suite(.timeLimit(.minutes(1))) struct WebSocketFramingTests {
  private func open() async throws -> (WebSocket, FeedChannel) {
    let channel = FeedChannel()
    return (try await WebSocket.connect(over: channel, target: "/ws/control?key=k"), channel)
  }

  @Test func aFragmentedMessageArrivesWhole() async throws {
    let (socket, channel) = try await open()
    var messages = socket.messages.makeAsyncIterator()
    channel.feed(frame(0x1, Data("Hel".utf8), fin: false))
    channel.feed(frame(0x0, Data("lo, ".utf8), fin: false))
    channel.feed(frame(0x0, Data("world".utf8)))
    #expect(try await messages.next() == .text("Hello, world"))
  }

  @Test func extendedLengthsOf16And64BitsAreRead() async throws {
    let (socket, channel) = try await open()
    var messages = socket.messages.makeAsyncIterator()
    let medium = Data(repeating: 0x61, count: 300)
    let large = Data(repeating: 0x62, count: 70_000)
    channel.feed(frame(0x2, medium))
    channel.feed(frame(0x2, large))
    #expect(try await messages.next() == .binary(medium))
    #expect(try await messages.next() == .binary(large))
  }

  @Test func aFrameSplitAcrossChunksIsReadOnceWhole() async throws {
    let (socket, channel) = try await open()
    var messages = socket.messages.makeAsyncIterator()
    let bytes = frame(0x1, Data(String(repeating: "x", count: 200).utf8)) + frame(0x1, Data("next".utf8))
    // One byte at a time: the header, its extended length and the payload each arrive in pieces.
    for byte in bytes { channel.feed(Data([byte])) }
    #expect(try await messages.next() == .text(String(repeating: "x", count: 200)))
    #expect(try await messages.next() == .text("next"))
  }

  @Test func aPingIsAnsweredWithAPongCarryingItsPayload() async throws {
    let (socket, channel) = try await open()
    channel.feed(frame(0x9, Data("beat".utf8)))
    let written = await channel.written(1)
    // The socket reads only while someone holds it.
    withExtendedLifetime(socket) {}
    #expect(written.first?.opcode == 0xA)
    #expect(written.first?.payload == Data("beat".utf8))
  }

  @Test func aCloseIsAnsweredAndEndsTheMessages() async throws {
    let (socket, channel) = try await open()
    var messages = socket.messages.makeAsyncIterator()
    channel.feed(frame(0x8, Data([0x03, 0xE8])))
    #expect(try await messages.next() == nil)
    let written = await channel.written(1)
    #expect(written.first?.opcode == 0x8)
    #expect(written.first?.payload == Data([0x03, 0xE8]))
  }

  @Test func theParserWaitsForTheWholeFrameAndRefusesAnImpossibleLength() throws {
    var parser = FrameParser()
    let whole = frame(0x2, Data(repeating: 1, count: 130))
    parser.append(whole.prefix(3))
    #expect(try parser.next() == nil)
    parser.append(whole.dropFirst(3))
    #expect(try parser.next()?.payload.count == 130)
    var huge = FrameParser()
    huge.append(Data([0x82, 127, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]))
    #expect(throws: WebSocket.HandshakeError.self) { try huge.next() }
  }
}

@Suite struct ControlEventTests {
  @Test func anUnreadableReplyAnswersItsRequestWithAnError() throws {
    // A known type whose fields this build cannot read.
    let event = try #require(ControlSocket.event(#"{"type":"project_deleted","id":"r7","project":7}"#))
    guard case .error(let error) = event else { Issue.record("\(event)"); return }
    #expect(error.id == "r7")
    #expect(error.code == "unexpected_error")
    #expect(error.params["detail"]?.contains("project_deleted") == true)
  }

  @Test func anUnreadableBroadcastIsDroppedAndAnUnknownTypeKept() {
    #expect(ControlSocket.event(#"{"type":"project_deleted","project":7}"#) == nil)
    #expect(ControlSocket.event("not json") == nil)
    #expect(ControlSocket.event(#"{"type":"something_new","value":1}"#) == .unrecognized("something_new"))
    #expect(
      ControlSocket.event(#"{"type":"session_deleted","session":"s-1"}"#) == .sessionDeleted(.init(session: "s-1")))
  }
}
