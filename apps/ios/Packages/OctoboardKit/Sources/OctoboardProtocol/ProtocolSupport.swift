import Foundation

/// The daemon's wire protocol: the message types generated from the JSON Schema in `contracts/protocol/` (the
/// `*.generated.swift` files, one namespace per channel and direction), and what they are built on.

/// A field a request or a record may leave out, set to `null` or give a value, where the three mean different things:
/// in an update, absent leaves the value alone, `null` clears it and a value sets it. A plain optional cannot tell the
/// first two apart.
public enum Tristate<Value> {
  case absent
  case null
  case value(Value)

  /// The value, or nil when absent or `null`.
  public var value: Value? {
    if case .value(let value) = self { return value }
    return nil
  }

  /// Whether the field was left out.
  public var isAbsent: Bool {
    if case .absent = self { return true }
    return false
  }
}

extension Tristate: Equatable where Value: Equatable {}
extension Tristate: Hashable where Value: Hashable {}
extension Tristate: Sendable where Value: Sendable {}

extension KeyedDecodingContainer {
  /// Reads a tri-state field: a missing key is `.absent`, `null` is `.null`.
  public func decodeTristate<Value: Decodable>(_ type: Value.Type, forKey key: Key) throws -> Tristate<Value> {
    guard contains(key) else { return .absent }
    if try decodeNil(forKey: key) { return .null }
    return .value(try decode(type, forKey: key))
  }
}

extension KeyedEncodingContainer {
  /// Writes a tri-state field: nothing when absent, `null` when null.
  public mutating func encodeTristate<Value: Encodable>(_ value: Tristate<Value>, forKey key: Key) throws {
    switch value {
    case .absent: break
    case .null: try encodeNil(forKey: key)
    case .value(let value): try encode(value, forKey: key)
    }
  }

  /// Writes a required field that may be `null`, writing `null` for nil instead of leaving the key out.
  public mutating func encodeNullable<Value: Encodable>(_ value: Value?, forKey key: Key) throws {
    if let value { try encode(value, forKey: key) } else { try encodeNil(forKey: key) }
  }
}

/// A JSON value of any shape, for the few places the schema leaves open.
public enum JSONValue: Codable, Hashable, Sendable {
  case null
  case bool(Bool)
  case number(Double)
  case string(String)
  case array([JSONValue])
  case object([String: JSONValue])

  public init(from decoder: any Decoder) throws {
    let container = try decoder.singleValueContainer()
    if container.decodeNil() {
      self = .null
    } else if let value = try? container.decode(Bool.self) {
      self = .bool(value)
    } else if let value = try? container.decode(Double.self) {
      self = .number(value)
    } else if let value = try? container.decode(String.self) {
      self = .string(value)
    } else if let value = try? container.decode([JSONValue].self) {
      self = .array(value)
    } else {
      self = .object(try container.decode([String: JSONValue].self))
    }
  }

  public func encode(to encoder: any Encoder) throws {
    var container = encoder.singleValueContainer()
    switch self {
    case .null: try container.encodeNil()
    case .bool(let value): try container.encode(value)
    case .number(let value): try container.encode(value)
    case .string(let value): try container.encode(value)
    case .array(let value): try container.encode(value)
    case .object(let value): try container.encode(value)
    }
  }
}

extension Date {
  /// The instant an `*_at` field states: milliseconds since the epoch.
  public init(epochMilliseconds: Int) {
    self.init(timeIntervalSince1970: TimeInterval(epochMilliseconds) / 1000)
  }

  /// This instant as the protocol writes one: milliseconds since the epoch.
  public var epochMilliseconds: Int {
    Int((timeIntervalSince1970 * 1000).rounded())
  }
}

/// A path, entry name or branch name from the file system or Git, in the protocol's canonical form: `%XX` for each byte
/// that is not part of valid UTF-8. Send back the form received (the field's own string); show the decoded form.
public enum WirePath {
  /// The wire form for display: each `%XX` decoded to its byte, and bytes that still do not form UTF-8 shown as the
  /// replacement character.
  public static func displayed(_ wire: String) -> String {
    guard wire.contains("%") else { return wire }
    var bytes: [UInt8] = []
    var utf8 = Array(wire.utf8)[...]
    while let byte = utf8.popFirst() {
      if byte == UInt8(ascii: "%"), utf8.count >= 2,
        let value = UInt8(String(decoding: utf8.prefix(2), as: UTF8.self), radix: 16)
      {
        bytes.append(value)
        utf8 = utf8.dropFirst(2)
      } else {
        bytes.append(byte)
      }
    }
    return String(decoding: bytes, as: UTF8.self)
  }
}
