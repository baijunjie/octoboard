import Foundation
import OctoboardClient
import OctoboardProtocol
import SwiftUI
import Testing

@testable import OctoboardFeatures

/// The error alert uses the app's language and the host wording of the failed device.
@MainActor
@Suite struct ErrorAlertTests {
  /// Where an unexpected failure is reported.
  private let issueURL = "https://example.com/issues/new"

  /// The app's facts with `issueURL` as the address an unexpected failure is reported at.
  private func info(_ issueURL: String) -> AppInfo {
    AppInfo(
      name: "Octoboard", version: "1.0.0", websiteURL: "", repositoryURL: "", issueURL: issueURL, license: "",
      copyrightYear: "", author: "")
  }

  @Test func onlyCommandOutputMarkedFromEndOffersASeparateLog() throws {
    let l = Localizer(language: "en")
    let output = String(repeating: "  hook output\n", count: 80) + "\tlint failed\n"
    func failure(_ code: String, _ detail: String?) -> PresentedError {
      var error = DaemonError(code: code, message: "Failed: " + (detail ?? ""))
      error.params["detail"] = detail
      return PresentedError(device: "Laptop", title: "Could not push the branch", error: error)
    }
    let push = failure("git_push_failed", output)
    let item = try #require(CommandFailure(push))
    #expect(item.id == push.id)
    #expect(item.output == output)
    let guidance = try #require(l.recoveryText("gitFailure", error: push.error))
    #expect(item.message(using: l, issueURL: issueURL) == guidance + "\n\nLaptop")
    #expect(CommandFailure(failure("git_push_failed", nil)) == nil)
    #expect(CommandFailure(failure("git_push_failed", " \n\t")) == nil)
    #expect(CommandFailure(failure("git_pull_failed", output)) == nil)
    #expect(CommandFailure(failure("future_error", output)) == nil)
    #expect(Localizer.daemonCodes["git_pull_failed"]?.detailFromEnd == false)
  }

  @Test func aLogReopensAtTheReadersPositionOnlyForTheSameFailure() {
    let first = UUID()
    let second = UUID()
    let anchor = UnitPoint(x: 0.25, y: 0.5)
    let saved = CommandLogPosition(failureID: first, anchor: anchor)
    #expect(saved.initialAnchor(for: first) == anchor)
    #expect(saved.initialAnchor(for: second) == .bottomLeading)
    #expect(CommandLogPosition.fraction(40, travel: 80) == 0.5)
    #expect(CommandLogPosition.fraction(-10, travel: 80) == 0)
    #expect(CommandLogPosition.fraction(100, travel: 80) == 1)
    #expect(CommandLogPosition.fraction(0, travel: -40) == 0)
  }

  @Test func aFailureUsesTheAppLanguageAndTheFailedDevicesHost() throws {
    let devices = ConnectedDevices()
    let client = devices.add(id: "d", name: "Mac", link: ScriptedLink(deviceID: "d"))
    let snapshot = ProtocolFixtures.snapshot(settings: ["interface_language": "ja"])
    client.store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
    let error = DaemonError(code: "file_not_found", message: "Not found")

    let localizer = devices.localizer(
      for: PresentedError(device: "Mac", title: nil, error: error, deviceID: "d"),
      using: Localizer(language: "de"))
    #expect(localizer.language == "de")
    #expect(localizer.host == client.store.host)
  }

  @Test func aFailureOfNoDeviceOrOfOneGoneUsesTheAppLanguage() {
    let devices = ConnectedDevices()
    let error = DaemonError(code: "file_not_found", message: "Not found")
    let gone = PresentedError(device: "Mac", title: nil, error: error, deviceID: "gone")
    let none = PresentedError(device: "", title: nil, error: error)
    let appLanguage = Localizer(language: "ja")
    #expect(devices.localizer(for: gone, using: appLanguage).language == "ja")
    #expect(devices.localizer(for: none, using: appLanguage).host == nil)
    #expect(devices.localizer(for: nil, using: appLanguage).language == "ja")
  }

