import XCTest

/// Local notifications of real sessions that start waiting for the user, on two connected daemons. Nothing here signs
/// in or sends a prompt: what a session waits at is the real Codex CLI's folder-trust confirmation, which it shows in a
/// git repository it was not told to trust.
///
/// Run on a simulator of its own where `LocalNotificationsUITests.testSystemDeliveryAndIconBadge` granted the
/// permission first, with `TEST_RUNNER_OCTOBOARD_CHECK_NOTIFICATION_DELIVERY=1` and the two hosts of
/// `AcceptanceTestCase`, both filled by `fixtures.mjs --codex` before their daemons first started, and with no session
/// waiting on either. `-resetState` keeps the permission, which only the system holds: the app has no switch of its own.
final class AcceptanceNotificationsUITests: AcceptanceTestCase {
  /// One of the two daemons, with the second client and the workspace the test uses there.
  private struct Side: Sendable {
    let host: ScratchHost
    let peer: DaemonPeer
    let workspace: String
    let workspaceID: String

    var waiting: Int { peer.all("sessions").filter { $0["status"] as? String == "waiting_user" }.count }

    func status(_ session: String) -> String? { peer.record("sessions", session)?["status"] as? String }

    func attach(_ session: String) -> TerminalPeer {
      TerminalPeer(port: host.daemonPort, key: host.daemonKey, terminal: session)
    }

    private var codexConfiguration: URL { URL(fileURLWithPath: "\(host.home)/.codex/config.toml") }

    /// The scratch home's Codex configuration, where Codex records the folders it is told to trust.
    func trustRecord() throws -> String { try String(contentsOf: codexConfiguration, encoding: .utf8) }

    func restoreTrustRecord(_ record: String) throws { try Data(record.utf8).write(to: codexConfiguration) }

    /// Archives what the workspace holds and deletes it, asked again while the daemon still ends an archived session's CLI.
    func discard() throws {
      for session in peer.all("sessions") where session["workspace_id"] as? String == workspaceID {
        guard let id = session["id"] as? String, session["status"] as? String != "archived" else { continue }
        try peer.ask("archive_session", ["session": id])
      }
      let deadline = Date().addingTimeInterval(20)
      while true {
        do {
          try peer.ask("delete_workspace", ["workspace": workspaceID])
          return
        } catch let refusal as DaemonPeer.Refusal where refusal.code == "workspace_has_running_sessions" {
          guard Date() < deadline else { throw refusal }
          Thread.sleep(forTimeInterval: 0.1)
        }
      }
    }
  }

  /// The terminal of a session whose CLI may not run yet. Until it does, the daemon closes a terminal as soon as it is
  /// attached to, after what an earlier CLI printed, so this attaches again until one is live, which its size tells.
  private final class RunningTerminal {
    private let attach: () -> TerminalPeer
    private var attempts: [TerminalPeer] = []
    private var attached = Date.distantPast

    init(attach: @escaping () -> TerminalPeer) { self.attach = attach }

    /// The live terminal; nil while there is none.
    var peer: TerminalPeer? {
      if let live = attempts.first(where: { $0.size != nil }) { return live }
      if Date().timeIntervalSince(attached) > 0.05 {
        // The latest ones stay, as one may still be connecting.
        attempts = attempts.suffix(9) + [attach()]
        attached = Date()
      }
      return nil
    }
  }

  private struct Project {
    let id: String
    let path: String
  }

  override func setUpWithError() throws {
    try XCTSkipUnless(
      ProcessInfo.processInfo.environment["OCTOBOARD_CHECK_NOTIFICATION_DELIVERY"] == "1",
      "Run with permission granted on a dedicated simulator."
    )
    try super.setUpWithError()
  }

  // MARK: Two devices

