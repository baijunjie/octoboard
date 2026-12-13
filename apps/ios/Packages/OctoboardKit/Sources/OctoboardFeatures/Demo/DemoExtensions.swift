#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol
  import Synchronization

  /// The demo laptop's extension library: a few skills and plugins, a marketplace with its catalogue, and connectors
  /// (one signed in, one whose sign-in waits in a desktop window, one whose sign-in expired), listed, switched on and
  /// off, signed out and deleted as the daemon answers and broadcasts them, so Settings' Skills, plugins and connectors
  /// section can be seen working.
  enum DemoExtensions {
    private typealias F = ProtocolFixtures
    typealias Fields = ProtocolFixtures.Fields

    private struct State {
      var packages: [Fields] = DemoExtensions.startPackages
    }

    private static let state = Mutex(State())

    static func reset() { state.withLock { $0 = State() } }

    private static func package(
      _ id: String, kind: String, origin: String, name: String, description: String, skills: [Fields] = [],
      extra: Fields = [:]
    ) -> Fields {
      let installed = nowMilliseconds() - 86_400_000 * 6
      let fields: Fields = [
        "id": id, "kind": kind, "origin": origin, "name": name, "description": description, "skills": skills,
        "auto_update": false, "enabled": true, "created_at": installed, "current_version": "v1",
        "versions": [
          ["id": "v1", "path": "/home/dev/.octoboard/extensions/\(id)/v1", "installed_at": installed] as Fields
        ],
      ]
      return fields.merging(extra) { _, new in new }
    }

    private static func skill(_ name: String, _ description: String, dir: String = "") -> Fields {
      ["name": name, "dir": dir, "description": description]
    }

    private static func remote(_ url: String, oauth: Bool) -> Fields {
      var server: Fields = [
        "type": "remote", "url": url, "transport": "streamable_http", "headers": Fields(),
      ]
      if oauth { server["oauth"] = Fields() }
      return server
    }

    private static var startPackages: [Fields] {
      let now = nowMilliseconds()
      return [
        package(
          "x-review", kind: "skill", origin: "import", name: "code-review",
          description: "Reviews a diff for correctness, naming and missing tests",
          skills: [skill("code-review", "Reviews a diff for correctness, naming and missing tests")]),
        package(
          "x-release", kind: "skill", origin: "built_in", name: "release-notes",
          description: "Writes release notes from the merged pull requests",
          skills: [skill("release-notes", "Writes release notes from the merged pull requests")]),
        package(
          "x-swift", kind: "plugin", origin: "marketplace", name: "swift-tools",
          description: "Swift formatting, a test runner and the Swift documentation as skills",
          skills: [
            skill("swift-format", "Formats Swift sources as the project's style says", dir: "skills/swift-format"),
            skill("swift-test", "Runs the package's tests and reads the failures", dir: "skills/swift-test"),
          ],
          extra: [
            "marketplace": "m-acme", "marketplace_name": "Acme tools", "version": "1.4.0", "auto_update": true,
            "servers": ["swift-docs"],
          ]),
        package(
          "x-github", kind: "connector", origin: "created", name: "github",
          description: "Issues and pull requests of the team's repositories",
          extra: [
            "connector": remote("https://mcp.github.example.com/mcp", oauth: true), "connector_revision": 3,
            "connector_sign_in": ["state": "signed_in", "signed_in_at": now - 3_600_000 * 20] as Fields,
          ]),
        package(
          "x-docs", kind: "connector", origin: "created", name: "docs",
          description: "The product documentation's search",
          extra: [
            "connector": remote("https://docs.example.com/mcp", oauth: true), "connector_revision": 1,
            "connector_sign_in": ["state": "signed_out", "waiting_run": 2] as Fields,
          ]),
        package(
          "x-tracker", kind: "connector", origin: "created", name: "tracker",
          description: "The issue tracker",
          extra: [
            "connector": remote("https://tracker.example.com/mcp", oauth: true), "connector_revision": 2,
            "connector_sign_in": [
              "state": "expired", "error": "invalid_grant: the refresh token was revoked",
            ] as Fields,
          ]),
        package(
          "x-files", kind: "connector", origin: "created", name: "files",
          description: "Reads the shared notes folder",
          extra: [
            "connector": [
              "type": "local", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "~/notes"],
              "env": ["LOG_LEVEL": ["kind": "plain", "text": "info"] as Fields] as Fields,
            ] as Fields,
            "connector_revision": 1,
          ]),
      ]
    }

    private static let marketplace: Fields = [
      "id": "m-acme", "name": "Acme tools", "format": "claude", "source": "acme/claude-plugins",
      "refreshed_at": nowMilliseconds() - 3_600_000 * 3, "created_at": nowMilliseconds() - 86_400_000 * 30,
    ]

    private static let catalogue: [Fields] = [
      [
        "name": "swift-tools", "description": "Swift formatting, a test runner and the Swift documentation as skills",
        "version": "1.4.0", "installable": true, "extension": "x-swift",
      ],
      [
        "name": "sql-helper", "description": "Explains and tunes SQL queries", "version": "0.9.2",
        "installable": true,
      ],
      ["name": "design-kit", "description": "Figma frames as reference images", "installable": false],
    ]

    /// Answers a request about the extension library; false for any other request.
    static func answer(_ request: ControlInput.Request, on connection: ScriptedConnection) -> Bool {
      let id: any Sendable = request.id ?? NSNull()
      switch request.body {
      case .listExtensions:
        let packages = state.withLock { $0.packages }
        connection.deliver(F.frame(["type": "extension_list", "id": id, "extensions": packages]))
      case .listExtensionMarketplaces:
        connection.deliver(F.frame(["type": "extension_marketplace_list", "id": id, "marketplaces": [marketplace]]))
      case .listMarketplacePlugins(let list):
        connection.deliver(
          F.frame([
            "type": "marketplace_plugins_listed", "id": id, "marketplace": list.marketplace, "plugins": catalogue,
          ]))
      case .getExtensionRules(let get):
        let rules: [Fields] =
          get.extension == "x-swift"
          ? [["console_ids": ["c-octo", "c-home"], "session_kinds": "project", "agents": ["claude"]] as Fields]
          : [["session_kinds": "both"] as Fields]
        connection.deliver(
          F.frame([
            "type": "extension_rules", "id": id, "extension": get.extension, "rules": rules, "revision": 1,
            "max_rules": 8,
          ]))
      case .checkExtensionUpdates:
        connection.deliver(F.frame(["type": "extension_updates_checked", "id": id, "updates": [Fields]()]))
      case .listExtensionFiles(let list):
        let files: [Fields] =
          list.extension == "x-swift"
          ? [
            ["path": ".claude-plugin/plugin.json", "kind": "file", "size": 412],
            ["path": "skills/swift-format/SKILL.md", "kind": "file", "size": 1_840],
            ["path": "skills/swift-test/SKILL.md", "kind": "file", "size": 2_210],
          ] : [["path": "SKILL.md", "kind": "file", "size": 1_204]]
        connection.deliver(F.frame(["type": "extension_files", "id": id, "extension": list.extension, "files": files]))
      case .readExtensionFile(let read):
        let text = "---\nname: \(read.path)\n---\n\nFollow the project's conventions, and say what you changed.\n"
        connection.deliver(
          F.frame([
            "type": "extension_file_read", "id": id, "extension": read.extension,
            "file": [
              "path": read.path, "truncated": false, "size": text.utf8.count, "kind": "text", "text": text,
            ] as Fields,
          ]))
      case .setExtensionEnabled(let set):
        guard set.skill == nil, set.server == nil else { return false }
        change(set.extension, on: connection) { $0["enabled"] = set.enabled }
        connection.deliver(F.ack(id: request.id))
      case .signOutConnector(let signOut):
        change(signOut.extension, on: connection) { $0["connector_sign_in"] = ["state": "signed_out"] as Fields }
        connection.deliver(F.ack(id: request.id))
      case .cancelConnectorSignIn(let cancel):
        change(cancel.extension, on: connection) { $0["connector_sign_in"] = ["state": "signed_out"] as Fields }
        connection.deliver(
          F.frame(["type": "connector_sign_in_ended", "extension": cancel.extension, "run": 2, "outcome": "cancelled"]))
        connection.deliver(F.ack(id: request.id))
      case .deleteExtension(let delete):
        state.withLock { $0.packages.removeAll { $0["id"] as? String == delete.extension } }
        broadcast(on: connection)
        connection.deliver(F.ack(id: request.id))
      default:
        return false
      }
      return true
    }

    /// Changes a package as the daemon would, and broadcasts the library.
    private static func change(_ id: String, on connection: ScriptedConnection, _ apply: (inout Fields) -> Void) {
      state.withLock { held in
        guard let index = held.packages.firstIndex(where: { $0["id"] as? String == id }) else { return }
        apply(&held.packages[index])
      }
      broadcast(on: connection)
    }

    private static func broadcast(on connection: ScriptedConnection) {
      let packages = state.withLock { $0.packages }
      connection.deliver(F.frame(["type": "extension_list", "extensions": packages]))
    }
  }
#endif
