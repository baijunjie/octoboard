import Foundation
import OctoboardProtocol
import OctoboardTransport

/// Why a browse request got no reply to show.
public enum BrowseError: Error, Equatable, Sendable {
  /// The request failed as any request can: refused, dropped with its connection, or never sent.
  case request(RequestError)
  /// A newer request in the same slot replaced it; whoever asked has moved on, and shows nothing for it.
  case superseded
  /// The parts of a reply did not join into one the app can read.
  case unreadableReply

  /// The daemon's refusal, when it refused.
  public var daemonError: DaemonError? {
    if case .request(.daemon(let error)) = self { error } else { nil }
  }
}

/// How much of a reply read in parts has arrived.
public struct BrowseProgress: Equatable, Sendable {
  public var received: Int
  public var total: Int

  public init(received: Int, total: Int) {
    self.received = received
    self.total = total
  }

  public var fraction: Double { total == 0 ? 1 : min(1, Double(received) / Double(total)) }
}

extension ControlInput.BrowseBody {
  /// Whether the daemon may answer this request in parts: every browse request but a content search, a file range
  /// (already a part) and a part.
  public var mayBeAnsweredInParts: Bool {
    switch self {
    case .searchProjectContent, .readFileRange, .readReplyPart, .unrecognized: false
    default: true
    }
  }
}

extension DeviceClient {
  /// The most bytes one part of a reply carries: about 350 KB a frame, some 11 seconds at 256 kbit/s, well inside the
  /// daemon's 30 s write limit.
  public nonisolated static let replyPartBytes = 256 * 1024

  /// Sends a browse request on the connection's lane and waits for its whole reply. A reply larger than
  /// `replyPartBytes` is read in parts, `progress` told after each, and returned once every part has arrived; a daemon
  /// that predates paged reads ignores `part_bytes` and answers whole. A held reply the daemon has let go of
  /// (`reply_part_unavailable`) is read again once from the start. In a `slot`, a newer request supersedes this one.
  public func browse(
    _ body: ControlInput.BrowseBody, slot: String? = nil, askedByPerson: Bool? = nil,
    progress: (@MainActor (BrowseProgress) -> Void)? = nil
  ) async throws(BrowseError) -> ControlOutput.Event {
    let paged = body.mayBeAnsweredInParts
    let ticket = try await claim(units: paged ? 2 : 1, slot: slot)
    defer { browseLane.release(ticket) }
    var readAgain = true
    while true {
      do {
        return try await read(body, ticket: ticket, paged: paged, askedByPerson: askedByPerson, progress: progress)
      } catch .request(.daemon(let error)) where error.code == "reply_part_unavailable" && readAgain {
        readAgain = false
      }
    }
  }

  /// Starts a content search in `slot` and returns once the daemon acknowledged it; its matches and its end then
  /// arrive as `project_content_matches` and `project_content_search_ended` events naming `search.search`, which the
  /// caller follows with `addObserver(_:)`. The search keeps its place in the lane until it ends or is superseded.
  public func searchContent(
    _ search: ControlInput.BrowseBody.SearchProjectContent, slot: String
  ) async throws(BrowseError) {
    let ticket = try await claim(units: 1, slot: slot)
    let body = ControlInput.BrowseBody.searchProjectContent(search)
    do throws(RequestError) {
      _ = try await exchange { connection, id in
        try await connection.send(ControlInput.BrowseRequest(body: body, id: id, slot: slot))
      }
    } catch {
      browseLane.answered(ticket)
      browseLane.release(ticket)
      throw Self.browseError(error)
    }
    browseLane.answered(ticket)
    if let earlier = contentSearches[search.search] { browseLane.release(earlier) }
    contentSearches[search.search] = ticket
    browseLane.acknowledgedSearch(ticket)
  }

  private func claim(units: Int, slot: String?) async throws(BrowseError) -> BrowseLane.Ticket {
    do {
      return try await browseLane.acquire(units: units, slot: slot)
    } catch .superseded {
      throw .superseded
    } catch {
      throw .request(.connectionLost)
    }
  }

  private func read(
    _ body: ControlInput.BrowseBody, ticket: BrowseLane.Ticket, paged: Bool, askedByPerson: Bool?,
    progress: (@MainActor (BrowseProgress) -> Void)?
  ) async throws(BrowseError) -> ControlOutput.Event {
    let partBytes = paged ? Self.replyPartBytes : nil
    let first = try await send(
      ControlInput.BrowseRequest(body: body, slot: ticket.slot, askedByPerson: askedByPerson, partBytes: partBytes),
      ticket: ticket)
    guard case .replyPart(let part) = first else { return first }
    var assembly: ReplyAssembly
    do {
      assembly = try ReplyAssembly(first: part)
      progress?(BrowseProgress(received: assembly.nextOffset, total: assembly.total))
      while !assembly.isComplete {
        // The daemon let the held reply go when a newer request took the slot.
        if ticket.superseded { throw BrowseError.superseded }
        let next = try await send(
          ControlInput.BrowseRequest(
            body: .readReplyPart(.init(reply: assembly.reply, offset: assembly.nextOffset))),
          ticket: ticket)
        guard case .replyPart(let part) = next else { throw BrowseError.unreadableReply }
        try assembly.append(part)
        progress?(BrowseProgress(received: assembly.nextOffset, total: assembly.total))
      }
    } catch let error as BrowseError {
      throw error
    } catch {
      throw .unreadableReply
    }
    let event: ControlOutput.Event
    do {
      event = try assembly.event()
    } catch {
      throw .unreadableReply
    }
    if case .error(let error) = event { throw Self.browseError(.daemon(DaemonError(error))) }
    return event
  }

  /// Sends one frame of a browse read with a fresh id and waits for its answer.
  private func send(
    _ request: ControlInput.BrowseRequest, ticket: BrowseLane.Ticket
  ) async throws(BrowseError) -> ControlOutput.Event {
    do throws(RequestError) {
      let reply = try await exchange { connection, id in
        var request = request
        request.id = id
        try await connection.send(request)
      }
      browseLane.answered(ticket)
      return reply
    } catch {
      browseLane.answered(ticket)
      throw Self.browseError(error)
    }
  }

  private static func browseError(_ error: RequestError) -> BrowseError {
    if case .daemon(let refusal) = error, refusal.code == "request_superseded" { return .superseded }
    return .request(error)
  }
}
