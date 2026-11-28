import XCTest

/// The sheet of an agent's request to change the extension library, from a demo device: a connector's OAuth client, a
/// plugin's MCP server and a package's rules in the desktop's words, and the answer each button sends, which the demo
/// device gives the requesting session as its title under `-demoShowAnswer` (`DemoLibraryRequests`).
final class LibraryRequestsUITests: UITestCase {
  /// The value the demo device puts beside a client secret, which the app is not to show.
  private static let secret = "demo-secret-value"
  private static let requester = "Coordinate the iOS app"

  /// A request as its sheet words it, its rows (a label and its value) from the top down.
  private struct Sheet {
    var prompt: String
    var title: String
    var sentence: String
    var rows: [(String, String)]
    var confirm: String
  }

  @MainActor
  private var english: [Sheet] {
    let who = "The console session \(isolated(Self.requester))"
    let server: [(String, String)] = [
      ("URL", "https://docs.example.com/mcp"), ("Transport", "Streamable HTTP"),
      ("Headers", "\(isolated("X-Docs-Region")): \(isolated("eu"))"), ("Sign in with OAuth", "On"),
      ("Client ID", "demo-client"),
    ]
    return [
      Sheet(
        prompt: "oauthConnector", title: "Create a connector?",
        sentence: "\(who) asks to create the connector \(isolated("team-docs")), an MCP server given to the sessions "
          + "its rules match.",
        rows: [("Description", "Searches the team's documentation")] + server + [
          ("Client secret", "Secret, not set"), ("Rules", "Console and project sessions · Every console · Every agent"),
        ],
        confirm: "Create connector"),
      Sheet(
        prompt: "oauthConnectorChange", title: "Change a connector?",
        sentence: "\(who) asks to change the connector \(isolated("docs")).",
        rows: [("New name", "team-docs")] + server + [("Client secret", "Secret, set")],
        confirm: "Change connector"),
      Sheet(
        prompt: "oauthPluginServer", title: "Change an MCP server’s settings?",
        sentence: "\(who) asks to change the settings of the MCP server \(isolated("swift-forums")) of the plugin "
          + "\(isolated("swift-tools")).",
        rows: [
          ("Headers", "None: every value given before is taken back."), ("Sign in with OAuth", "On"),
          ("Client ID", "demo-client"), ("Client secret", "Secret, not set"),
        ],
        confirm: "Change settings"),
      Sheet(
        prompt: "rules", title: "Change rules?",
        sentence: "\(who) asks to replace the rules of the plugin \(isolated("swift-tools")), which decide the "
          + "sessions it is given to.",
        rows: [
          ("Kind", "Plugin"), ("Marketplace", "Acme tools"),
          ("Current rules", "Project sessions · \(isolated("Octoboard")), \(isolated("Personal")) · Claude Code"),
          ("New rules", "No rules, so it reaches no session"),
        ],
        confirm: "Change rules"),
    ]
  }

  // MARK: What the sheet says

  @MainActor
  func testEachRequestIsWordedAsOnTheDesktopAndShowsNoSecret() {
    for sheet in english {
      open(sheet.prompt, title: sheet.title)
      expect(
        sheet, refuse: "Refuse",
        note: "Changes reach new and restarted sessions. Running sessions keep what they were launched with.")
      app.terminate()
    }
  }

  @MainActor
  func testAnOAuthConnectorIsWordedInChinese() {
    let sheet = Sheet(
      prompt: "oauthConnector", title: "创建连接器？",
      sentence: "控制台会话 \(isolated(Self.requester)) 请求创建连接器 \(isolated("team-docs"))，这是一个提供给规则匹配的会话的 MCP 服务器。",
      rows: [
        ("描述", "Searches the team's documentation"), ("URL", "https://docs.example.com/mcp"),
        ("传输方式", "Streamable HTTP"), ("请求头", "\(isolated("X-Docs-Region"))：\(isolated("eu"))"),
        ("使用 OAuth 授权", "开启"), ("客户端 ID", "demo-client"), ("客户端密钥", "密钥，未设置"),
        ("规则", "控制台会话和项目会话 · 所有控制台 · 所有智能体"),
      ],
      confirm: "创建连接器")
    open(sheet.prompt, title: sheet.title, ["-demoLanguage", "zh-CN"])
    expect(sheet, refuse: "拒绝", note: "更改只对新建和重启的会话生效。运行中的会话保留启动时获得的内容。")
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
  private func expect(_ sheet: Sheet, refuse: String, note: String) {
    said(sheet.sentence).waitOrFail()
    // The current rules are read once the sheet is up; scrolling while they are would pass their row by.
    said("Loading the current rules").waitGone()
    for (label, value) in sheet.rows {
      let row = NSPredicate(
        format: "label BEGINSWITH %@ AND (label ENDSWITH %@ OR value == %@)", label, value, value)
      let whole = app.descendants(matching: .any).matching(row).firstMatch
      let cell = app.cells.containing(NSPredicate(format: "label == %@", label))
        .containing(NSPredicate(format: "label == %@", value)).firstMatch
      // A row is one element that says both, or a cell holding the two.
      scrollDown("\(sheet.prompt) has no row \(label): \(value)") { whole.exists || cell.exists }
      expectNoSecret(in: sheet)
    }
    for label in [sheet.confirm, refuse] { app.navigationBars[sheet.title].buttons[label].waitOrFail() }
    scrollDown("\(sheet.prompt) has no note") { self.said(note).exists }
    expectNoSecret(in: sheet)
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

  @MainActor
  private func scrollDown(toButton label: String) {
    let target = button(label)
    scrollDown("\(label) cannot be reached") { target.exists && target.isHittable }
  }

  /// Scrolls the sheet down until `shown` holds. A swipe is shorter than the sheet, so it passes no row by.
  @MainActor
  private func scrollDown(_ message: String, until shown: @escaping @MainActor () -> Bool) {
    for _ in 0..<8 where !shown() { app.swipeUp(velocity: .slow) }
    eventually(message, shown)
  }
}
