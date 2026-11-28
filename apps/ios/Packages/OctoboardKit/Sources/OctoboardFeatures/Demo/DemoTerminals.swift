#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol
  import Synchronization

  /// The demo daemon's answers for the Terminal panel: starting, renaming and closing shell terminals, each followed by
  /// the broadcast every client sees.
  enum DemoTerminals {
    private typealias F = ProtocolFixtures

    private static let count = Mutex(1)

    static func answer(_ request: ControlInput.Request, on connection: ScriptedConnection) -> Bool {
      switch request.body {
      case .createShellTerminal(let create):
        let number = count.withLock {
          $0 += 1
          return $0
        }
        // The app opens project terminals only.
        var terminal = F.shellTerminal(id: "t-\(number)", project: create.project ?? "")
        terminal["created_at"] = nowMilliseconds()
        terminal["cwd"] = "/home/dev/octoboard"
        terminal["title"] = "dev@laptop:~/octoboard"
        let created = terminal
        later(connection) {
          connection.deliver(F.frame(["type": "shell_terminal_upserted", "shell_terminal": created]))
          connection.deliver(
            F.frame(["type": "shell_terminal_created", "id": request.id ?? "", "shell_terminal": created]))
        }
      case .renameShellTerminal(let rename):
        var terminal = F.shellTerminal(id: rename.shellTerminal, project: "p-octoboard")
        terminal["title"] = rename.title
        terminal["renamed"] = true
        let renamed = terminal
        later(connection) {
          connection.deliver(F.frame(["type": "shell_terminal_upserted", "shell_terminal": renamed]))
          connection.deliver(F.ack(id: request.id))
        }
      case .closeShellTerminal(let close):
        later(connection) {
          connection.deliver(F.frame(["type": "shell_terminal_deleted", "shell_terminal": close.shellTerminal]))
          connection.deliver(F.ack(id: request.id))
        }
      default:
        return false
      }
      return true
    }

    private static func later(_ connection: ScriptedConnection, _ deliver: @escaping @Sendable () -> Void) {
      Task {
        try? await Task.sleep(for: .milliseconds(300))
        deliver()
      }
    }
  }
#endif