  @MainActor
  func testAWaitOnEitherDeviceNamesItOpensItsSessionAndCountsInTheBadge() throws {
    let (one, two) = (firstSide(), try secondSide())
    XCTAssertEqual([one.waiting, two.waiting], [0, 0], "A session waits already: use fresh hosts")
    try open([one.host, two.host])
    // Each device's workspace shows only once its first snapshot is there. A session waiting by then notifies nobody.
    show(two)
    show(one)
    expectBadge(nil)

    // Each wait starts on the device that is not the one shown.
    let (onTwo, projectTwo) = ("Asks on the second", try addRepository(on: two))
    let sessionTwo = try startWaiting(onTwo, in: projectTwo, on: two)
    openBanner(of: onTwo, on: two, not: one)
    expectTrustSheet(for: onTwo)
    putOffTrust()
    expectDetail(onTwo)
    XCTAssertEqual([one.waiting, two.waiting], [0, 1])
    expectBadge(1)
    putOffTrustIfAskedAgain()
    backToSessions()
    XCTAssertEqual(shownWorkspace(), two.workspace, "The banner opened another device")

    let (onOne, projectOne) = ("Asks on the first", try addRepository(on: one))
    let sessionOne = try startWaiting(onOne, in: projectOne, on: one)
    openBanner(of: onOne, on: one, not: two)
    expectTrustSheet(for: onOne)
    XCTAssertEqual([one.waiting, two.waiting], [1, 1])
    expectBadge(2)

    // Answered in the app, on the device shown.
    trustSheet.waitOrFail()
    tapSheetAction("Trust and continue", in: "Trust this folder?")
    trustSheet.waitGone(60)
    expectDetail(onOne)
    try reach("the first session past its confirmation") { one.status(sessionOne) == "idle" }
    XCTAssertTrue(try one.trustRecord().contains(projectOne.path), "Codex recorded no trust")
    app.images["Waiting for you"].waitGone()
    expectBadge(1)
    backToSessions()
    XCTAssertEqual(shownWorkspace(), one.workspace, "The banner opened another device")

    // Answered by the second client, on the other.
    show(two)
    let row = button(startingWith: isolated(onTwo))
    XCTAssertTrue(row.waitOrFail().label.contains("Waiting for you"))
    try two.peer.ask("confirm_trust", ["session": sessionTwo, "remember": false], timeout: 60)
    try reach("the second session past its confirmation") { two.status(sessionTwo) == "idle" }
    eventually("The row still says the session waits") { !row.label.contains("Waiting for you") }
    XCTAssertEqual([one.waiting, two.waiting], [0, 0])
    expectBadge(nil)
  }

  // MARK: On screen

  /// An ordinary trust confirmation cannot show this: the app covers the session with its trust sheet as soon as the
  /// daemon asks, and a covered session is not on screen, so whether a banner shows is a race between the two. Here the
  /// project already has Octoboard's permission, so the daemon asks nobody and goes to press the confirmation itself; a
  /// key typed into the terminal meanwhile stops it, and the session waits for the user with no sheet
  /// (`docs/product/folder-trust.md`, "How a confirmation is pressed").
  @MainActor
  func testAWaitOnScreenRaisesNoBannerAndTheSameWaitOffScreenDoes() throws {
    // An iPad keeps the session beside the list, so it is never off screen.
    try XCTSkipIf(UIDevice.current.userInterfaceIdiom == .pad)
    let side = firstSide()
    XCTAssertEqual(side.waiting, 0, "A session waits already: use a fresh host")
    let title = "Asks on screen"
    let untrusted = try side.trustRecord()
    let project = try addRepository(on: side)
    let session = try startWaiting(title, in: project, on: side)
    try side.peer.ask("confirm_trust", ["session": session, "remember": true], timeout: 60)
    try reach("the session past its confirmation") { side.status(session) == "idle" }
    try reach("the project's permission") {
      side.peer.record("projects", project.id)?["trust_consent"] as? Bool == true
    }

    // Opened while its CLI runs, since tapping an interrupted session resumes it.
    try open([side.host], session: session)
    expectDetail(title)
    try quit(session, on: side)
    button("Resume").waitOrFail()
    try side.restoreTrustRecord(untrusted)
    try waitAgainWithoutASheet(session, in: project, on: side)
    let waits = app.images["Waiting for you"]
    banner.staysAbsent(until: waits, "A session on screen raised a banner")
    banner.staysAbsent("A session on screen raised a banner")
    XCTAssertFalse(trustSheet.exists, "The trust sheet covered the session")
    XCTAssertEqual(side.status(session), "waiting_user")
    keepScreen("On screen")
    expectBadge(1)

    // Answered in the terminal by the second client.
    let terminal = side.attach(session)
    terminal.type("\r")
    try reach("the session past its confirmation") { side.status(session) == "idle" }
    waits.waitGone()
    expectBadge(nil)

    // The same wait with the list on screen, which shows that a banner would have come.
    try quit(session, on: side)
    button("Resume").waitOrFail()
    backToSessions()
    try side.restoreTrustRecord(untrusted)
    try waitAgainWithoutASheet(session, in: project, on: side)
    openBanner(of: title, on: side)
    expectDetail(title)
    XCTAssertFalse(trustSheet.exists)
  }

