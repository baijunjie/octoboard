#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol
  import Synchronization
  import notify

  /// The demo laptop as the daemon that lent dialogs are published to, for the UI tests, asked for by
  /// `-demoDialogLog <file>`: each request the app sends is appended to the file as its JSON, one a line, and the
  /// Darwin notification `dev.octoboard.demo.dialogs.answer` answers as an application would, with the dialog id and
  /// the choice id in `<file>.answer`, one a line. `dev.octoboard.demo.dialogs.fail` makes the daemon report a failure
  /// of its own, and `-demoDialogRefuse <type>` refuses every request of that type.
  ///
  /// `-demoDialogVanish delete|onlyAgent` takes away what a session's change dialog is about, `s-sidebar` or the agents
  /// it could be handed to, as `dev.octoboard.demo.dialogs.vanish` is posted; `-demoDialogVanishFirst YES` does so
  /// before the refusal instead.
  enum DemoClientDialogs {
    private typealias F = ProtocolFixtures

    private static let log = UserDefaults.standard.string(forKey: "demoDialogLog")
    private static let writing = Mutex(())

    /// Records `request` and answers it where it is a publication, a withdrawal or refused; false for any other.
    static func answer(_ request: ControlInput.Request, on connection: ScriptedConnection) -> Bool {
      guard let log, let line = try? JSONEncoder().encode(request) else { return false }
      writing.withLock { _ in
        if !FileManager.default.fileExists(atPath: log) { FileManager.default.createFile(atPath: log, contents: nil) }
        guard let file = FileHandle(forWritingAtPath: log) else { return }
        defer { try? file.close() }
        _ = try? file.seekToEnd()
        try? file.write(contentsOf: line + Data("\n".utf8))
      }
      let type = (try? JSONSerialization.jsonObject(with: line) as? [String: Any])?["type"] as? String
      if type == UserDefaults.standard.string(forKey: "demoDialogRefuse") {
        if UserDefaults.standard.bool(forKey: "demoDialogVanishFirst") { vanish(on: connection) }
        connection.deliver(F.error(id: request.id, code: "request_failed", message: "Refused."))
        return true
      }
      switch request.body {
      case .publishClientDialog, .withdrawClientDialog:
        connection.deliver(F.ack(id: request.id))
        return true
      default:
        return false
      }
    }

    private static func vanish(on connection: ScriptedConnection) {
      switch UserDefaults.standard.string(forKey: "demoDialogVanish") {
      case "delete": connection.deliver(F.sessionDeleted("s-sidebar"))
      case "onlyAgent":
        connection.deliver(
          F.frame(["type": "settings_updated", "settings": F.settings(["added_agents": ["claude"]])]))
      default: break
      }
    }

    /// Takes the test's notifications for `daemon`.
    static func follow(_ daemon: ScriptedLink) {
      guard let log else { return }
      var token: Int32 = 0
      notify_register_dispatch("dev.octoboard.demo.dialogs.answer", &token, .main) { _ in
        guard let answer = try? String(contentsOfFile: log + ".answer", encoding: .utf8) else { return }
        let lines = answer.split(separator: "\n").map(String.init)
        guard lines.count == 2 else { return }
        daemon.current?.deliver(
          F.frame(["type": "client_dialog_answered", "dialog": lines[0], "choice": lines[1]]))
      }
      notify_register_dispatch("dev.octoboard.demo.dialogs.vanish", &token, .main) { _ in
        if let connection = daemon.current { vanish(on: connection) }
      }
      notify_register_dispatch("dev.octoboard.demo.dialogs.fail", &token, .main) { _ in
        daemon.current?.deliver(F.error(id: nil, code: "request_failed", message: "The demo failed."))
      }
    }
  }
#endif
