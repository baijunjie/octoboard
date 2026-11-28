#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol

  /// A scripted set for the selected laptop session. Like a real daemon, send the id in the snapshot,
  /// the content only when asked, and a session update on submission.
  enum DemoQuestions {
    typealias F = ProtocolFixtures
    private static let session = UserDefaults.standard.string(forKey: "demoSession") ?? "s-sidebar"
    static let setID = "questions-\(session)"

    static func asking(_ original: F.Fields) -> F.Fields {
      guard UserDefaults.standard.bool(forKey: "demoQuestions"), original["id"] as? String == session else {
        return original
      }
      var record = original
      record["status"] = "waiting_user"
      record["pending_question_set"] = ["id": setID, "status_beneath": "idle"]
      return record
    }

    static func answer(_ request: ControlInput.Request, on connection: ScriptedConnection) -> Bool {
      switch request.body {
      case .getQuestionSet(let query) where query.session == session:
        var content = content
        var set: F.Fields = ["session_id": session, "id": setID, "created_at": 0]
        set["images"] = content.removeValue(forKey: "images")
        set["content"] = content
        connection.deliver(
          F.frame([
            "type": "question_set", "session": session, "question_set": set,
            "id": request.id.map { $0 as any Sendable } ?? NSNull(),
          ]))
      case .submitQuestionSet(let answers) where answers.questionSet == setID:
        if let update = DemoRecords.clearQuestions(session) { connection.deliver(update) }
        connection.deliver(F.ack(id: request.id))
      default: return false
      }
      return true
    }

    private static var content: F.Fields {
      if let data = ProcessInfo.processInfo.environment["DEMO_QUESTION_CONTENT"]?.data(using: .utf8),
        let supplied = try? JSONSerialization.jsonObject(with: data) as? F.Fields
      {
        return supplied
      }
      let choices: [F.Fields] = [
        [
          "value": "daily", "label": "Daily", "recommended": true,
          "description": "Include all changes since yesterday.",
        ],
        ["value": "weekly", "label": "Weekly", "description": "Send one summary each Monday."],
        ["value": "__other__", "other": true],
      ]
      let fields: [F.Fields] = [
        ["type": "time", "name": "hour", "label": "Delivery time", "required": true],
        ["type": "toggle", "name": "empty", "label": "Send even when nothing changed"],
      ]
      let body: [F.Fields] = [
        [
          "type": "radio", "name": "schedule", "label": "How often should the summary be sent?",
          "required": true, "options": choices,
        ],
        ["type": "textarea", "name": "schedule_note", "label": "Additional instructions (optional)"],
        [
          "type": "textarea", "name": "schedule_answer", "label": "Custom schedule", "required": true,
          "visible_when": ["field": "schedule", "equals": "__other__"],
        ],
        ["type": "section", "heading": "When should it arrive?", "children": fields],
        ["type": "submit"],
      ]
      return ["body": body]
    }
  }
#endif
