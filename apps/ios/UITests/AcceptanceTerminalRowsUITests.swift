import XCTest

/// What the app's terminal holds beside what another client attached to the same terminal holds: its rows, the earlier
/// output scrolling back reaches, text typed on the device, and all of it again after the link dropped.
///
/// The agent tests run the real CLIs without an account and send them no message, so a pass is only part of what a
/// signed-in agent has to show. The shell test says nothing about an agent.
///
/// Two things stay unchecked. The app is only typed ASCII letters: XCTest finds no keyboard focus in the terminal to
/// type other text into, and the software keyboard's keys have none; what is not ASCII here comes from the second client
/// and the programs. Pasting goes through the system's clipboard, which a simulator can share with the Mac.
final class AcceptanceTerminalRowsUITests: AcceptanceTestCase {
  /// Letters alone, which the software keyboard has keys for, and none a CLI shows side by side by itself. Two are
  /// enough to tell, and each tap can cost a minute: a program's blinking cursor keeps XCTest waiting for the app to idle
  /// while the terminal has the keyboard.
  private static let typed = "zq"
  /// The size the second client holds a session's terminal at, which the app then follows.
  private static let held = (columns: 80, rows: 30)

  // MARK: Agents

  @MainActor
  func testCodexRowsAndTypedTextSurviveAReconnect() throws {
    try checkRowsAndTypedText(openCodex())
  }

  @MainActor
  func testClaudeCodeRowsAndTypedTextSurviveAReconnect() throws {
    try checkRowsAndTypedText(openInstalled("claude"))
  }

  @MainActor
  func testGrokBuildRowsAndTypedTextSurviveAReconnect() throws {
    try checkRowsAndTypedText(openInstalled("grok"))
  }

  /// The CLI draws on the alternate screen and scrolls its own transcript, which a drag in the app asks it to. The
  /// output comes from the CLI's own shell command, which takes no model.
  @MainActor
  func testCodexScrollsBackToEarlierOutputBeforeAndAfterAReconnect() throws {
    let last = 45
    let session = try openCodex()
    let holder = hold(session)
    holder.type("!")
    expectSecondClient(session, "The CLI does not take a shell command") { $0.contains { $0.contains("Shell mode") } }
    let script = try makeScript(Self.printRows)
    holder.type("sh \(script) 1 \(last)")
    expectSecondClient(session, "The CLI does not show the command") {
      // Where the command wraps, a blank of it can be lost.
      $0.joined().filter { !$0.isWhitespace }.contains(".sh1\(last)")
    }
    holder.type("\r")
    expectSecondClient(session, "The command's output did not end", timeout: 30) { Self.numbers(in: $0).last == last }

    try open(session: session)
    terminal.waitOrFail(30)
    expectSameRows(session)
    XCTAssertFalse(Self.numbers(in: shownRows).contains(1), "The first row is on screen without scrolling back")
    let before = readTranscript(session, until: 1, dragging: 0.1)
    attach("Codex scrolled back")

    try dropLink {}
    expectSameRows(session, timeout: 90)
    XCTAssertEqual(readTranscript(session, until: last, dragging: -0.1), before, "The reconnect changed the output")
    attach("Codex after the reconnect")
  }

  // The app shows a session and its project as one name where the two are the same, so they are named apart.

  @MainActor
  private func openCodex() throws -> String {
    let session = try openSession("Codex rows", project: addProject("library", name: "Rows project"))
    settle(session)
    return session
  }

  /// Opens a session of `agent`, where the host has its CLI.
  @MainActor
  private func openInstalled(_ agent: String) throws -> String {
    let project = try addProject("library", name: "Rows project")
    let fields = ["workspace_id": workspaceID, "project_id": project, "agent": agent, "title": "Rows of \(agent)"]
    do {
      let reply = try peer.ask("open_session", fields)
      let session = try XCTUnwrap((reply["session"] as? DaemonPeer.Record)?["id"] as? String)
      settle(session)
      return session
    } catch let refusal as DaemonPeer.Refusal
      where ["agent_not_available", "agent_not_added"].contains(refusal.code)
    {
      throw XCTSkip("The host has no \(agent) CLI, so nothing of it was checked.")
    }
  }

