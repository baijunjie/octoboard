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

  private var unseen: [String: Set<String>] = [:]
  @ObservationIgnored private var revisions: [String: [String: Int]] = [:]

  @ObservationIgnored private var confirmed: [String: Set<String>] = [:]
  @ObservationIgnored private var withdrawn: [String: Set<String>] = [:]

  public init() {}

  public func unseenCount(for session: String) -> Int { unseen[session]?.count ?? 0 }

  func confirmedPages(for session: String) -> Set<String> { confirmed[session] ?? [] }

  func oldestUnseen(in pages: [ControlOutput.Page], session: String) -> String? {
    guard let ids = unseen[session], !ids.isEmpty else { return nil }
    return pages.first { ids.contains($0.id) }?.id
  }

  /// The panel can still show the previous revision while the new one waits in its event stream.
  public func seen(_ page: ControlOutput.Page) {
    guard unseen[page.sessionId]?.contains(page.id) == true,
      (page.contentRevision ?? 0) >= (revisions[page.sessionId]?[page.id] ?? 0)
    else { return }
    unseen[page.sessionId]?.remove(page.id)
  }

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
      _ = try await client.request(.listPages(.init(session: session)))
    } catch .daemon {
      known[session] = .failed
    } catch {
      // Not connected, or the connection dropped: the next snapshot lists again.
    }
  }

  /// A listing answered with `pages`.
  public func listed(_ session: String, pages: [String]) {
    let ids = Set(pages)
    known[session] = .pages(ids)
    unseen[session]?.formIntersection(ids)
  }

  /// Takes the page announcements.
  public func apply(_ event: ControlOutput.Event) {
    switch event {
    case .snapshot(let snapshot):
      let sessions = Set(snapshot.sessions.map(\.id))
      unseen = unseen.filter { sessions.contains($0.key) }
      revisions = revisions.filter { sessions.contains($0.key) }
      confirmed.removeAll()
      withdrawn.removeAll()
      known = known.filter { sessions.contains($0.key) }
      arrivals = arrivals.filter { sessions.contains($0.key) }
    case .pageList(let list):
      // Replies can trail pushes and withdrawals. The snapshot starts a fresh set of confirmed pages.
      let session = list.sessionId
      var ids = confirmed[session] ?? []
      var current = revisions[session] ?? [:]
      for page in list.pages where withdrawn[session]?.contains(page.id) != true {
        ids.insert(page.id)
        current[page.id] = max(page.contentRevision ?? 0, current[page.id] ?? 0)
      }
      confirmed[session] = ids
      revisions[session] = current.filter { ids.contains($0.key) }
      listed(session, pages: Array(ids))
    case .pageCreated(let created):
      arrived(created.page)
    case .pageUpdated(let updated):
      arrived(updated.page)
    case .pagesDeleted(let deleted):
      withdrawn[deleted.sessionId, default: []].formUnion(deleted.pages)
      confirmed[deleted.sessionId]?.subtract(deleted.pages)
      unseen[deleted.sessionId]?.subtract(deleted.pages)
      for id in deleted.pages { revisions[deleted.sessionId]?[id] = nil }
      guard case .pages(var pages) = known[deleted.sessionId] else { return }
      pages.subtract(deleted.pages)
      known[deleted.sessionId] = .pages(pages)
    case .sessionDeleted(let gone):
      confirmed[gone.session] = nil
      withdrawn[gone.session] = nil
      unseen[gone.session] = nil
      revisions[gone.session] = nil
      known[gone.session] = nil
      arrivals[gone.session] = nil
    default:
      break
    }
  }

  private func arrived(_ page: ControlOutput.Page) {
    let session = page.sessionId
    let revision = page.contentRevision ?? 0
    guard withdrawn[session]?.contains(page.id) != true else { return }
    confirmed[session, default: []].insert(page.id)
    guard revision > (revisions[session]?[page.id] ?? -1) else { return }
    revisions[session, default: [:]][page.id] = revision
    unseen[session, default: []].insert(page.id)
    var pages: Set<String> = []
    if case .pages(let held) = known[session] { pages = held }
    if pages.isEmpty { arrivals[session, default: 0] += 1 }
    pages.insert(page.id)
    known[session] = .pages(pages)
  }
}
