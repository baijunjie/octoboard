#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol
  import Synchronization

  /// The demo daemon's answers for the Processes panel: a few trees of `p-octoboard`'s sessions, one kept project
  /// process and one left behind, and one of the console session `s-coord`. Stop and Keep act on them.
  enum DemoProcesses {
    private typealias F = ProtocolFixtures

    private struct Tree {
      var id: String
      var session: String?
      var kept = false
      var command: String
      var cwd: String?
      var cwdMissing = false
      var age: Int
      var count: Int
      var memory: Int
      var ports: [Int] = []
      var keepable = true
      var reason: String?
    }

    private static let trees = Mutex<[Tree]>([
      Tree(
        id: "4121:1", session: "s-sidebar", command: "pnpm --filter @octoboard/ui dev --port 5173",
        cwd: "/home/dev/octoboard", age: 26 * 60, count: 6, memory: 412_000_000, ports: [5173, 24678]),
      Tree(
        id: "4388:1", session: "s-sidebar", command: "node scripts/watch-gallery.mjs", cwd: "/home/dev/octoboard",
        age: 9 * 60, count: 1, memory: 58_000_000, keepable: false, reason: "agent_command_group"),
      Tree(
        id: "5120:1", session: "s-sync", command: "cargo watch -x 'test -p octoboardd state::'",
        cwd: "/home/dev/octoboard/.worktrees/state-sync", age: 38 * 60, count: 3, memory: 1_210_000_000),
      Tree(
        id: "3022:1", kept: true, command: "python3 -m http.server 8000", cwd: "/home/dev/octoboard/docs",
        age: 3 * 3600, count: 1, memory: 21_000_000, ports: [8000]),
      Tree(
        id: "2988:1", command: "esbuild --watch", cwd: "/home/dev/octoboard/.worktrees/old-spike", cwdMissing: true,
        age: 26 * 3600, count: 2, memory: 96_000_000),
      Tree(
        id: "6001:1", session: "s-coord", command: "tail -f /var/log/octoboard/daemon.log", cwd: "/home/dev",
        age: 40, count: 1, memory: 2_400_000),
    ])

    /// The process counts the trees make, as `all_processes_listed` gives them: `s-coord`'s trees, then `p-octoboard`'s
    /// (every other tree, as its Processes panel lists them), each with its trees' memory summed; an owner with no tree
    /// left is not counted.
    static func counts() -> [ProtocolFixtures.Fields] {
      let groups: [(key: String, id: String, trees: [Tree])] = [
        ("session_id", "s-coord", trees(ownedBy: .init(sessionId: "s-coord"))),
        ("project_id", "p-octoboard", trees(ownedBy: .init(projectId: "p-octoboard"))),
      ]
      return groups.filter { !$0.trees.isEmpty }.map { group in
        [group.key: group.id, "trees": group.trees.count, "memory_bytes": group.trees.reduce(0) { $0 + $1.memory }]
      }
    }

    static func answer(_ request: ControlInput.Request, on connection: ScriptedConnection) -> Bool {
      switch request.body {
      case .listProcesses(let target):
        let now = nowMilliseconds()
        let frames: [F.Fields] = trees(ownedBy: target).map { tree in
          var fields: F.Fields = [
            "id": tree.id, "kept": tree.kept, "command": tree.command,
            "cwd": tree.cwd.map { $0 as any Sendable } ?? NSNull(), "cwd_missing": tree.cwdMissing,
            "started_at": now - tree.age * 1000, "process_count": tree.count, "memory_bytes": tree.memory,
            "ports": tree.ports, "http_ports": tree.ports.filter { $0 != 24678 }, "keepable": tree.keepable,
          ]
          if let session = tree.session { fields["session_id"] = session }
          if let reason = tree.reason { fields["unkeepable_reason"] = reason }
          return fields
        }
        reply(connection, ["type": "processes_listed", "id": request.id ?? "", "trees": frames])
      case .stopProcesses(let stop):
        trees.withLock { $0.removeAll { stop.ids.contains($0.id) } }
        reply(connection, ["type": "processes_stopped", "id": request.id ?? "", "ids": stop.ids])
      case .keepProcesses(let keep):
        trees.withLock { trees in
          for index in trees.indices where keep.ids.contains(trees[index].id) {
            trees[index].session = nil
            trees[index].kept = true
          }
        }
        reply(connection, ["type": "processes_kept", "id": request.id ?? "", "ids": keep.ids])
      default:
        return false
      }
      return true
    }

    /// The trees a Processes panel lists for `target`: a console session's own, or, for the project, every tree but
    /// the console session `s-coord`'s.
    private static func trees(ownedBy target: ControlInput.RequestBody.ListProcesses) -> [Tree] {
      if UserDefaults.standard.bool(forKey: "demoEmptyProcesses") { return [] }
      return trees.withLock { trees in
        trees.filter { tree in
          if let session = target.sessionId { return tree.session == session }
          return tree.session != "s-coord"
        }
      }
    }

    private static func reply(_ connection: ScriptedConnection, _ fields: F.Fields) {
      Task {
        try? await Task.sleep(for: .milliseconds(200))
        connection.deliver(F.frame(fields))
      }
    }
  }
#endif
