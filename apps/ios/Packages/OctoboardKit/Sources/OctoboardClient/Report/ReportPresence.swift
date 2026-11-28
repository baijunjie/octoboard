import Foundation
import Observation
import OctoboardProtocol

/// Which sessions have report pages, for offering a project session's Report panel only while it has some ("A project
/// session's Report panel" in `docs/product/right-pane-panels.md`): a session's pages are listed when it is selected,
/// and kept current from `page_created` and `pages_deleted`. Until a listing answers, a session not known to have pages
/// is not offered the panel; a failed listing offers it, so its failure card can say why. A listing made again (after a
/// reconnection) keeps the last answer until it answers, so the panel does not go and come back.
@MainActor
@Observable
public final class ReportPresence {
  /// What is known of one session's pages.
  public enum Known: Equatable, Sendable {
    case pages(Set<String>)
    case failed
  }

  public private(set) var known: [String: Known] = [:]
  /// How many times a page was pushed to each session while it had none known: each one brings the panel in.
  public private(set) var arrivals: [String: Int] = [:]

  /// One session's arrivals at one moment. Counts of different sessions say nothing about each other: a session may
  /// have gained its pages while another was selected.
  public struct ArrivalCount: Equatable, Sendable {
    let session: String
    let count: Int

    /// Whether a page arrived since `earlier`, the same session having stayed the one watched.
    public func rose(since earlier: ArrivalCount?) -> Bool {
      guard let earlier, earlier.session == session else { return false }
      return count > earlier.count
    }
  }

  public init() {}

  public func arrivalCount(of session: String) -> ArrivalCount {
    ArrivalCount(session: session, count: arrivals[session] ?? 0)
  }

  /// Whether `session` is offered its Report panel: it has pages, or listing them failed.
  public func offers(_ session: String) -> Bool {
    switch known[session] {
    case .pages(let pages): !pages.isEmpty
    case .failed: true
    case nil: false
    }
  }

  /// Lists `session`'s pages on `client`. A listing the connection could not carry changes nothing.
  public func list(_ session: String, on client: DeviceClient) async {
    do {
      let event = try await client.request(.listPages(.init(session: session)))
      guard case .pageList(let reply) = event, reply.sessionId == session else { return }
      listed(session, pages: reply.pages.map(\.id))
    } catch .daemon {
      known[session] = .failed
    } catch {
      // Not connected, or the connection dropped: the next snapshot lists again.
    }
  }

  /// A listing answered with `pages`.
  public func listed(_ session: String, pages: [String]) {
    known[session] = .pages(Set(pages))
  }

  /// Takes the page announcements.
  public func apply(_ event: ControlOutput.Event) {
    switch event {
    case .pageCreated(let created):
      let session = created.page.sessionId
      var pages: Set<String> = []
      if case .pages(let held) = known[session] { pages = held }
      if pages.isEmpty { arrivals[session, default: 0] += 1 }
      pages.insert(created.page.id)
      known[session] = .pages(pages)
    case .pagesDeleted(let deleted):
      guard case .pages(var pages) = known[deleted.sessionId] else { return }
      pages.subtract(deleted.pages)
      known[deleted.sessionId] = .pages(pages)
    case .sessionDeleted(let gone):
      known[gone.session] = nil
      arrivals[gone.session] = nil
    default:
      break
    }
  }
}
