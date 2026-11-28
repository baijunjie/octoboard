#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol
  import Synchronization

  /// The demo laptop's composer queues as its daemon keeps them (`docs/product/composer-queue.md`): a message is
  /// queued, edited, re-moded, moved, sent now (it leaves the queue at once), transferred to another session's queue
  /// or withdrawn as the daemon answers it, each change broadcast as the session's whole queue, and a session's default
  /// send mode set as `set_session_send_mode` sets it. Each connection starts again from the queues of its snapshot (`reset`).
  enum DemoQueue {
    private typealias F = ProtocolFixtures

    private struct Queues {
      var messages: [String: [F.Fields]] = [:]
      var created = 0
    }

    private static let queues = Mutex(Queues())

    /// The queues the laptop starts with: the coordinator's three messages, one of which came back not delivered, and
    /// one waiting for the interrupted session to be resumed.
    static let initial: [ProtocolFixtures.Fields] = [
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
        guard remove(send.session, send.message, on: connection) else {
          return refuse(id, send.message, on: connection)
        }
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
