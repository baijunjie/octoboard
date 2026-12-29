#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol
  import Synchronization

  /// The demo laptop's composer queues as its daemon keeps them (`docs/product/composer-queue.md`): a message is
  /// queued, edited, re-moded, moved, sent now (it leaves the queue at once), transferred to another session's queue
  /// or withdrawn as the daemon answers it, each change broadcast as the session's whole queue, and a session's default
  /// send mode set as `set_session_send_mode` sets it. Each connection starts again from the queues of its snapshot (`reset`).
  /// `-demoUnreadableMessage YES` queues a message of `s-lead` holding a kind of content this build does not know, and
  /// `-demoOvertakenEdit plain|alert` has another client give the coordinator's first message such content a second after
  /// its edit began, `alert` with a failure of the device raised just before it. `-demoWaiting YES` has the first of the
  /// coordinator's messages wait on its input box, a report of another session's, a notice of the app's and a second
  /// message of the queue behind it; Send now writes out one with those before it and has the next wait.
  /// `-demoRefusedSend YES` refuses the Send now of a message on no queue.
  enum DemoQueue {
    private typealias F = ProtocolFixtures

    private struct Queues {
      var messages: [String: [F.Fields]] = [:]
      var held: [F.Fields] = []
      var created = 0
    }

    private static let queues = Mutex(Queues())

    /// The queues the laptop starts with: the coordinator's three messages, one of which came back not delivered, and
    /// one waiting for the interrupted session to be resumed.
    static let initial: [ProtocolFixtures.Fields] =
      UserDefaults.standard.bool(forKey: "demoEmptyQueue")
      ? [] : (waiting ? waitingQueue : ordinary) + unreadable

    /// The coordinator's messages on no queue that wait on its input box as the laptop starts.
    static let initialHeld: [ProtocolFixtures.Fields] =
      waiting
      ? [
        F.heldMessages(
          session: "s-coord",
          messages: [
            F.heldMessage(
              id: "1:2",
              text: """
                The sidebar review is done. Two findings are left open, both about how the rows of a narrow phone wrap \
                their badges:

                1. A session with a lock, a pin and a context ring pushes its title onto a second line, although the \
                title would fit without the gap before the first mark.
                2. At the largest text size the marks move under the title, but the row keeps the height it had.

                Please fix both before the merge, then run the sidebar tests again and tell me what they said.
                """,
              source: ["kind": "session", "session": "s-sidebar"], wait: F.boxWait("behind", place: 1)),
            F.heldMessage(
              id: "1:3", text: "A session you started has finished its work.", wait: F.boxWait("behind", place: 2)),
          ])
      ] : []

    private static var waiting: Bool { UserDefaults.standard.bool(forKey: "demoWaiting") }

    private static let waitingQueue: [F.Fields] = [
      F.messageQueue(
        session: "s-coord",
        messages: [
          F.queuedMessage(
            id: "q-1", text: "Once the sidebar review is in, merge it into ios-app and run the quick check.",
            ["state": "sending", "wait": F.boxWait("text", withinMs: 25_000), "created_at": 1_763_599_000_000]),
          F.queuedMessage(
            id: "q-2", text: "/compact",
            [
              "command": true, "state": "sending", "wait": F.boxWait("behind", place: 3),
              "created_at": 1_763_599_100_000,
            ]),
          F.queuedMessage(
            id: "q-3", text: "Then open a draft pull request.",
            ["mode": "manual", "created_at": 1_763_599_200_000]),
        ])
    ]

    /// Content a newer daemon could queue, which this build shows nothing of.
    private static let unknownSegment: F.Fields = ["kind": "audio", "path": "/home/dev/recording.wav"]

    private static var unreadable: [F.Fields] {
      guard UserDefaults.standard.bool(forKey: "demoUnreadableMessage") else { return [] }
      return [
        F.messageQueue(
          session: "s-lead",
          messages: [
            F.queuedMessage(
              id: "q-unreadable", text: "",
              [
                "mode": "manual", "segments": [F.textSegment("Listen to the recording first."), unknownSegment],
                "created_at": 1_763_599_400_000,
              ])
          ])
      ]
    }

    private static let ordinary: [F.Fields] = [
      F.messageQueue(
        session: "s-coord",
        messages: [
          F.queuedMessage(
            id: "q-1", text: "Once the sidebar review is in, merge it into ios-app and run the quick check.",
            ["created_at": 1_763_599_000_000]),
          F.queuedMessage(
            id: "q-2", text: "/compact", ["command": true, "mode": "manual", "created_at": 1_763_599_100_000]),
          F.queuedMessage(
            id: "q-3", text: "",
            [
              "mode": "manual",
              "segments": [
                F.textSegment("Summarise the open review comments in the attached notes.\n"),
                F.fileSegment("/home/dev/.octoboard/composer/s-coord/review-notes.md"),
              ],
              "failure": [
                "kind": "not_delivered", "code": "message_not_sent", "params": ["agent": "Claude Code"],
                "message": "Claude Code did not take the message.",
              ] as F.Fields,
              "created_at": 1_763_599_200_000,
            ]),
        ]),
      F.messageQueue(
        session: "s-docs",
        messages: [
          F.queuedMessage(id: "q-4", text: "Carry on with the Windows section.", ["created_at": 1_763_599_300_000])
        ]),
    ]

    static func reset() {
      queues.withLock { queues in
        queues = Queues()
        for queue in initial {
          if let session = queue["session"] as? String, let messages = queue["messages"] as? [F.Fields] {
            queues.messages[session] = messages
          }
        }
        queues.held = initialHeld.first?["messages"] as? [F.Fields] ?? []
      }
    }

    /// Answers a request of the composer queue; false for any other request.
    static func answer(_ request: ControlInput.Request, on connection: ScriptedConnection) -> Bool {
      let id = request.id
      switch request.body {
      case .createQueuedMessage(let create):
        let mode = create.mode?.rawValue ?? DemoRecords.sendMode(of: create.session) ?? "now"
        let message = queues.withLock { queues in
          queues.created += 1
          return F.queuedMessage(
            id: "q-new-\(queues.created)", text: "",
            [
              "segments": fields(of: create.segments), "command": create.command ?? false,
              "mode": mode == "now" ? "when_idle" : mode, "created_at": nowMilliseconds(),
            ])
        }
        // Sent now, it goes to the session at once and never shows on the queue.
        if mode != "now" { change(create.session, on: connection) { $0.append(message) } }
        connection.deliver(
          F.frame(["type": "queued_message_created", "id": id ?? "", "message": message["id"] as? String ?? ""]))
        return true
      case .updateQueuedMessage(let update):
        guard
          edit(
            update.session, update.message, on: connection,
            { message in
              if let segments = update.segments { message["segments"] = fields(of: segments) }
              if let command = update.command { message["command"] = command }
            })
        else { return refuse(id, update.message, on: connection) }
      case .setQueuedMessageMode(let set):
        guard edit(set.session, set.message, on: connection, { $0["mode"] = set.mode.rawValue })
        else { return refuse(id, set.message, on: connection) }
        // An edit holds the message back as manual, which is the first the daemon hears of it.
        if set.mode == .manual, set.message == "q-1" { overtakeEdit(on: connection) }
      case .moveQueuedMessage(let move):
        var found = false
        change(move.session, on: connection) { messages in
          guard let from = messages.firstIndex(where: { $0["id"] as? String == move.message }) else { return }
          found = true
          let message = messages.remove(at: from)
          messages.insert(message, at: min(move.position, messages.count))
        }
        guard found else { return refuse(id, move.message, on: connection) }
      case .sendQueuedMessage(let send):
        guard
          sendWaiting(send.message, in: send.session, on: connection)
            || remove(send.session, send.message, on: connection)
        else { return refuse(id, send.message, on: connection) }
      case .sendWaitingMessage(let send):
        guard !UserDefaults.standard.bool(forKey: "demoRefusedSend"),
          sendWaiting(send.message, in: send.session, on: connection)
        else { return refuse(id, send.message, on: connection) }
      case .withdrawQueuedMessage(let withdraw):
        guard remove(withdraw.session, withdraw.message, on: connection)
        else { return refuse(id, withdraw.message, on: connection) }
      case .transferQueuedMessage(let transfer):
        var moved: F.Fields?
        change(transfer.session, on: connection) { messages in
          guard let index = messages.firstIndex(where: { $0["id"] as? String == transfer.message }) else { return }
          moved = messages.remove(at: index)
        }
        guard var message = moved else { return refuse(id, transfer.message, on: connection) }
        let newID = queues.withLock { queues in
          queues.created += 1
          return "q-new-\(queues.created)"
        }
        // A new message at the end of the target's queue, keeping its content and mode, with no mark.
        message["id"] = newID
        message["failure"] = nil
        message["created_at"] = nowMilliseconds()
        change(transfer.to, on: connection) { $0.append(message) }
        connection.deliver(F.frame(["type": "queued_message_created", "id": id ?? "", "message": newID]))
        return true
      case .setSessionSendMode(let set):
        if let upsert = DemoRecords.setSendMode(set.mode.rawValue, of: set.session) { connection.deliver(upsert) }
      default:
        return false
      }
      connection.deliver(F.ack(id: id))
      return true
    }

    /// Writes out the message `id` of `session` where it waits on the input box, with those that wait before it, and has
    /// the ones behind it move up, the next one now held by the box itself. Returns whether it waits there.
    private static func sendWaiting(_ id: String, in session: String, on connection: ScriptedConnection) -> Bool {
      func place(_ message: F.Fields) -> Int? { (message["wait"] as? F.Fields)?["place"] as? Int }
      let left = queues.withLock { queues -> (messages: [F.Fields], held: [F.Fields])? in
        let messages = queues.messages[session] ?? []
        guard let sent = (messages + queues.held).first(where: { $0["id"] as? String == id }).flatMap(place)
        else { return nil }
        func movedUp(_ message: F.Fields) -> F.Fields? {
          guard let at = place(message) else { return message }
          guard at > sent else { return nil }
          var moved = message
          moved["wait"] =
            at == sent + 1 ? F.boxWait("text", withinMs: 25_000) : F.boxWait("behind", place: at - sent - 1)
          return moved
        }
        queues.messages[session] = messages.compactMap(movedUp)
        queues.held = queues.held.compactMap(movedUp)
        return (queues.messages[session] ?? [], queues.held)
      }
      guard let left else { return false }
      connection.deliver(F.sessionMessageQueue(session: session, messages: left.messages))
      connection.deliver(F.sessionHeldMessages(session: session, messages: left.held))
      return true
    }

    private static func overtakeEdit(on connection: ScriptedConnection) {
      guard let scenario = UserDefaults.standard.string(forKey: "demoOvertakenEdit") else { return }
      Task {
        try? await Task.sleep(for: .seconds(1))
        if scenario == "alert" {
          connection.deliver(F.error(id: nil, code: "future_failure", message: "The future part stopped."))
        }
        _ = edit("s-coord", "q-1", on: connection) {
          $0["segments"] = [F.textSegment("Changed by another client."), unknownSegment]
        }
      }
    }

    /// The segments of a request as the JSON a daemon stores and sends them in.
    private static func fields(of segments: [ControlInput.MessageSegment]) -> [F.Fields] {
      guard
        let data = try? JSONEncoder().encode(segments),
        let objects = try? JSONSerialization.jsonObject(with: data) as? [[String: any Sendable]]
      else { return [] }
      return objects
    }

    /// Changes `session`'s queue and broadcasts it whole.
    private static func change(
      _ session: String, on connection: ScriptedConnection, _ body: (inout [F.Fields]) -> Void
    ) {
      let messages = queues.withLock { queues in
        var messages = queues.messages[session] ?? []
        body(&messages)
        queues.messages[session] = messages
        return messages
      }
      connection.deliver(F.sessionMessageQueue(session: session, messages: messages))
    }

    /// Changes the message `id` of `session`'s queue, clearing its failure as the daemon does; false for no such
    /// message.
    private static func edit(
      _ session: String, _ id: String, on connection: ScriptedConnection, _ body: (inout F.Fields) -> Void
    ) -> Bool {
      var found = false
      change(session, on: connection) { messages in
        guard let index = messages.firstIndex(where: { $0["id"] as? String == id }) else { return }
        found = true
        body(&messages[index])
        messages[index]["failure"] = nil
      }
      return found
    }

    private static func remove(_ session: String, _ id: String, on connection: ScriptedConnection) -> Bool {
      var found = false
      change(session, on: connection) { messages in
        found = messages.contains { $0["id"] as? String == id }
        messages.removeAll { $0["id"] as? String == id }
      }
      return found
    }

    private static func refuse(_ id: String?, _ message: String, on connection: ScriptedConnection) -> Bool {
      connection.deliver(
        F.error(
          id: id, code: "queued_message_not_found", message: "This queued message no longer exists.",
          params: ["message": message]))
      return true
    }
  }
#endif
