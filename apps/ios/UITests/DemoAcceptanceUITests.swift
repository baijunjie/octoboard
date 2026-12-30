import XCTest

/// States only the demo devices can reach (`DemoAcceptance`), as the person meets them: a daemon newer than the app,
/// content and failures this build has no words for, a used-up account, and the report's images.
final class DemoAcceptanceUITests: UITestCase {
  private static let unexpected = "Something unexpected went wrong."
  private static let raw = "The future part stopped."

  @MainActor
  private var field: XCUIElement { app.textViews["Message to the session"].firstMatch }

  @MainActor
  private func element(containing part: String) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch
  }

  /// Keeps what the screen shows in the result bundle, for what no element tells.
  @MainActor
  private func keepScreenshot(_ name: String) {
    let shot = XCTAttachment(screenshot: app.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }

  @MainActor
  private func swipe(from start: CGFloat, to end: CGFloat) {
    app.coordinate(withNormalizedOffset: CGVector(dx: start, dy: 0.35))
      .press(
        forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: end, dy: 0.35)),
        withVelocity: .fast, thenHoldForDuration: 0.1)
  }

  // MARK: Connection and panels

  @MainActor
  func testANewerDaemonIsRefusedNamingBothGenerations() {
    launch(["-demoDevice", "0", "-demoConnection", "incompatible"])
    let versions = text(containing: "Protocol generation:").waitOrFail().label
    let generations = versions.components(separatedBy: "Protocol generation:").last ?? ""
    let numbers = generations.components(separatedBy: CharacterSet.decimalDigits.inverted).compactMap(Int.init)
    guard numbers.count == 2 else { return XCTFail(versions) }
    XCTAssertEqual(numbers[0], numbers[1] + 1, versions)
    XCTAssertTrue(versions.contains("0.9.0"), versions)
    text(containing: "until this app is updated").waitOrFail()
  }

  @MainActor
  func testAnOlderDaemonIsRefusedWithServerUpgradeInstructions() {
    launch(["-demoDevice", "0", "-demoConnection", "olderDaemon"])
    text(containing: "until the daemon is updated").waitOrFail()
    text(containing: "Protocol generation:").waitOrFail()
    XCTAssertFalse(button("Switch workspace").exists)
  }

  @MainActor
  func testPanelSwipesMirrorInArabic() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
    launchDetail(["-demoDevice", "0", "-demoSession", "s-site", "-demoLanguage", "ar"])
    text(containing: "Update the features page").waitOrFail()
    let files = app.navigationBars["الملفات"]
    let processes = app.navigationBars["العمليات"]
    swipe(from: 0.2, to: 0.8)
    files.waitOrFail()
    swipe(from: 0.2, to: 0.8)
    processes.waitOrFail()
    swipe(from: 0.8, to: 0.2)
    processes.waitGone()
    XCTAssertFalse(files.exists)
    XCTAssertFalse(app.tabBars.firstMatch.exists, "The swipe left the session")
  }

  // MARK: Composer

  @MainActor
  func testUnknownQueuedContentDisablesOnlyEditAndSaysWhy() {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-lead", "-demoUnreadableMessage", "YES"])
    tap("1 queued message")
    button(startingWith: "Listen to the recording first.").waitOrFail()
    XCTAssertTrue(button("Send now").waitOrFail().isEnabled)
    tap("Message actions")
    let edit = button(startingWith: "Edit").waitOrFail()
    XCTAssertFalse(edit.isEnabled)
    keepScreenshot("The menu of a message with unknown content")
    XCTAssertTrue(edit.label.contains("Unsupported content"), edit.label)
    for action in ["View", "Transfer to", "Withdraw"] {
      XCTAssertTrue(button(action).waitOrFail().isEnabled, "\(action) is unavailable")
    }
  }

  @MainActor
  func testAFileChipIsNamedInTheFieldAndOpensTheViewer() {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-coord"])
    tap("3 queued messages")
    let menus = app.buttons.matching(NSPredicate(format: "label == 'Message actions'"))
    menus.element(boundBy: 2).waitOrFail().tap()
    tap("Edit")
    let editor = app.textViews["Queued message"].firstMatch.waitOrFail()
    eventually("The field's value does not name the file") {
      (editor.value as? String)?.contains("review-notes.md") == true
    }
    // The chip starts the second line.
    let line = editor.frame.height / 2
    editor.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 40, dy: line * 1.5)).tap()
    app.navigationBars.matching(NSPredicate(format: "identifier CONTAINS 'review-notes.md'")).firstMatch.waitOrFail()
    tap("Close")
    XCTAssertTrue((editor.waitOrFail().value as? String)?.contains("review-notes.md") == true)
  }

  @MainActor
  func testReturnContinuesAListAndEndsItOnAnEmptyItem() {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-lead"])
    field.waitOrFail().tap()
    field.typeText("- one\ntwo\n\nafter")
    eventually("Return did not continue and then end the list: \(field.value ?? "")") {
      let value = self.field.value as? String ?? ""
      return value.contains("- one\n- two\n") && value.hasSuffix("\nafter") && !value.contains("- after")
    }
  }

  @MainActor
  func testSkillPickerShowsLoadingFailedAndEmpty() {
    for (state, note) in [
      ("loading", "Loading skills…"), ("failed", "Could not list skills"), ("empty", "No matching skills"),
    ] {
      openSkills(state)
      element(containing: note).waitOrFail()
      app.terminate()
    }
    openSkills("listed")
    element(containing: "release-notes").waitOrFail()
    XCTAssertFalse(element(containing: "No matching skills").exists)
  }

  @MainActor
  private func openSkills(_ state: String) {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-lead", "-demoSkills", state])
    field.waitOrFail().tap()
    field.typeText("/")
    app.navigationBars["Skills"].waitOrFail()
  }

  @MainActor
  func testAnEditOvertakenByUnknownContentIsKeptAndToldOnce() {
    startOvertakenEdit("plain")
    let toast = element(containing: "Your edit is kept as a new message")
    toast.waitOrFail()
    XCTAssertTrue((field.waitOrFail().value as? String)?.contains("Once the sidebar review is in") == true)
    toast.waitGone(20)
    toast.staysAbsent("The kept edit was told twice")
    // The hold the edit put on the message stays.
    tap("3 queued messages")
    button(startingWith: "Changed by another client.").waitOrFail()
    XCTAssertFalse(text("When idle").exists)
  }

  @MainActor
  func testTheKeptEditIsToldOnlyAfterTheErrorAlertCloses() {
    startOvertakenEdit("alert")
    let alert = app.alerts["Unexpected error"].waitOrFail()
    let toast = element(containing: "Your edit is kept as a new message")
    toast.staysAbsent("The toast shows behind the alert")
    alert.buttons["OK"].tap()
    toast.waitOrFail()
  }

  @MainActor
  private func startOvertakenEdit(_ scenario: String) {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-coord", "-demoOvertakenEdit", scenario])
    tap("3 queued messages")
    tap("Message actions")
    tap("Edit")
  }

  @MainActor
  func testTransferRowsNameTheSessionItsAgentAndAccount() {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-lead", "-demoUnreadableMessage", "YES"])
    tap("1 queued message")
    tap("Message actions")
    tap("Transfer to")
    let target = button(startingWith: "Implement state sync").waitOrFail()
    keepScreenshot("The sessions a message can be transferred to")
    XCTAssertTrue(target.label.contains("Codex"), target.label)
    XCTAssertTrue(target.label.contains("Main"), target.label)
  }

  // MARK: Requests and accounts

  @MainActor
  func testTaskRequestSheets() {
    let task = "定时任务 \(isolated("Dependency updates"))"
    for (name, title, confirm, subject) in [
      ("taskEnable", "启用定时任务？", "启用任务", task),
      ("taskDisable", "停用定时任务？", "停用任务", task),
      ("taskRun", "运行定时任务？", "立即运行", task),
      ("connectorSignIn", "在浏览器中授权", "授权", isolated("Docs")),
    ] {
      launch([
        "-demoDevice", "0", "-demoPrompt", name, "-demoLanguage", "zh-CN",
        "-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN",
      ])
      let bar = app.navigationBars[title].waitOrFail()
      element(containing: subject).waitOrFail()
      bar.buttons[confirm].waitOrFail()
      keepScreenshot(name)
      tapSheetAction("拒绝", in: title)
      bar.waitGone()
      app.terminate()
    }
  }

  @MainActor
  func testExtensionRequestsReadTheirSentenceLabelsAndValues() {
    launch(["-demoDevice", "0", "-demoPrompt", "connector"])
    element(containing: "asks to create the connector \(isolated("docs"))").waitOrFail()
    expectRow("Description", "Searches the documentation")
    expectRow("Command", "npx -y docs-mcp")
    expectRow("Environment variables", "\(isolated("DOCS_TOKEN")): Secret, not set")
    expectRow("Rules", "Hub and project sessions · Every workspace · Every agent")
    app.terminate()

    launch(["-demoDevice", "0", "-demoPrompt", "rules"])
    element(containing: "asks to replace the rules of the plugin \(isolated("swift-tools"))").waitOrFail()
    expectRow("Kind", "Plugin")
    expectRow("Marketplace", "Acme tools")
    expectRow("Current rules", "Project sessions")
    expectRow("New rules", "No rules, so it reaches no session")
    app.terminate()

    launch(["-demoDevice", "0", "-demoPrompt", "pluginServer"])
    element(containing: "MCP server \(isolated("swift-docs")) of the plugin \(isolated("swift-tools"))").waitOrFail()
    expectRow("Variables", "/srv/docs")
    expectRow("Environment variables", "None: every value given before is taken back.")
  }

  /// A row is one element holding both its label and its value, or the two as texts of one cell.
  @MainActor
  private func expectRow(_ label: String, _ value: String, file: StaticString = #filePath, line: UInt = #line) {
    let combined = app.descendants(matching: .any).matching(
      NSPredicate(format: "label BEGINSWITH %@ AND (label CONTAINS %@ OR value CONTAINS %@)", label, value, value)
    ).firstMatch
    let cell = app.cells.containing(NSPredicate(format: "label == %@", label))
      .containing(NSPredicate(format: "label CONTAINS %@", value)).firstMatch
    for _ in 0..<5 where !combined.exists && !cell.exists { app.swipeUp() }
    eventually("No row reads \(label): \(value)", file: file, line: line) { combined.exists || cell.exists }
  }

  @MainActor
  func testUsedUpAccountsAreOfferedWithTheirNote() {
    let note = "Limit reached · resets in"
    // Work is offered beside the account in use, its note under its name in the picker.
    launch(["-demoDevice", "0", "-demoUsedUpAccount", "YES", "-demoSheet", "switchAccount"])
    app.navigationBars["Switch account"].waitOrFail()
    let account = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Claude Code'")).firstMatch.waitOrFail()
    account.tap()
    // VoiceOver hears which limit was reached, in place of the short note.
    let work = app.buttons.matching(
      NSPredicate(format: "label BEGINSWITH 'Work' AND label CONTAINS %@", "Reached session limit · resets in")
    ).firstMatch.waitOrFail()
    XCTAssertTrue(work.isEnabled)
    work.tap()
    element(containing: note).waitOrFail()
    app.terminate()

    launch(["-demoDevice", "0", "-demoSheet", "handoff"])
    app.navigationBars["Hand off session"].waitOrFail()
    button(startingWith: "Hand off to").waitOrFail().tap()
    tapMenuItem("Codex")
    element(containing: note).waitOrFail()
    app.terminate()

    for arguments in [["-demoPrompt", "switch", "-demoUsedUpAccount", "YES"], ["-demoPrompt", "handoff"]] {
      launch(["-demoDevice", "0"] + arguments)
      app.buttons["Refuse"].firstMatch.waitOrFail()
      // The request opens at half the screen, which can end above the note.
      for _ in 0..<5 where !element(containing: note).exists { app.swipeUp() }
      element(containing: note).waitOrFail()
      app.terminate()
    }
  }

  @MainActor
  func testARefusedUsedUpAccountNamesItsLimitInTheLanguageShown() {
    let refused = ["-demoDevice", "0", "-demoSheet", "switchAccount", "-demoRefuse", "account_quota_exhausted"]
    launch(refused)
    tapSheetAction("Switch", in: "Switch account")
    let alert = app.alerts.firstMatch.waitOrFail()
    let english = NSPredicate(
      format: "label CONTAINS 'has reached its session limit' AND label CONTAINS 'resets in 2h'")
    alert.staticTexts.matching(english).firstMatch.waitOrFail()
    XCTAssertFalse(alert.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Refused.'")).firstMatch.exists)
    app.terminate()

    launch(refused + ["-demoLanguage", "zh-CN"])
    tapSheetAction("切换", in: "切换账户")
    let chinese = NSPredicate(format: "label CONTAINS '已达到' AND label CONTAINS '会话限制' AND label CONTAINS '2 小时'")
    app.alerts.firstMatch.waitOrFail().staticTexts.matching(chinese).firstMatch.waitOrFail()
  }

  // MARK: Failures without words

  /// Presses an alert's Report issue and checks the address it opens, which `-demoHoldLinks` shows in the app.
  @MainActor
  private func reportIssue(from alert: XCUIElement) throws {
    alert.buttons["Report issue"].waitOrFail().tap()
    let address = element(containing: "/issues/new?").waitOrFail().label
    let parts = try XCTUnwrap(URLComponents(string: address), address)
    XCTAssertEqual(parts.scheme, "https")
    XCTAssertTrue(parts.path.hasSuffix("/issues/new"), address)
    let body = parts.queryItems?.first { $0.name == "body" }?.value
    XCTAssertTrue(body?.contains("future_failure") == true, address)
    XCTAssertEqual(app.state, .runningForeground)
  }

  @MainActor
  func testAnUnknownFailureAlertIsGenericAndOpensTheReport() throws {
    launch(["-demoDevice", "0", "-demoError", "future_failure", "-demoHoldLinks", "YES"])
    let alert = app.alerts["Unexpected error"].waitOrFail()
    let message = alert.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", Self.unexpected)).firstMatch
      .waitOrFail().label
    XCTAssertTrue(message.contains("This may be a bug"), message)
    // The daemon's own text comes last, on a line of its own.
    XCTAssertTrue(message.hasSuffix("\n\nAccount Work is disabled, so a session cannot use it."), message)
    try reportIssue(from: alert)
  }

  @MainActor
  func testAnUnknownFailureInADialogIsGenericAndOpensTheReport() throws {
    launch([
      "-demoDevice", "0", "-demoSheet", "switchAccount", "-demoRefuse", "future_failure", "-demoHoldLinks", "YES",
    ])
    tapSheetAction("Switch", in: "Switch account")
    let alert = app.alerts.firstMatch.waitOrFail()
    let message = alert.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Failed unexpectedly.'")).firstMatch
      .waitOrFail().label
    XCTAssertTrue(message.contains("This may be a bug"), message)
    // The daemon's own text comes last, under the name of the session it is about.
    XCTAssertTrue(message.split(whereSeparator: \.isNewline).last?.hasSuffix("Refused.") == true, message)
    try reportIssue(from: alert)
  }

  @MainActor
  func testAnUnknownFailureOfAPaneOrTheViewerKeepsTheDaemonTextBehindErrorDetails() {
    let panes: [(session: String, arguments: [String])] = [
      ("s-coord", ["-demoUnknownFailure", "report", "-demoPanel", "report"]),
      ("s-sidebar", ["-demoUnknownFailure", "files", "-demoPanel", "files"]),
      ("s-sidebar", ["-demoUnknownFailure", "viewer", "-demoPanel", "files", "-demoOpenFile", "docs/guide.md"]),
    ]
    for pane in panes {
      launchDetail(["-demoDevice", "0", "-demoSession", pane.session] + pane.arguments)
      element(containing: Self.unexpected).waitOrFail()
      XCTAssertFalse(element(containing: Self.raw).exists, "\(pane.arguments) shows the daemon's text at once")
      element(containing: "Error details").tap()
      element(containing: Self.raw).waitOrFail()
      app.terminate()
    }
  }

  @MainActor
  func testAnUnknownFailureOnAFormKeepsTheDaemonTextBehindErrorDetails() {
    launch(["-demoDevice", "0", "-demoSheet", "changeModel", "-demoUnknownFailure", "models"])
    app.navigationBars["Change model"].waitOrFail()
    element(containing: Self.unexpected).waitOrFail()
    XCTAssertFalse(element(containing: Self.raw).exists, "The form shows the daemon's text at once")
    tap("Error details")
    element(containing: Self.raw).waitOrFail()
    // The failure stays on the form, which is still there to use.
    XCTAssertFalse(app.alerts.firstMatch.exists)
    XCTAssertTrue(app.navigationBars["Change model"].exists)
  }

  @MainActor
  func testANoticeNestingAnUnknownFailureOffersItsDetails() {
    launchDetail(["-demoDevice", "0", "-demoUnknownFailure", "notice"])
    let details = button("Details").waitOrFail()
    element(containing: "The app could not prepare its additions to").waitOrFail()
    XCTAssertFalse(element(containing: Self.raw).exists)
    details.tap()
    let entry = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", Self.raw)).firstMatch
      .waitOrFail().label
    XCTAssertEqual(entry.components(separatedBy: Self.raw).count, 2, "The daemon's text is said twice: \(entry)")
    XCTAssertTrue(element(containing: Self.unexpected).exists)
  }

  @MainActor
  func testANoticeOfUnmatchedModelsNamesItsAgentsUnderDetailsAlone() {
    let codex = isolated("Codex")
    let agents = isolated("reviewer (opus), kit:security (sonnet)")
    expectExplanationUnderDetails(
      of: "models", summary: "Some agents run on the model of the agent that starts them.",
      explanation: "\(codex) has no model matching the one these agents ask for: \(agents).")
    expectExplanationUnderDetails(
      of: "models", language: "zh-CN", detailsLabel: "详情", summary: "部分子智能体使用启动它们的智能体的模型。",
      explanation: "\(codex) 没有与这些子智能体指定的模型对应的模型：\(agents)。")
  }

  @MainActor
  func testANoticeOfADraftHeldAsideSaysUnderDetailsWhenItComesBack() {
    let claude = isolated("Claude Code")
    expectExplanationUnderDetails(
      of: "draft",
      summary: "\(claude) may still hold the draft from this session's input box aside, "
        + "since it did not confirm saving it.",
      explanation: "It puts the draft back once a prompt is sent in this session, and this notice goes away.")
    expectExplanationUnderDetails(
      of: "draft", language: "zh-CN", detailsLabel: "详情",
      summary: "\(claude) 未确认保存草稿，可能仍暂存着此会话输入框中的草稿。",
      explanation: "此会话发送提示词后它会放回草稿，此提示也随之消失。")
  }

  /// Several notices are one line that says how many, and are listed and dismissed together.
  @MainActor
  func testSeveralNoticesAreCountedListedAndDismissedTogether() {
    launchDetail(["-demoDevice", "0", "-demoStandingNotice", "several", "-demoLanguage", "zh-CN"])
    text("3 项需要留意").waitOrFail()
    keepScreenshot("several notices zh-CN, banner")
    button("全部").waitOrFail().tap()
    let list = element(containing: "此会话需要留意的事项").waitOrFail()
    XCTAssertTrue(list.exists)
    keepScreenshot("several notices zh-CN, list")
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)).tap()
    XCTAssertTrue(list.waitForNonExistence(timeout: 5))
    button("全部关闭").waitOrFail().tap()
    XCTAssertTrue(text("3 项需要留意").waitForNonExistence(timeout: 5))
    XCTAssertFalse(button("关闭").exists, "A notice was left")
  }

  /// The messages that wait on the input box are counted in the banner and listed under it in the order they are written
  /// in, each with its own Send now, all of them in one column; one sent goes with those before it, and the queue's list
  /// marks the user's own without offering to send them.
  @MainActor
  func testTheMessagesWaitingOnTheInputBoxAreListedUnderTheBannerAndSentInOrder() {
    launchDetail(["-demoDevice", "0", "-demoWaiting", "YES", "-demoLanguage", "zh-CN", "-demoSession", "s-coord"])
    text("4 项需要留意").waitOrFail()
    XCTAssertFalse(button("立即发送").exists, "Send now is on the banner")
    keepScreenshot("waiting messages zh-CN, banner")
    button("3 条排队消息").waitOrFail().tap()
    text(containing: "正在等待输入框").waitOrFail()
    let sends = app.buttons.matching(NSPredicate(format: "label == %@", "立即发送"))
    XCTAssertEqual(sends.count, 1, "Send now is offered on a waiting message's row, or missing from the queued one")
    XCTAssertFalse(element(containing: "The sidebar review is done").exists, "The queue lists another session")
    let menus = app.buttons.matching(NSPredicate(format: "label == %@", "消息操作"))
    XCTAssertEqual(menus.element(boundBy: 0).frame.midX, menus.element(boundBy: 2).frame.midX, accuracy: 1)
    keepScreenshot("waiting messages zh-CN, queue")
    let close = button("关闭").waitOrFail()
    close.tap()
    close.waitGone()

    button("全部").waitOrFail().tap()
    element(containing: "此会话的输入框中还有内容").waitOrFail()
    XCTAssertEqual(sends.count, 4)
    let report = element(containing: "The sidebar review is done").waitOrFail().label
    XCTAssertTrue(report.contains("badges:\n") || report.contains("badges:\u{2069}\n"), "A line break is lost")
    XCTAssertTrue(report.contains("tell me what they said."), "A waiting message is cut")
    let (first, second) = (sends.element(boundBy: 0).frame, sends.element(boundBy: 1).frame)
    XCTAssertEqual(first.maxX, second.maxX, accuracy: 1)
    // 44 pt, but for a pixel lost as its edges are rounded.
    XCTAssertGreaterThan(first.height, 43.5)
    XCTAssertFalse(first.intersects(second), "The tap areas of two entries overlap")
    keepScreenshot("waiting messages zh-CN, list")
    sends.element(boundBy: 1).tap()
    eventually("The message before the one sent was not sent with it") { sends.count == 2 }
    XCTAssertFalse(element(containing: "The sidebar review is done").exists)
    keepScreenshot("waiting messages zh-CN, list after two were sent")
  }

  /// The list is laid out from right to left in Arabic, whatever the system's language is.
  @MainActor
  func testTheListIsMirroredInArabic() {
    launchDetail(["-demoDevice", "0", "-demoWaiting", "YES", "-demoLanguage", "ar", "-demoSession", "s-coord"])
    button("الكل").waitOrFail().tap()
    let list = app.scrollViews
      .containing(NSPredicate(format: "label CONTAINS %@", "أمور تستحق الانتباه في هذه الجلسة")).firstMatch.waitOrFail()
    let send = button("إرسال الآن").waitOrFail()
    eventually("Send now is not at the list's left side") { send.frame.midX < list.frame.midX }
    keepScreenshot("waiting messages ar, list")
  }

  /// A refused Send now is told in an alert over the list, which stays with the message in it.
  @MainActor
  func testARefusedSendNowIsToldOverTheList() {
    launchDetail([
      "-demoDevice", "0", "-demoWaiting", "YES", "-demoRefusedSend", "YES", "-demoLanguage", "zh-CN",
      "-demoSession", "s-coord",
    ])
    button("全部").waitOrFail().tap()
    let sends = app.buttons.matching(NSPredicate(format: "label == %@", "立即发送"))
    eventually("The waiting messages are not listed") { sends.count == 4 }
    sends.element(boundBy: 1).tap()
    let alert = app.alerts.firstMatch.waitOrFail()
    XCTAssertTrue(alert.staticTexts["无法发送消息"].exists)
    keepScreenshot("waiting messages zh-CN, refused")
    alert.buttons["确定"].tap()
    XCTAssertTrue(alert.waitForNonExistence(timeout: 5))
    XCTAssertEqual(sends.count, 4)
  }

  /// The list opens under the banner, covering neither it nor the title bar, and fits in the room there: upright and on
  /// its side, at the largest text size, and from right to left.
  @MainActor
  func testTheListOpensUnderTheBanner() {
    let device = XCUIDevice.shared
    addTeardownBlock { @MainActor in XCUIDevice.shared.orientation = .portrait }
    let largest = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
    let chinese = (language: "zh-CN", details: "全部", dismiss: "全部关闭", list: "此会话需要留意的事项")
    let arabic = (
      language: "ar", details: "الكل", dismiss: "تجاهل الكل", list: "أمور تستحق الانتباه في هذه الجلسة"
    )
    for (name, words, orientation, arguments) in [
      ("portrait", chinese, UIDeviceOrientation.portrait, []), ("landscape", chinese, .landscapeLeft, []),
      ("largest text", chinese, .portrait, largest), ("right to left", arabic, .portrait, []),
    ] {
      device.orientation = orientation
      launchDetail(
        ["-demoDevice", "0", "-demoStandingNotice", "several", "-demoLanguage", words.language] + arguments)
      let details = button(words.details).waitOrFail()
      // The banner leaves at most 6 points under its lowest control.
      let bannerBottom = max(details.frame.maxY, button(words.dismiss).waitOrFail().frame.maxY) + 6
      let detailsX = details.frame.midX
      details.tap()
      element(containing: words.list).waitOrFail()
      // The scroller, not what it holds, which can be higher than the room.
      let list = app.scrollViews.containing(NSPredicate(format: "label CONTAINS %@", words.list)).firstMatch
        .waitOrFail()
      // A popover is still moving as it is first found.
      eventually("\(name): the list at \(list.frame) is not under the banner, which ends at \(bannerBottom)") {
        list.frame.height > 0 && list.frame.minY >= bannerBottom
      }
      XCTAssertTrue(app.frame.contains(list.frame), "\(name): the list is cut off")
      XCTAssertTrue((list.frame.minX...list.frame.maxX).contains(detailsX), "\(name): the list is beside Details")
      keepScreenshot("standing notices list, \(name)")
      app.terminate()
    }
  }

  /// The list stays open as the device turns.
  @MainActor
  func testTheOpenListStaysAsTheDeviceTurns() {
    let device = XCUIDevice.shared
    device.orientation = .portrait
    addTeardownBlock { @MainActor in XCUIDevice.shared.orientation = .portrait }
    launchDetail(["-demoDevice", "0", "-demoStandingNotice", "several", "-demoLanguage", "zh-CN"])
    button("全部").waitOrFail().tap()
    let list = element(containing: "此会话需要留意的事项").waitOrFail()
    device.orientation = .landscapeLeft
    XCTAssertFalse(list.waitForNonExistence(timeout: 2), "Turning the device closed the list")
    keepScreenshot("several notices zh-CN, list, landscape")
    device.orientation = .portrait
    XCTAssertFalse(list.waitForNonExistence(timeout: 2), "Turning the device back closed the list")
  }

  @MainActor
  func testAWarningThatHandsADraftBackIsAnAlertUntilAcknowledged() {
    launchDetail(["-demoDevice", "0", "-demoSentWithDraft", "YES", "-demoLanguage", "zh-CN"])
    let alert = app.alerts.firstMatch.waitOrFail()
    let draft = NSPredicate(format: "label CONTAINS %@", "Check the changelog too")
    XCTAssertTrue(alert.staticTexts.matching(draft).firstMatch.exists)
    XCTAssertTrue(alert.buttons["复制"].exists)
    keepScreenshot("warning alert zh-CN")
    alert.buttons["确定"].tap()
    XCTAssertTrue(alert.waitForNonExistence(timeout: 5))
  }

  /// The banner of the lone `notice` holds `summary` on one line and offers Details, which alone says `explanation`,
  /// all of it in view, and each once.
  @MainActor
  private func expectExplanationUnderDetails(
    of notice: String, language: String = "en", detailsLabel: String = "Details", summary: String, explanation: String,
    file: StaticString = #filePath, line: UInt = #line
  ) {
    launchDetail(["-demoDevice", "0", "-demoStandingNotice", notice, "-demoLanguage", language])
    let details = button(detailsLabel).waitOrFail(file: file, line: line)
    let banner = text(summary).waitOrFail(file: file, line: line)
    // A footnote's line is 18 points high at the default text size, so two lines are at least 36.
    XCTAssertLessThan(banner.frame.height, 27, "The summary wraps.", file: file, line: line)
    XCTAssertFalse(element(containing: explanation).exists, file: file, line: line)
    keepScreenshot("standing notice \(notice) \(language), banner")
    details.tap()
    let shown = element(containing: explanation).waitOrFail(file: file, line: line)
    let list = app.scrollViews.containing(NSPredicate(format: "label CONTAINS %@", explanation)).firstMatch
      .waitOrFail(file: file, line: line)
    // The list pads its content by 16 points above and 10 below, which are in view as well only where nothing is left
    // to scroll to; a point of each is left for rounding. A popover is still moving, and taking its height, as its text
    // is first found.
    eventually("The explanation is cut off: \(shown.frame) in \(list.frame)", file: file, line: line) {
      let text = shown.frame, bounds = list.frame
      return text.height > 0 && bounds.contains(text) && text.minY - bounds.minY >= 15 && bounds.maxY - text.maxY >= 9
    }
    keepScreenshot("standing notice \(notice) \(language), details")
    let entry = shown.label
    for part in [summary, explanation] {
      XCTAssertEqual(entry.components(separatedBy: part).count, 2, "Not said once: \(entry)", file: file, line: line)
    }
    app.terminate()
  }

  // MARK: Report

  @MainActor
  func testEveryReportComponentIsDrawn() {
    let pages: [(page: Int, parts: [String])] = [
      (
        0,
        [
          "Two checks failed", "Tests passed", "Details", "Build screenshot", "Branch", "Evidence",
          "ReportPanel.swift", "The fix", "Command", "Note", "This part of the page (",
        ]
      ),
      (
        1,
        [
          "Requests per day", "Latency by weekday", "Traffic by source", "Skills", "Conversion", "Activity", "Disk",
          "Size against time",
        ]
      ),
    ]
    for (number, parts) in pages {
      openReport(["-demoReportPage", "\(number)"])
      for part in parts {
        let shown = element(containing: part)
        // A chart is one element whose centre its marks cover, so it counts as shown by its frame, not by a hit.
        var page = app.frame
        page.origin.y += 160
        page.size.height -= 200
        for _ in 0..<10 where !(shown.exists && shown.frame.intersects(page)) { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(shown.exists && shown.frame.intersects(page), "\(part) is not drawn on page \(number)")
        XCTAssertGreaterThan(shown.frame.height, 0)
      }
      app.terminate()
    }
  }

  @MainActor
  func testAReportsTabShowsItsOwnTable() {
    openReport(["-demoReportPage", "1"])
    let table = button("Table")
    for _ in 0..<10 where !(table.exists && table.isHittable) { app.swipeUp() }
    let latency = button("Latency").waitOrFail()
    XCTAssertTrue(latency.isSelected)
    XCTAssertFalse(table.isSelected)
    XCTAssertFalse(text("/api/sessions").exists)
    table.tap()
    eventually("The Table tab is not selected") { table.isSelected && !latency.isSelected }
    for cell in ["Slowest requests", "/api/sessions", "/api/files", "/api/changes"] {
      element(containing: cell).waitOrFail()
    }
    element(containing: "Latency by weekday").waitGone()
    latency.tap()
    element(containing: "Latency by weekday").waitOrFail()
    text("/api/sessions").waitGone()
  }

  /// The link itself is followed in `DemoAcceptanceTests`, where the tap leaves neither the app nor the machine.
  @MainActor
  func testTheControlAfterALinkedImageOpensTheImage() {
    openReport(["-demoReportPage", "0"])
    let piece = element(containing: "Linked screenshot")
    for _ in 0..<10 where !(piece.exists && piece.isHittable) { app.swipeUp() }
    // Two images 120 points wide with a space between them, then the control, on the text's line at their foot.
    piece.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 1)).withOffset(CGVector(dx: 266, dy: -8)).tap()
    let bar = app.navigationBars["Linked screenshot"].waitOrFail()
    app.images["Linked screenshot"].firstMatch.waitOrFail()
    XCTAssertEqual(app.state, .runningForeground)
    bar.buttons["Close"].tap()
    bar.waitGone()
  }

  @MainActor
  func testReportImagesOpenAndZoomInTheViewer() {
    openReport(["-demoReportImages", "YES"])
    for name in ["Inline image", "Callout image"] {
      // The piece is one element naming its images; the image is drawn at the start of it.
      let piece = app.descendants(matching: .any)[name].firstMatch.waitOrFail()
      piece.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 30, dy: 30)).tap()
      let bar = app.navigationBars[name].waitOrFail()
      let image = app.images[name].firstMatch.waitOrFail()
      // The image is one element as large as the viewer: what it holds is told by the bar of its scroll view.
      let across = image.otherElements.matching(NSPredicate(format: "label BEGINSWITH 'Horizontal scroll bar'"))
        .firstMatch
      XCTAssertFalse(across.exists && !across.label.contains("1 page"), "\(name) opened zoomed: \(across.label)")
      image.pinch(withScale: 2.5, velocity: 2)
      eventually("\(name) did not zoom") { across.exists && !across.label.contains("1 page") }
      let start = across.value as? String
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.5))
        .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.5)))
      eventually("\(name) did not pan") { across.exists && across.value as? String != start }
      bar.buttons["Close"].tap()
      bar.waitGone()
    }
  }

  @MainActor
  func testImagesAPageMayNotLoadReadAsTheirDescription() {
    openReport(["-demoReportImages", "YES"])
    for name in ["External image", "Local image", "Vector image", "Binary image"] {
      let piece = element(containing: name)
      for _ in 0..<6 where !(piece.exists && piece.isHittable) { app.swipeUp() }
      XCTAssertTrue(piece.exists && piece.isHittable, "\(name) has no description")
      piece.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 10, dy: 10)).tap()
      app.navigationBars[name].staysAbsent(for: 1, "\(name) opened in the viewer")
    }
    XCTAssertEqual(app.state, .runningForeground)
  }

  @MainActor
  private func openReport(_ arguments: [String]) {
    launchDetail(["-demoDevice", "0", "-demoSession", "s-coord", "-demoPanel", "report"] + arguments)
  }

  // MARK: Notifications

  /// Run on a dedicated simulator after `LocalNotificationsUITests.testSystemDeliveryAndIconBadge` granted permission.
  @MainActor
  func testAWaitingBannerNamesTheDeviceAndOpensItsSessionAndNoneShowsOnScreen() throws {
    try XCTSkipUnless(
      ProcessInfo.processInfo.environment["OCTOBOARD_CHECK_NOTIFICATION_DELIVERY"] == "1",
      "Run with permission granted on a dedicated simulator."
    )
    // The banner has an element type of its own, which no typed query names.
    let banner = XCUIApplication(bundleIdentifier: "com.apple.springboard").descendants(matching: .any)[
      "NotificationShortLookView"
    ].firstMatch
    launchDetail(["-demoDevice", "0", "-demoSession", "s-coord", "-demoWaitAfter", "8"])
    text(containing: "Coordinate the iOS app").waitOrFail()
    banner.waitOrFail(30)
    let words = banner.label + " " + (banner.value as? String ?? "")
    for part in ["Waiting for you", "MacBook Pro", "Update the features page"] {
      XCTAssertTrue(words.contains(part), "The banner does not say \(part): \(words)")
    }
    banner.tap()
    text(containing: "Update the features page").waitOrFail()
    field.waitOrFail()
    app.terminate()

    launchDetail(["-demoDevice", "0", "-demoSession", "s-site", "-demoWaitAfter", "5"])
    field.waitOrFail()
    app.images["Waiting for you"].waitOrFail(20)
    banner.staysAbsent("A session on screen raised a banner")
  }
}
