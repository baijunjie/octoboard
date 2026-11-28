import Foundation
import NIOCore
import NIOPosix
@preconcurrency import NIOSSH
import OctoboardTransport
import Testing

@testable import OctoboardSSH

// MARK: - A server that takes direct-tcpip channels

/// What the server does with a channel, by the port it is asked to connect to.
private enum Port {
  static let echo = 7001
  /// Answers with what it got once the client has finished sending.
  static let answersAtTheEnd = 7002
  /// Sends "done", finishes sending and goes on receiving.
  static let finishesFirst = 7003
  static let refused = 7004
  static let silent = 7005
}

/// Ahead of the server's SSH handler: once deafened it hands nothing on, so the server answers nothing, as a host out
/// of reach does.
private final class Deafness: ChannelInboundHandler, @unchecked Sendable {
  typealias InboundIn = ByteBuffer
  private let served: Served

  init(served: Served) { self.served = served }

  func channelRead(context: ChannelHandlerContext, data: NIOAny) {
    if !served.isDeaf { context.fireChannelRead(data) }
  }
}

/// What the server was asked for and what it received.
private final class Served: @unchecked Sendable {
  private let lock = NSLock()
  private var asked: [String] = []
  private var got = Data()
  private var deaf = false
  var isDeaf: Bool { lock.withLock { deaf } }
  func deafen() { lock.withLock { deaf = true } }
  var targets: [String] { lock.withLock { asked } }
  var received: Data { lock.withLock { got } }
  func record(target: String) { lock.withLock { asked.append(target) } }
  func record(_ data: Data) { lock.withLock { got.append(data) } }
}

private struct Refusal: Error {}

private final class Forwarded: ChannelInboundHandler {
  typealias InboundIn = SSHChannelData
  private let port: Int
  private let served: Served
  private var held = ByteBuffer()

  init(port: Int, served: Served) {
    self.port = port
    self.served = served
  }

  private func send(_ buffer: ByteBuffer, on channel: any Channel) {
    channel.writeAndFlush(SSHChannelData(type: .channel, data: .byteBuffer(buffer)), promise: nil)
  }

  func channelActive(context: ChannelHandlerContext) {
    if port == Port.finishesFirst {
      send(ByteBuffer(string: "done"), on: context.channel)
      context.channel.close(mode: .output, promise: nil)
    }
    context.fireChannelActive()
  }

  func channelRead(context: ChannelHandlerContext, data: NIOAny) {
    guard case .byteBuffer(var buffer) = unwrapInboundIn(data).data else { return }
    served.record(Data(buffer.readableBytesView))
    if port == Port.echo { send(buffer, on: context.channel) }
    if port == Port.answersAtTheEnd { held.writeBuffer(&buffer) }
  }

  func userInboundEventTriggered(context: ChannelHandlerContext, event: Any) {
    if case ChannelEvent.inputClosed? = event as? ChannelEvent, port == Port.answersAtTheEnd || port == Port.echo {
      if port == Port.answersAtTheEnd { send(held, on: context.channel) }
      context.channel.close(mode: .output, promise: nil)
    }
    context.fireUserInboundEventTriggered(event)
  }

  static func serve(hostKey: NIOSSHPrivateKey, served: Served) async throws -> any Channel {
    try await ServerBootstrap(group: MultiThreadedEventLoopGroup.singleton)
      .childChannelInitializer { channel in
        channel.eventLoop.makeCompletedFuture {
          try channel.pipeline.syncOperations.addHandler(Deafness(served: served))
          try channel.pipeline.syncOperations.addHandler(
            NIOSSHHandler(
              role: .server(.init(hostKeys: [hostKey], userAuthDelegate: Authentication(methods: .password))),
              allocator: channel.allocator,
              inboundChildChannelInitializer: { child, type in
                guard case .directTCPIP(let target) = type, target.targetPort != Port.refused else {
                  return child.eventLoop.makeFailedFuture(Refusal())
                }
                served.record(target: "\(target.targetHost) \(target.targetPort)")
                return child.setOption(ChannelOptions.allowRemoteHalfClosure, value: true).flatMapThrowing {
                  try child.pipeline.syncOperations.addHandler(Forwarded(port: target.targetPort, served: served))
                }
              }))
        }
      }
      .bind(host: "127.0.0.1", port: 0).get()
  }
}

// MARK: - Tests

