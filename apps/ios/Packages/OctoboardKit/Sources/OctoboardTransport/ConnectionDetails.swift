import Foundation

/// The connection details `octoboardd connection` prints, and a desktop daemon's Remote access section shows as a QR
/// code: `octoboard+ssh://<user>@<host>:<port>?fingerprint=…&octoboardd=…&name=…`. The same reading as the desktop
/// window's (`packages/ui/src/remoteDaemons/connectionDetails.ts`).
public struct ConnectionDetails: Equatable, Sendable {
  public var user: String
  public var host: String
  public var port: Int
  /// The host key fingerprint to pin, `SHA256:…`; absent when the machine could read no host key.
  public var fingerprint: String?
  public var octoboarddPath: String?
  /// The name the machine gives itself.
  public var name: String?

  static let scheme = "octoboard+ssh://"

  /// The details in `text`, or nil when it is not such details. Spaces around the text are ignored, and query fields
  /// the app does not know are skipped, so that the details of a later `octoboardd` still fill what they can.
  public init?(_ text: String) {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard trimmed.lowercased().hasPrefix(Self.scheme) else { return nil }
    let rest = trimmed.dropFirst(Self.scheme.count)
    let queryStart = rest.firstIndex(of: "?")
    var authority = queryStart.map { rest[..<$0] } ?? rest[...]
    if authority.hasSuffix("/") { authority = authority.dropLast() }
    let query = queryStart.map { rest[rest.index(after: $0)...] } ?? ""

    guard let at = authority.lastIndex(of: "@") else { return nil }
    let userText = authority[..<at]
    let hostPort = authority[authority.index(after: at)...]
    let hostText: Substring
    var portText: Substring?
    if hostPort.hasPrefix("[") {
      guard let close = hostPort.firstIndex(of: "]") else { return nil }
      hostText = hostPort[hostPort.index(after: hostPort.startIndex)..<close]
      let after = hostPort[hostPort.index(after: close)...]
      if !after.isEmpty {
        guard after.hasPrefix(":") else { return nil }
        portText = after.dropFirst()
      }
    } else if let colon = hostPort.lastIndex(of: ":") {
      hostText = hostPort[..<colon]
      portText = hostPort[hostPort.index(after: colon)...]
    } else {
      hostText = hostPort
    }
    guard let user = Self.decoded(userText), let host = Self.decoded(hostText), !user.isEmpty, !host.isEmpty,
      !user.contains(where: \.isWhitespace), !host.contains(where: \.isWhitespace)
    else { return nil }
    var port = 22
    if let portText {
      guard let value = Self.port(portText) else { return nil }
      port = value
    }
    self.user = user
    self.host = host
    self.port = port
    for field in query.split(separator: "&", omittingEmptySubsequences: true) {
      guard let equals = field.firstIndex(of: "=") else { continue }
      guard let value = Self.decoded(field[field.index(after: equals)...]) else { return nil }
      let trimmedValue = value.trimmingCharacters(in: .whitespacesAndNewlines)
      if trimmedValue.isEmpty { continue }
      switch field[..<equals] {
      case "fingerprint": fingerprint = trimmedValue
      case "octoboardd": octoboarddPath = value
      case "name": name = trimmedValue
      default: break
      }
    }
  }

  /// A port from 1 to 65535 written with digits alone.
  static func port(_ text: Substring) -> Int? {
    guard !text.isEmpty, text.allSatisfy(\.isASCII), text.allSatisfy(\.isNumber), let value = Int(text),
      (1...65535).contains(value)
    else { return nil }
    return value
  }

  /// `text` percent-decoded, or nil when it is not validly encoded.
  static func decoded(_ text: Substring) -> String? {
    guard text.contains("%") else { return String(text) }
    return String(text).removingPercentEncoding
  }

  /// A new device from these details; `name` falls back to the machine's own name.
  public func device() -> Device {
    Device(
      name: name ?? "", user: user, host: host, port: port, fingerprint: fingerprint, octoboarddPath: octoboarddPath)
  }
}
