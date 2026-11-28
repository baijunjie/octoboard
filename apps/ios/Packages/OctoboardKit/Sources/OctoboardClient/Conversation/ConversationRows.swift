import Foundation
import OctoboardProtocol

/// One row of the conversation as the native view lists it: an entry of a kind this build knows, or a pending one.
public struct ConversationRow: Identifiable, Equatable, Sendable {
  public enum Content: Equatable, Sendable {
    case user(String)
    case octoboard(String)
    case assistant(String)
    case toolCall(ToolCallCard)
    case todos([ControlOutput.TodoItem])
    case compaction(summary: String?)
  }

  /// Stable while the row's entry changes: a tool call is known by its call id, so the card a pending call showed is
  /// the one its recorded entry fills in; any other entry by its position, a pending one by its place among the
  /// pending entries.
  public var id: String
  public var content: Content
  public var turn: Int
  public var at: Int?
  /// Whether the agent is still producing it (a pending entry, which has no position yet).
  public var isPending: Bool

  /// The id of the row of the tool call `callId` names.
  public static func id(ofCall callId: String) -> String { "call:\(callId)" }
}

/// A tool call as its card shows it, with the status a client reads (`ToolCallCard.Status`).
public struct ToolCallCard: Equatable, Sendable {
  public enum Status: Equatable, Sendable {
    case running, completed, failed, declined

    /// A status this build does not know reads as running: a later daemon may add a state in which a call has not
    /// ended yet.
    init(_ status: ControlOutput.ToolStatus) {
      switch status {
      case .completed: self = .completed
      case .failed: self = .failed
      case .declined: self = .declined
      default: self = .running
      }
    }
  }

  public var call: ControlOutput.ConversationBody.ToolCall
  public var status: Status

  public init(_ call: ControlOutput.ConversationBody.ToolCall) {
    self.call = call
    status = Status(call.status)
  }

  /// The one line the card's header shows: the daemon's title, else the tool's name.
  public var headline: String {
    if let title = call.title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty {
      return title.split(separator: "\n", maxSplits: 1).first.map(String.init) ?? title
    }
    return call.name
  }
}

public enum ConversationRows {
  /// The rows of `feed`: its entries of known kinds in order, then its pending entries.
  public static func of(_ feed: ConversationFeed) -> [ConversationRow] {
    var rows: [ConversationRow] = []
    rows.reserveCapacity(feed.entries.count + feed.pending.count)
    var callIDs = Set<String>()
    for entry in feed.entries {
      guard let content = content(of: entry.body) else { continue }
      rows.append(
        ConversationRow(
          id: id(of: content, fallback: "seq:\(entry.seq)", taken: &callIDs), content: content, turn: entry.turn,
          at: entry.at, isPending: false))
    }
    for (index, entry) in feed.pending.enumerated() {
      guard let content = content(of: entry.body) else { continue }
      rows.append(
        ConversationRow(
          id: id(of: content, fallback: "pending:\(index)", taken: &callIDs), content: content, turn: entry.turn,
          at: entry.at, isPending: true))
    }
    return rows
  }

  /// A tool call's id is its call id the first time it is seen; a call id seen twice (which the agent should not
  /// write) falls back to the entry's own place, so no two rows share an id.
  private static func id(of content: ConversationRow.Content, fallback: String, taken: inout Set<String>) -> String {
    if case .toolCall(let card) = content, !card.call.callId.isEmpty, taken.insert(card.call.callId).inserted {
      return ConversationRow.id(ofCall: card.call.callId)
    }
    return fallback
  }

  private static func content(of body: ControlOutput.ConversationBody) -> ConversationRow.Content? {
    switch body {
    case .user(let user): .user(user.text)
    case .octoboard(let message): .octoboard(message.text)
    case .assistant(let assistant): .assistant(assistant.text)
    case .toolCall(let call): .toolCall(ToolCallCard(call))
    case .todos(let todos): .todos(todos.items)
    case .compaction(let compaction): .compaction(summary: compaction.summary)
    case .unrecognized: nil
    }
  }
}
