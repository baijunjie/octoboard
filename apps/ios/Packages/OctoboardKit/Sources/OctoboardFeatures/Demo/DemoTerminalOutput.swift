#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol
  import OctoboardTransport

  /// The demo daemon's terminal streams: each session and shell terminal answers an attach as the daemon does (the
  /// replay mark, the size, the first paint), echoes what is typed, and follows a client that asks for a size. A
  /// query for the saved preview (no `history`) gets the screen alone and the stream closes. `-demoTerminal watching`
  /// starts every terminal at another client's size, so the screen is watched until taken over.
  enum DemoTerminalOutput {
    /// Agent-owned prompts used to check that answers reach the terminal as keystrokes.
    enum Prompt: String {
      case permission, question

      var instruction: String {
        switch self {
        case .permission: "Allow the build? (y/n)"
        case .question: "Which color? (r/b)"
        }
      }

      var answer: String {
        switch self {
        case .permission: "y"
        case .question: "b"
        }
      }

      var confirmation: String {
        switch self {
        case .permission: "Build allowed"
        case .question: "Color selected: blue"
        }
      }
    }

    static func open(
      _ target: String, query: [URLQueryItem], watching: Bool, prompt: Prompt? = nil,
      answered: @escaping @Sendable () -> Void = {}
    ) -> any TerminalConnection {
      // What was typed since the last Return, which a repaint keeps in the input box as an agent's TUI does.
      let typed = Typed()
      // The attach's replay goes out before anything the client sends is answered, as the daemon replays first: a
      // client that asks for its size as it opens (one that took the terminal over) gets it after the first paint.
      let replayed = Replayed()
      let terminal = ScriptedTerminal { sent, terminal in
        switch sent {
        case .input(let data):
          replayed.after {
            let shown = echo(data)
            let response = typed.add(shown, prompt: prompt)
            terminal.deliver(output: shown)
            if let response {
              terminal.deliver(output: response)
              answered()
            }
          }
        case .control(.resize(let size)):
          replayed.after {
            terminal.deliver(.event(.size(.init(cols: size.cols, rows: size.rows, held: true))))
            terminal.deliver(
              output: paint(target, cols: size.cols, rows: size.rows, typed: typed.text, notice: typed.notice(prompt)))
          }
        case .control(.watch):
          replayed.after { terminal.deliver(.event(.size(.init(cols: 120, rows: 36, held: watching)))) }
        default:
          break
        }
      }
      let preview = !query.contains { $0.name == "history" }
      let (cols, rows) = watching ? (120, 36) : (64, 30)
      Task {
        try? await Task.sleep(for: .milliseconds(150))
        let screen = paint(target, cols: cols, rows: rows, box: !preview, notice: prompt?.instruction)
        if preview {
          terminal.deliver(output: screen)
          terminal.end()
          return
        }
        terminal.deliver(.event(.replay(.init(length: screen.utf8.count, offset: 4096, answered: screen.utf8.count))))
        terminal.deliver(.event(.size(.init(cols: cols, rows: rows, held: watching))))
        terminal.deliver(output: screen)
        replayed.done()
        if UserDefaults.standard.string(forKey: "demoTerminal") == "reconnecting" {
          try? await Task.sleep(for: .milliseconds(750))
          terminal.end()
        }
      }
      return terminal
    }

    /// Holds what answers the client until the attach's replay has gone out, then runs it in order.
    private final class Replayed: @unchecked Sendable {
      private let lock = NSLock()
      private var finished = false
      private var held: [() -> Void] = []

      func after(_ answer: @escaping () -> Void) {
        let now = lock.withLock {
          if !finished { held.append(answer) }
          return finished
        }
        if now { answer() }
      }

      /// Runs the held answers one at a time, outside the lock, and lets later ones through only once none is left: an
      /// answer held meanwhile joins the end of the queue instead of overtaking those before it.
      func done() {
        while true {
          let next: (() -> Void)? = lock.withLock {
            guard !held.isEmpty else {
              finished = true
              return nil
            }
            return held.removeFirst()
          }
          guard let next else { return }
          next()
        }
      }
    }

    /// What was typed into one terminal since the last Return.
    private final class Typed: @unchecked Sendable {
      private let lock = NSLock()
      private var value = ""
      var text: String { lock.withLock { value } }
      private var answered = false

      func notice(_ prompt: Prompt?) -> String? {
        lock.withLock { answered ? prompt?.confirmation : prompt?.instruction }
      }

      func add(_ shown: String, prompt: Prompt?) -> String? {
        lock.withLock {
          let input = value + shown
          guard let end = input.range(of: "\r\n") else {
            value = input
            return nil
          }
          value = ""
          guard let prompt, !answered, input[..<end.lowerBound] == prompt.answer else { return nil }
          answered = true
          return prompt.confirmation
        }
      }
    }

    /// The shell's echo of what was typed: a line feed for Return, and the other control characters in caret
    /// notation (`^[` for Escape, `^C`), as a terminal with `echoctl` shows them, so the keys a phone keyboard lacks
    /// can be seen arriving.
    static func echo(_ data: Data) -> String {
      var text = ""
      for scalar in String(decoding: data, as: UTF8.self).unicodeScalars {
        switch scalar.value {
        case 0x0d: text += "\r\n"
        case 0x00..<0x20: text += "^" + String(UnicodeScalar(UInt8(scalar.value) + 0x40))
        case 0x7f: text += "^?"
        default: text.unicodeScalars.append(scalar)
        }
      }
      return text
    }

    /// Answers the composer's requests (a message or a command is taken, Stop interrupts, an image or a file is saved
    /// in parts), and the path links
    /// a terminal asks about: a file of the demo project's directory is a file there, anything else names nothing.

    static func answer(_ request: ControlInput.Request, on connection: ScriptedConnection) -> Bool {
      typealias F = ProtocolFixtures
      let id = request.id ?? ""
      switch request.body {
      case .sendMessage, .sendCommand, .writePastedImagePart, .deletePastedImageUpload, .writeAttachmentPart,
        .deleteAttachmentUpload:
        connection.deliver(F.ack(id: request.id))
      case .createAttachmentUpload:
        connection.deliver(F.frame(["type": "attachment_upload_created", "id": id, "upload": "demo-attachment"]))
      case .saveAttachment(let save):
        connection.deliver(
          F.frame([
            "type": "attachment_saved", "id": id,
            "path": "/home/dev/.octoboard/run/\(save.session)/attachments/attachment-1",
          ]))
      case .interruptSession(let interrupt):
        connection.deliver(
          F.frame([
            "type": "session_interrupted", "id": id, "session": interrupt.session, "interrupted": true,
            "status": "idle", "note": "The turn was interrupted.",
          ]))
        // The session goes back to idle, as the daemon broadcasts it.
        if let upsert = DemoRecords.setStatus("idle", of: interrupt.session) { connection.deliver(upsert) }
      case .createPastedImageUpload:
        connection.deliver(F.frame(["type": "pasted_image_upload_created", "id": id, "upload": "demo-upload"]))
      case .savePastedImage(let save):
        connection.deliver(
          F.frame([
            "type": "pasted_image_saved", "id": id,
            "path": "/home/dev/.octoboard/run/\(save.session)/pasted/paste-1-0.png",
          ]))
      case .probePathLinks(let probe):
        let known = Set(probe.project.map { DemoRepo.files(in: $0).map(\.path) } ?? [])
        let links: [F.Fields] = probe.paths.map { path in
          known.contains(path)
            ? ["path": path, "kind": "file", "view": ["path": path] as F.Fields]
            : ["path": path, "kind": "none"]
        }
        connection.deliver(F.frame(["type": "path_links", "id": id, "links": links]))
      default:
        return false
      }
      return true
    }

    /// A screen in the manner of an agent's TUI, laid out for `cols` by `rows`.
    static func paint(
      _ target: String, cols: Int, rows: Int, box: Bool = true, typed: String = "", notice: String? = nil
    ) -> String {
      let width = max(cols - 2, 10)
      let bar = String(repeating: "─", count: width)
      func line(_ text: String) -> String {
        let shown = String(text.prefix(width - 2))
        // As wide as the top and bottom edges: the two bars, a space, the text and its padding, `width` + 2 columns.
        return "│ " + shown + String(repeating: " ", count: max(0, width - 1 - shown.count)) + "│\r\n"
      }
      var out = "\u{1b}c\u{1b}[?2004h"
      if UserDefaults.standard.bool(forKey: "demoScrollback") {
        for row in 1...100 { out += "History row \(row)\r\n" }
      }
      // `-steadyCursor YES`: a cursor that does not blink, as the UI tests launch the app; a blinking one's animation
      // keeps the app from ever being idle, which XCUITest waits for before each action.
      if UserDefaults.standard.bool(forKey: "steadyCursor") { out += "\u{1b}[2 q" }
      if let terminal = StoreDemo.terminal { return out + terminal }
      // `-demoMouse YES`: the program asks for clicks (normal tracking, SGR encoding), as Claude Code's and Codex's
      // TUIs do; a click comes back echoed.
      if UserDefaults.standard.bool(forKey: "demoMouse") { out += "\u{1b}[?1000h\u{1b}[?1006h" }
      out += "\u{1b}[1;38;5;208m✻ Welcome to the demo agent\u{1b}[0m  \u{1b}[2m(\(target))\u{1b}[0m\r\n\r\n"
      out += "\u{1b}[38;5;39m> \u{1b}[0mRefactor the terminal stream so replies name their offset\r\n\r\n"
      out += "\u{1b}[32m⏺\u{1b}[0m Reading \u{1b}[1mTerminalStream.swift\u{1b}[0m\r\n"
      out +=
        "\u{1b}[32m⏺\u{1b}[0m Updated \u{1b}[1mplanWrites\u{1b}[0m \u{1b}[32m+12\u{1b}[0m \u{1b}[31m-4\u{1b}[0m\r\n"
      out += "  \u{1b}[2m⎿  Tests: 27 passed\u{1b}[0m\r\n"
      out += "  Changed Sources/App/main.swift\r\n"
      out += "  See https://octoboard.dev for the protocol.\r\n\r\n"
      out += "中文输入：终端支持中文与宽字符。\r\n\r\n"
      // A saved preview is plain scrolling text, which wraps to the reader's width.
      guard box else { return out }
      let used = 12
      for _ in 0..<max(0, rows - used - 4 - (notice == nil ? 0 : 1)) { out += "\r\n" }
      if let notice { out += notice + "\r\n" }
      out += "╭" + bar + "╮\r\n"
      out += line("> " + typed)
      out += "╰" + bar + "╯\r\n"
      // The target again at the foot, which stays on screen where the first lines wrap off a narrow one.
      out += "\u{1b}[2m  (\(target)) · \(cols)×\(rows)\u{1b}[0m"
      out += "\u{1b}[\(rows - 2);\(5 + typed.count)H"
      if UserDefaults.standard.bool(forKey: "demoSuper") { out += "\u{1b}[=1u" }
      return out
    }
  }
#endif
