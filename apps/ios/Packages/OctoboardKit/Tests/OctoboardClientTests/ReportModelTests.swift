import Foundation
import OctoboardProtocol
import OctoboardTransport
import Synchronization
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

/// `ReportModel` against a scripted daemon: a page takes one submission, and what the daemon accepted keeps it
/// submitted until its own announcement arrives.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct ReportModelTests {
  /// The `submit_page` requests the daemon holds, unanswered until the test answers them.
  private final class Submissions: Sendable {
    let held = Mutex<[(id: String, page: String)]>([])
    var count: Int { held.withLock { $0.count } }
    var last: (id: String, page: String)? { held.withLock { $0.last } }
  }

  private static func page(_ submission: [String: ControlOutput.SubmittedValue]? = nil, revision: Int = 0) throws
    -> ControlOutput.Page
  {
    ControlOutput.Page(
      id: "pg1", sessionId: "s",
      content: try reportPage(
        #"{"body":[{"type":"text","name":"name","label":"Name"},{"type":"submit","label":"Send"}]}"#),
      submission: submission, submissionRevision: revision, createdAt: 0)
  }

  private struct Running {
    let model: ReportModel
    let connection: ScriptedConnection
    let submissions: Submissions
    let errors: ErrorCenter
    let task: Task<Void, Never>
  }

  private func running(_ page: ControlOutput.Page) async -> Running {
    await running([page])
  }

  /// A model following session `s` after the daemon has announced `live` and returned its listing.
  private func running(_ pages: [ControlOutput.Page], live: [ControlOutput.Page] = []) async -> Running {
    let submissions = Submissions()
    let link = ScriptedLink(deviceID: "d") { connection in
      connection.deliver(F.snapshot())
      connection.setOnSend { request, connection in
        guard let id = request.id else { return }
        switch request.body {
        case .listPages:
          connection.deliver(.pageList(.init(id: id, sessionId: "s", pages: pages)))
        case .submitPage(let submit):
          submissions.held.withLock { $0.append((id, submit.page)) }
        default:
          connection.deliver(F.ack(id: id))
        }
      }
    }
    let errors = ErrorCenter()
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: errors)
    client.start()
    await eventually { client.state == .connected }
    for page in live { link.current?.deliver(.pageCreated(.init(page: page))) }
    await eventually { client.reports.unseenCount(for: "s") == live.count }
    let model = ReportModel(client: client, session: "s")
    let task = await open(model)
    return Running(
      model: model, connection: link.current!, submissions: submissions, errors: errors, task: task)
  }

  private func open(_ model: ReportModel) async -> Task<Void, Never> {
    var ready = false
    let task = Task { await model.run { ready = true } }
    await eventually { ready }
    return task
  }

  private func press(_ running: Running, _ page: ControlOutput.Page) async {
    await running.model.press(page, key: "k", submitter: nil, failureTitle: "Could not submit")
  }

  @Test func reopeningStartsAtTheOldestUnseenInHistoryOrderThenFallsBackToTheNewest() async throws {
    let pages = try ["history", "first", "second", "newest"].enumerated().map { index, id in
      var page = try Self.page()
      page.id = id
      page.createdAt = index
      return page
    }
    let running = await running(pages, live: [pages[2], pages[1]])
    defer { running.model.client.stop() }
    let model = running.model
    defer { running.task.cancel() }
    #expect(model.position.index(in: model.pages.pages) == 1)

    model.client.reports.seen(pages[1])
    running.task.cancel()
    await running.task.value
    let reopened = await open(model)
    defer { reopened.cancel() }
    #expect(model.position.index(in: model.pages.pages) == 2)

    model.client.reports.seen(pages[2])
    reopened.cancel()
    await reopened.value
    let readAll = await open(model)
    defer { readAll.cancel() }
    #expect(model.position.index(in: model.pages.pages) == 3)
  }

  @Test func arrivalsWhileTheInitialListingIsPendingCanBeTheFirstPageShown() async throws {
    let pages = try ["a", "b", "c"].enumerated().map { index, id in
      var page = try Self.page()
      page.id = id
      page.createdAt = index
      return page
    }
    let link = ScriptedLink(deviceID: "d") { connection in
      connection.deliver(F.snapshot())
      connection.setOnSend { request, connection in
        guard case .listPages = request.body, let id = request.id else { return }
        connection.deliver(.pageCreated(.init(page: pages[1])))
        connection.deliver(.pageCreated(.init(page: pages[2])))
        connection.deliver(.pageList(.init(id: id, sessionId: "s", pages: [pages[0]])))
      }
    }
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter())
    defer { client.stop() }
    client.start()
    await eventually { client.isConnected }

    let model = ReportModel(client: client, session: "s")
    var ready = false
    var firstShown: String?
    let following = Task {
      await model.run {
        if let index = model.position.index(in: model.pages.pages) {
          firstShown = model.pages.pages[index].id
        }
        ready = true
      }
    }
    defer { following.cancel() }
    await eventually { ready }
    #expect(firstShown == "b")
    await eventually { model.pages.pages.map(\.id) == ["a", "b", "c"] }
    #expect(client.reports.unseenCount(for: "s") == 2)
  }

  @Test func arrivalsKeepTheInitialPageAndItsReplacementAfterWithdrawal() async throws {
    let running = await running(try Self.page())
    defer { running.task.cancel() }
    let model = running.model
    func push(_ id: String) throws {
      var page = try Self.page()
      page.id = id
      running.connection.deliver(.pageCreated(.init(page: page)))
    }
    try push("pg1")
    try push("pg2")
    await eventually { model.pages.newest?.id == "pg2" }
    #expect(model.position.index(in: model.pages.pages) == 0)
    running.connection.deliver(.pagesDeleted(.init(sessionId: "s", pages: ["pg1"])))
    try push("pg3")
    await eventually { model.pages.newest?.id == "pg3" }
    #expect(model.position.index(in: model.pages.pages) == 0)
    running.connection.deliver(.pagesDeleted(.init(sessionId: "s", pages: ["pg2", "pg3"])))
    try push("pg4")
    try push("pg5")
    await eventually { model.pages.newest?.id == "pg5" }
    #expect(model.position.index(in: model.pages.pages) == 0)
    #expect(model.arrivals == 3)
  }

  @Test func aFailedListingOnReopenKeepsTheCachedPageInView() async throws {
    let running = await running(try Self.page())
    running.task.cancel()
    await running.task.value
    running.connection.setOnSend { request, connection in
      guard case .listPages = request.body, let id = request.id else { return }
      connection.deliver(F.error(id: id, code: "unknown_session", message: "Unavailable."))
    }
    let model = running.model
    let reopened = Task { await model.run() }
    defer { reopened.cancel() }
    await eventually { model.listFailure != nil }
    var next = try Self.page()
    next.id = "pg2"
    running.connection.deliver(.pageCreated(.init(page: next)))
    await eventually { model.pages.newest?.id == "pg2" }
    #expect(model.position.index(in: model.pages.pages) == 0)
  }

  @Test func aPageTakesOneSubmissionAndStaysSubmittedOnceAccepted() async throws {
    let page = try Self.page()
    let running = await running(page)
    defer { running.task.cancel() }
    running.model.setValue(.text("Ada"), field: "name", on: page)
    let first = Task { await press(running, page) }
    await eventually { running.submissions.count == 1 }
    #expect(running.model.isLocked(page))
    // A second press while the first is out sends nothing.
    await press(running, page)
    #expect(running.submissions.count == 1)
    running.connection.deliver(F.ack(id: running.submissions.last!.id))
    await first.value
    // Accepted: submitted before the daemon's own `page_submission` reaches the list, and still locked.
    #expect(running.model.submission(of: page) == ["name": .string("Ada")])
    #expect(running.model.isLocked(page))
    await press(running, page)
    #expect(running.submissions.count == 1)
  }

  @Test func aSubmissionWhoseMessageIsUnconfirmedStaysSubmittedAndIsReported() async throws {
    let page = try Self.page()
    let running = await running(page)
    defer { running.task.cancel() }
    let pressing = Task { await press(running, page) }
    await eventually { running.submissions.count == 1 }
    running.connection.deliver(
      F.error(id: running.submissions.last!.id, code: "message_acceptance_unconfirmed", message: "Unconfirmed."))
    await pressing.value
    #expect(running.model.submission(of: page) != nil)
    #expect(running.model.isLocked(page))
    #expect(running.errors.queue.map(\.error.code) == ["message_acceptance_unconfirmed"])
  }

  @Test func aRefusedSubmissionUnlocksThePage() async throws {
    let page = try Self.page()
    let running = await running(page)
    defer { running.task.cancel() }
    let pressing = Task { await press(running, page) }
    await eventually { running.submissions.count == 1 }
    running.connection.deliver(F.error(id: running.submissions.last!.id, code: "unknown_page", message: "Gone."))
    await pressing.value
    #expect(running.model.submission(of: page) == nil)
    #expect(!running.model.isLocked(page))
    #expect(running.errors.queue.map(\.error.code) == ["unknown_page"])
  }

  @Test func aPressIsCheckedAgainstThePageAsItIsNowNotAsItWasDrawn() async throws {
    let drawn = try Self.page()
    let running = await running(drawn)
    defer { running.task.cancel() }
    // Submitted from another window after the page was drawn.
    running.connection.deliver(
      .pageSubmission(.init(sessionId: "s", page: "pg1", submission: ["name": .string("x")], submissionRevision: 1)))
    await eventually { running.model.pages.pages.first?.submission != nil }
    await press(running, drawn)
    #expect(running.submissions.count == 0)
  }

  @Test func followingEndsWithTheTaskRunningIt() async throws {
    let running = await running(try Self.page())
    running.task.cancel()
    // Returns rather than waiting on a clock: a hang is ended by the suite's time limit.
    await running.task.value
  }
}
