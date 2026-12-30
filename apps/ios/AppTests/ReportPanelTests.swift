import Foundation
import OctoboardProtocol
import SwiftUI
import Synchronization
import Testing
import UIKit

@testable import OctoboardClient
@testable import OctoboardFeatures

private typealias F = ProtocolFixtures

/// The session whose pages the panel shows.
private let session = "s"

/// The Report panel as pages arrive and are withdrawn while it shows, on a scripted daemon ("Paging through the
/// history" and "Withdrawing pages" in `docs/product/report-panel.md`). What is on screen is read by comparing it with a
/// second panel that listed the same pages afresh and was paged to the page expected, so it covers the page, the
/// position, the total and the pager's buttons. `ReportPagesUITests` reads those in words and presses the buttons, whose
/// action `turn(to:)` calls here. A panel that never comes to look as expected is ended by the suite's time limit.
@MainActor
@Suite(.serialized, .timeLimit(.minutes(1))) struct ReportPanelTests {
  @Test func arrowsAtTheEndsOfHistoryLookDisabled() async throws {
    let ids = ["a", "b", "c"]
    let stage = try await ReportStage(ids.map { page($0) }, tint: .red)
    defer { stage.close() }

    try stage.live.turn(to: "b")
    try await stage.expect("b", of: ids)
    let middle = try await stage.rendered()
    // Locate both arrows by their tint while both are available.
    let arrows = middle.bounds(where: Picture.isRed)
    let split = arrows.midX.rounded(.down)
    let previous = CGRect(x: arrows.minX, y: arrows.minY, width: split - arrows.minX, height: arrows.height)
    let next = CGRect(x: split, y: arrows.minY, width: arrows.maxX - split, height: arrows.height)
    let enabledPrevious = middle.count(in: previous, where: Picture.isRed)
    let enabledNext = middle.count(in: next, where: Picture.isRed)
    try #require(enabledPrevious > 0 && enabledNext > 0)

    try stage.live.turn(to: "a")
    try await stage.expect("a", of: ids)
    let first = try await stage.rendered()
    #expect(first.count(in: previous, where: Picture.isRed) < enabledPrevious)
    #expect(first.count(in: next, where: Picture.isRed) == enabledNext)

    try stage.live.turn(to: "c")
    try await stage.expect("c", of: ids)
    let last = try await stage.rendered()
    #expect(last.count(in: previous, where: Picture.isRed) == enabledPrevious)
    #expect(last.count(in: next, where: Picture.isRed) < enabledNext)

    stage.live.daemon.withdraw(["a", "b"])
    try await stage.expect("c", of: ["c"])
    let only = try await stage.rendered()
    #expect(only.count(in: previous, where: Picture.isRed) < enabledPrevious)
    #expect(only.count(in: next, where: Picture.isRed) < enabledNext)
  }

  @Test func aNewPageLeavesTheReaderOnTheNewestOrAnOlderPage() async throws {
    let stage = try await ReportStage(["a", "b", "c"].map { page($0) })
    defer { stage.close() }
    try await stage.expect("c", of: ["a", "b", "c"])
    stage.live.daemon.push(page("d"))
    try await stage.expect("c", of: ["a", "b", "c", "d"])

    try stage.live.turn(to: "b")
    try await stage.expect("b", of: ["a", "b", "c", "d"])
    stage.live.daemon.push(page("e"))
    try await stage.expect("b", of: ["a", "b", "c", "d", "e"])

    try stage.live.turn(to: "e")
    try await stage.expect("e", of: ["a", "b", "c", "d", "e"])
    stage.live.daemon.push(page("f"))
    try await stage.expect("e", of: ["a", "b", "c", "d", "e", "f"])
  }

  @Test func onlyThePageShownLeavesTheUnseenCount() async throws {
    let stage = try await ReportStage([page("a")])
    defer { stage.close() }
    try await stage.expect("a", of: ["a"])

    stage.live.daemon.push(page("b"))
    stage.live.daemon.push(page("c"))
    try await stage.expect("a", of: ["a", "b", "c"])
    let reports = stage.live.client.reports
    #expect(reports.unseenCount(for: session) == 2)

    try stage.live.turn(to: "b")
    try await stage.expect("b", of: ["a", "b", "c"])
    try await eventually { reports.unseenCount(for: session) == 1 }
    try stage.live.turn(to: "c")
    try await stage.expect("c", of: ["a", "b", "c"])
    try await eventually { reports.unseenCount(for: session) == 0 }
  }

  @Test func aWithdrawnPageGivesWayToTheNewestAndAnotherLeavesAReaderOfHistoryInPlace() async throws {
    let stage = try await ReportStage(["a", "b", "c", "d"].map { page($0) })
    defer { stage.close() }
    try await stage.expect("d", of: ["a", "b", "c", "d"])
    try stage.live.turn(to: "b")
    stage.live.daemon.withdraw(["a"])
    try await stage.expect("b", of: ["b", "c", "d"])
    stage.live.daemon.withdraw(["b"])
    try await stage.expect("d", of: ["c", "d"])
    stage.live.daemon.push(page("e"))
    try await stage.expect("d", of: ["c", "d", "e"])
    stage.live.daemon.withdraw(["e"])
    try await stage.expect("d", of: ["c", "d"])
    stage.live.daemon.withdraw(["c", "d"])
    try await stage.expect(nil, of: [])
    stage.live.daemon.push(page("f"))
    try await stage.expect("f", of: ["f"])
  }

  /// No announcement of what changed meanwhile reaches the panel, which lists the pages again.
  @Test func pagesChangedWhileTheConnectionWasDownShowOnceItIsBack() async throws {
    let stage = try await ReportStage(["a", "b", "c"].map { page($0) })
    defer { stage.close() }
    try await stage.expect("c", of: ["a", "b", "c"])
    try stage.live.turn(to: "b")
    stage.live.daemon.push(page("d"), announced: false)
    stage.live.daemon.withdraw(["a"], announced: false)
    stage.live.daemon.link.dropCurrent()
    try await stage.expect("b", of: ["b", "c", "d"])

    try stage.live.turn(to: "d")
    try await stage.expect("d", of: ["b", "c", "d"])
    stage.live.daemon.push(page("e"), announced: false)
    stage.live.daemon.link.dropCurrent()
    try await stage.expect("d", of: ["b", "c", "d", "e"])
  }

  @Test func aReaderOfHistoryKeepsThePlaceScrolledToAsPagesComeAndGo() async throws {
    let lines = (0..<60).map { stat("Line \($0)") }
    let stage = try await ReportStage([page("a", body: lines), page("b")])
    defer { stage.close() }
    let model = stage.live.model
    try stage.live.turn(to: "a")
    var found: UIScrollView?
    try await eventually {
      found = stage.views.compactMap { $0 as? UIScrollView }.first { $0.contentSize.height > $0.bounds.height + 400 }
      return found != nil
    }
    let scroll = try #require(found)
    scroll.contentOffset.y = 200

    stage.live.daemon.push(page("c"))
    try await eventually { model.pages.pages.map(\.id) == ["a", "b", "c"] }
    await stage.settle()
    #expect(scroll.window != nil && scroll.contentOffset.y == 200)
    stage.live.daemon.withdraw(["b"])
    try await eventually { model.pages.pages.map(\.id) == ["a", "c"] }
    await stage.settle()
    #expect(scroll.window != nil && scroll.contentOffset.y == 200)

    // The page's own withdrawal takes its scroller away with it.
    stage.live.daemon.withdraw(["a"])
    try await eventually { scroll.window == nil }
  }

  /// Every page is read-only, a form that arrives as the newest page included.
  @Test func aFormThatArrivesTakesNoInput() async throws {
    let stage = try await ReportStage([page("a")])
    defer { stage.close() }
    try await stage.expect("a", of: ["a"])
    stage.live.daemon.push(
      page(
        "form",
        body: [
          ["type": "text", "name": "name", "label": "Name"], ["type": "textarea", "name": "notes", "label": "Notes"],
          ["type": "toggle", "name": "notify", "label": "Notify"],
          ["type": "slider", "name": "effort", "label": "Effort", "min": 0, "max": 10],
          ["type": "submit", "label": "Send"],
        ]))
    try await eventually { stage.live.model.pages.newest?.id == "form" }
    try stage.live.turn(to: "form")
    var controls: [UIControl] = []
    try await eventually {
      controls = stage.views.compactMap { $0 as? UIControl }
      return controls.contains { $0 is UISwitch } && controls.contains { $0 is UISlider }
    }
    #expect(stage.live.model.pages.newest?.id == "form")
    #expect(controls.allSatisfy { !$0.isEnabled })
    #expect(!stage.views.contains { $0 is UITextField || ($0 as? UITextView)?.isEditable == true })
  }
}

