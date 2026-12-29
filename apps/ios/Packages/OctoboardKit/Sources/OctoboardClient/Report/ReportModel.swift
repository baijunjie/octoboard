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

  public func showOldestUnseen() {
    if let id = client.reports.oldestUnseen(in: pages.pages, session: session) {
      position = ReportPosition(anchor: id)
    }
  }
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

  @ObservationIgnored private var listing = 0
  @ObservationIgnored private var presentation = 0

  /// Follows the session's pages while the panel is on screen: lists them, then keeps them current from the daemon's
  /// announcements. The place paged to is not kept across the panel going and coming back.
  /// Returns once the task running it is cancelled (the panel went).
  public func run(onReady: () -> Void = {}) async {
    presentation += 1
    let current = presentation
    position = ReportPosition()
    let (snapshots, continuation) = AsyncStream.makeStream(of: Void.self, bufferingPolicy: .bufferingNewest(1))
    let observer = client.addObserver { [weak self] event in
      guard let self, presentation == current else { return }
      // Apply broadcasts even while the listing is in flight so the first page includes intervening pushes.
      if case .snapshot = event { continuation.yield(()) } else { hear(event) }
    }
    defer { client.removeObserver(observer) }
    await list()
    guard !Task.isCancelled, current == presentation else { return }
    position = ReportPosition()
    showOldestUnseen()
    position.reconcile(in: pages.pages)
    onReady()
    for await _ in snapshots {
      guard current == presentation else { return }
      await list()
    }
  }

  private func hear(_ event: ControlOutput.Event) {
    switch event {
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
    listing += 1
    let request = listing
    guard client.isConnected else { return }
    do {
      let event = try await client.request(.listPages(.init(session: session)))
      guard !Task.isCancelled, listing == request,
        case .pageList(let listed) = event, listed.sessionId == session
      else { return }
      let previous = pages.pages
      let ids = client.reports.confirmedPages(for: session)
      let included = Set(listed.pages.map(\.id))
      let live = previous.filter { ids.contains($0.id) && !included.contains($0.id) }
      pages.list(listed.pages.filter { ids.contains($0.id) } + live)
      if position.anchor == nil { showOldestUnseen() }
      position.reconcile(in: pages.pages)
      discardReplacedForms(previous)
      listFailure = nil
      prune()
    } catch {
      guard !Task.isCancelled, listing == request else { return }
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
