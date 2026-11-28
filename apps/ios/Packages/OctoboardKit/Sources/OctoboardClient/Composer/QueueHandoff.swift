import Foundation

/// A queued message sent now or withdrawn from its row while VoiceOver focus was in that row, and where it stood
/// ("The queue line" in `docs/product/composer-queue.md`): once it leaves the queue, with focus still in its
/// row or gone with it, focus moves on to the Withdraw of the row now in its place, else of the row before it, else to
/// the composer's field.
public struct QueueHandoff: Equatable, Sendable {
  public var id: String
  public var index: Int

  public init(id: String, index: Int) {
    self.id = id
    self.index = index
  }

  /// Where focus goes once the queue holds `ids`.
  public enum Target: Equatable, Sendable {
    case withdraw(String)
    case field
  }

  /// Whether the hand-off still stands once VoiceOver focus has moved to the row of `focusRow` (nil for anything
  /// outside the queue's rows: the field, or an element focus is not bound to, the conversation, the bar, which
  /// focus state reads as nil) while the queue holds `queued`. Focus left the row: it no longer stands. A nil that
  /// comes as the message has already left the queue is focus going with its row, and the hand-off stands.
  public func stands(focusRow: String?, queued: [String]) -> Bool {
    focusRow == id || (focusRow == nil && !queued.contains(id))
  }

  /// Where focus goes now that the queue holds `ids`; nil while the message is still queued. Whether focus is to move
  /// at all is `stands`'s to say.
  public func target(after ids: [String]) -> Target? {
    guard !ids.contains(id) else { return nil }
    if ids.indices.contains(index) { return .withdraw(ids[index]) }
    if let last = ids.last { return .withdraw(last) }
    return .field
  }
}
