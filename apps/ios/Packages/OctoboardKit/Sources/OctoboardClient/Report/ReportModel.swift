import Foundation
import Observation
import OctoboardProtocol

/// One hub session's report pages and what the user has done to them, kept in `PanelModels` so that reopening
/// the panel keeps the values typed into a form, a submission under way and the
/// pages themselves ("Paging through the history" in `docs/product/report-panel.md`). The page list, paging and
/// form rules are `ReportPages`, `ReportPosition` and `ReportForm`; this wires them to the connection and holds a
/// page to one submission.
@MainActor
@Observable
public final class ReportModel {
  /// What the user has entered into one page's form, and where its checks stand.
  public struct FormState: Equatable {
    public var values: ReportValues
    public var findings: [String: ReportPatternFinding] = [:]
    /// Whether a press has failed, after which the fields are checked as they are edited.
    public var attempted = false
    /// The submitter whose press waits for the format checks, which locks the form as a submission out does.
    public var checkingKey: String?
  }

  /// The submission whose request is out.
  public struct Pending: Equatable {
    public var page: String
    public var pressed: String
  }

  @ObservationIgnored public let client: DeviceClient
  public let session: String
  public private(set) var pages = ReportPages()
  public var position = ReportPosition()
  /// Live pushes that left the reader on an existing page, for VoiceOver.
  public private(set) var arrivals = 0
  /// Why the last listing failed, until one succeeds.
  public private(set) var listFailure: RequestError?
  public private(set) var retrying = false
  public private(set) var forms: [String: FormState] = [:]
  public private(set) var pending: Pending?
  /// What this window sent and the daemon accepted, by page, for the moments before the daemon's own `page_submission`
  /// reaches the list: the reply and the event are not ordered against each other, and the form must not unlock
  /// between.
  public private(set) var accepted: [String: [String: ControlOutput.SubmittedValue]] = [:]
  /// A field the page should scroll to: the first wrong one after a failed press.
  public var scrollTarget: String?

  public init(client: DeviceClient, session: String) {
    self.client = client
    self.session = session
  }

  // MARK: - Following the daemon

  /// Follows the session's pages while the panel is on screen: lists them, then keeps them current from the daemon's
  /// announcements. The place paged to is not kept across the panel going and coming back.
  /// Returns once the task running it is cancelled (the panel went).
  public func run() async {
    position = ReportPosition()
    let (events, continuation) = AsyncStream.makeStream(of: ControlOutput.Event.self)
    let observer = client.addObserver { event in continuation.yield(event) }
    defer { client.removeObserver(observer) }
    await list()
    // A reopened panel can still display cached pages when the initial listing fails or the device is offline.
    position.reconcile(in: pages.pages)
    // Ends when the task is cancelled.
    for await event in events { hear(event) }
  }

  private func hear(_ event: ControlOutput.Event) {
    switch event {
    case .snapshot:
      // Pages are not in a snapshot, and a `page_created` this client was too far behind to receive is only found by
      // asking again.
      Task { await list() }
    case .pageCreated(let created) where created.page.sessionId == session:
      let previousCount = pages.pages.count
      pages.created(created.page)
      position.reconcile(in: pages.pages)
      if previousCount > 0, pages.pages.count > previousCount { arrivals += 1 }
    case .pageUpdated(let update) where update.page.sessionId == session:
      let previous = pages.pages
      pages.updated(update.page)
      discardReplacedForms(previous)
    case .pagesDeleted(let deleted) where deleted.sessionId == session:
      pages.deleted(deleted.pages)
      position.reconcile(in: pages.pages)
      prune()
    case .pageSubmission(let change) where change.sessionId == session:
      pages.submission(page: change.page, change.submission, revision: change.submissionRevision)
    default:
      break
    }
  }

  /// Asks the daemon for the session's pages.
  public func list() async {
    guard client.isConnected else { return }
    do {
      let event = try await client.request(.listPages(.init(session: session)))
      guard case .pageList(let listed) = event, listed.sessionId == session else { return }
      let previous = pages.pages
      pages.list(listed.pages)
      position.reconcile(in: pages.pages)
      discardReplacedForms(previous)
      listFailure = nil
      prune()
    } catch {
      listFailure = error
    }
  }

  /// Try again after a failed listing.
  public func retry() async {
    retrying = true
    await list()
    retrying = false
  }

  /// A page that no longer exists takes what was typed into it, and what was accepted for it, with it.
  private func prune() {
    let kept = Set(pages.pages.map(\.id))
    forms = forms.filter { kept.contains($0.key) }
    accepted = accepted.filter { kept.contains($0.key) }
  }

  private func discardReplacedForms(_ previous: [ControlOutput.Page]) {
    let revisions = Dictionary(uniqueKeysWithValues: previous.map { ($0.id, $0.contentRevision ?? 0) })
    for page in pages.pages where revisions[page.id] != (page.contentRevision ?? 0) {
      forms[page.id] = nil
      accepted[page.id] = nil
    }
  }

