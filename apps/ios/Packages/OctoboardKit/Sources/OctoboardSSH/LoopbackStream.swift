import Foundation
import NIOCore
import OctoboardTransport

/// A `direct-tcpip` channel to a port of the host's loopback.
final class SSHLoopbackChannel: LoopbackChannel {
  private let channel: any Channel
  private let stream: LoopbackStream

  init(channel: any Channel, stream: LoopbackStream) {
    self.channel = channel
    self.stream = stream
  }

  func read() async throws -> Data? {
    let (channel, stream) = (channel, stream)
    return try await channel.eventLoop.flatSubmit { stream.next(on: channel) }.get()
  }

  func write(_ data: Data) async throws {
    // Done once the host's window took the bytes.
    try await channel.writeAndFlush(ByteBuffer(bytes: data))
  }

  func finishWriting() async throws { try await channel.close(mode: .output) }

  /// Does not wait for the host to close its side, which a host out of reach never does: a read under way ends at once.
  func close() async {
    let (channel, stream) = (channel, stream)
    channel.eventLoop.execute {
      stream.abandon()
      channel.close(promise: nil)
    }
  }
}

/// Holds what a channel received until it is read. Used on the channel's event loop alone.
final class LoopbackStream: ChannelInboundHandler, @unchecked Sendable {
  typealias InboundIn = ByteBuffer

  private var received = ByteBuffer()
  private var end: Result<Void, any Error>?
  private var reader: EventLoopPromise<Data?>?

  func next(on channel: any Channel) -> EventLoopFuture<Data?> {
    let promise = channel.eventLoop.makePromise(of: Data?.self)
    reader = promise
    serve()
    if reader != nil { channel.read() }
    return promise.futureResult
  }

  /// Nothing more is read: what was received is dropped.
  func abandon() {
    received.clear()
    finish(.success(()))
  }

  private func serve() {
    guard let reader else { return }
    if received.readableBytes > 0 {
      self.reader = nil
      reader.succeed(Data(received.readableBytesView))
      received.clear()
    } else if let end {
      self.reader = nil
      reader.completeWith(end.map { nil })
    }
  }

  private func finish(_ result: Result<Void, any Error>) {
    if end == nil { end = result }
    serve()
  }

  func channelRead(context: ChannelHandlerContext, data: NIOAny) {
    var buffer = unwrapInboundIn(data)
    if end == nil { received.writeBuffer(&buffer) }
  }

  func channelReadComplete(context: ChannelHandlerContext) {
    serve()
    if reader != nil { context.read() }
  }

  func userInboundEventTriggered(context: ChannelHandlerContext, event: Any) {
    if case ChannelEvent.inputClosed? = event as? ChannelEvent { finish(.success(())) }
    context.fireUserInboundEventTriggered(event)
  }

  func errorCaught(context: ChannelHandlerContext, error: any Error) { finish(.failure(error)) }

  func channelInactive(context: ChannelHandlerContext) {
    finish(.success(()))
    context.fireChannelInactive()
  }

  func handlerRemoved(context: ChannelHandlerContext) { finish(.success(())) }
}

extension LoopbackFailure {
  /// What a host that opened no channel says by its reason code (RFC 4254, 5.1), which SwiftNIO SSH gives only in the
  /// text of its error: `NIOSSHError.channelSetupRejected: Reason: <code> <text>`.
  init(rejection text: String) {
    let code = text.firstMatch(of: /Reason: (\d+)/).flatMap { Int($0.1) }
    switch code {
    case 2: self = .nothingListening
    // Prohibited by the server's settings, or a kind of channel it does not know.
    case 1, 3: self = .forwardingRefused
    default: self = .failed(detail: text)
    }
  }
}
