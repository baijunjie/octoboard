import Darwin
import Foundation

/// One command to the process that holds a scratch host, over the control socket `scripts/acceptance/host.mjs` listens
/// on: a line of JSON there, a line of JSON back. `scripts/acceptance-control.test.mjs` builds this file by itself, so it
/// uses nothing of the tests.
enum AcceptanceControl {
  struct Reply: Decodable {
    var said: String?
    var failed: String?
  }

  struct Failure: Error, CustomStringConvertible {
    let description: String
  }

  /// The longest wait for a reply once a command is sent; connecting and sending have no limit of their own. It is longer
  /// than the host's slowest command takes, starting the daemon, to which `host.mjs` gives two minutes.
  static let limit: TimeInterval = 150

  /// Sends `words` once and returns the reply as soon as its line is whole: the end of the connection behind it can come
  /// late or never. Throws when the connection ends before that, or when no whole reply comes within `limit`. The host
  /// may have carried the command out by then, and not every command can be given twice, so none is sent again.
  static func ask(_ words: [String], at path: String, limit: TimeInterval = limit) throws -> Reply {
    let command = words.joined(separator: " ")
    let descriptor = try connect(to: path)
    defer { close(descriptor) }
    let connection = FileHandle(fileDescriptor: descriptor, closeOnDealloc: false)
    try connection.write(contentsOf: JSONEncoder().encode(words) + Data("\n".utf8))

    let deadline = Date().addingTimeInterval(limit)
    var received = Data()
    var buffer = [UInt8](repeating: 0, count: 4096)
    while true {
      var waited = pollfd(fd: descriptor, events: Int16(POLLIN), revents: 0)
      let left = deadline.timeIntervalSinceNow
      let ready = left > 0 ? poll(&waited, 1, Int32((left * 1000).rounded(.up))) : 0
      if ready < 0 && errno == EINTR { continue }
      guard ready >= 0 else { throw error() }
      guard ready > 0 else { throw Failure(description: "The scratch host did not answer \(command) in \(limit) s") }
      let count = Darwin.read(descriptor, &buffer, buffer.count)
      if count < 0 && errno == EINTR { continue }
      guard count >= 0 else { throw error() }
      guard count > 0 else { throw Failure(description: "The scratch host hung up before it answered \(command)") }
      received += buffer.prefix(count)
      if let end = received.firstIndex(of: UInt8(ascii: "\n")) {
        return try JSONDecoder().decode(Reply.self, from: received[..<end])
      }
    }
  }

  private static func connect(to path: String) throws -> Int32 {
    let descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
    guard descriptor >= 0 else { throw error() }
    // A host that is gone fails the write instead of ending the test runner.
    var on: Int32 = 1
    setsockopt(descriptor, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path.utf8.prefix($0.count - 1)) }
    let connected = withUnsafePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        Darwin.connect(descriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
      }
    }
    guard connected == 0 else {
      let failure = error()
      close(descriptor)
      throw failure
    }
    return descriptor
  }

  private static func error() -> POSIXError { POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
}