  // MARK: - A page's form

  public func form(for page: ControlOutput.Page) -> FormState {
    forms[page.id] ?? FormState(values: ReportForm.defaultValues(of: page.content))
  }

  /// What the form shows: a submitted page shows what it was submitted with, any other what the user entered.
  public func values(for page: ControlOutput.Page) -> ReportValues {
    if let submission = submission(of: page) { return ReportForm.values(of: page.content, submission: submission) }
    return form(for: page).values
  }

  /// What the page was submitted with: the daemon's record, else what this window sent and the daemon accepted.
  public func submission(of page: ControlOutput.Page) -> [String: ControlOutput.SubmittedValue]? {
    page.submission ?? accepted[page.id]
  }

  public func isNewest(_ page: ControlOutput.Page) -> Bool { pages.newest?.id == page.id }

  public func isSubmitting(_ page: ControlOutput.Page) -> Bool { pending?.page == page.id }

  /// Whether the form is locked: a history page, a submitted page, or one whose submission (or format checks) are out.
  public func isLocked(_ page: ControlOutput.Page) -> Bool {
    ReportSubmitRule.isLocked(
      isNewest: isNewest(page), submitted: submission(of: page) != nil,
      pending: isSubmitting(page) || form(for: page).checkingKey != nil)
  }

  public func setValue(_ value: ReportFieldValue, field: String, on page: ControlOutput.Page) {
    guard !isLocked(page) else { return }
    var state = form(for: page)
    state.values[field] = value
    forms[page.id] = state
  }

  /// What is wrong with each shown field, by name. Until a press has failed, only what the format check found.
  public func issues(for page: ControlOutput.Page) -> [String: ReportFieldIssue] {
    guard !isLocked(page) else { return [:] }
    let state = form(for: page)
    let visibility = ReportForm.Visibility(content: page.content, values: state.values)
    let found = ReportForm.issues(
      of: page.content, values: state.values, visibility: visibility, findings: state.findings)
    return Dictionary(
      uniqueKeysWithValues: found.filter { state.attempted || $0.issue.isFormatIssue }.map { ($0.name, $0.issue) })
  }

  /// Presses a submitter: checks every shown field (testing the format of the text ones off the main actor, each with
  /// 100 ms to finish) and, only when all are right, sends the submission. A second press while one is out is ignored,
  /// and so is any press on a locked page, so a page takes one submission.
  public func press(
    _ page: ControlOutput.Page, key: String, submitter: ReportSubmitter?, failureTitle: String
  ) async {
    guard !isLocked(page), ReportForm.hasSubmitter(page.content) else { return }
    var state = form(for: page)
    let visibility = ReportForm.Visibility(content: page.content, values: state.values)
    let targets = ReportForm.patternTargets(of: page.content, values: state.values, visibility: visibility)
    state.checkingKey = key
    forms[page.id] = state
    var findings = state.findings
    for (name, target) in targets {
      findings[name] = ReportPatternFinding(
        value: target.text, result: await ReportPattern.check(target.pattern, against: target.text))
    }
    // The page is read as it is now: it may have been withdrawn or submitted from another window meanwhile.
    guard var current = forms[page.id], let live = pages.pages.first(where: { $0.id == page.id }) else { return }
    guard live.contentRevision == page.contentRevision else { return }
    current.checkingKey = nil
    current.findings = findings
    forms[page.id] = current
    guard isNewest(live), submission(of: live) == nil, pending == nil else { return }
    switch ReportForm.press(on: live.content, values: current.values, findings: findings, submitter: submitter) {
    case .invalid(let first):
      current.attempted = true
      forms[page.id] = current
      scrollTarget = first
    case .submit(let data):
      await send(live, data, pressed: key, failureTitle: failureTitle)
    }
  }

  private func send(
    _ page: ControlOutput.Page, _ data: [String: ControlOutput.SubmittedValue], pressed: String, failureTitle: String
  ) async {
    pending = Pending(page: page.id, pressed: pressed)
    defer { pending = nil }
    do {
      _ = try await client.request(
        ReportForm.request(page: page.id, contentRevision: page.contentRevision, data: data))
      if pages.pages.contains(where: { $0.id == page.id && $0.contentRevision == page.contentRevision }) {
        accepted[page.id] = data
      }
    } catch RequestError.daemon(let error) {
      // The message may be in the session: the daemon keeps the page submitted, and so does this.
      if error.code == "message_acceptance_unconfirmed",
        pages.pages.contains(where: { $0.id == page.id && $0.contentRevision == page.contentRevision })
      {
        accepted[page.id] = data
      }
      client.report(error, title: failureTitle)
    } catch {
      // The connection dropped: whether the daemon took it is not known, and the fresh snapshot's list shows it.
    }
  }
}

extension ReportFieldIssue {
  fileprivate var isFormatIssue: Bool { self == .pattern || self == .patternUnchecked }
}