// MARK: Pages

private func stat(_ label: String) -> F.Fields { ["type": "stat", "label": label, "value": 1] }

/// A page named after its `id`, holding `body` or one line of its own.
private func page(_ id: String, body: [F.Fields]? = nil) -> F.Fields {
  [
    "id": id, "session_id": session,
    "content": ["title": "Page \(id)", "body": body ?? [stat("Only on \(id)")]] as F.Fields,
    "created_at": 1_763_600_000_000, "submission": NSNull(), "submission_revision": 0,
  ]
}

/// A daemon holding the session's pages: it lists them when asked and announces what changes.
private final class ReportDaemon: Sendable {
  let link = ScriptedLink(deviceID: "report")
  private let pages: Mutex<[F.Fields]>

  init(_ pages: [F.Fields]) {
    self.pages = Mutex(pages)
    link.setOnOpen { [weak self] connection in
      connection.setOnSend { [weak self] request, connection in self?.answer(request, on: connection) }
      connection.deliver(F.snapshot())
    }
  }

  private func answer(_ request: ControlInput.Request, on connection: ScriptedConnection) {
    guard case .listPages = request.body, let id = request.id else { return }
    let listed = pages.withLock { $0 }
    connection.deliver(F.frame(["type": "page_list", "id": id, "session_id": session, "pages": listed]))
  }

