import Foundation
import OctoboardClient
import OctoboardProtocol
import Testing

@testable import Octoboard
@testable import OctoboardFeatures

/// The isolates `Localizer.isolated` wraps a value in, left out to compare with a sentence as read.
private func plain(_ text: String) -> String { String(text.filter { $0 != "\u{2068}" && $0 != "\u{2069}" }) }

/// A scheduled task run's words: a script's timeout in the unit that holds it, and the notification of a run's
/// outcome, titled by the outcome and naming the task with its detail.
@MainActor
@Suite struct ScheduledRunWordingTests {
  private let english = Localizer(daemonLanguage: "en")

  @Test func aTimedOutScriptIsWordedWithItsTimeoutInTheLargestWholeUnit() {
    let failure = DaemonError(code: "script_timed_out", params: ["timeout_seconds": "600"], message: "timed out")
    let message = plain(english.message(failure))
    #expect(message.contains("10 minutes"))
    #expect(message != "timed out")
    #expect(english.timeoutWords(5400) == "90 minutes")
    #expect(english.timeoutWords(7200) == "2 hours")
  }

  @Test func aCatchUpWindowIsWordedInHoursUpToADayAndInWholeDaysAboveIt() {
    let english = english
    #expect(
      [1, 6, 12, 24, 72, 168].map { plain(english.catchUpWindowWords($0)) }
        == ["1 hour", "6 hours", "12 hours", "24 hours", "3 days", "7 days"])
    // Above a day, only a whole number of days is worded in days.
    #expect(plain(english.catchUpWindowWords(48)) == "2 days")
    #expect(plain(english.catchUpWindowWords(36)) == "36 hours")
    #expect(plain(english.catchUpWindowWords(25)) == "25 hours")
  }

  @Test func aCatchUpWindowIsWordedWithTheLanguagesOwnNumberForms() {
    let german = Localizer(daemonLanguage: "de")
    #expect(plain(german.catchUpWindowWords(1)) == "1 Stunde")
    #expect(plain(german.catchUpWindowWords(6)) == "6 Stunden")
    #expect(plain(german.catchUpWindowWords(72)) == "3 Tage")
    // Russian's plural forms differ with the count: one, few and many.
    let russian = Localizer(daemonLanguage: "ru")
    #expect(plain(russian.catchUpWindowWords(1)) == "1 час")
    #expect(plain(russian.catchUpWindowWords(24)) == "24 часа")
    #expect(plain(russian.catchUpWindowWords(12)) == "12 часов")
    #expect(plain(russian.catchUpWindowWords(72)) == "3 дня")
    #expect(plain(russian.catchUpWindowWords(168)) == "7 дней")
    #expect(plain(russian.catchUpWindowWords(36)) == "36 часов")
  }

  @Test func theNoCatchUpWindowIsWordedOffInTheLanguageShown() {
    #expect(english.shared("scheduledTasks.form.catchUp.off") == "Off")
    #expect(Localizer(daemonLanguage: "de").shared("scheduledTasks.form.catchUp.off") != "Off")
  }

  @Test func aRunsNotificationNamesTheTaskWithItsDetailElseTheOutcome() {
    func notice(_ outcome: RunNotice.Outcome, name: String?) -> RunNotice {
      RunNotice(deviceID: "d", deviceName: "Mac", taskID: "t", taskName: name, outcome: outcome, language: "en")
    }
    let started = SystemNotifications.words(notice(.started(session: "Nightly"), name: "Backup"), english)
    #expect(started.title == english.shared("scheduledTasks.notification.startedTitle"))
    #expect(plain(started.body) == "Backup: Nightly")
    let notMet = SystemNotifications.words(notice(.conditionNotMet, name: "Backup"), english)
    #expect(notMet.title == english.shared("scheduledTasks.notification.conditionNotMetTitle"))
    #expect(plain(notMet.body) == "Backup")
    let unnamed = SystemNotifications.words(notice(.conditionNotMet, name: nil), english)
    #expect(unnamed.body == english.shared("scheduledTasks.runs.conditionNotMet"))
    let failed = SystemNotifications.words(
      notice(.failed(DaemonError(code: "script_could_not_start", message: "no such file")), name: nil), english)
    #expect(failed.title == english.shared("scheduledTasks.notification.failedTitle"))
    #expect(failed.body == english.message(DaemonError(code: "script_could_not_start", message: "no such file")))
  }
}
