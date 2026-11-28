import Foundation
import OctoboardProtocol

/// What a client holds of one session's conversation feed ("Following a session's conversation" in
/// `apps/daemon/PROTOCOL.md`, `docs/product/live-conversation-feed.md`): the entries of one epoch in order, the pending
/// entries shown after them, and whether there are earlier entries to read.
///
/// The rules it keeps: a page or a replacement is taken whole and resets the epoch; an event or a page of another
/// epoch is dropped; an appended entry at a position already held replaces it, so no entry is held twice; an update
/// names an entry held by its position and is dropped otherwise; pending entries are replaced whole when an event
/// carries them. Entries of a kind this build does not know are held (their positions still count for paging) and left
/// out of the rows shown (`ConversationRows`).
public struct ConversationFeed: Equatable, Sendable {
  public typealias Entry = ControlOutput.ConversationEntry
  public typealias PendingEntry = ControlOutput.PendingEntry

  /// The epoch the entries belong to; nil until the first page.
  public private(set) var epoch: Int?
  /// The entries held, by ascending `seq`.
  public private(set) var entries: [Entry] = []
  /// What the agent is still producing, shown after the entries.
  public private(set) var pending: [PendingEntry] = []
  /// Whether the conversation has entries before the earliest held.
  public private(set) var hasEarlier = false

  public init() {}

  /// The position of the earliest entry held: the `before` of the page that reads further back.
  public var earliestSeq: Int? { entries.first?.seq }

  /// Takes a fresh page (a subscription's first page or a replacement) as it is, dropping everything held before.
  public mutating func reset(epoch: Int, entries: [Entry], hasEarlier: Bool, pending: [PendingEntry]) {
    self.epoch = epoch
    self.entries = []
    self.pending = pending
    self.hasEarlier = hasEarlier
    merge(entries)
  }

  /// Applies a `session_conversation_changed`; false when it was dropped for another epoch.
  @discardableResult
  public mutating func apply(
    epoch: Int, appended: [Entry]?, updated: [Entry]?, pending: [PendingEntry]?
  ) -> Bool {
    guard epoch == self.epoch else { return false }
    if let appended { merge(appended) }
    if let updated {
      for entry in updated {
        if let index = index(of: entry.seq) { entries[index] = entry }
      }
    }
    if let pending { self.pending = pending }
    return true
  }

  /// Adds a page read further back; false when it was dropped for another epoch (a replacement follows then).
  @discardableResult
  public mutating func prepend(epoch: Int, entries page: [Entry], hasEarlier: Bool) -> Bool {
    guard epoch == self.epoch else { return false }
    merge(page)
    self.hasEarlier = page.isEmpty ? false : hasEarlier
    return true
  }

  /// Puts `incoming` in place: an entry at a position held replaces it, the others go in order.
  private mutating func merge(_ incoming: [Entry]) {
    guard !incoming.isEmpty else { return }
    var fresh: [Entry] = []
    for entry in incoming {
      if let index = index(of: entry.seq) {
        entries[index] = entry
      } else if let at = fresh.firstIndex(where: { $0.seq == entry.seq }) {
        fresh[at] = entry
      } else {
        fresh.append(entry)
      }
    }
    guard !fresh.isEmpty else { return }
    fresh.sort { $0.seq < $1.seq }
    if let last = entries.last, let first = fresh.first, first.seq > last.seq {
      entries.append(contentsOf: fresh)
    } else if let first = entries.first, let lastFresh = fresh.last, lastFresh.seq < first.seq {
      entries.insert(contentsOf: fresh, at: 0)
    } else {
      entries.append(contentsOf: fresh)
      entries.sort { $0.seq < $1.seq }
    }
  }

  /// The index of the entry at `seq`, by binary search over the ascending positions.
  private func index(of seq: Int) -> Int? {
    var low = 0
    var high = entries.count - 1
    while low <= high {
      let mid = (low + high) / 2
      let value = entries[mid].seq
      if value == seq { return mid }
      if value < seq { low = mid + 1 } else { high = mid - 1 }
    }
    return nil
  }
}