  func push(_ page: F.Fields, announced: Bool = true) {
    pages.withLock { $0.append(page) }
    if announced { link.current?.deliver(F.frame(["type": "page_created", "page": page])) }
  }

  func withdraw(_ ids: [String], announced: Bool = true) {
    pages.withLock { pages in pages.removeAll { ids.contains($0["id"] as? String ?? "") } }
    if announced {
      link.current?.deliver(F.frame(["type": "pages_deleted", "session_id": session, "pages": ids]))
    }
  }
}

// MARK: The panels on screen

/// One Report panel with a daemon and a client of its own.
@MainActor
private final class ShownReport {
  let daemon: ReportDaemon
  let client: DeviceClient
  let model: ReportModel
  private let models: PanelModels

  init(_ pages: [F.Fields]) async throws {
    let daemon = ReportDaemon(pages)
    let client = DeviceClient(id: "report", name: "Mac", link: daemon.link, errors: ErrorCenter())
    let models = PanelModels()
    self.daemon = daemon
    self.client = client
    self.models = models
    // The model the panel looks up for its session.
    model = models.model("report:\(session)") { ReportModel(client: client, session: session) }
    client.start()
    try await eventually { client.isConnected }
  }

  var panel: some View { ReportPanel(client: client, session: session).environment(\.panelModels, models) }

  /// Pages to the page `id` as the pager's buttons do.
  func turn(to id: String) throws {
    let pages = model.pages.pages
    model.position.go(to: try #require(pages.firstIndex { $0.id == id }), in: pages)
  }
}

/// A window of its own showing a Report panel. Every one has the same place on screen, so two panels that look alike are
/// drawn alike to the pixel, the edges of their text included.
@MainActor
private final class PanelWindow {
  let report: ShownReport
  let root: UIView
  private let window: UIWindow

  init(_ pages: [F.Fields], tint: Color?) async throws {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let report = try await ShownReport(pages)
    let host = UIHostingController(
      rootView: report.panel.environment(\.localizer, Localizer(language: "en"))
        .environment(\.layoutDirection, .leftToRight).tint(tint))
    let window = UIWindow(windowScene: scene)
    self.report = report
    self.window = window
    root = host.view
    window.rootViewController = host
    window.isHidden = false
    try await eventually { report.model.pages.isListed }
  }

  func close() {
    window.isHidden = true
    report.client.stop()
  }

  func picture() async throws -> Data { try #require(await drawn(root).pngData()) }
}

/// The panel under test, and the ones it is compared with.
@MainActor
private final class ReportStage {
  private let shown: PanelWindow
  private let tint: Color?
  /// What the panel looked like when last compared.
  private var last: Data?

  init(_ pages: [F.Fields], tint: Color? = nil) async throws {
    self.tint = tint
    shown = try await PanelWindow(pages, tint: tint)
  }

  func rendered() async throws -> Picture { try #require(Picture(await drawn(shown.root))) }

  func close() { shown.close() }

  var live: ShownReport { shown.report }

  var views: [UIView] {
    func all(_ view: UIView) -> [UIView] { [view] + view.subviews.flatMap(all) }
    return all(shown.root)
  }

  /// Lets SwiftUI take in what changed.
  func settle() async { _ = await drawn(shown.root) }

  /// Waits until the panel looks as one that listed the pages `ids` and was paged to `id`, or as one with no page. Each
  /// comparison of a test expects another look than the one before it.
  func expect(_ id: String?, of ids: [String], sourceLocation: SourceLocation = #_sourceLocation) async throws {
    let reference = try await PanelWindow(ids.map { page($0) }, tint: tint)
    defer { reference.close() }
    if let id { try reference.report.turn(to: id) }
    var picture = try await shown.picture()
    while picture != (try await reference.picture()) {
      try Task.checkCancellation()
      picture = try await shown.picture()
    }
    #expect(picture != last, "The panel looks as it did before", sourceLocation: sourceLocation)
    last = picture
  }
}

/// Lets the app run until `condition` holds; one that never does is ended by the suite's time limit.
@MainActor
private func eventually(_ condition: () -> Bool) async throws {
  while !condition() {
    try Task.checkCancellation()
    await Task.yield()
  }
}
