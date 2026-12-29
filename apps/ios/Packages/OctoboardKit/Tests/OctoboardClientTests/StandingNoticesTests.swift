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

extension BannerItem {
  /// The notice of the item; nil for a waiting message.
  fileprivate var notice: ControlOutput.StandingNotice? { if case .notice(let notice) = self { notice } else { nil } }
}

@MainActor
@Suite struct StandingNoticesTests {
  @Test func theBannerShowsTheRecordsNoticesLessThoseDismissedHere() throws {
    let record = try session(
      "s1", status: "working",
      ["standing_notices": [notice("hooks_not_received", at: 1), notice("conversation_id_unknown", at: 2)]])
    let standing = StandingNotices()
    #expect(standing.shown(record).map(\.notice?.code) == ["conversation_id_unknown", "hooks_not_received"])

    standing.dismiss([.notice(try #require(record.standingNotices?.last))], of: "s1")
    #expect(standing.shown(record).map(\.notice?.code) == ["hooks_not_received"])
  }

  @Test func theNoticeOfAWaitingMessageGivesWayToADaemonThatTellsOfTheMessage() throws {
    let record = try session(
      "s1", status: "working",
      ["standing_notices": [notice("message_waits_on_input", at: 1), notice("hooks_not_received", at: 2)]])
    let standing = StandingNotices()
    #expect(standing.shown(record, waitsTold: true).map(\.notice?.code) == ["hooks_not_received"])
    // A daemon that predates that has only the notice to tell of it.
    #expect(standing.shown(record).map(\.notice?.code) == ["hooks_not_received", "message_waits_on_input"])
  }

  @Test func severalNoticesAreDismissedTogetherAndALaterOneShows() throws {
    let standing = StandingNotices()
    let two = [notice("hooks_not_received", at: 1), notice("conversation_id_unknown", at: 2)]
    let before = try session("s1", status: "working", ["standing_notices": two])
    standing.dismiss(standing.shown(before), of: "s1")
    #expect(standing.shown(before).isEmpty)

    let after = try session(
      "s1", status: "working", ["standing_notices": two + [notice("agent_models_unmatched", at: 3)]])
    #expect(standing.shown(after).map(\.notice?.code) == ["agent_models_unmatched"])
  }

  /// The queue's message `id`, waiting on the input box at `place`.
  private func waiting(_ id: String, _ reason: String = "behind", place: Int) throws -> WaitingMessage {
    let message: ControlOutput.QueuedMessage = try decoded(
      F.queuedMessage(id: id, text: id, ["state": "sending", "wait": F.boxWait(reason, place: place)]))
    return .queued(message, wait: try #require(message.wait))
  }

  private func held(_ id: String, _ reason: String = "behind", place: Int) throws -> WaitingMessage {
    .held(try decoded(F.heldMessage(id: id, text: id, wait: F.boxWait(reason, place: place))))
  }

  @Test func theItemInTheOneThatLeftsPlaceIsTheNextThatStayedHoweverManyWentWithIt() {
    func key(_ id: String) -> BannerItemKey { .held(session: "s1", message: id) }
    func next(_ gone: String, _ old: [String], _ new: [String]) -> BannerItemKey? {
      BannerItemKey.inPlace(of: key(gone), from: old.map(key), to: new.map(key))
    }
    #expect(next("a", ["a", "b", "c"], ["b", "c"]) == key("b"))
    #expect(next("b", ["a", "b", "c", "d"], ["c", "d"]) == key("c"))
    #expect(next("c", ["a", "b", "c"], ["a", "b"]) == key("b"))
    #expect(next("a", ["a", "b"], ["new", "b"]) == key("b"))
    #expect(next("a", ["a"], ["new"]) == key("new"))
    #expect(next("a", ["a"], []) == nil)
  }

  @Test func theWaitingMessagesComeBeforeTheNoticesAndSayWhetherOthersGoFirst() throws {
    let standing = StandingNotices()
    let record = try session("s1", status: "working", ["standing_notices": [notice("hooks_not_received", at: 1)]])
    let waits = [
      try waiting("q1", "sending", place: 0), try held("l:1", "text", place: 1), try waiting("q2", place: 2),
    ]
    let hooks = BannerItem.notice(try #require(record.standingNotices?.first))
    #expect(
      standing.shown(record, waiting: waits, waitsTold: true) == [
        .wait(waits[0], sendsOthers: false), .wait(waits[1], sendsOthers: false), .wait(waits[2], sendsOthers: true),
        hooks,
      ])
    // One dismissed goes on waiting, and a later one's Send now still sends it.
    standing.dismiss([.wait(waits[1], sendsOthers: false)], of: "s1")
    #expect(
      standing.shown(record, waiting: waits, waitsTold: true) == [
        .wait(waits[0], sendsOthers: false), .wait(waits[2], sendsOthers: true), hooks,
      ])
  }

  @Test func aDismissedWaitStaysDismissedAsItsPlaceReasonOrTimeChange() throws {
    let standing = StandingNotices()
    let record = try session("s1", status: "working")
    standing.dismiss([.wait(try waiting("q1", place: 1), sendsOthers: true)], of: "s1")
    #expect(standing.shown(record, waiting: [try waiting("q1", "text", place: 0)]).isEmpty)
    // A message on no queue is told apart from the queue's.
    #expect(standing.shown(record, waiting: [try held("q1", "text", place: 0)]).count == 1)
  }

  @Test func aQueuedMessageSentAgainThatWaitsAgainIsANewItem() throws {
    let link = ScriptedLink(deviceID: "d") { _ in }
    let terminals = DeviceTerminals(client: DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter()))
    let record = try session("s1", status: "working")
    let waits = [try waiting("q1", "text", place: 0)]
    let sending = F.queuedMessage(id: "q1", text: "q1", ["state": "sending"])
    let back = F.queuedMessage(id: "q1", text: "q1")
    func tell(_ queue: [F.Fields], snapshot: Bool) throws {
      let frame =
        snapshot
        ? F.snapshot(messageQueues: [F.messageQueue(session: "s1", messages: queue)])
        : F.sessionMessageQueue(session: "s1", messages: queue)
      terminals.handle(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(frame.utf8)))
    }
    for snapshot in [false, true] {
      let shown = terminals.standingNotices.shown(record, waiting: waits)
      #expect(terminals.standingNoticeArrivals.arrival(session: "s1", shown: shown, reachable: true)?.waits == true)
      terminals.standingNotices.dismiss(shown, of: "s1")
      // Still delivery's, whatever its wait.
      try tell([sending], snapshot: snapshot)
      #expect(terminals.standingNotices.shown(record, waiting: waits).isEmpty)
      try tell([back], snapshot: snapshot)
      #expect(terminals.standingNotices.shown(record, waiting: waits).count == 1)
    }
    // Another session's queue ends no wait of this one.
    let shown = terminals.standingNotices.shown(record, waiting: waits)
    terminals.standingNotices.dismiss(shown, of: "s1")
    terminals.handle(try event(["type": "session_message_queue", "session": "s2", "messages": [F.Fields]()]))
    #expect(terminals.standingNotices.shown(record, waiting: waits).isEmpty)
  }

  @Test func aNoticeRaisedAgainShowsThoughTheEarlierOneWasDismissed() throws {
    let standing = StandingNotices()
    let first = try session("s1", status: "working", ["standing_notices": [notice("hooks_not_received", at: 1)]])
    standing.dismiss([.notice(try #require(first.standingNotices?.first))], of: "s1")
    #expect(standing.shown(first).isEmpty)

    let again = try session("s1", status: "working", ["standing_notices": [notice("hooks_not_received", at: 5)]])
    #expect(standing.shown(again).map(\.notice?.at) == [5])
  }

  @Test func aDismissalIsOfOneSessionsNoticeAndGoesWithTheSession() throws {
    let standing = StandingNotices()
    let one = try session("s1", status: "working", ["standing_notices": [notice("hooks_not_received", at: 1)]])
    let two = try session("s2", status: "working", ["standing_notices": [notice("hooks_not_received", at: 1)]])
    standing.dismiss([.notice(try #require(one.standingNotices?.first))], of: "s1")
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
      sessions: [F.session(id: "s1", workspace: "c1", title: "A", status: "idle")], messageQueues: [])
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

  @Test func theBannerDismissesWarningsAndWaitsWithoutChangingTheDraftOrAnotherSession() async throws {
    let link = ScriptedLink(deviceID: "d") { _ in }
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter())
    let standing = notice(
      "account_switched_automatically", at: 1,
      ["session": "s1", "agent": "Claude Code", "from": "Work", "account": "Default"])
    let snapshot = F.snapshot(
      sessions: [
        F.session(id: "s1", workspace: "c1", title: "A", ["standing_notices": [standing]]),
        F.session(id: "s2", workspace: "c1", title: "B"),
      ], messageQueues: [])
    client.store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
    let terminals = DeviceTerminals(client: client)
    let banner = terminals.standingNotices
    let first = try #require(client.store.sessions["s1"])
    let other = try #require(client.store.sessions["s2"])
    let composer = try #require(terminals.inputComposer(first.id))
    let otherComposer = try #require(terminals.inputComposer(other.id))
    let wait = try waiting("q1", "text", place: 0)
    let error = DaemonError(
      code: "session_waiting_for_user", params: ["session": first.id], message: "The session is waiting.")
    func tell(_ session: String, _ error: DaemonError) throws {
      terminals.handle(
        try event([
          "type": "session_notice", "session": session, "code": error.code, "params": error.params,
          "message": error.message,
        ]))
    }
    let warning = DaemonError(
      code: "message_not_delivered", params: ["agent": "Claude Code", "detail": "A message could not be delivered."],
      message: "Claude Code did not confirm taking the message.")
    composer.draft = "Keep this draft"
    try tell(first.id, error)
    await composer.send(request: { _ throws(RequestError) in throw .daemon(error) })
    try tell(first.id, warning)
    try tell(other.id, warning)

    let shown = banner.shown(first, waiting: [wait], composer: composer)
    #expect(shown.first == .wait(wait, sendsOthers: false))
    #expect(
      shown.compactMap(\.notice?.code) == [
        "session_waiting_for_user", "message_not_delivered", "account_switched_automatically",
      ])
    banner.dismiss(shown, of: first.id, composer: composer)
    #expect(banner.shown(first, waiting: [wait], composer: composer).isEmpty)
    #expect(composer.draft == "Keep this draft")
    #expect(banner.shown(other, composer: otherComposer).compactMap(\.notice?.code) == [warning.code])

    try tell(first.id, warning)
    #expect(banner.shown(first, waiting: [wait], composer: composer).compactMap(\.notice?.code) == [warning.code])
    terminals.handle(
      try event(["type": "session_notice_withdrawn", "session": first.id, "code": warning.code]))
    #expect(banner.shown(first, waiting: [wait], composer: composer).isEmpty)
    #expect(banner.shown(other, composer: otherComposer).compactMap(\.notice?.code) == [warning.code])
  }

  @Test func aLoneComposerWarningAndAnAccountSwitchOfferDetailsWithOnlyASummary() throws {
    let switchCode = "account_switched_automatically"
    let composer = SessionComposer(session: "s1")
    composer.noticed(
      .init(
        session: "s1", code: "message_not_sent", params: ["agent": "Claude Code"],
        message: "Claude Code did not send a message the app wrote into this session."))
    let banner = StandingNotices()
    let record = try session("s1", status: "working")
    let switched = try session(
      "s1", status: "working",
      [
        "standing_notices": [
          notice(
            switchCode, at: 1, ["session": "s1", "agent": "Claude Code", "from": "Work", "account": "Default"])
        ]
      ])
    let wording = words(known: ["daemon.message_not_sent", "daemon.account_switched_automatically"])
    for items in [banner.shown(record, composer: composer), banner.shown(switched)] {
      let entry = try #require(items.first?.notice)
      #expect(items.count == 1)
      #expect(StandingNoticeText.details(entry) == nil)
      let parts = StandingNoticeParts(entry, record: { _ in nil }, has: { _ in false }, sentenceArguments: [])
      #expect(parts.isEmpty)
      #expect(StandingNoticeText.offersList(items, wording, parts: { _ in parts }))
    }
  }

  @Test(arguments: [true, false])
  func aSendFailureAndItsBroadcastAreAnnouncedOnceUntilASecondAttempt(broadcastFirst: Bool) async throws {
    let record = try session("s1", status: "working")
    let composer = SessionComposer(session: record.id)
    let banner = StandingNotices()
    let arrivals = StandingNoticeArrivals()
    let code = "message_not_written"
    let reason = "the message's images are gone"
    let params = ["agent": "Claude Code", "detail": reason]
    let error = DaemonError(
      code: code, params: params, message: "the message could not be written, so it was not sent: \(reason)")
    let broadcast = ControlOutput.Event.SessionNotice(
      session: record.id, code: code, params: params,
      message: "A message Octoboard queued for this session could not be written, so it was not sent: \(reason). "
        + "Later messages are still sent.")
    func shown() -> [BannerItem] { banner.shown(record, composer: composer) }
    func arrival() -> StandingNoticeArrivals.News? {
      arrivals.arrival(session: record.id, shown: shown(), reachable: true)
    }

    arrivals.appeared(session: record.id, shown: shown())
    composer.draft = "First attempt"
    await composer.send(
      request: { _ throws(RequestError) in
        if broadcastFirst {
          composer.noticed(broadcast)
          #expect(arrival()?.notice?.code == code)
        }
        throw .daemon(error)
      })
    if broadcastFirst {
      #expect(arrival() == nil)
    } else {
      #expect(arrival()?.notice?.code == code)
      composer.noticed(broadcast)
      #expect(arrival() == nil)
    }
    #expect(shown().compactMap(\.notice?.code) == [code])

    // The editor clears the refusal after an edit, leaving the matching broadcast visible.
    composer.type("Second attempt")
    composer.clearRefusal()
    #expect(shown().compactMap(\.notice?.code) == [code])
    #expect(arrival() == nil)

    // A new attempt can be heard even if the words of the failure have stayed the same.
    await composer.send(request: { _ throws(RequestError) in throw .daemon(error) })
    #expect(arrival()?.notice?.code == code)
    #expect(arrival() == nil)
  }

  @Test func aDeletedSessionsDismissalsAreForgotten() throws {
    let link = ScriptedLink(deviceID: "d") { _ in }
    let terminals = DeviceTerminals(client: DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter()))
    let record = try session("s1", status: "working", ["standing_notices": [notice("hooks_not_received", at: 1)]])
    terminals.standingNotices.dismiss([.notice(try #require(record.standingNotices?.first))], of: "s1")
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
    #expect(!StandingNoticeText.offersList([.notice(hooks)], words, parts: { _ in none }))
    #expect(StandingNoticeText.offersList([.notice(hooks)], words, parts: { _ in remedy }))
    // The notice's own details are more than its summary.
    let retried = try standing("launch_retried_plain", ["detail": "exit 1"])
    #expect(StandingNoticeText.offersList([.notice(retried)], words, parts: { _ in none }))
    // A code with no words here is its text alone, whatever it carries.
    let unknown = try standing("agent_own_notice", ["detail": "exit 1"])
    #expect(!StandingNoticeText.offersList([.notice(unknown)], words, parts: { _ in remedy }))
    // The daemon's text of a nested cause the app has no words for is more than the summary, which says it generically.
    #expect(StandingNoticeText.offersList([.notice(hooks)], words, parts: { _ in none }, unworded: { _ in "English" }))
    #expect(
      !StandingNoticeText.offersList([.notice(unknown)], words, parts: { _ in none }, unworded: { _ in "English" }))
    // Several items always offer All; none, nothing.
    #expect(StandingNoticeText.offersList([.notice(unknown), .notice(hooks)], words, parts: { _ in none }))
    #expect(!StandingNoticeText.offersList([], words, parts: { _ in remedy }))
  }

  @Test func skippedItemsSurviveTheSessionRecordAndOpenDetailsOnlyWhenWordedAndNonempty() throws {
    let fields = notice("items_skipped", at: 1, ["agent": "Codex"])
    let items = [
      ["name": "commit", "kind": "skill", "reason": "name_repeated"],
      ["name": "commit", "kind": "future_kind", "reason": "future_reason", "detail": "Denied"],
    ]
    let record = try session("s1", status: "working", ["standing_notices": [F.merged(fields, ["skipped": items])]])
    var entry = try #require(record.standingNotices?.first)
    #expect(
      entry.skipped == [
        .init(kind: .skill, name: "commit", reason: .nameRepeated),
        .init(
          kind: .unrecognized("future_kind"), name: "commit", reason: .unrecognized("future_reason"), detail: "Denied"),
      ])
    let none = StandingNoticeParts(entry, record: { _ in nil }, has: { _ in false }, sentenceArguments: [])
    let known = words(known: ["daemon.items_skipped"])
    #expect(StandingNoticeText.offersList([.notice(entry)], known, parts: { _ in none }))
    #expect(!StandingNoticeText.offersList([.notice(entry)], words(known: []), parts: { _ in none }))
    entry.skipped = []
    #expect(!StandingNoticeText.offersList([.notice(entry)], known, parts: { _ in none }))
    let legacy: ControlOutput.StandingNotice = try decoded(fields)
    #expect(legacy.skipped == nil)
    #expect(!StandingNoticeText.offersList([.notice(legacy)], known, parts: { _ in none }))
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
  @Test func theNoticesOwnFurtherExplanationIsItsDetailsTheVariantsAheadOfTheCodes() throws {
    let rule = #"""
      {"literals": ["none"],
       "tree": {"param": "message", "branches": {"=none": {"variant": "draft"}}, "else": {"variant": null}}}
      """#
    let record = DaemonCodeRecord(
      variant: try JSONDecoder().decode(DaemonVariantRule.self, from: Data(rule.utf8)), recoveryLine: true)
    func shown(_ notice: ControlOutput.StandingNotice, _ keys: Set<String>) -> StandingNoticeParts {
      StandingNoticeParts(notice, record: { _ in record }, has: keys.contains, sentenceArguments: ["agent"])
    }
    let own = "daemon.draft_save_unconfirmed.details"
    let variant = "daemon.draft_save_unconfirmed.draft.details"
    let waiting = try standing("draft_save_unconfirmed", ["agent": "Claude Code"])
    let draft = try standing("draft_save_unconfirmed", ["agent": "Claude Code", "message": "none"])
    #expect(shown(waiting, [own, variant]).ownDetails?.key == own)
    #expect(shown(draft, [own, variant]).ownDetails?.key == variant)
    #expect(shown(draft, [own]).ownDetails?.key == own)
    // With no remedy line of the variant's own, the explanation alone is more than the summary.
    let explained = shown(draft, [variant])
    #expect(explained.remedy == nil)
    #expect(!explained.isEmpty)
    #expect(explained.ownDetails?.failure == StandingNoticeText.failure(draft))
    #expect(shown(draft, []).ownDetails == nil)
    #expect(shown(draft, []).isEmpty)
  }

  @Test func aNestedFailuresExplanationIsNotTakenForTheNoticesOwn() throws {
    let launch = try standing("launch_enhancements_unavailable", ["reason_code": "config_dir_unreachable"])
    let nested = "daemon.config_dir_unreachable.details"
    let own = "daemon.launch_enhancements_unavailable.details"
    #expect(parts(launch, has: { $0 == nested }).ownDetails == nil)
    let both = parts(launch, has: { [nested, own].contains($0) })
    #expect(both.ownDetails?.key == own)
    #expect(both.nestedDetails?.key == nested)
  }
}
