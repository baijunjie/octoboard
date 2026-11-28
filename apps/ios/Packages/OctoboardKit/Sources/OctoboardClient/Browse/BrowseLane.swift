import Foundation

/// The browse requests of one control connection ("Browse requests" and "Browse budgets" in
/// `apps/daemon/PROTOCOL.md`): the daemon refuses a request past 16 outstanding on a connection, so the lane holds
/// places for what is out and makes the rest wait their turn, in the order they were asked for.
///
/// - A request holds `units` places from when it is sent until the daemon has answered it in full. A request that may
///   be answered in parts holds two: its held reply keeps its place among the connection's outstanding requests while
///   each `read_reply_part` is out beside it. A lane of 16 places therefore never has more than 16 outstanding in the
///   daemon's count.
/// - A request in a `slot` supersedes the one before it in that slot. One still waiting for a place is dropped at once
///   (its caller gets `superseded`); one already out keeps its places until the daemon answers it, which it does at
///   once with `request_superseded`, so the two never count for more than the places they hold. The newer request
///   waits for a place like any other.
/// - A content search answers with `ack` and then streams until `project_content_search_ended`; superseded after its
///   `ack`, it sends nothing more, so its places are given back when the request that superseded it is first answered,
///   by which time the daemon has stopped it.
@MainActor
public final class BrowseLane {
  /// The daemon's bound of outstanding browse requests per connection.
  public static let bound = 16

  /// One request's claim on the lane.
  @MainActor public final class Ticket: Sendable {
    public let units: Int
    public let slot: String?
    /// The lane's generation when the ticket was issued: a reset starts a new one, and a ticket of an earlier one gives
    /// nothing back.
    fileprivate let generation: Int
    /// Whether a newer request in its slot came after it.
    public fileprivate(set) var superseded = false
    fileprivate var holding = false
    fileprivate var released = false
    fileprivate var waiter: CheckedContinuation<Void, any Error>?
    /// The superseded content search whose places this request gives back once it is first answered.
    fileprivate var predecessor: Ticket?
    /// Set by a content search once acknowledged: superseded from then on, the daemon sends nothing more for it.
    fileprivate var silentOnceSuperseded = false

    fileprivate init(units: Int, slot: String?, generation: Int) {
      self.units = units
      self.slot = slot
      self.generation = generation
    }
  }

  public enum Failure: Error, Equatable, Sendable {
    /// A newer request in the same slot came before this one was sent.
    case superseded
    /// The connection the lane belongs to ended.
    case closed
  }

  public let places: Int
  /// How many places are held.
  public private(set) var used = 0
  private var waiting: [Ticket] = []
  /// The newest request of each slot.
  private var latest: [String: Ticket] = [:]
  /// Raised by each reset, so the requests out when the connection ended do not give their places back twice.
  private var generation = 0

  public init(places: Int = BrowseLane.bound) {
    self.places = places
  }

  /// How many requests wait for a place.
  public var waitingCount: Int { waiting.count }

  /// Claims `units` places in `slot`, superseding the slot's earlier request, and waits until they are free. Throws
  /// `superseded` when a newer request in the slot comes first, `closed` when the lane is reset.
  public func acquire(units: Int = 1, slot: String? = nil) async throws(Failure) -> Ticket {
    let ticket = Ticket(units: min(units, places), slot: slot, generation: generation)
    if let slot {
      if let previous = latest[slot] { supersede(previous, by: ticket) }
      latest[slot] = ticket
    }
    if waiting.isEmpty && used + ticket.units <= places {
      take(ticket)
      return ticket
    }
    do {
      try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
        ticket.waiter = continuation
        waiting.append(ticket)
      }
    } catch let failure as Failure {
      throw failure
    } catch {
      throw .closed
    }
    return ticket
  }

  /// Marks a content search acknowledged: superseded from now on, it is released by its successor's first answer.
  public func acknowledgedSearch(_ ticket: Ticket) {
    ticket.silentOnceSuperseded = true
    if ticket.superseded, let slot = ticket.slot, let successor = latest[slot], successor !== ticket {
      successor.predecessor = ticket
    }
  }

  /// The daemon answered `ticket`'s request for the first time: gives back the places of a search it superseded.
  public func answered(_ ticket: Ticket) {
    if let predecessor = ticket.predecessor {
      ticket.predecessor = nil
      release(predecessor)
    }
  }

  /// Gives `ticket`'s places back. Releasing twice, or a ticket issued before the last reset, does nothing.
  public func release(_ ticket: Ticket) {
    guard !ticket.released, ticket.generation == generation else { return }
    ticket.released = true
    if let predecessor = ticket.predecessor {
      ticket.predecessor = nil
      release(predecessor)
    }
    if let slot = ticket.slot, latest[slot] === ticket { latest[slot] = nil }
    if ticket.holding {
      ticket.holding = false
      used -= ticket.units
    } else if let index = waiting.firstIndex(where: { $0 === ticket }) {
      waiting.remove(at: index)
    }
    admit()
  }

  /// Drops every request, out or waiting, as the connection ends: the daemon cancels whatever a closed connection had
  /// outstanding.
  public func reset() {
    let dropped = waiting
    waiting = []
    latest = [:]
    used = 0
    generation += 1
    for ticket in dropped {
      ticket.released = true
      ticket.waiter?.resume(throwing: Failure.closed)
      ticket.waiter = nil
    }
  }

  private func supersede(_ previous: Ticket, by ticket: Ticket) {
    previous.superseded = true
    if !previous.holding {
      if let index = waiting.firstIndex(where: { $0 === previous }) {
        waiting.remove(at: index)
        previous.released = true
        previous.waiter?.resume(throwing: Failure.superseded)
        previous.waiter = nil
      }
    } else if previous.silentOnceSuperseded {
      ticket.predecessor = previous
    }
  }

  private func take(_ ticket: Ticket) {
    ticket.holding = true
    used += ticket.units
  }

  private func admit() {
    while let next = waiting.first, used + next.units <= places {
      waiting.removeFirst()
      take(next)
      next.waiter?.resume()
      next.waiter = nil
    }
  }
}
