import XCTest
import notify

/// The dialogs lent to the applications that act for the user, read and answered as the daemon carries them
/// (`DemoClientDialogs`).
final class LentDialogUITests: UITestCase {
  private let log = NSTemporaryDirectory() + "lent-dialogs-\(UUID().uuidString).jsonl"

  override func tearDown() {
    answered = []
    try? FileManager.default.removeItem(atPath: log)
    try? FileManager.default.removeItem(atPath: log + ".answer")
    super.tearDown()
  }

  /// The dialogs answered here, which the daemon drops by itself.
  private var answered: Set<String> = []

  private struct Lent {
    let id: String
    let title: String
    let message: String
    /// The id of each offered choice, by its effect.
    let choices: [String: String]
  }

  private var requests: [[String: Any]] {
    let text = (try? String(contentsOfFile: log, encoding: .utf8)) ?? ""
    return text.split(separator: "\n").compactMap {
      try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any]
    }
  }

  private func sent(_ type: String) -> Int { requests.filter { $0["type"] as? String == type }.count }

  /// The dialogs published and since neither withdrawn nor answered, oldest first.
  private var lent: [Lent] {
    let requests = requests
    let withdrawn = Set(
      requests.filter { $0["type"] as? String == "withdraw_client_dialog" }.compactMap { $0["dialog"] as? String })
    return requests.compactMap { request in
      guard request["type"] as? String == "publish_client_dialog", let id = request["dialog"] as? String,
        !withdrawn.contains(id), !answered.contains(id), let title = request["title"] as? String,
        let choices = request["choices"] as? [[String: String]]
      else { return nil }
      return Lent(
        id: id, title: title, message: request["message"] as? String ?? "",
        choices: Dictionary(choices.map { ($0["effect"] ?? "", $0["id"] ?? "") }) { first, _ in first })
    }
  }

  private func dialog(_ title: String) -> Lent? { lent.last { $0.title == title } }

  /// Waits until the dialog titled `title` is lent with exactly the choices of `effects`.
  @MainActor
  @discardableResult
  private func expectLent(
    _ title: String, _ effects: Set<String>, file: StaticString = #filePath, line: UInt = #line
  ) -> Lent {
    eventually("\(title) is not lent with \(effects): \(requests)", file: file, line: line) {
      self.dialog(title).map { Set($0.choices.keys) == effects } == true
    }
    return dialog(title) ?? Lent(id: "", title: "", message: "", choices: [:])
  }

  private func answer(_ lent: Lent, _ effect: String) throws {
    try "\(lent.id)\n\(lent.choices[effect] ?? "")".write(toFile: log + ".answer", atomically: true, encoding: .utf8)
    notify_post("dev.octoboard.demo.dialogs.answer")
    answered.insert(lent.id)
  }

  @MainActor
  private func launchLending(_ arguments: [String] = [], reset: Bool = true) {
    launch(["-demoDevice", "0", "-demoStill", "YES", "-demoDialogLog", log] + arguments, reset: reset)
  }

  @MainActor
  func testAFailureOfTheAppIsLentOnceShownAndARemoteAnswerClosesIt() throws {
    launchLending()
    homeTab("Sessions").waitOrFail()
    notify_post("dev.octoboard.demo.dialogs.fail")
    let alert = app.alerts.firstMatch.waitOrFail()
    let lent = expectLent(alert.label, ["dismiss"])
    try answer(lent, "dismiss")
    alert.waitGone()
  }

  /// The system takes a sheet down to put up the failure's alert, which is lent only then, and alone.
  @MainActor
  func testAFailureOfTheAppTakesDownASheetAndIsLentAlone() throws {
    launchLending(["-demoSheet", "newWorkspace"])
    let bar = app.navigationBars["New workspace"].waitOrFail()
    expectLent("New workspace", [])
    notify_post("dev.octoboard.demo.dialogs.fail")
    let alert = app.alerts.firstMatch.waitOrFail()
    bar.waitGone()
    let lent = expectLent(alert.label, ["dismiss"])
    eventually("The sheet's dialog is still lent: \(requests)") { self.lent.map(\.id) == [lent.id] }
    try answer(lent, "dismiss")
    alert.waitGone()
  }

  @MainActor
  func testAConfirmationSheetOffersNothingUnderItsFailure() throws {
    launchLending(["-demoSheet", "removeProject", "-demoDialogRefuse", "delete_project"])
    let title = "Remove project"
    let lent = expectLent(title, ["dismiss", "destroy"])
    try answer(lent, "destroy")
    let alert = app.alerts.firstMatch.waitOrFail()
    expectLent(title, [])
    let failure = expectLent(alert.label, ["dismiss"])
    XCTAssertEqual(sent("delete_project"), 1)
    try answer(failure, "dismiss")
    alert.waitGone()
    expectLent(title, ["dismiss", "destroy"])
  }

  @MainActor
  func testDiscardingWhatWasTypedIsNotOfferedToAnApplication() {
    launchLending(["-demoSheet", "workspaceMemory", "-demoEmptyMemory", "YES"])
    app.navigationBars["Workspace memory"].waitOrFail()
    tap("Add entry")
    let form = app.navigationBars["Add memory entry"].waitOrFail()
    replaceText(in: field("Summary"), with: "Reply preferences")
    form.buttons["Back"].waitOrFail().tap()
    button("Discard").waitOrFail()
    expectLent("Discard changes", ["dismiss"])
  }

  /// The page that takes over once the change has nothing left to act on keeps the refusal, and offers nothing until it
  /// is acknowledged.
  @MainActor
  private func expectTheRefusalOverTheBlockedPage(
    _ blockedTitle: String, closes: Bool = false, file: StaticString = #filePath, line: UInt = #line
  ) throws {
    let alert = app.alerts.firstMatch.waitOrFail(file: file, line: line)
    text(blockedTitle).waitOrFail(file: file, line: line)
    holds("The refusal did not stay", for: XCUIElement.absenceWindow) { alert.exists }
    // A change of model names its failure as it names the page, so the refusal is told by the daemon's text in it.
    let refusal = { self.lent.last { $0.message.contains("Refused.") } }
    let page = { self.lent.last { $0.title == blockedTitle && !$0.message.contains("Refused.") } }
    eventually("The refusal is not lent alone over the page: \(requests)", file: file, line: line) {
      refusal().map { Set($0.choices.keys) == ["dismiss"] } == true && page()?.choices.isEmpty == true
    }
    try answer(XCTUnwrap(refusal(), file: file, line: line), "dismiss")
    alert.waitGone(file: file, line: line)
    if closes {
      text(blockedTitle).waitGone(file: file, line: line)
      eventually("A dialog is still lent: \(requests)", file: file, line: line) { self.lent.isEmpty }
    } else {
      eventually("The page is not lent again: \(requests)", file: file, line: line) {
        page().map { Set($0.choices.keys) == ["dismiss"] } == true
      }
    }
  }

  @MainActor
  private func launchChange(_ sheet: String, refusing request: String, vanishing: String, first: Bool) {
    launchLending(
      ["-demoSheet", sheet, "-demoDialogRefuse", request, "-demoDialogVanish", vanishing]
        + ["-demoDialogVanishFirst", first ? "YES" : "NO"])
  }

  @MainActor
  func testARefusedAccountSwitchOutlivesItsSession() throws {
    for first in [false, true] {
      launchChange("switchAccount", refusing: "switch_session_account", vanishing: "delete", first: first)
      let bar = app.navigationBars["Switch account"].waitOrFail()
      bar.buttons["Switch"].waitOrFail().tap()
      if !first {
        app.alerts.firstMatch.waitOrFail()
        notify_post("dev.octoboard.demo.dialogs.vanish")
      }
      // A switch's failure leaves nothing to try again: acknowledging it closes the dialog.
      try expectTheRefusalOverTheBlockedPage("Could not switch account", closes: true)
      app.terminate()
      try? FileManager.default.removeItem(atPath: log)
    }
  }

  @MainActor
  func testARefusedModelChangeOutlivesItsSession() throws {
    for first in [false, true] {
      launchChange("changeModel", refusing: "set_session_model", vanishing: "delete", first: first)
      let bar = app.navigationBars["Change model"].waitOrFail()
      let model = button(startingWith: "Model").waitOrFail()
      eventually("The models did not load") { model.isEnabled }
      model.tap()
      tapMenuItem("Extended")
      bar.buttons["Change model"].tap()
      if !first {
        app.alerts.firstMatch.waitOrFail()
        notify_post("dev.octoboard.demo.dialogs.vanish")
      }
      try expectTheRefusalOverTheBlockedPage("Cannot change the model")
      app.terminate()
      try? FileManager.default.removeItem(atPath: log)
    }
  }

  @MainActor
  func testARefusedHandoffOutlivesTheOtherAgents() throws {
    for first in [false, true] {
      launchChange("handoff", refusing: "handoff_session", vanishing: "onlyAgent", first: first)
      let bar = app.navigationBars["Hand off session"].waitOrFail()
      let confirm = bar.buttons["Hand off"].waitOrFail()
      eventually("The handoff cannot be confirmed") { confirm.isEnabled }
      confirm.tap()
      if !first {
        app.alerts.firstMatch.waitOrFail()
        notify_post("dev.octoboard.demo.dialogs.vanish")
      }
      try expectTheRefusalOverTheBlockedPage("Cannot hand off the session")
      app.terminate()
      try? FileManager.default.removeItem(atPath: log)
    }
  }

  @MainActor
  func testARemoteConfirmationRunsItsActionOnceAndClosesTheQuestion() throws {
    launchLending(["-demoBusyTerminal", "YES"])
    let projectRow = button("project-fold-p-octoboard")
    scrollSidebar(to: projectRow)
    menu(on: projectRow)
    tapMenuItem("Open panel")
    tapMenuItem("Terminal")
    button(startingWith: "Actions for terminal").waitOrFail().tap()
    tapMenuItem("Close terminal")
    let question = text(containing: "Closing it ends what runs there.").waitOrFail()
    eventually("The question is not lent: \(requests)") { self.lent.contains { $0.choices["destroy"] != nil } }
    let asked = try XCTUnwrap(lent.last { $0.choices["destroy"] != nil })
    try answer(asked, "destroy")
    question.waitGone()
    try answer(asked, "destroy")
    holds("The terminal was closed twice", for: XCUIElement.absenceWindow) { self.sent("close_shell_terminal") <= 1 }
    XCTAssertEqual(sent("close_shell_terminal"), 1)
  }

  /// The alert gives no button of its own, so the system's OK is what closes it by hand.
  @MainActor
  func testAnAlertThatRestsOnTheSystemsOKKeepsIt() throws {
    let field: [String: Any] = ["type": "toggle", "name": "empty", "label": "Empty"]
    let page: [String: Any] = ["type": "section", "heading": "Before merging", "children": [field]]
    let content: [String: Any] = ["body": [page, ["type": "submit"]]]
    launchDetail(
      ["-demoDevice", "0", "-demoStill", "YES", "-demoDialogLog", log, "-demoQuestions", "YES"]
        + ["-demoDialogRefuse", "submit_question_set"],
      environment: [
        "DEMO_QUESTION_CONTENT": String(decoding: try JSONSerialization.data(withJSONObject: content), as: UTF8.self)
      ])
    app.navigationBars["Questions"].waitOrFail()
    tap("Submit")
    let alert = app.alerts.firstMatch.waitOrFail()
    expectLent(alert.label, ["dismiss"])
    alert.buttons["OK"].waitOrFail().tap()
    alert.waitGone()
    eventually("The closed alert is still lent: \(requests)") { self.lent.isEmpty }

    tap("Submit")
    let again = app.alerts.firstMatch.waitOrFail()
    try answer(expectLent(again.label, ["dismiss"]), "dismiss")
    again.waitGone()
  }

  @MainActor
  func testTheLockWithdrawsDialogsAndUnlockingLendsThemAgain() throws {
    launch(["-testAppLock", "succeeded"], demo: false)
    homeTab("Settings").waitOrFail().tap()
    tap("Security")
    let control = app.switches["app-lock"].firstMatch.waitOrFail()
    let knob = control.switches.firstMatch
    knob.exists ? knob.tap() : control.tap()
    eventually("The app lock switch did not change") { control.value as? String == "1" }
    app.terminate()

    launchLending(["-testAppLock", "failed,succeeded,succeeded", "-demoSheet", "editWorkspace"], reset: false)
    let unlock = app.buttons["Unlock"].waitOrFail()
    holds("A dialog was lent under the lock", for: XCUIElement.absenceWindow) { self.lent.isEmpty }
    unlock.tap()
    let first = expectLent("Workspace settings", [])

    XCUIDevice.shared.press(.home)
    XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10))
    app.activate()
    eventually("The dialog was not lent again after unlocking: \(requests)") {
      self.dialog("Workspace settings").map { $0.id != first.id } == true
    }
    XCTAssertFalse(lent.contains { $0.id == first.id }, "The dialog lent before the lock was not withdrawn")
  }
}
