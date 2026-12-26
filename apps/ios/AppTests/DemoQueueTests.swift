import Foundation
import OctoboardClient
import OctoboardProtocol
import Testing

@testable import OctoboardFeatures

#if DEBUG
  /// The demo laptop's queue answers the composer queue's requests as the daemon does (`docs/product/composer-queue.md`,
  /// `apps/daemon/PROTOCOL.md` "The composer queue"): each change is broadcast as the session's whole queue and
  /// answered with an `ack` (a created message with `queued_message_created`), and a message the queue does not hold is
  /// refused with `queued_message_not_found`. The demo's queues are process-wide, so the suite runs one test at a time
  /// and each starts them again from the snapshot's.
  @MainActor
  @Suite(.serialized, .timeLimit(.minutes(1))) struct DemoQueueTests {
    private typealias F = ProtocolFixtures

    /// What the daemon sent back for one request: the queues it broadcast on the way, then its reply.
    fileprivate struct Answer {
      var queues: [ControlOutput.Event.SessionMessageQueue] = []
      var upserts: [ControlOutput.Session] = []
      var reply: ControlOutput.Event
      var queue: [ControlOutput.QueuedMessage] { queues.last?.messages ?? [] }
    }

    private func start(sendMode: String = "when_idle") -> DemoWire {
      DemoQueue.reset()
      DemoRecords.reset(
        workspaces: [], projects: [],
        sessions: [F.session(id: "s-coord", workspace: "c-octo", title: "Coordinate", ["send_mode": sendMode])],
        settings: F.settings())
      return DemoWire()
    }

    /// The host paths of the message's images and files, in order, as its edit holds them.
    private func paths(of message: ControlOutput.QueuedMessage) -> [String]? {
      MessageSegments.editable(message)?.attachments.compactMap { attachment in
        if case .ready(let path) = attachment.state { path } else { nil }
      }
    }

    private func isAck(_ event: ControlOutput.Event) -> Bool {
      if case .ack = event { true } else { false }
    }

    @Test func theSnapshotCarriesTheQueuesTheDemoStartsWith() throws {
      let store = DeviceStore()
      let snapshot = F.snapshot(messageQueues: DemoQueue.initial)
      store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
      #expect(store.queueOffered)
      #expect(store.queue("s-coord").map(\.id) == ["q-1", "q-2", "q-3"])
      #expect(store.queue("s-docs").map(\.id) == ["q-4"])
      // One message came back not delivered, which switched it to manual.
      let back = store.queue("s-coord")[2]
      #expect(back.failure?.kind == .notDelivered)
      #expect(back.mode == .manual)
      #expect(store.queue("s-coord")[1].command)
    }

    @Test func aRequestOfAnotherKindIsLeftToTheOthers() {
      let wire = start()
      defer { wire.stop() }
      #expect(!wire.handled(.sendMessage(.init(session: "s-coord", segments: [.text(.init(text: "hi"))]))))
    }

    @Test func aMessageIsQueuedInTheModeGivenWithItsFieldsAndAnsweredWithItsId() async throws {
      let wire = start()
      defer { wire.stop() }
      let answer = await wire.ask(
        .createQueuedMessage(
          .init(
            session: "s-coord",
            segments: [.image(.init(path: "/c/p.png")), .text(.init(text: "Check\n")), .file(.init(path: "/c/n.txt"))],
            command: nil, mode: .manual)))
      #expect(answer.queue.count == 4)
      let added = try #require(answer.queue.last)
      #expect(MessageSegments.line(added) == [.image(name: "p.png"), .text("Check "), .file(name: "n.txt")])
      #expect(added.mode == .manual)
      #expect(paths(of: added) == ["/c/p.png", "/c/n.txt"])
      #expect(added.state == .waiting)
      guard case .queuedMessageCreated(let created) = answer.reply else {
        Issue.record("not a queued_message_created")
        return
      }
      #expect(created.message == added.id)
    }

    @Test func aMessageWithNoModeTakesTheSessionsDefaultAndASendNowMessageIsNeverQueued() async throws {
      let wire = start(sendMode: "manual")
      defer { wire.stop() }
      let defaulted = await wire.ask(
        .createQueuedMessage(.init(session: "s-coord", segments: [.text(.init(text: "x"))])))
      #expect(defaulted.queue.last?.mode == .manual)

      let now = await wire.ask(
        .createQueuedMessage(.init(session: "s-coord", segments: [.text(.init(text: "now"))], mode: .now)))
      guard case .queuedMessageCreated = now.reply else {
        Issue.record("not a queued_message_created")
        return
      }
      #expect(now.queues.isEmpty)
    }

    @Test func editingChangesTheGivenFieldsAndClearsTheMark() async throws {
      let wire = start()
      defer { wire.stop() }
      let answer = await wire.ask(
        .updateQueuedMessage(
          .init(session: "s-coord", message: "q-3", segments: [.text(.init(text: "Summarise again"))])))
      #expect(isAck(answer.reply))
      let edited = try #require(answer.queue.first { $0.id == "q-3" })
      #expect(MessageSegments.line(edited) == [.text("Summarise again")])
      #expect(paths(of: edited) == [])
      #expect(edited.failure == nil)
      #expect(edited.mode == .manual)
      #expect(answer.queue.map(\.id) == ["q-1", "q-2", "q-3"])
    }

    @Test func aModeIsSetOnTheMessageNamed() async throws {
      let wire = start()
      defer { wire.stop() }
      let answer = await wire.ask(
        .setQueuedMessageMode(.init(session: "s-coord", message: "q-1", mode: .manual)))
      #expect(isAck(answer.reply))
      #expect(answer.queue.first?.mode == .manual)
      #expect(answer.queue.map(\.id) == ["q-1", "q-2", "q-3"])
    }

    @Test func aMessageMovesToAPositionAmongTheOthersAndPastTheEndPutsItLast() async throws {
      let wire = start()
      defer { wire.stop() }
      let first = await wire.ask(.moveQueuedMessage(.init(session: "s-coord", message: "q-3", position: 0)))
      #expect(isAck(first.reply))
      #expect(first.queue.map(\.id) == ["q-3", "q-1", "q-2"])
      let last = await wire.ask(.moveQueuedMessage(.init(session: "s-coord", message: "q-3", position: 9)))
      #expect(last.queue.map(\.id) == ["q-1", "q-2", "q-3"])
      let middle = await wire.ask(.moveQueuedMessage(.init(session: "s-coord", message: "q-1", position: 1)))
      #expect(middle.queue.map(\.id) == ["q-2", "q-1", "q-3"])
    }

    @Test func sendingNowAndWithdrawingBothTakeAMessageOffTheQueue() async throws {
      let wire = start()
      defer { wire.stop() }
      let sent = await wire.ask(.sendQueuedMessage(.init(session: "s-coord", message: "q-2")))
      #expect(isAck(sent.reply))
      #expect(sent.queue.map(\.id) == ["q-1", "q-3"])
      let withdrawn = await wire.ask(.withdrawQueuedMessage(.init(session: "s-coord", message: "q-1")))
      #expect(isAck(withdrawn.reply))
      #expect(withdrawn.queue.map(\.id) == ["q-3"])
    }

    @Test func aMessageTheQueueDoesNotHoldIsRefusedAsNotFound() async throws {
      let wire = start()
      defer { wire.stop() }
      let requests: [ControlInput.RequestBody] = [
        .updateQueuedMessage(.init(session: "s-coord", message: "gone", segments: [.text(.init(text: "x"))])),
        .setQueuedMessageMode(.init(session: "s-coord", message: "gone", mode: .manual)),
        .moveQueuedMessage(.init(session: "s-coord", message: "gone", position: 0)),
        .sendQueuedMessage(.init(session: "s-coord", message: "gone")),
        .withdrawQueuedMessage(.init(session: "s-coord", message: "gone")),
      ]
      for body in requests {
        let answer = await wire.ask(body)
        let error = try #require(wire.refusal(answer.reply))
        #expect(error.code == "queued_message_not_found")
        #expect(error.id == "r\(wire.lastID)")
        #expect(answer.queue.map(\.id).prefix(3) == ["q-1", "q-2", "q-3"])
      }
    }

    @Test func theSessionsSendModeIsSetAndBroadcastWithTheSession() async throws {
      let wire = start()
      defer { wire.stop() }
      let answer = await wire.ask(.setSessionSendMode(.init(session: "s-coord", mode: .manual)))
      #expect(isAck(answer.reply))
      #expect(answer.upserts.map(\.id) == ["s-coord"])
      #expect(answer.upserts.first.map(SessionComposer.sendMode(of:)) == .manual)
      // The next message with no mode of its own takes it.
      let created = await wire.ask(.createQueuedMessage(.init(session: "s-coord", segments: [.text(.init(text: "x"))])))
      #expect(created.queue.last?.mode == .manual)
    }

    @Test func eachConnectionStartsAgainFromTheSnapshotsQueues() async throws {
      let before = start()
      _ = await before.ask(.withdrawQueuedMessage(.init(session: "s-coord", message: "q-1")))
      before.stop()
      let wire = start()
      defer { wire.stop() }
      let answer = await wire.ask(.withdrawQueuedMessage(.init(session: "s-coord", message: "q-1")))
      #expect(isAck(answer.reply))
      #expect(answer.queue.map(\.id) == ["q-2", "q-3"])
    }
  }

  /// The demo's queue asked on the wire.
  extension DemoWire {
    /// Whether the demo's queue answered `body`.
    fileprivate func handled(_ body: ControlInput.RequestBody) -> Bool {
      DemoQueue.answer(request(body), on: connection)
    }

    /// Asks `body` and reads what the demo delivered up to its reply (an ack, an error or a created message).
    fileprivate func ask(_ body: ControlInput.RequestBody) async -> DemoQueueTests.Answer {
      #expect(handled(body))
      var answer = DemoQueueTests.Answer(reply: .unrecognized("none"))
      while true {
        let event = await next()
        switch event {
        case .sessionMessageQueue(let queue): answer.queues.append(queue)
        case .sessionUpserted(let upserted): answer.upserts.append(upserted.session)
        case .ack, .error, .queuedMessageCreated:
          answer.reply = event
          return answer
        default: break
        }
      }
    }
  }
#endif
