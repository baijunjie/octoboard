import Foundation
import Network

// Real sockets on this machine's loopback, for the tests of what listens there: a client, a port held by someone else,
// and what a port looks like from outside. Ports are always ones the system assigns.

/// A TCP client of a loopback port.
public final class LoopbackClient: @unchecked Sendable {
  public struct Refused: Error {}

  private let connection: NWConnection
  private let lock = NSLock()
  private var ended = false

  private init(_ connection: NWConnection) { self.connection = connection }

  /// Connects to `port` of `host` ("127.0.0.1" or "::1"); throws `Refused` where nothing takes the connection.
  public static func connect(_ port: Int, host: String = "127.0.0.1") async throws -> LoopbackClient {
    let connection = NWConnection(
      host: NWEndpoint.Host(host), port: NWEndpoint.Port(rawValue: UInt16(port))!, using: .tcp)
    let states = AsyncStream<NWConnection.State> { continuation in
      connection.stateUpdateHandler = { continuation.yield($0) }
    }
    connection.start(queue: .global())
    for await state in states {
      switch state {
      case .ready: return LoopbackClient(connection)
      case .waiting, .failed, .cancelled:
        connection.cancel()
        throw Refused()
      default: continue
      }
    }
    throw Refused()
  }

  public func send(_ data: Data) async throws { try await send(data, last: false) }

  /// Says that nothing more is sent, leaving what comes back open.
  public func finishSending() async throws { try await send(nil, last: true) }

  private func send(_ data: Data?, last: Bool) async throws {
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
      connection.send(
        content: data, contentContext: last ? .finalMessage : .defaultMessage, isComplete: last,
        completion: .contentProcessed { error in
          if let error { continuation.resume(throwing: error) } else { continuation.resume() }
        })
    }
  }

  /// The next bytes, or nil once the connection is over, however it ended.
  public func read() async -> Data? {
    if lock.withLock({ ended }) { return nil }
    return await withCheckedContinuation { continuation in
      connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { data, _, isComplete, error in
        if isComplete || error != nil { self.lock.withLock { self.ended = true } }
        continuation.resume(returning: data.flatMap { $0.isEmpty ? nil : $0 })
      }
    }
  }

  /// At least `count` bytes, or what came before the connection was over.
  public func read(atLeast count: Int) async -> Data {
    var all = Data()
    while all.count < count, let data = await read() { all.append(data) }
    return all
  }

  /// Everything until the connection is over.
  public func readToEnd() async -> Data { await read(atLeast: .max) }

  public func close() { connection.cancel() }
}

/// Whether something takes a connection to `port` of `host`.
public func takesConnections(_ port: Int, host: String = "127.0.0.1") async -> Bool {
  guard let client = try? await LoopbackClient.connect(port, host: host) else { return false }
  client.close()
  return true
}

/// A listening socket of the test's own on one address ("127.0.0.1", "0.0.0.0" or "::1"), standing for another program.
/// It accepts nothing; the system completes the connections made to it all the same.
public final class PortHolder: Sendable {
  public let port: Int
  private let descriptor: Int32

  public init?(_ address: String, port: Int = 0) {
    guard let (descriptor, bound) = boundSocket(address, port: port, reuse: true) else { return nil }
    guard listen(descriptor, 16) == 0 else {
      close(descriptor)
      return nil
    }
    self.descriptor = descriptor
    self.port = bound
  }

  deinit { close(descriptor) }
}

/// Takes `port` for another program the moment it is let go while `operation` runs; nil where `operation` had it back
/// first. A port a listener holds cannot be bound at all, so this is the only way in.
public func grabbingPort(
  _ port: Int, isolation: isolated (any Actor)? = #isolation, during operation: () async -> Void
) async -> PortHolder? {
  let grab = Task.detached { () -> PortHolder? in
    while !Task.isCancelled {
      if let holder = PortHolder("127.0.0.1", port: port) { return holder }
      await Task.yield()
    }
    return nil
  }
  await operation()
  grab.cancel()
  return await grab.value
}

/// A port nothing listens on at the moment. Another program may take it before the test does.
public func freeLoopbackPort() -> Int {
  while true {
    guard let (four, port) = boundSocket("127.0.0.1", port: 0) else { continue }
    defer { close(four) }
    guard let (six, _) = boundSocket("::1", port: port) else { continue }
    close(six)
    return port
  }
}

/// Whether `port` of `address` can be bound, which it cannot where a socket listens on it or on every interface.
public func canBind(_ address: String, port: Int) -> Bool {
  guard let (descriptor, _) = boundSocket(address, port: port) else { return false }
  close(descriptor)
  return true
}

/// The IPv4 addresses of this machine's interfaces that are not the loopback.
public func interfaceAddresses() -> [String] {
  var list: UnsafeMutablePointer<ifaddrs>?
  guard getifaddrs(&list) == 0 else { return [] }
  defer { freeifaddrs(list) }
  return sequence(first: list, next: { $0?.pointee.ifa_next }).compactMap { entry -> String? in
    guard let interface = entry?.pointee, let address = interface.ifa_addr,
      address.pointee.sa_family == UInt8(AF_INET), interface.ifa_flags & UInt32(IFF_UP) != 0,
      interface.ifa_flags & UInt32(IFF_LOOPBACK) == 0
    else { return nil }
    var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
    guard
      getnameinfo(
        address, socklen_t(address.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0
    else { return nil }
    return String(decoding: host.prefix { $0 != 0 }.map(UInt8.init(bitPattern:)), as: UTF8.self)
  }
}

private func boundSocket(_ address: String, port: Int, reuse: Bool = false) -> (Int32, Int)? {
  var hints = addrinfo()
  hints.ai_flags = AI_NUMERICHOST | AI_NUMERICSERV
  hints.ai_socktype = SOCK_STREAM
  var found: UnsafeMutablePointer<addrinfo>?
  guard getaddrinfo(address, String(port), &hints, &found) == 0, let info = found?.pointee else { return nil }
  defer { freeaddrinfo(found) }
  let descriptor = socket(info.ai_family, info.ai_socktype, info.ai_protocol)
  guard descriptor >= 0 else { return nil }
  var yes: Int32 = 1
  if reuse { setsockopt(descriptor, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size)) }
  guard bind(descriptor, info.ai_addr, info.ai_addrlen) == 0 else {
    close(descriptor)
    return nil
  }
  var storage = sockaddr_storage()
  var length = socklen_t(MemoryLayout<sockaddr_storage>.size)
  _ = withUnsafeMutablePointer(to: &storage) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(descriptor, $0, &length) }
  }
  // The port sits at the same offset in an IPv4 and an IPv6 address.
  let bound = withUnsafeBytes(of: &storage) { Int($0[2]) << 8 | Int($0[3]) }
  return (descriptor, bound)
}