  @Test func theAlertIsTitledByItsCodeUnlessTheCallerKeepsItsOwnElseByTheCallerElseGenerically() {
    let l = Localizer(language: "en")
    let dropped = DaemonError(code: "queued_message_discarded", message: "Dropped.")
    // A failure the daemon broadcast on its own takes the alert title of its code.
    #expect(l.hasShared("daemon.queued_message_discarded.alertTitle"))
    #expect(
      l.alertTitle(of: PresentedError(device: "Mac", title: nil, error: dropped))
        == l.shared("daemon.queued_message_discarded.alertTitle"))
    #expect(
      l.alertTitle(of: PresentedError(device: "Mac", title: nil, error: dropped))
        != l.shared("error.title"))
    // The code's title stands over the caller's, unless the caller keeps its own (a dialog's submit or confirmation).
    #expect(
      l.alertTitle(of: PresentedError(device: "Mac", title: "Could not send", error: dropped))
        == l.shared("daemon.queued_message_discarded.alertTitle"))
    #expect(
      l.alertTitle(of: PresentedError(device: "Mac", title: "Could not send", error: dropped, keepTitle: true))
        == "Could not send")
    // The variant the failure is worded under has its own title where the catalog gives one.
    let part = DaemonError(code: "draft_discarded", params: ["cleared": "part"], message: "Cleared.")
    #expect(l.hasShared("daemon.draft_discarded.part.alertTitle"))
    #expect(
      l.alertTitle(of: PresentedError(device: "Mac", title: nil, error: part))
        == l.shared("daemon.draft_discarded.part.alertTitle"))
    // A code with no title of its own takes the caller's.
    let other = DaemonError(code: "file_not_found", message: "x")
    #expect(l.alertTitle(of: PresentedError(device: "Mac", title: "Could not open", error: other)) == "Could not open")
    // A code with no alert title of its own is the generic one.
    #expect(!l.hasShared("daemon.file_not_found.alertTitle"))
    #expect(l.alertTitle(of: PresentedError(device: "Mac", title: nil, error: other)) == l.shared("error.title"))
  }

  @Test func aFailureHandsBackItsContentToCopy() {
    let error = DaemonError(code: "queued_message_discarded", message: "Dropped.")
    #expect(PresentedError(device: "Mac", title: nil, error: error).content == nil)
    #expect(
      PresentedError(device: "Mac", title: nil, error: error, content: "Check the logs").content == "Check the logs")
  }

  @Test func theAlertNamesTheSessionFirstAndHandsTheContentBackLastUnderItsLabel() throws {
    let l = Localizer(language: "en")
    let store = DeviceStore()
    let snapshot = ProtocolFixtures.snapshot(
      workspaces: [ProtocolFixtures.workspace(id: "c1", name: "Work")],
      projects: [ProtocolFixtures.project(id: "p1", workspace: "c1", name: "api")],
      sessions: [ProtocolFixtures.session(id: "s1", workspace: "c1", project: "p1", title: "Fix login")])
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
    let error = DaemonError(code: "queued_message_discarded", message: "Dropped.")
    let failure = PresentedError(device: "Mac", title: nil, error: error, content: "Check the logs", session: "s1")
    let lines = ErrorAlert.message(failure, hint: nil, store: store, l: l, issueURL: issueURL).components(
      separatedBy: "\n\n")
    #expect(
      lines == [
        l.shared("error.alertSession", l.isolated("Fix login")) + "\n"
          + l.shared("error.alertProject", l.isolated("api")),
        l.message(error), "Mac",
        l.shared("daemon.queued_message_discarded.detailLabel") + "\nCheck the logs",
      ])
    // A session the device no longer holds, or one with no title to show, is not named: no raw id.
    let gone = PresentedError(device: "Mac", title: nil, error: error, session: "s9")
    #expect(ErrorAlert.message(gone, hint: nil, store: store, l: l, issueURL: issueURL).hasPrefix(l.message(error)))
    let untitled = ProtocolFixtures.sessionUpserted(ProtocolFixtures.session(id: "s2", workspace: "c1", title: ""))
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(untitled.utf8)))
    let nameless = PresentedError(device: "Mac", title: nil, error: error, session: "s2")
    #expect(ErrorAlert.message(nameless, hint: nil, store: store, l: l, issueURL: issueURL).hasPrefix(l.message(error)))
  }

  @Test func theAlertShowsTheDraftItsSentenceSaysToCopyBelowIt() {
    let l = Localizer(language: "zh-Hans")
    let draft = "  first line\n\nsecond line \n"
    let error = DaemonError(code: "message_sent_with_draft", params: ["detail": draft], message: "Sent.")
    let failure = PresentedError(device: "Mac", title: nil, error: error, content: draft, session: "s1")
    #expect(l.alertTitle(of: failure) == l.shared("daemon.message_sent_with_draft.alertTitle"))
    // Copy takes the content alone, as the daemon gave it: no label, no sentence, its spaces and line breaks kept.
    #expect(failure.content == draft)
    let text = ErrorAlert.message(failure, hint: nil, store: nil, l: l, issueURL: issueURL)
    #expect(text.hasPrefix(l.shared("daemon.message_sent_with_draft")))
    #expect(text.hasSuffix(l.shared("daemon.message_sent_with_draft.detailLabel") + "\n" + draft))
  }

  @Test func theAlertLentToAnApplicationKeepsItsSentenceAndLeavesOutTheDraft() throws {
    let l = Localizer(language: "en")
    let draft = "my unsent words"
    let error = DaemonError(
      code: "message_sent_with_draft", params: ["agent": "Claude Code", "detail": draft], message: "Sent.")
    let failure = PresentedError(device: "Mac", title: nil, error: error, content: draft)
    let shown = ErrorAlert.message(failure, hint: nil, store: nil, l: l, issueURL: issueURL)
    let lent = try #require(
      ErrorAlert.redactedMessage(failure, hint: nil, store: nil, l: l, issueURL: issueURL))
    #expect(!lent.contains(draft))
    #expect(lent.components(separatedBy: "\n\n").first == shown.components(separatedBy: "\n\n").first)
    let plain = PresentedError(device: "Mac", title: nil, error: error)
    #expect(ErrorAlert.redactedMessage(plain, hint: nil, store: nil, l: l, issueURL: issueURL) == nil)
  }

  @Test func theAlertSaysAFailureItHasNoWordsForAsTheDesktopDoesWithTheDaemonsTextLast() {
    let l = Localizer(language: "en")
    let error = DaemonError(code: "a_future_code", message: "A newer daemon's words.")
    let failure = PresentedError(device: "Mac", title: nil, error: error)
    let reportLabel = l.shared("error.issue.report")
    let guidance = l.shared("error.unexpected.prefilledReportGuidance", named: ["report": reportLabel])
    // An unexpected failure: its generic sentence, the guidance to report it with the alert's Report issue button, the
    // device, then the daemon's text. A sign-in hint stands only in for the advice to log in.
    #expect(
      ErrorAlert.message(failure, hint: "Hint.", store: nil, l: l, issueURL: issueURL)
        == [l.shared("error.unexpected.summary"), guidance, "Mac", error.message].joined(separator: "\n\n"))
    #expect(l.alertTitle(of: failure) == l.shared("error.unexpected.title"))
    // Report issue opens the Issue page prefilled with the failure.
    let prefilled = l.issueReportURL(error, info: info(issueURL), device: nil)?.absoluteString ?? ""
    #expect(prefilled.hasPrefix(issueURL + "?"))
    let query = URLComponents(string: prefilled)?.queryItems
    #expect(query?.first(where: { $0.name == "title" })?.value?.contains(error.code) == true)
    #expect(query?.first(where: { $0.name == "body" }) != nil)
    // An address that cannot be opened as a link is named for the person to open, with no button.
    let manual = l.shared("error.unexpected.manualReportGuidance", l.isolated("example.com/issues"))
    #expect(
      l.alertText(error, issueURL: "example.com/issues")
        == [l.shared("error.unexpected.summary"), manual, error.message].joined(separator: "\n\n"))
    #expect(l.issueReportURL(error, info: info("example.com/issues"), device: nil) == nil)
    // A caller's title still names what failed.
    #expect(l.alertTitle(of: PresentedError(device: "Mac", title: "Could not send", error: error)) == "Could not send")
    // A cause the system's text names gets its remedy instead, under the generic title.
    let full = DaemonError(code: "internal_error", message: "No space left on device (os error 28)")
    let fullFailure = PresentedError(device: "Mac", title: nil, error: full)
    #expect(
      ErrorAlert.message(fullFailure, hint: nil, store: nil, l: l, issueURL: issueURL)
        == [l.shared("error.systemFailure.diskSpace"), l.shared("error.recovery.diskSpace"), "Mac", full.message]
        .joined(separator: "\n\n"))
    #expect(l.alertTitle(of: fullFailure) == l.shared("error.title"))
    #expect(l.issueReportURL(full, info: info(issueURL), device: nil) == nil)
    let denied = DaemonError(code: "a_future_code", params: ["errno": "13"], message: "denied")
    #expect(
      l.alertText(denied, issueURL: issueURL)
        == [l.shared("error.systemFailure.access"), l.shared("error.recovery.access"), denied.message]
        .joined(separator: "\n\n"))
    // A failure the app words adds its remedy and no English text.
    let worded = DaemonError(code: "agent_order_invalid", message: "x")
    #expect(
      l.alertText(worded, issueURL: issueURL)
        == [l.message(worded), l.recoveryText("addedAgents", error: worded)!, l.app("accounts.configureOnHost")].joined(
          separator: "\n\n"))
    #expect(l.issueReportURL(worded, info: info(issueURL), device: nil) == nil)
    #expect(l.alertTitle(of: PresentedError(device: "Mac", title: nil, error: worded)) == l.shared("error.title"))
  }

  @Test func onlyAWebLinkWithAHostIsOpenedForAReport() {
    let l = Localizer(language: "en")
    let unexpected = DaemonError(code: "a_future_code", message: "Newer words.")
    #expect(l.issueReportURL(unexpected, info: info("https://example.com/issues/new"), device: nil) != nil)
    #expect(l.issueReportURL(unexpected, info: info("http://example.com"), device: nil) != nil)
    for address in ["https://", "http:///issues", "example.com/issues", "mailto:someone@example.com", ""] {
      #expect(l.issueReportURL(unexpected, info: info(address), device: nil) == nil, "\(address)")
    }
    // An alert of several failures offers the report where one of them is unexpected.
    let worded = DaemonError(code: "file_not_found", message: "gone")
    #expect(l.issueReportURL([worded], info: info(issueURL), device: nil) == nil)
    #expect(l.issueReportURL([worded, unexpected], info: info(issueURL), device: nil) != nil)
  }
}