  /// Waits until the CLI has drawn its screen and leaves it alone, and answers its question about trusting the folder.
  /// The daemon reads a session as idle from the moment its process is up, before the CLI has drawn or asked anything,
  /// so idle counts only once it has lasted over an unchanged screen.
  @MainActor
  private func settle(_ session: String) {
    let deadline = Date().addingTimeInterval(90)
    var still: (rows: [String], since: Date)?
    var status = ""
    var rows: [String] = []
    while Date() < deadline {
      status = peer.record("sessions", session)?["status"] as? String ?? ""
      rows = paint(session) ?? []
      if status == "waiting_user" {
        // Refused until the daemon waits for the answer, and asked again then.
        _ = try? peer.ask("confirm_trust", ["session": session, "remember": false], timeout: 60)
        still = nil
      } else if status != "idle" || rows.allSatisfy(\.isEmpty) {
        still = nil
      } else if let last = still, last.rows == rows {
        if Date().timeIntervalSince(last.since) >= 5 { return }
      } else {
        still = (rows, Date())
      }
      Thread.sleep(forTimeInterval: 0.5)
    }
    XCTFail("The CLI did not settle; it is \(status) and shows:\n\(rows.joined(separator: "\n"))")
  }

  /// Compares the rows as the CLI stands, with text typed in the app, and after a reconnect during which the second
  /// client typed on. Nothing typed is sent.
  @MainActor
  private func checkRowsAndTypedText(_ session: String) throws {
    let holder = hold(session)
    try open(session: session)
    terminal.waitOrFail(30)
    stage("Comparing the rows before typing")
    expectSameRows(session)
    XCTAssertFalse(shownRows.contains { $0.contains(Self.typed) }, "The CLI shows the text before it is typed")
    stage("Typing in the app")
    typeInTerminal(Self.typed)
    stage("Comparing the rows after typing")
    expectSameRows(session, showingOnce: Self.typed)
    attach("Typed text")
    stage("Hiding the keyboard")
    hideKeyboard()

    let more = Self.typed + "再び"
    try dropLink {
      holder.type("再び")
      self.expectSecondClient(session, "The program did not take the text") { $0.contains { $0.contains(more) } }
    }
    stage("Comparing the rows after the reconnect")
    expectSameRows(session, showingOnce: more, timeout: 90)
    attach("After the reconnect")
  }

  /// Attaches a second client that holds the terminal at a size of its own.
  @MainActor
  private func hold(_ session: String) -> TerminalPeer {
    let holder = attachPeer(session)
    eventually("The peer was told no size") { holder.size != nil }
    holder.resize(columns: Self.held.columns, rows: Self.held.rows)
    eventually("The daemon did not take the peer's size") {
      holder.size == .init(columns: Self.held.columns, rows: Self.held.rows, held: true)
    }
    return holder
  }

  /// The numbered rows met from where the terminal stands to the one numbered `end`, dragging by `part` of its height
  /// at a time and comparing the rows at each stop.
  @MainActor
  private func readTranscript(_ session: String, until end: Int, dragging part: CGFloat) -> Set<Int> {
    var seen = Set<Int>()
    for _ in 0..<40 {
      expectSameRows(session)
      let numbers = Self.numbers(in: shownRows)
      XCTAssertEqual(numbers, Set(numbers).sorted(), "Rows are repeated or out of order")
      seen.formUnion(numbers)
      if seen.contains(end) { return seen }
      drag(by: part)
    }
    XCTFail("Scrolling did not reach row \(end); it met \(seen.sorted())")
    return seen
  }

  // MARK: Shells

