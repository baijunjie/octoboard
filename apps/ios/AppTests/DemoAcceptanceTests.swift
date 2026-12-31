import Foundation
import OctoboardProtocol
import SwiftUI
import Testing
import UIKit

@testable import OctoboardClient
@testable import OctoboardFeatures

/// What the UI tests cannot reach by themselves: a window narrower than an iPad's columns, a gate no gesture opens and
/// closes on demand, a link whose tap would leave the app, and a request that must not be made.
@MainActor
@Suite(.serialized, .timeLimit(.minutes(1))) struct DemoAcceptanceTests {
  private typealias F = ProtocolFixtures

  /// The least time the toast of a kept edit waits once it may show, as the composer promises VoiceOver
  /// (`ComposerBar.editKeptDelay`).
  private static let keptEditDelay = Duration.seconds(1.5)
  private static let columnsWidth: CGFloat = 680

  // MARK: Window width

  @Test func theColumnsNeedAnIPadWindowOf680Points() {
    let isPad = UIDevice.current.userInterfaceIdiom == .pad
    #expect(!HomeColumns.isEnabled(for: Self.columnsWidth - 1))
    #expect(HomeColumns.isEnabled(for: Self.columnsWidth) == isPad)
  }

  @Test func aNarrowWindowPushesTheSessionAndItsPanel() async throws {
    let model = AppModel(storage: MemoryStorage())
    let snapshot = F.snapshot(workspaces: [F.workspace(id: "c", name: "Work")], sessions: [Self.sessionFields])
    let link = ScriptedLink(deviceID: "narrow") { $0.deliver(snapshot) }
    let client = model.devices.add(id: "narrow", name: "Mac", link: link)
    defer { model.devices.remove(id: client.id) }
    try await eventually { client.isConnected && client.store.hasSnapshot }
    model.showSessionList(client)
    // Inactive, so the root leaves the simulator's saved devices and notifications alone.
    let window = try show(
      DevicesRoot(model: model) { _ in EmptyView() }.environment(\.scenePhase, .inactive),
      width: Self.columnsWidth - 1)
    defer { window.isHidden = true }
    let root = try #require(window.rootViewController)

    let session = try #require(client.store.sessions["s"])
    try await eventually { model.navigation[client.id] != nil && depth(root) == 1 }
    model.navigation[client.id]?.selectSession(session)
    try await eventually { depth(root) == 2 }
    model.navigation[client.id]?.togglePanel(.processes)
    try await eventually { depth(root) == 3 }
    #expect(!controllers(root).contains { $0 is UISplitViewController })
    model.navigation[client.id]?.togglePanel(.processes)
    try await eventually { depth(root) == 2 }

    // The same window widened keeps the session, now beside the list.
    guard UIDevice.current.userInterfaceIdiom == .pad else { return }
    window.frame.size.width = Self.columnsWidth
    try await eventually { controllers(root).contains { $0 is UISplitViewController } }
    #expect(model.navigation[client.id]?.detailSession == "s")
  }

  /// How many screens the deepest navigation stack holds.
  private func depth(_ root: UIViewController) -> Int {
    controllers(root).compactMap { ($0 as? UINavigationController)?.viewControllers.count }.max() ?? 0
  }

  private func controllers(_ root: UIViewController) -> [UIViewController] {
    [root] + root.children.flatMap { controllers($0) }
  }

  // MARK: Composer

  @Test(arguments: [AttachmentRoute.messageImage, .file])
  func aChipIsNamedAndOpensByATapOrItsActionOnceItsFileArrived(route: AttachmentRoute) async throws {
    let l = Localizer(language: "en")
    let id = UUID()
    let ready = ComposerAttachment(
      id: id, name: "screenshot.png", route: route, state: .ready(path: "/home/dev/screenshot.png"))
    var uploading = ready
    uploading.state = .uploading(sent: 1, total: 2)

    for attachment in [ready, uploading] {
      var opened: [ComposerAttachment] = []
      let window = try show(
        ComposerEditor(
          draft: .constant("See \(ComposerDraft.marker(.attachment(id))) now"), attachments: [attachment],
          placeholder: "", name: "Message", maxLines: 5, focused: .constant(false), caretRequest: .constant(nil),
          onOpen: { opened.append($0) }, client: client(), session: try session()
        )
        .environment(\.localizer, l), width: 360)
      defer { window.isHidden = true }
      var found: (view: ComposerUITextView, chip: NSRange)?
      try await eventually {
        found = views(window).compactMap { $0 as? ComposerUITextView }.first.flatMap { view in
          chipRange(in: view).map { (view: view, chip: $0) }
        }
        return found != nil
      }
      let (view, chip) = try #require(found)
      #expect(view.accessibilityValue?.contains("screenshot.png") == true)

      let start = try #require(view.position(from: view.beginningOfDocument, offset: chip.location))
      let end = try #require(view.position(from: start, offset: chip.length))
      let drawn = view.firstRect(for: try #require(view.textRange(from: start, to: end)))
      let coordinator = try #require(view.delegate as? ComposerTextView.Coordinator)
      coordinator.tapped(Tap(at: CGPoint(x: drawn.midX, y: drawn.midY)))
      let arrived = attachment.path != nil
      #expect(opened == (arrived ? [attachment] : []))
      coordinator.tapped(Tap(at: CGPoint(x: 1, y: drawn.midY)))
      #expect(opened.count == (arrived ? 1 : 0), "A tap on the text beside the chip opened it")

      view.selectedRange = NSRange(location: NSMaxRange(chip), length: 0)
      let openName = l.app("composer.attachment.open", l.isolated("screenshot.png"))
      let open = view.accessibilityCustomActions?.first { $0.name == openName }
      #expect((open != nil) == arrived)
      if let open {
        _ = open.actionHandler?(open)
        #expect(opened == [attachment, attachment])
      }
      // Away from the chip there is nothing to open.
      view.selectedRange = NSRange(location: 0, length: 0)
      #expect(view.accessibilityCustomActions?.contains { $0.name == openName } != true)
    }
  }

  /// What the composer's editor is given, changed under it as an edit of a queued message changes it.
  @Observable
  fileprivate final class Written {
    var draft: String
    var history = 0

    init(_ draft: String) { self.draft = draft }

    func write(_ draft: String) {
      self.draft = draft
      history += 1
    }
  }

  private struct WrittenEditor: View {
    @Bindable var written: Written
    let client: DeviceClient
    let session: ControlOutput.Session

    var body: some View {
      ComposerEditor(
        draft: $written.draft, attachments: [], placeholder: "", name: "Message", maxLines: 5,
        history: written.history, focused: .constant(false), caretRequest: .constant(nil), client: client,
        session: session)
    }
  }

  /// A queued message loaded into a composer nobody has typed in is gone on with at its end.
  @Test func aCaretAtTheEndGoesToTheEndOfTheTextWrittenOverIt() async throws {
    let written = Written("")
    let window = try show(WrittenEditor(written: written, client: client(), session: try session()), width: 360)
    defer { window.isHidden = true }
    var found: ComposerUITextView?
    try await eventually {
      found = views(window).compactMap { $0 as? ComposerUITextView }.first
      return found != nil
    }
    let view = try #require(found)

    written.write("First")
    try await eventually { view.text == "First" }
    #expect(view.selectedRange == NSRange(location: 5, length: 0))

    view.selectedRange = NSRange(location: 2, length: 0)
    written.write("Second")
    try await eventually { view.text == "Second" }
    #expect(view.selectedRange == NSRange(location: 2, length: 0))
  }

  private func chipRange(in view: UITextView) -> NSRange? {
    var found: NSRange?
    view.textStorage.enumerateAttribute(
      .attachment, in: NSRange(location: 0, length: view.textStorage.length)
    ) { value, range, _ in
      if value is ChipAttachment { found = range }
    }
    return found
  }

  /// Three composers whose edit was overtaken, one free to say so: as its toast shows, the others, mounted before it
  /// and waiting the same time, would have shown theirs.
  @Test func aKeptEditIsToldOnceTheAppIsActiveAndNoAlertIsUp() async throws {
    let behindAlert = ErrorCenter()
    behindAlert.present(
      PresentedError(device: "Mac", title: nil, error: DaemonError(code: "internal", message: "Disk failure")))
    let inactive = try await KeptEdit(client: client(), session: session(), phase: .inactive)
    let alerted = try await KeptEdit(client: client(errors: behindAlert), session: session(), phase: .active)
    let free = try await KeptEdit(client: client(), session: session(), phase: .active)
    let later = try await KeptEdit(client: client(), session: session(), phase: .inactive)
    let mounted = ContinuousClock.now
    let window = try show(
      VStack {
        KeptEditComposer(edit: inactive)
        KeptEditComposer(edit: alerted)
        KeptEditComposer(edit: free)
        KeptEditComposer(edit: later)
      }, width: 360)
    defer { window.isHidden = true }

    try await eventually { free.toasts.toasts.count == 1 }
    #expect(ContinuousClock.now - mounted >= Self.keptEditDelay)
    for held in [inactive, alerted] {
      #expect(held.toasts.toasts.isEmpty)
      #expect(held.announced.isEmpty)
      #expect(held.composer.editKeptUntold)
    }

    let released = ContinuousClock.now
    inactive.phase = .active
    behindAlert.dismissCurrent()
    try await eventually { inactive.toasts.toasts.count == 1 && alerted.toasts.toasts.count == 1 }
    #expect(ContinuousClock.now - released >= Self.keptEditDelay)
    for told in [inactive, alerted, free] {
      #expect(!told.composer.editKeptUntold)
      #expect(told.toasts.toasts.map(\.kind) == ["edit-kept-as-new"])
      try await eventually { !told.announced.isEmpty }
      #expect(told.announced == told.toasts.toasts.map(\.message))
      #expect(told.composer.draft.contains("Check the width"))
    }

    // The composer showing again says nothing more: another, free to speak from the same moment, has spoken by then.
    let shown = free.toasts.toasts.map(\.id)
    free.mounts += 1
    later.phase = .active
    try await eventually { later.toasts.toasts.count == 1 }
    #expect(free.toasts.toasts.map(\.id) == shown)
    try await eventually { !later.announced.isEmpty }
    for told in [inactive, alerted, free, later] { #expect(told.announced.count == 1) }
  }

  /// A composer whose edit of a queued message ended because the message now holds content this build cannot read.
  @MainActor @Observable
  fileprivate final class KeptEdit {
    let client: DeviceClient
    let session: ControlOutput.Session
    let composer: SessionComposer
    /// Keeps its toasts for the length of a test.
    let toasts = ToastCenter(lifetime: .seconds(60))
    /// What its toasts asked VoiceOver to say.
    var announced: [String] = []
    var phase: ScenePhase
    /// Goes up to take the composer's view away and show it afresh.
    var mounts = 0

    init(client: DeviceClient, session: ControlOutput.Session, phase: ScenePhase) async throws {
      self.client = client
      self.session = session
      self.phase = phase
      composer = SessionComposer(session: session.id)
      let manual: F.Fields = ["mode": "manual"]
      let unknown: F.Fields = ["mode": "manual", "segments": [["kind": "audio", "path": "/a.wav"] as F.Fields]]
      await composer.edit(
        try decoded(F.queuedMessage(id: "q", text: "Check the width", manual)), windows: false,
        request: { (_: ControlInput.RequestBody) async throws(RequestError) -> ControlOutput.Event in
          throw .notConnected
        }, failed: { _ in })
      composer.queueChanged([try decoded(F.queuedMessage(id: "q", text: "", unknown))])
      try #require(composer.editKeptUntold)
    }
  }

  private struct KeptEditComposer: View {
    let edit: KeptEdit

    var body: some View {
      ComposerBar(client: edit.client, session: edit.session, composer: edit.composer)
        .environment(\.scenePhase, edit.phase)
        .id(edit.mounts)
        .toastHost()
        .environment(\.toasts, edit.toasts)
        .environment(\.announce) { edit.announced.append($0) }
    }
  }

  /// What the composer asks of VoiceOver focus, not VoiceOver moving it. A row records the hand-off only while VoiceOver
  /// focus is in it, so it is put in place here.
  @Test func focusIsAskedOntoTheMenuInTheLeftRowsPlaceElseTheOneBeforeElseTheField() async throws {
    let queue = HandedQueue()
    let window = try show(HandedQueueView(queue: queue), width: 360)
    defer { window.isHidden = true }
    func leave(_ id: String, handedOff: Bool) async throws {
      try await frameEnds()
      let index = try #require(queue.ids.firstIndex(of: id))
      if handedOff { queue.handoff = QueueHandoff(id: id, index: index) }
      queue.ids.remove(at: index)
      try await eventually { queue.seen == queue.ids }
      #expect(queue.handoff == nil)
    }
    try await eventually { queue.seen == queue.ids }

    try await leave("q2", handedOff: true)
    #expect(queue.asked == [.menu("q3")])
    // A message that left with focus elsewhere moves nothing.
    try await leave("q1", handedOff: false)
    #expect(queue.asked == [.menu("q3")])
    try await leave("q4", handedOff: true)
    #expect(queue.asked == [.menu("q3"), .menu("q3")])
    try await leave("q3", handedOff: true)
    #expect(queue.asked == [.menu("q3"), .menu("q3"), .field])
  }

  @MainActor @Observable
  fileprivate final class HandedQueue {
    var ids = ["q1", "q2", "q3", "q4"]
    var handoff: QueueHandoff?
    /// The ids the view last updated for.
    var seen: [String] = []
    var asked: [ComposerFocus] = []
  }

  private struct HandedQueueView: View {
    @Bindable var queue: HandedQueue
    @AccessibilityFocusState private var focus: ComposerFocus?

    var body: some View {
      Color.clear
        .modifier(QueueFocusHandoff(handoff: $queue.handoff, focus: $focus, queued: { queue.ids }))
        .onChange(of: queue.ids, initial: true) { _, ids in queue.seen = ids }
        .environment(\.requestQueueFocus) { _, target in queue.asked.append(target) }
    }
  }

  // MARK: Session requests

  /// As the daemon does, so the dialog closes or goes on to the next request.
  @Test(arguments: [(true, ControlOutput.SessionRequestEnding.approved), (false, .refused)])
  func anAnsweredRequestStopsWaiting(approve: Bool, reason: ControlOutput.SessionRequestEnding) async {
    let wire = DemoWire()
    defer { wire.stop() }
    let request = wire.request(.answerSessionRequest(.init(requestId: "q-1", approve: approve)))
    #expect(DemoAcceptance.answer(request, on: wire.connection))
    let answered = await wire.next()
    guard case .ack = answered else {
      Issue.record("Answered with \(answered)")
      return
    }
    #expect(await wire.next() == .sessionRequestClosed(.init(requestId: "q-1", reason: reason)))
  }

  // MARK: Error alerts

  @Test(arguments: [false, true])
  func anUnexpectedFailuresAlertOffersReportIssue(inADialog: Bool) async throws {
    let error = DaemonError(code: "internal_error", message: "The index is out of step")
    let alert = try await shownAlert(of: error, inADialog: inADialog)
    let l = Localizer(language: "en")
    #expect(alert.title == (inADialog ? Self.dialogTitle : l.shared("error.unexpected.title")))
    #expect(alert.actions == [l.shared("error.issue.report"), l.shared("error.acknowledge")])
    #expect(alert.message.hasSuffix("\n\n\(error.message)"))
  }

  /// The system's text in a failure with no words of its own names a cause to act on, so the alert says what to do in
  /// place of asking for a report.
  @Test(arguments: [false, true])
  func aFullDiskOrADeniedAccessSaysItsRemedyInTheAlert(inADialog: Bool) async throws {
    let l = Localizer(language: "en")
    let causes = [
      ("Could not write the index: No space left on device (os error 28)", "diskSpace"),
      ("Could not write the index: Permission denied (os error 13)", "access"),
    ]
    for (raw, recovery) in causes {
      let error = DaemonError(code: "internal_error", message: raw)
      let alert = try await shownAlert(of: error, inADialog: inADialog)
      #expect(alert.title == (inADialog ? Self.dialogTitle : l.shared("error.title")))
      #expect(alert.actions == [l.shared("error.acknowledge")])
      let remedy = try #require(l.recoveryText(recovery, error: error))
      let lines = alert.message.components(separatedBy: "\n\n")
      #expect(lines.contains(remedy), "\(alert.message)")
      #expect(lines.last == raw, "\(alert.message)")
      let report = try #require(l.reportGuidance(issueURL: "https://example.com/issues/new"))
      #expect(!lines.contains(report))
    }
  }

  private static let dialogTitle = "Could not save"

  /// What the system's alert of `error` says and offers, over the app's screen or a dialog.
  private func shownAlert(
    of error: DaemonError, inADialog: Bool
  ) async throws -> (title: String?, message: String, actions: [String?]) {
    let info = AppInfo(
      name: "Octoboard", version: "1.0.0", websiteURL: "", repositoryURL: "",
      issueURL: "https://example.com/issues/new", license: "", copyrightYear: "", author: "")
    let dialog = DialogFailure(title: Self.dialogTitle, error: error)
    let devices = ConnectedDevices()
    if !inADialog { devices.errors.present(PresentedError(device: "Mac", title: nil, error: error)) }
    let window = try show(
      Color.clear.errorAlert(devices).dialogFailure(.constant(inADialog ? dialog : nil))
        .environment(\.localizer, Localizer(language: "en")).environment(\.appInfo, info), width: 360)
    defer { window.isHidden = true }
    let root = try #require(window.rootViewController)

    try await eventually { root.presentedViewController is UIAlertController }
    let alert = try #require(root.presentedViewController as? UIAlertController)
    defer { root.dismiss(animated: false) }
    return (alert.title, alert.message ?? "", alert.actions.map { $0.title })
  }

  // MARK: Report

  @MainActor private final class Followed {
    var urls: [URL] = []
  }

  private static let imageSize = CGSize(width: 120, height: 72)

  private func png() -> Data {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    return UIGraphicsImageRenderer(size: Self.imageSize, format: format).pngData { context in
      UIColor.systemTeal.setFill()
      context.fill(CGRect(origin: .zero, size: Self.imageSize))
    }
  }

  @MainActor private final class Heights {
    var page: CGFloat = 0
    var words: CGFloat = 0
    var unloaded: CGFloat = 0
  }

  /// The page is as tall as one with the descriptions written in place of the images it may not show.
  @Test func anImageAPageMayNotShowReadsAsItsDescriptionAndIsNotRequested() async throws {
    let listener = try LoopbackListener()
    let control = try LoopbackListener()
    let png = png()
    let file = FileManager.default.temporaryDirectory.appending(path: "\(UUID().uuidString).png")
    try png.write(to: file)
    defer { try? FileManager.default.removeItem(at: file) }
    let svg =
      "<svg xmlns='http://www.w3.org/2000/svg' width='120' height='72'><image href='\(listener.address)'/></svg>"
    let refused = [
      ("External", listener.address), ("Path", file.path), ("Located", file.absoluteString),
      ("Drawing", "data:image/svg+xml;base64,\(Data(svg.utf8).base64EncodedString())"),
      ("Binary", "data:application/octet-stream;base64,\(png.base64EncodedString())"),
    ]
    let shown = "![Shown](data:image/png;base64,\(png.base64EncodedString()))"
    let page = (refused.map { "![\($0.0)](\($0.1))" } + [shown]).joined(separator: "\n\n")
    let names = refused.map { $0.0 }
    let words = (names + [shown.replacing("Shown", with: "Reference")]).joined(separator: "\n\n")
    let heights = Heights()
    let window = try show(
      VStack(alignment: .leading) {
        ReportMarkdown(text: page).onGeometryChange(for: CGFloat.self) {
          $0.size.height
        } action: {
          heights.page = $0
        }
        ReportMarkdown(text: words).onGeometryChange(for: CGFloat.self) {
          $0.size.height
        } action: {
          heights.words = $0
        }
        ReportMarkdown(text: (names + ["Reference"]).joined(separator: "\n\n")).onGeometryChange(for: CGFloat.self) {
          $0.size.height
        } action: {
          heights.unloaded = $0
        }
      }
      .fixedSize(horizontal: false, vertical: true), width: 360)
    defer { window.isHidden = true }

    // Both pages show their last image, so the loader has been through each.
    let loaded = Self.imageSize.height / 2
    try await eventually {
      heights.unloaded > 0 && min(heights.page, heights.words) > heights.unloaded + loaded
    }
    #expect(abs(heights.page - heights.words) < loaded)
    for (name, source) in refused {
      #expect(await ReportDataImage.load(source) == nil, "\(name)")
    }
    let label = try #require(ReportImages.readable(page) { $0.alt }?.label)
    #expect(label.split(separator: " ").map(String.init) == names + ["Shown"])

    // A request made only now has arrived, so one of the page's would have.
    let address = try #require(URL(string: control.address))
    let request = Task { _ = try? await URLSession.shared.data(from: address) }
    defer { request.cancel() }
    try await eventually { control.connections() > 0 }
    #expect(listener.connections() == 0)
  }

  /// Written against Textual 0.5.0, the version `Package.swift` pins: Textual has no public way to tap its text, so this
  /// finds its internal `UITextInteractionView` and calls its `handleTap:` by name. Neither is Apple's. An upgrade that
  /// renames or replaces either leaves the test waiting until its time limit with nothing wrong in the app: look up
  /// their successors, or check both taps by hand and drop the test. Check it with every upgrade of Textual.
  @Test func aLinkedImageFollowsItsLinkAndTheControlAfterItOpensTheImage() async throws {
    let size = Self.imageSize
    let png = png()
    let target = try #require(URL(string: "https://example.com/build"))
    let followed = Followed()
    let window = try show(
      ReportMarkdown(
        text: "[![Linked screenshot][shot]](\(target))\n\n[shot]: data:image/png;base64,\(png.base64EncodedString())"
      )
      .environment(
        \.openURL,
        OpenURLAction { url in
          followed.urls.append(url)
          return .handled
        }), width: 360)
    defer { window.isHidden = true }
    // Textual takes the taps on its links in a view over the text, as tall as the image once that is loaded.
    let tapped = NSSelectorFromString("handleTap:")
    var text: UIView?
    try await eventually {
      text = views(window).first {
        String(describing: type(of: $0)) == "UITextInteractionView" && $0.responds(to: tapped)
          && $0.bounds.height >= size.height
      }
      return text != nil
    }
    let view = try #require(text)
    let root = try #require(window.rootViewController)

    view.perform(tapped, with: Tap(at: CGPoint(x: size.width / 2, y: size.height / 2)))
    #expect(followed.urls == [target])
    #expect(root.presentedViewController == nil)

    // The control is 44 points wide, on the text's line at the image's foot.
    view.perform(tapped, with: Tap(at: CGPoint(x: size.width + 22, y: size.height - 6)))
    try await eventually { root.presentedViewController != nil }
    #expect(followed.urls == [target])
    root.dismiss(animated: false)
  }

  // MARK: Support

  private static var sessionFields: F.Fields { F.session(id: "s", workspace: "c", title: "Check the layout") }

  private func session() throws -> ControlOutput.Session { try decoded(Self.sessionFields) }

  private func client(errors: ErrorCenter = ErrorCenter()) -> DeviceClient {
    DeviceClient(id: "d", name: "Mac", link: ScriptedLink(deviceID: "d"), errors: errors)
  }

  private func show(_ view: some View, width: CGFloat) throws -> UIWindow {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    window.frame.size.width = min(width, window.frame.width)
    window.rootViewController = UIHostingController(rootView: view)
    window.isHidden = false
    window.layoutIfNeeded()
    return window
  }

  /// Lets the app run until `condition` holds; one that never does is ended by the suite's time limit.
  private func eventually(_ condition: () -> Bool) async throws {
    while !condition() {
      try Task.checkCancellation()
      await Task.yield()
    }
  }
}

private func decoded<Value: Decodable>(_ fields: ProtocolFixtures.Fields) throws -> Value {
  try JSONDecoder().decode(Value.self, from: JSONSerialization.data(withJSONObject: fields))
}

/// A port of this machine alone, which tells whether anything connected to it: the system completes a connection by
/// itself, whatever made it.
@MainActor private final class LoopbackListener {
  private let descriptor: Int32
  /// An image's address on this port.
  let address: String

  init() throws {
    let descriptor = socket(AF_INET, SOCK_STREAM, 0)
    self.descriptor = descriptor
    var place = sockaddr_in()
    place.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    place.sin_family = sa_family_t(AF_INET)
    place.sin_addr.s_addr = inet_addr("127.0.0.1")
    var length = socklen_t(MemoryLayout<sockaddr_in>.size)
    let listening = withUnsafeMutablePointer(to: &place) { pointer in
      pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { place in
        bind(descriptor, place, length) == 0 && listen(descriptor, 8) == 0
          && getsockname(descriptor, place, &length) == 0 && fcntl(descriptor, F_SETFL, O_NONBLOCK) == 0
      }
    }
    address = "https://127.0.0.1:\(UInt16(bigEndian: place.sin_port))/image.png"
    try #require(listening)
  }

  deinit { close(descriptor) }

  /// How many connections were made since last asked.
  func connections() -> Int {
    var count = 0
    while true {
      let connection = accept(descriptor, nil, nil)
      guard connection >= 0 else { return count }
      close(connection)
      count += 1
    }
  }
}
