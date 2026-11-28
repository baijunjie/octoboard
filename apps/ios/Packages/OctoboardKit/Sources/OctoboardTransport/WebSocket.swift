import CryptoKit
import Foundation

/// A WebSocket client (RFC 6455) over a byte channel: the daemon's protocol connections run over an `octoboardd proxy`
/// exec rather than a socket, so no system WebSocket client can carry them. Requests name a loopback `Host` and carry
/// no `Origin`, as the daemon requires of a native client ("Who may connect" in `apps/daemon/PROTOCOL.md`).
public actor WebSocket {
  public enum Message: Equatable, Sendable {
    case text(String)
    case binary(Data)
  }

  /// Why the handshake failed.
  public enum HandshakeError: Error, Equatable, Sendable {
    /// The daemon refused the key (`401`).
    case keyRefused
    /// Any other answer than an upgrade, with its status.
    case refused(status: Int)
    case malformed
    case closedEarly
  }

  /// The `Host` every request names: a loopback name, as the daemon's guard requires.
  public static let host = "127.0.0.1"

  private let channel: any ByteChannel
  private var continuation: AsyncThrowingStream<Message, any Error>.Continuation?
  private var reader: Task<Void, Never>?
  private var closed = false
  /// The messages received, in order; ends when the connection closes.
  public nonisolated let messages: AsyncThrowingStream<Message, any Error>

  private init(channel: any ByteChannel) {
    self.channel = channel
    (messages, continuation) = AsyncThrowingStream.makeStream()
  }

  /// Opens a WebSocket on `channel` to `target`, a path with its query (`/ws/control?key=…`).
  public static func connect(over channel: any ByteChannel, target: String) async throws -> WebSocket {
    let key = Data((0..<16).map { _ in UInt8.random(in: 0...255) }).base64EncodedString()
    let request =
      "GET \(target) HTTP/1.1\r\nHost: \(host)\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
      + "Sec-WebSocket-Key: \(key)\r\nSec-WebSocket-Version: 13\r\n\r\n"
    try await channel.write(Data(request.utf8))
    var iterator = channel.incoming.makeAsyncIterator()
    let (head, rest) = try await HTTPHead.read(from: &iterator)
    _ = consume iterator
    guard head.status == 101 else {
      throw head.status == 401 ? HandshakeError.keyRefused : HandshakeError.refused(status: head.status)
    }
    let expected = Data(Insecure.SHA1.hash(data: Data((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").utf8)))
      .base64EncodedString()
    guard head.header("sec-websocket-accept") == expected else { throw HandshakeError.malformed }
    let socket = WebSocket(channel: channel)
    await socket.startReading(buffered: rest)
    return socket
  }

  /// Reads frames from the channel, the bytes after the handshake's head first. The handshake's iterator is done
  /// with, so this one takes the stream up where it left off.
  private func startReading(buffered: Data) {
    let incoming = channel.incoming
    reader = Task { [weak self] in
      var iterator = incoming.makeAsyncIterator()
      var parser = FrameParser()
      parser.append(buffered)
      do {
        while true {
          while let frame = try parser.next() {
            guard let self else { return }
            if try await self.handle(frame) == false { return }
          }
          guard let chunk = try await iterator.next() else { break }
          parser.append(chunk)
        }
        await self?.finish(throwing: nil)
      } catch {
        await self?.finish(throwing: error)
      }
    }
  }

  private var fragments: (opcode: UInt8, data: Data)?

  /// Handles one frame; false once the connection is closed.
  private func handle(_ frame: Frame) async throws -> Bool {
    switch frame.opcode {
    case 0x0, 0x1, 0x2:
      var opcode = frame.opcode
      var data = frame.payload
      if frame.opcode == 0x0 {
        guard var pending = fragments else { throw HandshakeError.malformed }
        pending.data.append(frame.payload)
        fragments = pending
        guard frame.fin else { return true }
        opcode = pending.opcode
        data = pending.data
        fragments = nil
      } else if !frame.fin {
        fragments = (frame.opcode, frame.payload)
        return true
      }
      if opcode == 0x1 {
        guard let text = String(data: data, encoding: .utf8) else { throw HandshakeError.malformed }
        continuation?.yield(.text(text))
      } else {
        continuation?.yield(.binary(data))
      }
    case 0x8:
      try? await write(opcode: 0x8, payload: frame.payload.prefix(2))
      finish(throwing: nil)
      return false
    case 0x9:
      try await write(opcode: 0xA, payload: frame.payload)
    default:
      break
    }
    return true
  }

  private func finish(throwing error: (any Error)?) {
    guard !closed else { return }
    closed = true
    continuation?.finish(throwing: error)
    continuation = nil
    Task { [channel] in await channel.close() }
  }

  public func send(_ message: Message) async throws {
    switch message {
    case .text(let text): try await write(opcode: 0x1, payload: Data(text.utf8))
    case .binary(let data): try await write(opcode: 0x2, payload: data)
    }
  }

  /// Closes the connection.
  public func close() async {
    guard !closed else { return }
    try? await write(opcode: 0x8, payload: Data([0x03, 0xE8]))
    reader?.cancel()
    finish(throwing: nil)
  }

  private func write(opcode: UInt8, payload: Data) async throws {
    try await channel.write(Frame.encode(opcode: opcode, payload: payload))
  }
}

/// One frame read from the server.
struct Frame: Equatable {
  var fin: Bool
  var opcode: UInt8
  var payload: Data

  /// A client frame: final, masked with a random key.
  static func encode(opcode: UInt8, payload: Data, mask: [UInt8] = (0..<4).map { _ in UInt8.random(in: 0...255) })
    -> Data
  {
    var frame = Data([0x80 | opcode])
    switch payload.count {
    case ..<126: frame.append(0x80 | UInt8(payload.count))
    case ..<65536:
      frame.append(0x80 | 126)
      frame.append(contentsOf: [UInt8(payload.count >> 8), UInt8(payload.count & 0xFF)])
    default:
      frame.append(0x80 | 127)
      frame.append(contentsOf: (0..<8).reversed().map { UInt8((UInt64(payload.count) >> ($0 * 8)) & 0xFF) })
    }
    frame.append(contentsOf: mask)
    frame.append(contentsOf: payload.enumerated().map { $0.element ^ mask[$0.offset % 4] })
    return frame
  }
}

/// Reads frames out of the bytes received, as they arrive.
struct FrameParser {
  private var buffer = Data()

  mutating func append(_ data: Data) { buffer.append(data) }

  /// The next complete frame, or nil until more bytes arrive.
  mutating func next() throws -> Frame? {
    let bytes = [UInt8](buffer.prefix(14))
    guard bytes.count >= 2 else { return nil }
    let masked = bytes[1] & 0x80 != 0
    var length = Int(bytes[1] & 0x7F)
    var offset = 2
    if length == 126 {
      guard bytes.count >= 4 else { return nil }
      length = Int(bytes[2]) << 8 | Int(bytes[3])
      offset = 4
    } else if length == 127 {
      guard bytes.count >= 10 else { return nil }
      let value = bytes[2..<10].reduce(UInt64(0)) { $0 << 8 | UInt64($1) }
      guard value <= UInt64(Int.max / 2) else { throw WebSocket.HandshakeError.malformed }
      length = Int(value)
      offset = 10
    }
    let mask = masked ? 4 : 0
    guard buffer.count >= offset + mask + length else { return nil }
    let start = buffer.startIndex
    var payload = Data(buffer[(start + offset + mask)..<(start + offset + mask + length)])
    if masked {
      let key = [UInt8](buffer[(start + offset)..<(start + offset + 4)])
      payload = Data(payload.enumerated().map { $0.element ^ key[$0.offset % 4] })
    }
    buffer = Data(buffer[(start + offset + mask + length)...])
    return Frame(fin: bytes[0] & 0x80 != 0, opcode: bytes[0] & 0x0F, payload: payload)
  }
}

/// The status line and headers of an HTTP response.
struct HTTPHead: Equatable {
  var status: Int
  var headers: [(String, String)]

  static func == (a: HTTPHead, b: HTTPHead) -> Bool {
    a.status == b.status && a.headers.map { "\($0.0):\($0.1)" } == b.headers.map { "\($0.0):\($0.1)" }
  }

  func header(_ name: String) -> String? {
    headers.first { $0.0.lowercased() == name }?.1
  }

  /// Reads the head from `iterator`, returning it and the bytes after it.
  static func read(from iterator: inout AsyncThrowingStream<Data, any Error>.AsyncIterator) async throws -> (
    HTTPHead, Data
  ) {
    var buffer = Data()
    let end = Data("\r\n\r\n".utf8)
    while true {
      if let range = buffer.range(of: end) {
        guard let text = String(data: buffer[..<range.lowerBound], encoding: .utf8) else {
          throw WebSocket.HandshakeError.malformed
        }
        return (try parse(text), Data(buffer[range.upperBound...]))
      }
      guard buffer.count < 65536, let chunk = try await iterator.next() else {
        throw WebSocket.HandshakeError.closedEarly
      }
      buffer.append(chunk)
    }
  }

  static func parse(_ text: String) throws -> HTTPHead {
    let lines = text.components(separatedBy: "\r\n")
    let status = lines.first?.split(separator: " ")
    guard let status, status.count >= 2, status[0].hasPrefix("HTTP/1."), let code = Int(status[1]) else {
      throw WebSocket.HandshakeError.malformed
    }
    let headers = lines.dropFirst().compactMap { line -> (String, String)? in
      guard let colon = line.firstIndex(of: ":") else { return nil }
      return (String(line[..<colon]), line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces))
    }
    return HTTPHead(status: code, headers: headers)
  }
}

/// A plain HTTP request over a byte channel, for the daemon's `/key-check`.
public enum HTTPRequest {
  /// The status the daemon answers `GET target` with.
  public static func status(of target: String, over channel: any ByteChannel) async throws -> Int {
    try await channel.write(Data("GET \(target) HTTP/1.1\r\nHost: \(WebSocket.host)\r\nConnection: close\r\n\r\n".utf8))
    var iterator = channel.incoming.makeAsyncIterator()
    defer { Task { await channel.close() } }
    return try await HTTPHead.read(from: &iterator).0.status
  }
}
