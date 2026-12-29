import Foundation

/// A loopback address of a device's machine a connection is made to there. Not `localhost`: Win32-OpenSSH connects only
/// to the first address it resolves the name to, so a server on the other family would not be reached.
public enum LoopbackHost: String, Hashable, Sendable {
  case ipv4 = "127.0.0.1"
  case ipv6 = "::1"
}

/// One connection to a port of a device's own loopback. It is read on demand, so a reader that stops reading holds the
/// sender back rather than filling the app's memory.
public protocol LoopbackChannel: AnyObject, Sendable {
  /// The next bytes received, or nil once the other side has finished sending. One read at a time.
  func read() async throws -> Data?
  /// Sends `data`, returning once it is on its way.
  func write(_ data: Data) async throws
  /// Says that nothing more is sent, leaving the other direction open.
  func finishWriting() async throws
  /// Closes both directions, which ends a read under way.
  func close() async
}

/// Why a port of a device's loopback could not be reached.
public enum LoopbackFailure: Error, Equatable, Sendable {
  /// Nothing on the machine listens on the port.
  case nothingListening
  /// The machine's SSH server does not allow forwarding.
  case forwardingRefused
  /// The Direct peer declined the loopback upgrade.
  case directUnsupported
  /// The connection to the machine is down.
  case disconnected
  /// Anything else, in the system's words.
  case failed(detail: String)
}
