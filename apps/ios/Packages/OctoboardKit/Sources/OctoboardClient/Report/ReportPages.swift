import Foundation
import OctoboardProtocol

/// One session's report pages as the panel holds them, kept current from `page_list`, `page_created`,
/// `page_updated`, `page_submission` and `pages_deleted` ("Paging through the history" in `docs/product/report-panel.md`). The
/// announcements of a page's submission can arrive in any order against the list, so a submission is applied only over
/// a lower revision, and one for a page not held yet is kept until the page arrives.
public struct ReportPages: Equatable, Sendable {
  private struct Held: Equatable, Sendable {
    var submission: [String: ControlOutput.SubmittedValue]?
    var revision: Int
  }

  /// The pages, oldest first.
  public private(set) var pages: [ControlOutput.Page] = []
  /// Whether a list has arrived yet.
  public private(set) var isListed = false
  private var held: [String: Held] = [:]

  private var updates: [String: ControlOutput.Page] = [:]

  public init() {}

  /// A replacement keeps its position. Content and submission advance independently.
  public mutating func updated(_ page: ControlOutput.Page) {
    guard let index = index(of: page.id) else {
      updates[page.id] = merged(page, with: updates[page.id])
      return
    }
    pages[index] = merged(pages[index], with: page)
  }

  private func merged(_ page: ControlOutput.Page, with other: ControlOutput.Page?) -> ControlOutput.Page {
    guard let other else { return page }
    var result = page
    if (other.contentRevision ?? 0) > (page.contentRevision ?? 0) {
      result.content = other.content
      result.contentRevision = other.contentRevision
    }
    if other.submissionRevision > page.submissionRevision {
      result.submission = other.submission
      result.submissionRevision = other.submissionRevision
    }
    return result
  }

  /// The newest page, the one a form can be submitted from.
  public var newest: ControlOutput.Page? { pages.last }

  public func index(of id: String) -> Int? { pages.firstIndex { $0.id == id } }

  /// Replaces the pages with a `page_list` reply, keeping the submission this state heard of with a higher revision.
  public mutating func list(_ listed: [ControlOutput.Page]) {
    let known = Dictionary(pages.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    pages = listed.map { page in
      return applyHeld(to: merged(page, with: known[page.id]))
    }
    isListed = true
  }

  /// Adds a page the session pushed, unless it is already held (the list and the announcement can both carry it).
  public mutating func created(_ page: ControlOutput.Page) {
    guard index(of: page.id) == nil else { return }
    pages.append(applyHeld(to: page))
  }

  /// Drops pages the session withdrew; an id not held is fine.
  public mutating func deleted(_ ids: [String]) {
    let gone = Set(ids)
    pages.removeAll { gone.contains($0.id) }
    for id in ids {
      held[id] = nil
      updates[id] = nil
    }
  }

  /// Applies a `page_submission`: over a lower revision only, and kept for a page that has not arrived yet.
  public mutating func submission(
    page id: String, _ submission: [String: ControlOutput.SubmittedValue]?, revision: Int
  ) {
    guard let index = index(of: id) else {
      if revision > (held[id]?.revision ?? -1) { held[id] = Held(submission: submission, revision: revision) }
      return
    }
    guard revision > pages[index].submissionRevision else { return }
    pages[index].submission = submission
    pages[index].submissionRevision = revision
  }

  private mutating func applyHeld(to page: ControlOutput.Page) -> ControlOutput.Page {
    let page = merged(page, with: updates.removeValue(forKey: page.id))
    guard let later = held.removeValue(forKey: page.id), later.revision > page.submissionRevision else { return page }
    var result = page
    result.submission = later.submission
    result.submissionRevision = later.revision
    return result
  }
}

/// Where the user is in a session's pages: the id of the page paged to, or following the newest. An id survives the
/// list changing size (a re-list, a `page_created`), since it is looked up afresh each time.
public struct ReportPosition: Equatable, Sendable {
  public var anchor: String?

  public init(anchor: String? = nil) {
    self.anchor = anchor
  }

  /// The index of the page shown; the newest when following or when the page paged to is gone. Nil with no pages.
  public func index(in pages: [ControlOutput.Page]) -> Int? {
    guard !pages.isEmpty else { return nil }
    if let anchor, let index = pages.firstIndex(where: { $0.id == anchor }) { return index }
    return pages.count - 1
  }

  /// Pages to `index`; paging to the newest follows it again, so the next page pushed moves the view.
  public mutating func go(to index: Int, in pages: [ControlOutput.Page]) {
    anchor = pages.indices.contains(index) && index != pages.count - 1 ? pages[index].id : nil
  }

  /// Whether the page shown is a history page: any but the newest.
  public func isHistory(in pages: [ControlOutput.Page]) -> Bool {
    guard let index = index(in: pages) else { return false }
    return index != pages.count - 1
  }
}

/// The page header's time: the time alone for a page pushed today, the date and time otherwise, to the minute.
public enum ReportPageTime {
  public static func text(createdAt: Int, now: Date = Date(), locale: Locale, calendar: Calendar = .current) -> String {
    let at = Date(epochMilliseconds: createdAt)
    if calendar.isDate(at, inSameDayAs: now) {
      return at.formatted(
        Date.FormatStyle(date: .omitted, time: .omitted, locale: locale, calendar: calendar).hour().minute())
    }
    return at.formatted(
      Date.FormatStyle(date: .omitted, time: .omitted, locale: locale, calendar: calendar).year().month(.defaultDigits)
        .day().hour().minute())
  }
}
