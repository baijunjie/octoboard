#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol
  import OctoboardTransport

  /// The demo daemon's conversation feed: every session answers a subscription with a short conversation (messages,
  /// Markdown with code, tool calls in each status, a change as a diff, a todo list), and a working session then
  /// writes a reply as pending text that grows and lands as an entry, as a daemon whose agent shows text in progress
  /// does (with `-demoDirectReplies YES`, short replies appended whole instead).
  enum DemoConversation {
    typealias F = ProtocolFixtures

    static func answer(_ request: ControlInput.Request, on connection: ScriptedConnection) -> Bool {
      let id = request.id ?? ""
      switch request.body {
      case .subscribeSessionConversation(let subscribe):
        let entries = conversation(subscribe.session)
        let page = Array(entries.suffix(subscribe.limit ?? 50))
        connection.deliver(
          F.frame([
            "type": "session_conversation_subscribed", "id": id, "session": subscribe.session, "epoch": 1,
            "entries": page, "has_earlier": entries.count > page.count, "pending": [F.Fields](),
          ]))
        if subscribe.session == "s-sidebar" {
          if UserDefaults.standard.bool(forKey: "demoDirectReplies") {
            appendDirectly(on: connection, session: subscribe.session, from: entries.count)
          } else {
            stream(on: connection, session: subscribe.session, from: entries.count)
          }
        }
      case .readSessionConversation(let read):
        let entries = conversation(read.session).filter { ($0["seq"] as? Int ?? 0) < read.before }
        let page = Array(entries.suffix(read.limit ?? 50))
        connection.deliver(
          F.frame([
            "type": "session_conversation", "id": id, "session": read.session, "epoch": read.epoch,
            "entries": read.epoch == 1 ? page : [], "has_earlier": read.epoch == 1 && entries.count > page.count,
          ]))
      case .unsubscribeSessionConversation:
        connection.deliver(F.ack(id: request.id))
      default:
        return false
      }
      return true
    }

    /// The reply a working session writes: pending text growing, then the entry it lands as.
    private static func stream(on connection: ScriptedConnection, session: String, from seq: Int) {
      let reply = """
        The sidebar now keeps its width when the window narrows:

        ```swift
        .frame(width: min(328, width - 56))
        ```

        I ran the layout tests again and they pass.
        """
      Task {
        let words = reply.split(separator: " ", omittingEmptySubsequences: false)
        for count in stride(from: 3, through: words.count, by: 3) {
          try? await Task.sleep(for: .milliseconds(350))
          let text = words.prefix(count).joined(separator: " ")
          connection.deliver(
            F.frame([
              "type": "session_conversation_changed", "session": session, "epoch": 1,
              "pending": [["kind": "assistant", "turn": 2, "text": text] as F.Fields],
            ]))
        }
        try? await Task.sleep(for: .milliseconds(500))
        connection.deliver(
          F.frame([
            "type": "session_conversation_changed", "session": session, "epoch": 1,
            "appended": [entry(seq, turn: 2, ["kind": "assistant", "text": reply])], "pending": [F.Fields](),
          ]))
      }
    }

    /// `-demoDirectReplies YES`: short replies and the next prompts appended one by one with no pending text before
    /// them, as a daemon whose agent records text only once it is whole (Claude Code, Codex, Grok Build) sends them.
    private static func appendDirectly(on connection: ScriptedConnection, session: String, from seq: Int) {
      let steps: [F.Fields] = [
        entry(seq, turn: 2, ["kind": "assistant", "text": "queued-ok"]),
        entry(seq + 1, turn: 3, ["kind": "user", "text": "What colour is the image?"]),
        entry(seq + 2, turn: 3, ["kind": "assistant", "text": "Blue"]),
        entry(seq + 3, turn: 4, ["kind": "user", "text": "Thanks."]),
      ]
      Task {
        for step in steps {
          try? await Task.sleep(for: .milliseconds(500))
          connection.deliver(
            F.frame(["type": "session_conversation_changed", "session": session, "epoch": 1, "appended": [step]]))
        }
      }
    }

    private static func entry(_ seq: Int, turn: Int, _ fields: F.Fields) -> F.Fields {
      F.merged(["seq": seq, "turn": turn, "at": 1_763_600_000_000 + seq * 4_000], fields)
    }

    /// The permission prompt the waiting session shows, for its running test call.
    static let permission: F.Fields = [
      "id": "prompt-1", "call_id": "call-5", "kind": "permission", "tool": "Bash", "category": "command",
      "title": "pnpm test layout", "detail": "Run the layout tests",
      "input": ["command": "pnpm test layout"] as F.Fields,
      "choices": [
        ["id": "1", "label": "Yes", "effect": "allow"] as F.Fields,
        ["id": "2", "label": "Yes, and don't ask again for pnpm test commands", "effect": "allow_remember"] as F.Fields,
        ["id": "3", "label": "No, and tell Claude what to do differently", "effect": "deny", "text": "optional"]
          as F.Fields,
      ],
    ]

    private static func toolCall(
      _ seq: Int, id: String, name: String, category: String, title: String, input: F.Fields, status: String,
      output: String? = nil, exitCode: Int? = nil, paths: [String] = []
    ) -> F.Fields {
      var fields: F.Fields = [
        "kind": "tool_call", "call_id": id, "name": name, "category": category, "title": title, "input": input,
        "paths": paths, "status": status,
      ]
      if let output { fields["output"] = output }
      if let exitCode { fields["exit_code"] = exitCode }
      return entry(seq, turn: 1, fields)
    }

    /// A session's conversation: older exchanges to page back through, then the latest turn.
    static func conversation(_ session: String) -> [F.Fields] {
      var entries: [F.Fields] = []
      for index in 0..<30 {
        entries.append(
          entry(
            entries.count, turn: 0,
            ["kind": index.isMultiple(of: 2) ? "user" : "assistant", "text": "Earlier message \(index + 1)."]))
      }
      entries.append(entry(entries.count, turn: 1, ["kind": "user", "text": "Make the sidebar keep its width."]))
      entries.append(
        entry(
          entries.count, turn: 1,
          [
            "kind": "assistant",
            "text": "I'll look at how the sidebar is laid out first, then fix the **width** rule.",
          ]))
      entries.append(
        toolCall(
          entries.count, id: "call-1", name: "Bash", category: "command", title: "pnpm test sidebar",
          input: ["command": "pnpm test sidebar"], status: "completed",
          output: "✓ sidebar keeps its width (12 ms)\n✓ sidebar collapses (8 ms)\n\n2 passed", exitCode: 0))
      entries.append(
        toolCall(
          entries.count, id: "call-2", name: "Read", category: "file_read", title: "src/Sidebar.swift",
          input: ["file_path": "src/Sidebar.swift"], status: "completed", output: "struct Sidebar: View { … }"))
      entries.append(
        toolCall(
          entries.count, id: "call-3", name: "Edit", category: "file_edit", title: "src/Sidebar.swift",
          input: [
            "file_path": "src/Sidebar.swift", "old_string": "  .frame(width: 300)\n  .padding(4)",
            "new_string": "  .frame(width: min(328, width - 56))\n  .padding(4)",
          ], status: "completed", output: "The file was updated.", paths: ["src/Sidebar.swift"]))
      entries.append(
        toolCall(
          entries.count, id: "call-4", name: "Bash", category: "command", title: "rm -rf build",
          input: [
            "command": "rm -rf build"
          ], status: "declined"))
      entries.append(
        entry(
          entries.count, turn: 1,
          [
            "kind": "todos",
            "items": [
              ["text": "Read the sidebar layout", "status": "completed"],
              ["text": "Fix the width rule", "status": "in_progress"],
              ["text": "Run the layout tests", "status": "pending"],
            ],
          ]))
      entries.append(entry(entries.count, turn: 2, ["kind": "user", "text": "Run the layout tests again."]))
      entries.append(
        toolCall(
          entries.count, id: "call-5", name: "Bash", category: "command", title: "pnpm test layout",
          input: ["command": "pnpm test layout"], status: session == "s-sidebar" ? "running" : "failed",
          output: session == "s-sidebar" ? nil : "1 failed", exitCode: session == "s-sidebar" ? nil : 1))
      return entries
    }
  }
#endif
