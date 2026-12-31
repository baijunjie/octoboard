import XCTest

/// The sheet of an agent's request to change the extension library, from a demo device: a connector's OAuth client, a
/// plugin's MCP server and a package's rules, and the answer each button sends, which the demo
/// device gives the requesting session as its title under `-demoShowAnswer` (`DemoLibraryRequests`).
final class LibraryRequestsUITests: UITestCase {
  /// The value the demo device puts beside a client secret, which the app is not to show.
  private static let secret = "demo-secret-value"
  private static let requester = "Coordinate the iOS app"

  /// A request and the fixture values its sheet displays from the top down.
  private struct Sheet {
    var prompt: String
    var title: String
    var subject: [String]
    var rows: [(String, [String])]
    var confirm: String
  }

  @MainActor
  private var english: [Sheet] {
    let server: [(String, [String])] = [
      ("URL", ["https://docs.example.com/mcp"]),
      ("Headers", ["X-Docs-Region", "eu"]),
      ("Client ID", ["demo-client"]),
    ]
    return [
      Sheet(
        prompt: "oauthConnector", title: "Create a connector?",
        subject: ["team-docs"],
        rows: [("Description", ["Searches the team's documentation"])] + server,
        confirm: "Create connector"),
      Sheet(
        prompt: "oauthConnectorChange", title: "Change a connector?",
        subject: ["docs"],
        rows: [("New name", ["team-docs"])] + server,
        confirm: "Change connector"),
      Sheet(
        prompt: "oauthPluginServer", title: "Change an MCP server’s settings?",
        subject: ["swift-forums", "swift-tools"],
        rows: [("Client ID", ["demo-client"])],
        confirm: "Change settings"),
      Sheet(
        prompt: "rules", title: "Change rules?",
        subject: ["swift-tools"],
        rows: [("Marketplace", ["Acme tools"]), ("Current rules", ["Octoboard", "Personal", "Claude Code"])],
        confirm: "Change rules"),
    ]
  }

  @MainActor
  func testEachRequestShowsItsDataAndHidesSecrets() {
    for sheet in english {
      open(sheet.prompt, title: sheet.title)
      expect(sheet)
      app.terminate()
    }
  }

  // MARK: What an answer sends

  @MainActor
  func testApproveAndRefuseSendTheAnswerAndCloseTheSheet() {
    for sheet in english {
      for approve in [true, false] {
        open(sheet.prompt, title: sheet.title, ["-demoShowAnswer", "YES"])
        let label = approve ? sheet.confirm : "Refuse"
        tapSheetAction(label, in: sheet.title)
        app.navigationBars[sheet.title].waitGone()
        // The whole answer: the demo device shows one with anything else in it as unexpected.
        let sent = #"{"approve":\#(approve),"request_id":"q-acceptance","type":"answer_session_request"}"#
        app.buttons.matching(NSPredicate(format: "label CONTAINS %@", sent)).firstMatch.waitOrFail()
        XCTAssertFalse(app.alerts.firstMatch.exists)
        app.terminate()
      }
    }
  }

  // MARK: Support

  @MainActor
  private func open(_ prompt: String, title: String, _ arguments: [String] = []) {
    launch(["-demoDevice", "0", "-demoPrompt", prompt] + arguments)
    app.navigationBars[title].waitOrFail()
  }

  /// Reads the sheet from its top to its end.
  @MainActor
  private func expect(_ sheet: Sheet) {
    let subject = NSCompoundPredicate(
      andPredicateWithSubpredicates: ([Self.requester] + sheet.subject).map {
        NSPredicate(format: "label CONTAINS %@", isolated($0))
      })
    app.descendants(matching: .any).matching(subject).firstMatch.waitOrFail()
    // The current rules are read once the sheet is up; scrolling while they are would pass their row by.
    said("Loading the current rules").waitGone()
    for (label, values) in sheet.rows {
      let words = values.map { NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", $0, $0) }
      let row = NSCompoundPredicate(
        andPredicateWithSubpredicates: [
          NSPredicate(format: "label BEGINSWITH %@", label)
        ] + words)
      let whole = app.descendants(matching: .any).matching(row).firstMatch
      let cell = words.reduce(app.cells.containing(NSPredicate(format: "label == %@", label))) {
        $0.containing($1)
      }.firstMatch
      // A row is one element that says both, or a cell holding the two.
      scrollDown("\(sheet.prompt) has no row \(label): \(values)") { whole.exists || cell.exists }
      expectNoSecret(in: sheet)
    }
    for _ in 0..<5 {
      app.swipeUp(velocity: .slow)
      expectNoSecret(in: sheet)
    }
    for label in [sheet.confirm, "Refuse"] { app.navigationBars[sheet.title].buttons[label].waitOrFail() }
  }

  /// The tree holds every label and value on the screen; the sheet's title shows that it was read.
  @MainActor
  private func expectNoSecret(in sheet: Sheet) {
    let screen = app.debugDescription
    XCTAssertTrue(screen.contains(sheet.title), "The screen was not read")
    XCTAssertFalse(screen.contains(Self.secret), "\(sheet.prompt) shows the secret")
  }

  /// The element that says exactly `words`, by a predicate: a subscript takes no more than 128 characters.
  @MainActor
  private func said(_ words: String) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", words)).firstMatch
  }

  /// Scrolls the sheet down until `shown` holds. A swipe is shorter than the sheet, so it passes no row by.
  @MainActor
  private func scrollDown(_ message: String, until shown: @escaping @MainActor () -> Bool) {
    for _ in 0..<8 where !shown() { app.swipeUp(velocity: .slow) }
    eventually(message, shown)
  }
}