  // MARK: The daemons

  /// The names the devices are saved under, which no other word of a banner holds.
  private func named(_ name: String, _ host: ScratchHost) -> ScratchHost {
    var host = host
    host.name = name
    return host
  }

  private func firstSide() -> Side {
    Side(host: named("FirstMac", host), peer: peer, workspace: workspace, workspaceID: workspaceID)
  }

  private func secondSide() throws -> Side {
    let host = named("SecondMac", try Self.scratchHost(Self.secondHostVariable))
    XCTAssertNotEqual(host.home, self.host.home, "The two hosts are one")
    let peer = try DaemonPeer(port: host.daemonPort, key: host.daemonKey)
    let workspace = "Second \(UUID().uuidString.prefix(8))"
    let side = Side(host: host, peer: peer, workspace: workspace, workspaceID: try makeWorkspace(workspace, on: peer))
    addTeardownBlock { try side.discard() }
    return side
  }

  /// Has the daemon make a new, empty git repository in the scratch home and add it as a project.
  private func addRepository(on side: Side) throws -> Project {
    let name = "asks-\(UUID().uuidString.prefix(8).lowercased())"
    let path = side.host.fixture(name)
    XCTAssertFalse(FileManager.default.fileExists(atPath: path))
    try side.peer.ask(
      "add_project", ["workspace_id": side.workspaceID, "source": "local", "path": path, "name": name])
    let project = try side.peer.first("projects") { $0["name"] as? String == name }
    XCTAssertTrue(FileManager.default.fileExists(atPath: "\(path)/.git"), "The project is no git repository")
    XCTAssertEqual(project["trust_consent"] as? Bool, false)
    XCTAssertFalse(try side.trustRecord().contains(path), "Codex trusts the project already")
    return Project(id: try XCTUnwrap(project["id"] as? String), path: path)
  }

  /// Opens a Codex session in `project` and waits until the daemon has it waiting for the user at Codex's own trust
  /// confirmation. It returns at once then, as a banner shows for a few seconds only.
  @MainActor
  private func startWaiting(_ title: String, in project: Project, on side: Side) throws -> String {
    let opened = try side.peer.ask(
      "open_session",
      ["workspace_id": side.workspaceID, "project_id": project.id, "agent": "codex", "title": title])
    let record = try XCTUnwrap(opened["session"] as? DaemonPeer.Record)
    let session = try XCTUnwrap(record["id"] as? String)
    XCTAssertNotEqual(record["status"] as? String, "waiting_user", "The session waited from the start")
    try reach("a session waiting for the user") { side.status(session) == "waiting_user" }
    let terminal = RunningTerminal { side.attach(session) }
    try reach("the trust confirmation in the terminal", within: 3) { terminal.peer.map(Self.asksForTrust) ?? false }
    return session
  }

  /// Launches the ended `session` again in its project, which has Octoboard's permission and no longer Codex's trust,
  /// and types a key Codex ignores at the confirmation before the daemon presses it. The daemon looks for such a key
  /// 300 ms after it sees the confirmation, so one goes out every 100 ms.
  @MainActor
  private func waitAgainWithoutASheet(_ session: String, in project: Project, on side: Side) throws {
    XCTAssertFalse(try side.trustRecord().contains(project.path))
    try side.peer.ask("resume_session", ["session": session])
    let terminal = RunningTerminal { side.attach(session) }
    var typed = Date.distantPast
    try reach("the session waiting again") {
      if try side.trustRecord().contains(project.path) {
        throw XCTSkip("Not constructed: the daemon pressed the confirmation before the key arrived.")
      }
      if let peer = terminal.peer, Date().timeIntervalSince(typed) > 0.1, Self.asksForTrust(peer) {
        peer.type("\u{1b}[C")
        typed = Date()
      }
      return side.status(session) == "waiting_user"
    }
  }

  /// Quits the CLI of `session` from its composer, which leaves the session interrupted.
  @MainActor
  private func quit(_ session: String, on side: Side) throws {
    let terminal = side.attach(session)
    var typed = Date.distantPast
    try reach("the session interrupted", within: 30) {
      // Codex takes no key while it still starts, and may ask for a second one.
      if Date().timeIntervalSince(typed) > 2 {
        terminal.type("\u{03}")
        typed = Date()
      }
      return side.status(session) == "interrupted"
    }
  }

