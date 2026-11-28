import Foundation
import OctoboardTransport

/// A web address on a device's own loopback: written or opened on the device it means the device, while on this phone it
/// would lead to the phone. The desktop application's remote window forwards the same addresses
/// (`apps/desktop/src-tauri/src/remote/forward.rs`).
public struct LoopbackAddress: Equatable, Sendable {
  public let url: URL
  /// Where on the device it leads: the one address it names, or both loopback addresses for a name and for the address
  /// of every interface, since the server may listen on either.
  public let target: LoopbackTarget
  private let anyInterface: Bool

  /// Nil unless `url` is an http or https address of `localhost`, a name under it, `127.0.0.1`, `::1`, or the address
  /// of every interface (`0.0.0.0`, `::`), which a server prints for the one it listens on.
  public init?(_ url: URL) {
    guard let components = URLComponents(url: url, resolvingAgainstBaseURL: true),
      let standardPort = Self.standardPort(components.scheme), var host = components.host?.lowercased()
    else { return nil }
    if host.hasPrefix("["), host.hasSuffix("]") { host = String(host.dropFirst().dropLast()) }
    let hosts: [LoopbackHost]
    var anyInterface = false
    while host.hasSuffix(".") { host.removeLast() }
    switch Self.ipAddress(host) ?? host {
    case "127.0.0.1": hosts = [.ipv4]
    case "::1": hosts = [.ipv6]
    case "0.0.0.0", "::":
      hosts = [.ipv4, .ipv6]
      anyInterface = true
    case let name where name == "localhost" || name.hasSuffix(".localhost"): hosts = [.ipv4, .ipv6]
    default: return nil
    }
    let port = components.port ?? standardPort
    guard (1...65535).contains(port) else { return nil }
    self.url = url
    target = LoopbackTarget(hosts: hosts, port: port)
    self.anyInterface = anyInterface
  }

  /// The address with `port` in place of its own, everything else as written. The address of every interface is one to
  /// listen on rather than to open, so it becomes `localhost`.
  public func through(port: Int) -> URL {
    guard var components = URLComponents(url: url, resolvingAgainstBaseURL: true) else { return url }
    components.port = port == Self.standardPort(components.scheme) ? nil : port
    if anyInterface { components.host = "localhost" }
    return components.url ?? url
  }

  /// `host` in its usual form where it is an IP address in any form a browser reads (`127.1`, `0`,
  /// `0:0:0:0:0:0:0:1`), nil for a name.
  private static func ipAddress(_ host: String) -> String? {
    var v4 = in_addr()
    var v6 = in6_addr()
    var text = [CChar](repeating: 0, count: Int(INET6_ADDRSTRLEN))
    let size = socklen_t(text.count)
    if inet_aton(host, &v4) == 1 {
      guard inet_ntop(AF_INET, &v4, &text, size) != nil else { return nil }
    } else {
      guard inet_pton(AF_INET6, host, &v6) == 1, inet_ntop(AF_INET6, &v6, &text, size) != nil else { return nil }
    }
    return String(decoding: text.prefix { $0 != 0 }.map(UInt8.init(bitPattern:)), as: UTF8.self)
  }

  private static func standardPort(_ scheme: String?) -> Int? {
    switch scheme?.lowercased() {
    case "http": 80
    case "https": 443
    default: nil
    }
  }
}
