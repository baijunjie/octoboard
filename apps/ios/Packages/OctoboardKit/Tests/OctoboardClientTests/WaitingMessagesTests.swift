import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

/// The messages that wait on a session's input box and the list of queued messages with them ("Messages waiting on the
/// input box" in `docs/product/composer-queue.md`).
@MainActor
@Suite struct WaitingMessagesTests {
  private typealias F = ProtocolFixtures

  private func apply(_ frame: String, to store: DeviceStore) throws {
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(frame.utf8)))
  }

  private func waiting(_ id: String, _ reason: String, place: Int, withinMs: Int? = nil) -> F.Fields {
    F.queuedMessage(
      id: id, text: id, ["state": "sending", "wait": F.boxWait(reason, place: place, withinMs: withinMs)])
  }

  /// A store at `clock` whose session `s` has `queue` and `held`.
  private func store(_ queue: [F.Fields], held: [F.Fields]?, clock: @escaping () -> Int = { 1000 }) throws
    -> DeviceStore
  {
    let store = DeviceStore()
    store.now = clock
    try apply(
      F.snapshot(
        messageQueues: [F.messageQueue(session: "s", messages: queue)],
        heldMessages: held.map { [F.heldMessages(session: "s", messages: $0)] }),
      to: store)
    return store
  }

  @Test func theWaitingMessagesOfTheQueueAndOfNoneAreInTheOrderTheyAreWrittenIn() throws {
    let store = try store(
      [
        F.queuedMessage(id: "q1", text: "q1"), waiting("q2", "behind", place: 2),
        waiting("q3", "text", place: 0, withinMs: 5), F.queuedMessage(id: "q4", text: "q4"),
      ],
      held: [F.heldMessage(id: "l:1", text: "report", wait: F.boxWait("behind", place: 1))])
    #expect(store.waitingMessages("s").map(\.id) == ["q3", "l:1", "q2"])
    #expect(store.waitingMessages("other").isEmpty)
    // The queue's list has its own alone, those that wait first.
    #expect(QueueRows.inWriteOrder(store.queue("s")).map(\.id) == ["q3", "q2", "q1", "q4"])
  }

  @Test func aMoveNamesThePlaceInTheDaemonsQueue() throws {
    let store = try store(
      [
        F.queuedMessage(id: "q1", text: "q1"), waiting("q2", "text", place: 0, withinMs: 5),
        F.queuedMessage(id: "q3", text: "q3"),
      ], held: [])
    let queue = store.queue("s")
    let rows = QueueRows.inWriteOrder(queue)
    #expect(rows.map(\.id) == ["q2", "q1", "q3"])
    #expect(QueueRows.place(movingRow: 2, to: 1, of: rows, in: queue) == 0)
    #expect(QueueRows.place(movingRow: 1, to: 2, of: rows, in: queue) == 2)
    // Not onto, nor from, a row that waits on the input box, and not where it stands.
    #expect(QueueRows.place(movingRow: 1, to: 0, of: rows, in: queue) == nil)
    #expect(QueueRows.place(movingRow: 0, to: 1, of: rows, in: queue) == nil)
    #expect(QueueRows.place(movingRow: 1, to: 1, of: rows, in: queue) == nil)
    #expect(QueueRows.place(movingRow: 2, to: 3, of: rows, in: queue) == nil)
  }

  @Test func sendNowEndsAWaitForAReasonThisBuildKnowsUntilItIsEnded() throws {
    let store = try store(
      [
        waiting("q1", "sending", place: 0), waiting("q2", "behind", place: 1), waiting("q3", "unreadable", place: 0),
        waiting("q4", "text", place: 0), waiting("q5", "newer", place: 0),
      ],
      held: [])
    let ends = Dictionary(uniqueKeysWithValues: store.queue("s").map { ($0.id, $0.wait?.endsNow) })
    #expect(ends == ["q1": false, "q2": true, "q3": true, "q4": true, "q5": false])
  }

  @Test func theTimeOfAWaitStaysAsTheDaemonTellsItAgain() throws {
    var clock = 10_000
    let store = try store([waiting("q1", "text", place: 0, withinMs: 30_000)], held: [], clock: { clock })
    let time = Date(timeIntervalSince1970: 40)
    #expect(store.sendsBy("q1", in: "s") == time)
    clock = 12_000
    // Half a second late on its way: the same time.
    try apply(
      F.sessionMessageQueue(session: "s", messages: [waiting("q1", "text", place: 0, withinMs: 28_500)]), to: store)
    #expect(store.sendsBy("q1", in: "s") == time)
    try apply(
      F.sessionMessageQueue(session: "s", messages: [waiting("q1", "text", place: 0, withinMs: 40_000)]), to: store)
    #expect(store.sendsBy("q1", in: "s") == Date(timeIntervalSince1970: 52))
    try apply(F.sessionMessageQueue(session: "s", messages: []), to: store)
    #expect(store.sendsBy("q1", in: "s") == nil)
  }

  @Test func heldMessagesFollowTheDaemonAndGoWithTheSession() throws {
    let first = F.heldMessage(id: "l:1", text: "report", wait: F.boxWait("text", withinMs: 1000))
    let store = try store([], held: [first])
    #expect(store.heldMessages?["s"]?.map(\.id) == ["l:1"])
    #expect(store.sendsBy("l:1", in: "s") == Date(timeIntervalSince1970: 2))
    try apply(F.sessionHeldMessages(session: "s", messages: []), to: store)
    #expect(store.heldMessages == [:])
    try apply(F.sessionHeldMessages(session: "s", messages: [first]), to: store)
    try apply(F.sessionDeleted("s"), to: store)
    #expect(store.waitingMessages("s").isEmpty)
  }

  @Test func aDaemonThatPredatesThemSendsNoHeldMessages() throws {
    #expect(try store([], held: nil).heldMessages == nil)
  }
}