  /// A shell's earlier output is the app's own scrollback. The program prints its second half while the link is down.
  @MainActor
  func testAShellsScrollbackLosesAndRepeatsNoRowOverAReconnect() throws {
    let (shell, typist) = try showShell("Shell rows")
    let script = try makeScript(#"printf '\033[H\033[2J\033[3J'"# + "\n" + Self.printRows)
    typist.type("sh \(script) 1 80 81 160\n")
    expectSecondClient(shell, "The first half was not printed", history: true) { Self.numbers(in: $0) == Array(1...80) }
    try readBack(shell, numbers: 1...80)

    try dropLink {
      typist.type("\n")
      self.expectSecondClient(shell, "The second half was not printed", history: true) {
        Self.numbers(in: $0) == Array(1...160)
      }
    }
    expectSameRows(shell, timeout: 90)
    try readBack(shell, numbers: 1...160)
    attach("Shell scrolled back after the reconnect")
  }

  /// Shows a new shell in the app and returns its ID with a second client, once the shell keeps the app's grid.
  @MainActor
  private func showShell(_ name: String) throws -> (String, TerminalPeer) {
    let project = try addProject("library", name: name)
    let reply = try peer.ask("create_shell_terminal", ["project": project])
    let shell = try XCTUnwrap((reply["shell_terminal"] as? DaemonPeer.Record)?["id"] as? String)
    try open()
    openPanel("Terminal", ofProject: project)
    terminal.waitOrFail(20)
    let typist = attachPeer(shell)
    var last: TerminalPeer.Size?
    eventually("The shell did not take the app's grid") {
      defer { last = typist.size }
      return typist.size?.held == true && typist.size == last
    }
    return (shell, typist)
  }

  /// Drags from the end of the scrollback to its first row. Each screen has to be a run of the rows the second client
  /// holds that meets the screen before it, so together they are all of them, once each.
  @MainActor
  private func readBack(_ shell: String, numbers: ClosedRange<Int>) throws {
    let rows = try XCTUnwrap(paint(shell, history: true), "The second client was painted nothing")
    XCTAssertEqual(Self.numbers(in: rows), Array(numbers))
    expectSameRows(shell)
    let height = shownRows.count
    var top = rows.count - height
    XCTAssertGreaterThan(top, 0, "There is nothing to scroll back to")
    while top > 0 {
      drag(by: 0.4)
      let below = top
      eventually("Above row \(below), the app does not show a run of the second client's rows") {
        let shown = self.shownRows
        guard shown.count == height,
          let found = (0..<below).last(where: { Array(rows[$0..<$0 + height]) == shown })
        else { return false }
        top = found
        return true
      }
      XCTAssertGreaterThanOrEqual(top + height, below, "The drag passed over rows")
    }
  }

  // MARK: Rows

  /// Prints the numbered rows from the first argument to the second, then, once a line is entered, those from the third
  /// to the fourth. Every twentieth is longer than a terminal is wide.
  private static let printRows = """
    rows() {
      i=$1
      while [ "$i" -le "$2" ]; do
        printf 'row-%03d 行 é ｶﾅ 한글' "$i"
        [ $((i % 20)) -ne 0 ] || printf '%0100d界界界界界界界界界界界界界界界界界界界界' 0
        printf '\\n'
        i=$((i + 1))
      done
    }
    rows "$1" "$2"
    [ $# -lt 4 ] || { read -r _; rows "$3" "$4"; }
    """

  /// Writes a script into the scratch home, which the tests share with the daemon's programs, and returns its path.
  private func makeScript(_ text: String) throws -> String {
    let path = "\(host.home)/rows-\(UUID().uuidString.prefix(8)).sh"
    try Data((text + "\n").utf8).write(to: URL(fileURLWithPath: path))
    addTeardownBlock { try? FileManager.default.removeItem(atPath: path) }
    return path
  }

  /// The numbers of the numbered rows among `rows`, in their order.
  private static func numbers(in rows: [String]) -> [Int] {
    rows.compactMap { $0.firstMatch(of: #/row-(\d{3}) /#).flatMap { Int($0.1) } }
  }

  /// The rows the app's terminal shows, top to bottom.
  @MainActor
  private var shownRows: [String] { (terminal.value as? String ?? "").components(separatedBy: "\n") }

  /// The rows a client that attaches to `terminal` now is given: the screen's, after the scrollback's with `history`.
  private func paint(_ terminal: String, history: Bool = false) -> [String]? {
    PaintedClient(port: host.daemonPort, key: host.daemonKey, terminal: terminal, history: history ? 10_000 : 0).rows()
  }

  @MainActor
  private func expectSecondClient(
    _ terminal: String, _ message: String, timeout: TimeInterval = 20, history: Bool = false,
    file: StaticString = #filePath, line: UInt = #line, _ holds: @escaping @MainActor ([String]) -> Bool
  ) {
    var last: [String]?
    eventually(
      "\(message):\n\((last ?? []).joined(separator: "\n"))", timeout: timeout, file: file, line: line
    ) {
      last = self.paint(terminal, history: history)
      return last.map(holds) ?? false
    }
  }

  /// Waits until the app shows the very rows a client attaching to `terminal` is given, `text` on exactly one of them.
  @MainActor
  private func expectSameRows(
    _ terminal: String, showingOnce text: String? = nil, timeout: TimeInterval = 20, file: StaticString = #filePath,
    line: UInt = #line
  ) {
    var ours: [String] = []
    var theirs: [String]?
    eventually(
      """
      The app's rows are not the second client's\(text.map { ", or do not show \($0) once" } ?? ""). The app's:
      \(ours.joined(separator: "\n"))
      The second client's:
      \((theirs ?? ["nothing"]).joined(separator: "\n"))
      """, timeout: timeout, file: file, line: line
    ) {
      theirs = self.paint(terminal)
      ours = self.shownRows
      return ours == theirs && text.map { text in ours.count { $0.contains(text) } == 1 } ?? true
    }
  }

  // MARK: Acting

  /// Types `letters` with the software keyboard's keys. The keys can lack hit points while their frames are on screen,
  /// so they are tapped by their place.
  @MainActor
  private func typeInTerminal(_ letters: String) {
    terminal.tap()
    app.keyboards.firstMatch.waitOrFail()
    // A fresh simulator can cover the keys with the system's slide-to-type introduction.
    if text(containing: "Speed up your typing by sliding").exists { tap("Continue") }
    for letter in letters {
      app.keyboards.keys[String(letter)].waitOrFail().coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    }
  }

  @MainActor
  private func hideKeyboard() {
    button("Hide keyboard").waitOrFail()
    buttonsOutsideTheKeyboard("Hide keyboard").first?.tap()
    app.keyboards.firstMatch.waitGone()
  }

  /// Drags the terminal down by `part` of its height, or up by a negative one, and holds, so that it does not coast.
  /// It stays in the upper part, as a grid scaled to fit can leave the lower one empty.
  @MainActor
  private func drag(by part: CGFloat) {
    let from = CGVector(dx: 0.5, dy: part > 0 ? 0.15 : 0.15 - part)
    terminal.coordinate(withNormalizedOffset: from)
      .press(
        forDuration: 0.05,
        thenDragTo: terminal.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: from.dy + part)),
        withVelocity: .slow, thenHoldForDuration: 0.2)
  }

  /// Drops the app's connection, does `work` while the app knows it is gone, and lets it come back. The second client
  /// is not behind the link.
  @MainActor
  private func dropLink(while work: () throws -> Void) throws {
    addTeardownBlock { try AcceptanceHost.tell(Self.hostVariable, "ssh", "up") }
    stage("Dropping the link")
    try AcceptanceHost.tell(Self.hostVariable, "ssh", "down")
    let feedback = app.descendants(matching: .any)
      .matching(NSPredicate(format: "identifier == 'loading-toast' AND label BEGINSWITH 'Reconnecting'")).firstMatch
    feedback.waitOrFail(60)
    stage("Changing the terminal while the link is down")
    try work()
    stage("Restoring the link")
    try AcceptanceHost.tell(Self.hostVariable, "ssh", "up")
    stage("Waiting for the app to reconnect")
    feedback.waitGone(90)
  }

  /// Names what comes next in the run's log, so that a run that stops tells where. Nothing the terminal shows goes there.
  @MainActor
  private func stage(_ name: String) { XCTContext.runActivity(named: "Stage: \(name)") { _ in } }
}

/// A client that attaches to a terminal for its first paint alone. The daemon writes that paint row after row
/// (`apps/daemon/PROTOCOL.md`, "`GET /ws/term/:session`"), so its rows are read without a terminal emulator, and
/// without the app's.
private final class PaintedClient: @unchecked Sendable {
  private let session = URLSession(configuration: .ephemeral)
  private let socket: URLSessionWebSocketTask
  private let ended = DispatchSemaphore(value: 0)
  private let lock = NSLock()
  private var columns: Int?
  private var paint: Data?