  /// Whether `terminal` was sent Codex's trust confirmation, whose words are placed by cursor moves instead of spaces.
  private static func asksForTrust(_ terminal: TerminalPeer) -> Bool {
    let sequences = "\u{1b}(\\[[0-?]*[ -/]*[@-~]|\\][^\u{07}\u{1b}]*(\u{07}|\u{1b}\\\\))|\\s"
    let words = terminal.text.replacingOccurrences(of: sequences, with: "", options: .regularExpression)
    return words.contains("Trustthisfolder?") && words.contains("1.Trustandcontinue")
  }

  /// Waits for what a daemon does, looking often: XCTest's own expectations look about once a second, too seldom for a
  /// banner that leaves by itself and a key that must arrive in time.
  @MainActor
  private func reach(_ what: String, within limit: TimeInterval = 60, _ condition: () throws -> Bool) throws {
    let deadline = Date().addingTimeInterval(limit)
    while try !condition() {
      guard Date() < deadline else { throw DaemonPeer.Refusal(description: "Timed out waiting for \(what)") }
      Thread.sleep(forTimeInterval: 0.01)
    }
  }

  // MARK: The app

  @MainActor
  private func show(_ side: Side) {
    homeTab("Devices").waitOrFail().tap()
    button(startingWith: side.host.name).waitOrFail().tap()
    homeTab("Sessions").waitOrFail().tap()
    button("Switch workspace").waitOrFail(30)
    if shownWorkspace() != side.workspace { choose(workspace: side.workspace) }
  }

  @MainActor
  private var trustSheet: XCUIElement { app.navigationBars["Trust this folder?"] }

  @MainActor
  private func expectTrustSheet(for title: String) {
    trustSheet.waitOrFail(20)
    let question = NSPredicate(format: "label CONTAINS 'is asking whether to trust' AND label CONTAINS %@", title)
    app.staticTexts.matching(question).firstMatch.waitOrFail()
  }

  @MainActor
  private func putOffTrust() {
    tapSheetAction("Not now", in: "Trust this folder?")
    trustSheet.waitGone()
  }

  /// A connection lost while the app was behind the Home Screen comes back with a snapshot, after which the daemon asks
  /// again.
  @MainActor
  private func putOffTrustIfAskedAgain() {
    if trustSheet.waitForExistence(timeout: 3) { putOffTrust() }
  }

  /// Checks that the session `title` is the one opened.
  @MainActor
  private func expectDetail(_ title: String) {
    app.navigationBars.matching(NSPredicate(format: "identifier CONTAINS %@", title)).firstMatch.waitOrFail(20)
  }

  // MARK: The system

  @MainActor
  private var springboard: XCUIApplication { XCUIApplication(bundleIdentifier: "com.apple.springboard") }

  /// The banner has an element type of its own, which no typed query names.
  @MainActor
  private var banner: XCUIElement {
    springboard.descendants(matching: .any)["NotificationShortLookView"].firstMatch
  }

  /// Checks the banner of the session `title` on `side` and taps it.
  @MainActor
  private func openBanner(of title: String, on side: Side, not other: Side? = nil) {
    banner.waitOrFail(15)
    let words = banner.label + " " + (banner.value as? String ?? "")
    keepScreen("Banner of \(side.host.name)")
    banner.tap()
    for part in ["Waiting for you", side.host.name, title] {
      XCTAssertTrue(words.contains(part), "The banner does not say \(part): \(words)")
    }
    if let other { XCTAssertFalse(words.contains(other.host.name), "The banner names the other device: \(words)") }
  }

  /// Checks the number on the app's icon, nil for none, and comes back to the app.
  @MainActor
  private func expectBadge(_ count: Int?) {
    XCUIDevice.shared.press(.home)
    let icon = springboard.icons["Octoboard"].firstMatch
    for _ in 0..<2 where !icon.exists { springboard.swipeLeft() }
    icon.waitOrFail()
    eventually("The app icon's badge is not \(count.map(String.init) ?? "clear")") {
      let words = icon.label + " " + (icon.value as? String ?? "")
      let numbers = words.components(separatedBy: .decimalDigits.inverted).compactMap(Int.init)
      return Set(numbers) == Set([count].compactMap { $0 })
    }
    keepScreen("Badge \(count ?? 0)")
    app.activate()
    XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10))
  }

  /// Keeps the whole screen, the system's part included, which `attach` leaves out.
  @MainActor
  private func keepScreen(_ name: String) {
    let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }
}
