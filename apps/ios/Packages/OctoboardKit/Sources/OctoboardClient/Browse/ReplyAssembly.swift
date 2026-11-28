import Foundation
import OctoboardProtocol

/// A reply the daemon holds and sends in parts ("Reading a reply in parts" in `apps/daemon/PROTOCOL.md`), joined as its
/// parts arrive. The parts are asked for one after another from `nextOffset`; once they reach `total`, joined in order
/// and read as UTF-8, they are the reply exactly as one frame would have carried it. A reply is only read once whole.
public struct ReplyAssembly: Sendable {
  public enum Failure: Error, Equatable, Sendable {
    /// A part's `data` is not base64.
    case undecodablePart
    /// A part names another held reply, or starts somewhere other than where the joined bytes end.
    case unexpectedPart
    /// The joined bytes are not an event.
    case unreadableReply
  }

  /// The handle of the held reply.
  public let reply: String
  /// The reply's length in bytes.
  public let total: Int
  public private(set) var bytes = Data()

  /// Starts from the part that answered the request.
  public init(first part: ControlOutput.Event.ReplyPart) throws(Failure) {
    reply = part.reply
    total = part.total
    bytes.reserveCapacity(total)
    try append(part)
  }

  /// Where the next part starts.
  public var nextOffset: Int { bytes.count }
  public var isComplete: Bool { bytes.count >= total }
  /// How much of the reply has arrived, from 0 to 1.
  public var fraction: Double { total == 0 ? 1 : min(1, Double(bytes.count) / Double(total)) }

  public mutating func append(_ part: ControlOutput.Event.ReplyPart) throws(Failure) {
    guard part.reply == reply, part.offset == bytes.count else { throw .unexpectedPart }
    guard let data = Data(base64Encoded: part.data) else { throw .undecodablePart }
    // An offset past the end is answered as `total` with no data; nothing more will come.
    if data.isEmpty && part.offset < total { throw .unexpectedPart }
    bytes.append(data)
  }

  /// The reply as one event.
  public func event() throws(Failure) -> ControlOutput.Event {
    do {
      return try JSONDecoder().decode(ControlOutput.Event.self, from: bytes)
    } catch {
      throw .unreadableReply
    }
  }
}