  init(port: Int, key: String, terminal: String, history: Int) {
    var components = URLComponents(
      url: DaemonPeer.address(port, "term/\(terminal)", key: key), resolvingAgainstBaseURL: false)!
    components.queryItems?.append(URLQueryItem(name: "history", value: String(history)))
    socket = session.webSocketTask(with: components.url!)
    socket.maximumMessageSize = 16 << 20
    socket.resume()
    receive()
  }

  deinit { session.invalidateAndCancel() }

  /// The rows painted, without their trailing blanks, or nil when no paint came.
  func rows() -> [String]? {
    guard ended.wait(timeout: .now() + 5) == .success else { return nil }
    return lock.withLock {
      guard let paint, let columns else { return nil }
      return Self.rows(of: paint, columns: columns)
    }
  }

  private func receive() {
    socket.receive { [weak self] result in
      guard let self else { return }
      switch result {
      case .success(.string(let text)):
        if let frame = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
          frame["type"] as? String == "size"
        {
          lock.withLock { columns = frame["cols"] as? Int }
        }
        receive()
      case .success(.data(let data)):
        lock.withLock { paint = data }
        ended.signal()
      default:
        ended.signal()
      }
    }
  }

  static func rows(of paint: Data, columns: Int) -> [String] {
    let scalars = Array(String(decoding: paint, as: UTF8.self).unicodeScalars)
    var rows = [String.UnicodeScalarView()]
    var column = 0
    // The cursor is placed after the rows, which can draw a cell again.
    var placing = false
    var at = 0
    while at < scalars.count {
      let scalar = scalars[at]
      at += 1
      switch scalar {
      case "\u{1b}":
        guard at < scalars.count else { break }
        let kind = scalars[at]
        at += 1
        if kind == "]" {
          // A link or the title, up to a BEL or `ESC \`.
          while at < scalars.count, scalars[at] != "\u{07}", scalars[at] != "\u{1b}" { at += 1 }
          at += at < scalars.count && scalars[at] == "\u{1b}" ? 2 : 1
        } else if kind == "[" {
          var parameters = ""
          while at < scalars.count, !("@"..."~").contains(scalars[at]) {
            parameters.unicodeScalars.append(scalars[at])
            at += 1
          }
          guard at < scalars.count else { break }
          let final = scalars[at]
          at += 1
          if final == "h", parameters == "?1049" {
            // What came before is the normal screen, hidden behind the alternate one.
            (rows, column, placing) = ([String.UnicodeScalarView()], 0, false)
          } else if final == "r" || (final == "H" && !parameters.isEmpty) {
            placing = true
          }
        }
      case "\r": break
      case "\n":
        rows.append(String.UnicodeScalarView())
        column = 0
      default:
        guard !placing else { break }
        let width = width(of: scalar)
        // A row that wrapped is written on without a break.
        if column + width > columns {
          rows.append(String.UnicodeScalarView())
          column = 0
        }
        rows[rows.count - 1].append(scalar)
        column += width
      }
    }
    return rows.map { row in
      var row = row
      while row.last == " " { row.removeLast() }
      return String(row)
    }
  }

  /// The cells `scalar` takes, which only matters to where a wrapped row ends.
  private static func width(of scalar: Unicode.Scalar) -> Int {
    switch scalar.properties.generalCategory {
    case .nonspacingMark, .enclosingMark, .format: return 0
    default: break
    }
    switch scalar.value {
    case 0x1100...0x115F, 0x2E80...0x303E, 0x3041...0xA4CF, 0xAC00...0xD7A3, 0xF900...0xFAFF, 0xFE30...0xFE6F,
      0xFF00...0xFF60, 0xFFE0...0xFFE6, 0x20000...0x3FFFD:
      return 2
    default: return scalar.properties.isEmojiPresentation ? 2 : 1
    }
  }
}
