import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func notice(_ code: String, at: Int, _ params: [String: String] = [:], message: String = "English")
  -> F.Fields
{
  ["code": code, "params": params, "message": message, "at": at]
}

private func event(_ frame: F.Fields) throws -> ControlOutput.Event {
  try JSONDecoder().decode(ControlOutput.Event.self, from: Data(F.frame(frame).utf8))
}

/// Words every failure by its code; the app words a failure when the shared table, which has `known`, holds one of its
/// keys.
private func words(known: Set<String>) -> StandingNoticeText.Words {
  StandingNoticeText.Words(
    failure: { error in "failure:\(error.code)" }, summary: { error in "summary:\(error.code)" },
    words: { error in DaemonWording.keys(error, record: nil).contains(where: known.contains) })
}

@MainActor
@Suite struct StandingNoticesTests {
  @Test func theBannerShowsTheRecordsNoticesLessThoseDismissedHere() throws {
    let record = try session(
      "s1", status: "working",
      ["standing_notices": [notice("hooks_not_received", at: 1), notice("conversation_id_unknown", at: 2)]])
    let standing = StandingNotices()
    #expect(standing.shown(record).map(\.code) == ["hooks_not_received", "conversation_id_unknown"])

    standing.dismiss(try #require(record.standingNotices?.last), of: "s1")
    #expect(standing.shown(record).map(\.code) == ["hooks_not_received"])
  }

  @Test func aNoticeRaisedAgainShowsThoughTheEarlierOneWasDismissed() throws {
    let standing = StandingNotices()
    let first = try session("s1", status: "working", ["standing_notices": [notice("hooks_not_received", at: 1)]])
    standing.dismiss(try #require(first.standingNotices?.first), of: "s1")
    #expect(standing.shown(first).isEmpty)

    let again = try session("s1", status: "working", ["standing_notices": [notice("hooks_not_received", at: 5)]])
    #expect(standing.shown(again).map(\.at) == [5])
  }

  @Test func aDismissalIsOfOneSessionsNoticeAndGoesWithTheSession() throws {
    let standing = StandingNotices()
    let one = try session("s1", status: "working", ["standing_notices": [notice("hooks_not_received", at: 1)]])
    let two = try session("s2", status: "working", ["standing_notices": [notice("hooks_not_received", at: 1)]])
    standing.dismiss(try #require(one.standingNotices?.first), of: "s1")
    #expect(standing.shown(one).isEmpty)
    #expect(standing.shown(two).count == 1)

    standing.forget(session: "s1")
    #expect(standing.shown(one).count == 1)
  }

  @Test func anArchivedSessionOrOneWithoutNoticesShowsNone() throws {
    let standing = StandingNotices()
    let archived = try session("s1", status: "archived", ["standing_notices": [notice("hooks_not_received", at: 1)]])
    #expect(standing.shown(archived).isEmpty)
    #expect(standing.shown(try session("s2", status: "interrupted")).isEmpty)
  }

  @Test func aStandingNoticeEventStaysOutOfTheComposerAPlainOneGoesIn() throws {
    let link = ScriptedLink(deviceID: "d") { _ in }
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter())
    // A session that shows the composer: one that shows none tells a plain notice as a toast instead.
    let snapshot = F.snapshot(
      sessions: [F.session(id: "s1", console: "c1", title: "A", status: "idle")], messageQueues: [])
    client.store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
    let terminals = DeviceTerminals(client: client)
    terminals.handle(
      try event([
        "type": "session_notice", "session": "s1", "code": "hooks_not_received", "params": [String: String](),
        "message": "m", "standing": true,
      ]))
    #expect(terminals.composer("s1").notices.isEmpty)

    terminals.handle(
      try event([
        "type": "session_notice", "session": "s1", "code": "message_held", "params": [String: String](),
        "message": "m",
      ]))
    #expect(terminals.composer("s1").notices.map(\.code) == ["message_held"])
  }

  @Test func aDeletedSessionsDismissalsAreForgotten() throws {
    let link = ScriptedLink(deviceID: "d") { _ in }
    let terminals = DeviceTerminals(client: DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter()))
    let record = try session("s1", status: "working", ["standing_notices": [notice("hooks_not_received", at: 1)]])
    terminals.standingNotices.dismiss(try #require(record.standingNotices?.first), of: "s1")
    terminals.handle(try event(["type": "session_deleted", "session": "s1"]))
    #expect(terminals.standingNotices.shown(record).count == 1)
  }
}

@Suite struct StandingNoticeTextTests {
  private static let known: Set<String> = ["daemon.hooks_not_received", "provider.p.hooks_off.summary"]

  private func standing(_ code: String, _ params: [String: String] = [:], message: String = "English") throws
    -> ControlOutput.StandingNotice
  {
    try decoded(notice(code, at: 1, params, message: message))
  }

  @Test func aNoticeIsWordedAsTheDaemonFailureItCarries() throws {
    let text = StandingNoticeText.sentence(
      try standing("hooks_not_received", ["account": "Default"]), words(known: Self.known))
    #expect(text == "failure:hooks_not_received")
  }

  @Test func onlyACodeTheSharedTableHoldsIsWorded() throws {
    let words = words(known: Self.known)
    #expect(StandingNoticeText.isWorded(try standing("hooks_not_received"), words))
    // A provider's own code is its own key, its summary included.
    #expect(StandingNoticeText.isWorded(try standing("provider.p.hooks_off"), words))
    #expect(!StandingNoticeText.isWorded(try standing("agent_own_notice"), words))
  }

  @Test func theBannersLineIsTheSummaryTheArrivalTheWholeSentence() throws {
    let words = words(known: Self.known)
    let hooks = try standing("hooks_not_received")
    #expect(StandingNoticeText.summary(hooks, words) == "summary:hooks_not_received")
    #expect(StandingNoticeText.sentence(hooks, words) == "failure:hooks_not_received")
    // A code with no words here is the daemon's English text either way, never a sentence of the app's.
    let unknown = try standing("agent_own_notice", message: "The agent's own words.")
    #expect(StandingNoticeText.sentence(unknown, words) == "The agent's own words.")
    #expect(StandingNoticeText.summary(unknown, words) == "The agent's own words.")
  }

  @Test func aLoneNoticeOffersItsListOnlyWhereItsEntryHoldsMoreThanTheSummary() throws {
    let words = words(known: Self.known.union(["daemon.launch_retried_plain"]))
    let hooks = try standing("hooks_not_received")
    let none = StandingNoticeParts(hooks, record: { records[$0] }, has: { _ in false }, sentenceArguments: [])
    let remedy = StandingNoticeParts(
      hooks, record: { records[$0] }, has: { $0 == "daemon.hooks_not_received.recovery" }, sentenceArguments: [])
    #expect(none.isEmpty)
    #expect(!remedy.isEmpty)
    // A nested failure shown apart, or only its details, is more than the summary too.
    let handoff = try standing("handoff_move_failed", ["reason_code": "config_dir_unreachable", "path": "/a"])
    let nested = StandingNoticeParts(handoff, record: { records[$0] }, has: { _ in false }, sentenceArguments: [])
    #expect(nested.remedy == nil && nested.nested != nil && nested.nestedDetails == nil)
    #expect(!nested.isEmpty)
    let nestedDetails = StandingNoticeParts(
      handoff, record: { records[$0] }, has: { $0 == "daemon.config_dir_unreachable.details" },
      sentenceArguments: ["reason"])
    #expect(nestedDetails.remedy == nil && nestedDetails.nested == nil && nestedDetails.nestedDetails != nil)
    #expect(!nestedDetails.isEmpty)
    #expect(!StandingNoticeText.offersList([hooks], words, parts: { _ in none }))
    #expect(StandingNoticeText.offersList([hooks], words, parts: { _ in remedy }))
    // The notice's own details are more than its summary.
    let retried = try standing("launch_retried_plain", ["detail": "exit 1"])
    #expect(StandingNoticeText.offersList([retried], words, parts: { _ in none }))
    // A code with no words here is its text alone, whatever it carries.
    let unknown = try standing("agent_own_notice", ["detail": "exit 1"])
    #expect(!StandingNoticeText.offersList([unknown], words, parts: { _ in remedy }))
    // The daemon's text of a nested cause the app has no words for is more than the summary, which says it generically.
    #expect(StandingNoticeText.offersList([hooks], words, parts: { _ in none }, unworded: { _ in "English" }))
    #expect(!StandingNoticeText.offersList([unknown], words, parts: { _ in none }, unworded: { _ in "English" }))
    // Several notices always offer All notices; none, nothing.
    #expect(StandingNoticeText.offersList([unknown, hooks], words, parts: { _ in none }))
    #expect(!StandingNoticeText.offersList([], words, parts: { _ in remedy }))
  }

  @Test func theDetailsAreTheDetailParamWhenItHasText() throws {
    #expect(StandingNoticeText.details(try standing("launch_retried_plain", ["detail": "  exit 1\n"])) == "exit 1")
    #expect(StandingNoticeText.details(try standing("launch_retried_plain", ["detail": " "])) == nil)
    #expect(StandingNoticeText.details(try standing("launch_retried_plain")) == nil)
  }
}

/// The records the parts tests word with, as the generator writes them from `codes.ts`.
private let records: [String: DaemonCodeRecord] = [
  "hooks_not_received": DaemonCodeRecord(recoveryLine: true),
  "launch_enhancements_unavailable": DaemonCodeRecord(nested: true, failureAndRemedy: true),
  "handoff_move_failed": DaemonCodeRecord(nested: true),
  "config_dir_unreachable": DaemonCodeRecord(recoveryLine: true),
]

@Suite struct StandingNoticePartsTests {
  private func standing(_ code: String, _ params: [String: String] = [:]) throws -> ControlOutput.StandingNotice {
    try decoded(notice(code, at: 1, params))
  }

  private func parts(
    _ notice: ControlOutput.StandingNotice, has: @escaping (String) -> Bool, sentenceArguments: [String] = ["agent"]
  ) -> StandingNoticeParts {
    StandingNoticeParts(notice, record: { records[$0] }, has: has, sentenceArguments: sentenceArguments)
  }

  @Test func theCodesOwnRemedyLineIsShownWhereItsRecordHasOneAndTheTableWordsIt() throws {
    let hooks = try standing("hooks_not_received", ["agent": "Claude Code"])
    let shown = parts(hooks, has: { $0 == "daemon.hooks_not_received.recovery" })
    #expect(shown.remedy?.key == "daemon.hooks_not_received.recovery")
    #expect(shown.remedy?.failure == StandingNoticeText.failure(hooks))
    #expect(shown.nested == nil)
    #expect(shown.nestedDetails == nil)
    // A key the table has but the record does not name as a remedy line is not one.
    let other = try standing("conversation_id_unknown")
    #expect(parts(other, has: { _ in true }).remedy == nil)
  }

  @Test func aNestedFailuresRemedyStandsForTheCodesOnlyWhereItsRecordSaysSo() throws {
    let params = ["reason_code": "config_dir_unreachable", "reason": "gone", "path": "/a"]
    let has: (String) -> Bool = { $0 == "daemon.config_dir_unreachable.recovery" }
    let launch = try standing("launch_enhancements_unavailable", params)
    // The sentence carries the failure as its `reason`, so it is not said again; its remedy is.
    let carried = parts(launch, has: has, sentenceArguments: ["agent", "reason"])
    #expect(carried.nested == nil)
    #expect(carried.remedy?.key == "daemon.config_dir_unreachable.recovery")
    // Filled from the nested failure, whose code's record shapes its values.
    #expect(carried.remedy?.failure.code == "config_dir_unreachable")
    #expect(carried.remedy?.failure.params == params)
    let apart = parts(launch, has: has)
    #expect(apart.nested == DaemonError(code: "config_dir_unreachable", params: params, message: "gone"))
    // `nested: "failure"` shows the failure but not its remedy, which would say to retry finished work.
    let handoff = try standing("handoff_move_failed", params)
    #expect(parts(handoff, has: has).remedy == nil)
  }

  @Test func aNestedShellTimeoutShowsItsRemedyAndTheCommandThatDidNotFinish() throws {
    let params = [
      "agent": "Codex", "reason_code": "shell_environment_timeout", "shell": "/bin/zsh", "command": "env -0",
      "timeout": "10s",
    ]
    let launch = try standing("launch_enhancements_unavailable", params)
    let shown = parts(launch, has: { _ in false }, sentenceArguments: ["agent", "reason"])
    #expect(shown.remedy?.key == "daemon.shell_environment_timeout.recovery")
    #expect(shown.nestedDetails?.key == "daemon.shell_environment_timeout.command")
    #expect(shown.nestedDetails?.failure.params == ["command": "/bin/zsh -l -i -c 'env -0'", "timeout": "10s"])
  }

  @Test func aNestedFailuresFurtherExplanationIsItsDetails() throws {
    let params = ["reason_code": "config_dir_unreachable", "path": "/a"]
    let launch = try standing("launch_enhancements_unavailable", params)
    let shown = parts(launch, has: { $0 == "daemon.config_dir_unreachable.details" })
    #expect(shown.nestedDetails?.key == "daemon.config_dir_unreachable.details")
    #expect(shown.nestedDetails?.failure.code == "config_dir_unreachable")
  }
}