@Suite(.serialized, .timeLimit(.minutes(1))) struct LoopbackChannelTests {
  private func signedIn() async throws -> (server: any Channel, host: any RemoteHost, served: Served) {
    let hostKey = NIOSSHPrivateKey(ed25519Key: .init())
    let served = Served()
    let server = try await Forwarded.serve(hostKey: hostKey, served: served)
    let port = try #require(server.localAddress?.port)
    let host = try await CitadelConnector().connect(
      to: Device(user: "me", host: "127.0.0.1", port: port), credential: .password("secret"),
      hostKey: .pinned(fingerprint(of: hostKey.publicKey)))
    return (server, host, served)
  }

  private func readToEnd(_ channel: any LoopbackChannel) async throws -> Data {
    var all = Data()
    while let data = try await channel.read() { all.append(data) }
    return all
  }

  @Test(arguments: [LoopbackHost.ipv4, .ipv6])
  func bytesGoBothWaysToTheLoopbackAddressAsked(to: LoopbackHost) async throws {
    let (server, host, served) = try await signedIn()
    defer { server.close(promise: nil) }
    let channel = try await host.openLoopback(to, port: Port.echo)
    for text in ["first", "second"] {
      try await channel.write(Data(text.utf8))
      var back = Data()
      while back.count < text.utf8.count, let data = try await channel.read() { back.append(data) }
      #expect(back == Data(text.utf8))
    }
    #expect(served.targets == ["\(to.rawValue) \(Port.echo)"])
    await channel.close()
    await host.close()
  }

  @Test func aTransferLargerThanTheSSHWindowArrivesIntact() async throws {
    let (server, host, _) = try await signedIn()
    defer { server.close(promise: nil) }
    let channel = try await host.openLoopback(.ipv4, port: Port.echo)
    // Many times the channel's window (128 KiB), so each direction goes on only as the window is given back. Written in
    // pieces of the size a forward reads at most: one write of a whole window makes a packet SwiftNIO SSH's server, which
    // this one is, refuses to read.
    let sent = Data((0..<(4 << 20)).map { UInt8(truncatingIfNeeded: $0 &* 31 &+ ($0 >> 11)) })
    let writing = Task {
      for start in stride(from: 0, to: sent.count, by: 64 << 10) {
        try await channel.write(sent[start..<min(start + (64 << 10), sent.count)])
      }
      try await channel.finishWriting()
    }
    let back = try await readToEnd(channel)
    try await writing.value
    #expect(back.count == sent.count)
    #expect(back == sent)
    await channel.close()
    await host.close()
  }

  @Test func aClientThatFinishedSendingStillGetsTheAnswer() async throws {
    let (server, host, _) = try await signedIn()
    defer { server.close(promise: nil) }
    let channel = try await host.openLoopback(.ipv4, port: Port.answersAtTheEnd)
    try await channel.write(Data("request".utf8))
    try await channel.finishWriting()
    #expect(try await readToEnd(channel) == Data("request".utf8))
    await channel.close()
    await host.close()
  }

  /// The other direction stays open: a client may still be sending when the device's side has finished.
  @Test func aDeviceThatFinishedSendingStillReceives() async throws {
    let (server, host, served) = try await signedIn()
    defer { server.close(promise: nil) }
    let channel = try await host.openLoopback(.ipv4, port: Port.finishesFirst)
    #expect(try await readToEnd(channel) == Data("done".utf8))
    try await channel.write(Data("after".utf8))
    while served.received != Data("after".utf8) { await Task.yield() }
    await channel.close()
    await host.close()
  }

  @Test func closingEndsAReadUnderWay() async throws {
    let (server, host, served) = try await signedIn()
    defer { server.close(promise: nil) }
    let channel = try await host.openLoopback(.ipv4, port: Port.silent)
    let reading = Task { try await channel.read() }
    try await channel.write(Data("x".utf8))
    while served.received.isEmpty { await Task.yield() }
    await channel.close()
    #expect(try await reading.value == nil)
    await host.close()
  }

  /// A host that stopped answering never closes its side, which the close therefore does not wait for.
  @Test func closingDoesNotWaitForAHostThatStoppedAnswering() async throws {
    let (server, host, served) = try await signedIn()
    defer { server.close(promise: nil) }
    let channel = try await host.openLoopback(.ipv4, port: Port.silent)
    let reading = Task { try await channel.read() }
    try await channel.write(Data("x".utf8))
    while served.received.isEmpty { await Task.yield() }
    served.deafen()
    await channel.close()
    #expect(try await reading.value == nil)
    await host.close()
  }

  @Test func aRefusedChannelIsNothingListening() async throws {
    let (server, host, _) = try await signedIn()
    defer { server.close(promise: nil) }
    // SwiftNIO SSH refuses a channel whose setup failed with reason 2, "connect failed".
    await #expect(throws: LoopbackFailure.nothingListening) {
      _ = try await host.openLoopback(.ipv4, port: Port.refused)
    }
    await host.close()
  }

  @Test func aClosedConnectionIsDisconnected() async throws {
    let (server, host, _) = try await signedIn()
    defer { server.close(promise: nil) }
    await host.close()
    await #expect(throws: LoopbackFailure.disconnected) { _ = try await host.openLoopback(.ipv4, port: Port.echo) }
  }

  @Test(
    arguments: [
      (1, LoopbackFailure.forwardingRefused), (2, .nothingListening), (3, .forwardingRefused),
    ])
  func aRejectionIsReadFromItsReasonCode(code: Int, failure: LoopbackFailure) {
    #expect(
      LoopbackFailure(rejection: "NIOSSHError.channelSetupRejected: Reason: \(code) administratively prohibited")
        == failure)
  }

  @Test(arguments: ["NIOSSHError.channelSetupRejected: Reason: 4 no resources", "something else"])
  func anyOtherRejectionIsAFailureInItsOwnWords(text: String) {
    #expect(LoopbackFailure(rejection: text) == .failed(detail: text))
  }
}
