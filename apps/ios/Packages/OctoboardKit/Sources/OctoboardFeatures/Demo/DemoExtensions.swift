#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol
  import Synchronization

  /// The demo laptop's extension library: a few skills and plugins, a marketplace with its catalogue, and connectors
  /// (one signed in and tested, one whose sign-in waits in a desktop window, one whose sign-in expired, a local one
  /// missing a variable), and the plugin's two MCP servers (a local one whose variable the environment does not set,
  /// and a remote one whose sign-in expired as its address changed, overridden by an agent's own server); listed,
  /// switched on and off, tested, configured, signed out and deleted as the daemon answers and broadcasts them, so
  /// Settings' Skills, plugins and connectors section can be seen working. Saving a plugin server from a revision it
  /// has moved on from is refused with `plugin_server_changed`, as the daemon refuses it. Import inspects the sources
  /// `sources` names (skills with a marketplace, a marketplace alone, searches cut short, a plugin) and imports a package
  /// or the skills chosen, refusing a name the library's imported packages hold.
  enum DemoExtensions {
    private typealias F = ProtocolFixtures
    typealias Fields = ProtocolFixtures.Fields

    private struct State {
      var packages: [Fields] = DemoExtensions.startPackages
    }

    private static let state = Mutex(State())

    static func reset() { state.withLock { $0 = State() } }

    /// The source `-demoImportSource <source>` names: the Skills tab opens with the Import sheet over it, the source
    /// typed and Import pressed, for screenshots of what it found; an empty source opens the sheet as it starts.
    static var importSource: String? { UserDefaults.standard.string(forKey: "demoImportSource") }

    /// Where `-demoQueuedFailures page|sheet|twice` queues failures as the section opens: over the section, or over the
    /// Import sheet opened for them. The first is refused with `agent_not_added`, whose remedy steers Settings to Add
    /// agent, and the last with a code of no remedy, to be said over Settings once Add agent closes; `twice` puts a
    /// second `agent_not_added` between them, over the section, whose remedy is then pressed over Settings' own alert.
    static var queuedFailuresPlace: String? { UserDefaults.standard.string(forKey: "demoQueuedFailures") }

    @MainActor
    static func queuedFailures(_ l: Localizer) -> [DialogFailure] {
      let notAdded = { (agent: String, title: String) in
        l.failure(
          RequestError.daemon(DaemonError(code: "agent_not_added", params: ["agent": agent], message: "Refused.")),
          title: l.shared(title))
      }
      return [notAdded("codex", "settings.extensions.update.failedTitle.plugin")]
        + (queuedFailuresPlace == "twice" ? [notAdded("grok", "settings.extensions.update.failedTitle.skill")] : [])
        + [
          l.failure(
            RequestError.daemon(DaemonError(code: "demo_refused", message: "Refused.")),
            title: l.shared("settings.extensions.connection.testFailedTitle"))
        ]
    }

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
            "servers": ["swift-docs", "swift-forums"],
            "plugin_servers": [
              [
                "name": "swift-docs", "revision": 0,
                "definition": [
                  "type": "local", "command": "npx", "args": ["-y", "swift-docs-mcp", "--root", "${DOCS_ROOT}"],
                  "env": ["DOCS_TOKEN": ["kind": "env", "text": "${DOCS_TOKEN}"] as Fields] as Fields,
                ] as Fields,
                "named_variables": [
                  ["name": "DOCS_ROOT", "places": ["args"]] as Fields,
                  ["name": "DOCS_TOKEN", "places": ["env"]] as Fields,
                ],
                "variables": ["DOCS_ROOT": ["kind": "plain", "text": "~/Developer/docs"] as Fields] as Fields,
                "missing_variables": ["DOCS_TOKEN"],
                "connection": [
                  "result": "left_out", "reason": "variable_not_set", "at": now - 60_000 * 12,
                ] as Fields,
              ] as Fields,
              [
                "name": "swift-forums", "revision": 2,
                "definition": [
                  "type": "remote", "url": "https://forums.example.com/${FORUM_REGION}/mcp",
                  "transport": "streamable_http", "headers": Fields(),
                ] as Fields,
                "named_variables": [["name": "FORUM_REGION", "places": ["url"]] as Fields],
                "variables": ["FORUM_REGION": ["kind": "plain", "text": "eu"] as Fields] as Fields,
                "oauth": Fields(),
                "sign_in": [
                  "state": "expired", "expiry": "address_changed", "address_changed_through": "variable",
                ] as Fields,
                "overridden_by": [["agent": "claude", "source": "account_config"] as Fields],
              ] as Fields,
            ],
          ]),
        package(
          "x-github", kind: "connector", origin: "created", name: "github",
          description: "Issues and pull requests of the team's repositories",
          extra: [
            "connector": remote("https://mcp.github.example.com/mcp", oauth: true), "connector_revision": 3,
            "connector_sign_in": ["state": "signed_in", "signed_in_at": now - 3_600_000 * 20] as Fields,
            "connection": ["result": "connected", "tools": 24, "at": now - 60_000 * 40] as Fields,
            "overridden_by": [
              ["agent": "codex", "source": "project_config", "project": "p-website"] as Fields
            ],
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
              "env": [
                "LOG_LEVEL": ["kind": "plain", "text": "info"] as Fields,
                "NOTES_TOKEN": ["kind": "env", "text": "${NOTES_TOKEN}"] as Fields,
              ] as Fields,
            ] as Fields,
            "connector_revision": 1, "connector_missing_variables": ["NOTES_TOKEN"],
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
          ? [["workspace_ids": ["c-octo", "c-home"], "session_kinds": "project", "agents": ["claude"]] as Fields]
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
        guard set.skill == nil else { return false }
        change(set.extension, on: connection) { pkg in
          guard let server = set.server else {
            pkg["enabled"] = set.enabled
            return
          }
          var disabled = Set(pkg["disabled_servers"] as? [String] ?? [])
          if set.enabled { disabled.remove(server) } else { disabled.insert(server) }
          pkg["disabled_servers"] = disabled.sorted()
        }
        connection.deliver(F.ack(id: request.id))
      case .signOutConnector(let signOut):
        change(signOut.extension, on: connection) { pkg in
          setSignIn(&pkg, server: signOut.server, ["state": "signed_out"])
        }
        connection.deliver(F.ack(id: request.id))
      case .cancelConnectorSignIn(let cancel):
        change(cancel.extension, on: connection) { pkg in
          setSignIn(&pkg, server: cancel.server, ["state": "signed_out"])
        }
        var ended: Fields = [
          "type": "connector_sign_in_ended", "extension": cancel.extension, "run": 2, "outcome": "cancelled",
        ]
        if let server = cancel.server { ended["server"] = server }
        connection.deliver(F.frame(ended))
        connection.deliver(F.ack(id: request.id))
      case .testConnector(let test):
        var check: Fields = [:]
        change(test.extension, on: connection) { pkg in
          if let name = test.server {
            changeServer(&pkg, name) { server in
              check = connectionCheck(
                missing: server["missing_variables"] as? [String] ?? [],
                signIn: server["sign_in"] as? Fields, tools: 9)
              server["connection"] = check
            }
          } else {
            check = connectionCheck(
              missing: pkg["connector_missing_variables"] as? [String] ?? [],
              signIn: pkg["connector_sign_in"] as? Fields, tools: 24)
            pkg["connection"] = check
          }
        }
        var tested: Fields = ["type": "connector_tested", "id": id, "extension": test.extension, "connection": check]
        if let server = test.server { tested["server"] = server }
        connection.deliver(F.frame(tested))
      case .updatePluginServer(let update):
        let current = state.withLock { held -> Int? in
          let pkg = held.packages.first { $0["id"] as? String == update.extension }
          let servers = pkg?["plugin_servers"] as? [Fields] ?? []
          return servers.first { $0["name"] as? String == update.server }?["revision"] as? Int
        }
        // A save without a base revision applies whatever the revision, as the daemon applies it.
        guard update.baseRevision.map({ $0 == current }) ?? true else {
          connection.deliver(
            F.error(
              id: request.id, code: "plugin_server_changed",
              message: "The MCP server was changed elsewhere since it was read."))
          return true
        }
        change(update.extension, on: connection) { pkg in
          changeServer(&pkg, update.server) { server in apply(update, to: &server) }
        }
        connection.deliver(F.ack(id: request.id))
      case .inspectExtensionSource(let inspect):
        connection.deliver(inspected(inspect.source, id: id))
      case .importExtension(let importing):
        // A source the demo knows that is no one package is refused, as the daemon refuses it.
        if let known = sources[importing.path], known.package == nil {
          connection.deliver(notRecognised(importing.path, id: request.id))
          return true
        }
        let name = packageSource(importing.path)?.name ?? DemoExtensions.name(of: importing.path)
        guard let pkg = imported([name], on: connection, id: request.id)?.first else { return true }
        connection.deliver(F.frame(["type": "extension_imported", "id": id, "extension": pkg]))
      case .importExtensionSkills(let importing):
        let listed = sources[importing.source]?.skills ?? []
        let names = importing.skills.compactMap { path in listed.first { $0.path == path }?.name }
        guard !importing.skills.isEmpty, names.count == importing.skills.count else {
          connection.deliver(
            F.error(
              id: request.id, code: "extension_not_recognised", message: "No SKILL.md there",
              params: ["path": importing.skills.first ?? importing.source]))
          return true
        }
        guard let packages = imported(names, on: connection, id: request.id) else { return true }
        connection.deliver(F.frame(["type": "extension_skills_imported", "id": id, "extensions": packages]))
      case .deleteExtension(let delete):
        state.withLock { $0.packages.removeAll { $0["id"] as? String == delete.extension } }
        broadcast(on: connection)
        connection.deliver(F.ack(id: request.id))
      default:
        return false
      }
      return true
    }

    /// What a source the demo knows holds: one package, or skills (listed by path) and whether it is a marketplace and
    /// its search was cut short. Any other source is a folder holding one skill, named after it.
    private struct DemoSource {
      var package: (kind: String, name: String, description: String)?
      var skills: [(path: String, name: String, description: String?)] = []
      var marketplace = false
      var truncated = false
    }

    private static let sources: [String: DemoSource] = [
      "acme/agent-skills": DemoSource(
        skills: [
          ("skills/changelog", "changelog", "Writes the changelog entry for a release from its merged pull requests"),
          ("skills/pr-review", "pr-review", "Reviews a pull request for correctness and missing tests"),
          ("skills/tidy-commits", "tidy-commits", "Squashes and rewords a branch's commits before it is merged"),
          ("tools/sql-explain", "sql-explain", nil),
        ], marketplace: true),
      "acme/agent-plugins": DemoSource(marketplace: true),
      "acme/monorepo": DemoSource(
        skills: [("docs/skills/style-guide", "style-guide", "Applies the docs style guide")], truncated: true),
      "acme/huge-plugins": DemoSource(marketplace: true, truncated: true),
      "acme/release-kit": DemoSource(
        package: ("plugin", "release-kit", "Cuts, signs and publishes a release")),
    ]

    private static func packageSource(_ source: String) -> (kind: String, name: String, description: String)? {
      sources[source]?.package
    }

    /// The name a folder or archive is imported under: its last part, without a `.zip`.
    private static func name(of path: String) -> String {
      let last = path.split(separator: "/").last.map(String.init) ?? path
      return last.hasSuffix(".zip") ? String(last.dropLast(4)) : last
    }

    private static func inspected(_ source: String, id: any Sendable) -> String {
      var reply: Fields = ["type": "extension_source_inspected", "id": id, "skills": [Fields](), "marketplace": false]
      guard let known = sources[source] else {
        reply["package"] = ["kind": "skill", "name": name(of: source)] as Fields
        return F.frame(reply)
      }
      if let pkg = known.package {
        reply["package"] = ["kind": pkg.kind, "name": pkg.name, "description": pkg.description] as Fields
      }
      reply["skills"] = known.skills.map { skill -> Fields in
        var fields: Fields = ["path": skill.path, "name": skill.name]
        if let description = skill.description { fields["description"] = description }
        return fields
      }
      reply["marketplace"] = known.marketplace
      if known.truncated { reply["truncated"] = true }
      return F.frame(reply)
    }

    private static func notRecognised(_ source: String, id: String?) -> String {
      F.error(
        id: id, code: "extension_not_recognised", message: "\(source) is not a skill or plugin",
        params: ["path": source])
    }

    /// Adds an imported package of each name, all or none: one the library's imported packages already hold, compared
    /// without regard to case, refuses the lot with `extension_name_taken`, as the daemon does. Broadcasts the library
    /// and gives the packages, nil after a refusal.
    private static func imported(_ names: [String], on connection: ScriptedConnection, id: String?) -> [Fields]? {
      let taken = state.withLock { held in
        Set(
          held.packages.filter { $0["origin"] as? String == "import" }.compactMap {
            ($0["name"] as? String)?.lowercased()
          })
      }
      if let clash = names.first(where: { taken.contains($0.lowercased()) }) {
        connection.deliver(
          F.error(
            id: id, code: "extension_name_taken", message: "\(clash) is already installed", params: ["name": clash]))
        return nil
      }
      let packages = names.map { name in
        let kind = sources.values.compactMap(\.package).first { $0.name == name }?.kind ?? "skill"
        let description = sources.values.flatMap(\.skills).first { $0.name == name }?.description ?? ""
        return package(
          "x-import-\(name)", kind: kind, origin: "import", name: name, description: description,
          skills: kind == "skill" ? [skill(name, description)] : [])
      }
      state.withLock { $0.packages.append(contentsOf: packages) }
      broadcast(on: connection)
      return packages
    }

    /// Sets the sign-in of a connector, or of the plugin's server named.
    private static func setSignIn(_ pkg: inout Fields, server: String?, _ signIn: Fields) {
      guard let server else {
        pkg["connector_sign_in"] = signIn
        return
      }
      changeServer(&pkg, server) { $0["sign_in"] = signIn }
    }

    private static func changeServer(_ pkg: inout Fields, _ name: String, _ apply: (inout Fields) -> Void) {
      guard var servers = pkg["plugin_servers"] as? [Fields],
        let index = servers.firstIndex(where: { $0["name"] as? String == name })
      else { return }
      apply(&servers[index])
      pkg["plugin_servers"] = servers
    }

    /// What a test finds, as the daemon would: left out for a variable not set, refused for a sign-in that is not
    /// signed in, else connected with `tools` tools.
    private static func connectionCheck(missing: [String], signIn: Fields?, tools: Int) -> Fields {
      let at = nowMilliseconds()
      if !missing.isEmpty { return ["result": "left_out", "reason": "variable_not_set", "at": at] }
      if let signIn, signIn["state"] as? String != "signed_in" {
        return ["result": "auth_required", "failure": "sign_in_needed", "at": at]
      }
      return ["result": "connected", "tools": tools, "at": at]
    }

    /// Applies what `update_plugin_server` gives to the server, as the daemon would: each map present replaces the one
    /// held (a secret given a value reads as one that is set), the variables given are no longer missing, and the
    /// revision moves on.
    private static func apply(_ update: ControlInput.RequestBody.UpdatePluginServer, to server: inout Fields) {
      func values(_ given: [String: ControlInput.ConnectorValueInput]) -> Fields {
        given.reduce(into: Fields()) { out, item in
          switch item.value {
          case .plain(let plain): out[item.key] = ["kind": "plain", "text": plain.text] as Fields
          case .env(let env): out[item.key] = ["kind": "env", "text": env.text] as Fields
          case .secret(let secret):
            out[item.key] = ["kind": "secret", "set": secret.value != nil || secret.set == true] as Fields
          case .unrecognized: break
          }
        }
      }
      for (key, given) in [("variables", update.variables), ("env", update.env), ("headers", update.headers)] {
        switch given {
        case .value(let map): server[key] = map.isEmpty ? nil : values(map)
        case .null: server[key] = nil
        case .absent: break
        }
      }
      switch update.oauth {
      case .value(let oauth):
        var held: Fields = [:]
        if let clientId = oauth.clientId, !clientId.isEmpty { held["client_id"] = clientId }
        if let secret = oauth.clientSecret, held["client_id"] != nil {
          held["client_secret"] = values(["secret": secret])["secret"]
        }
        server["oauth"] = held
        if server["sign_in"] == nil { server["sign_in"] = ["state": "signed_out"] as Fields }
      case .null:
        server["oauth"] = nil
        server["sign_in"] = nil
      case .absent: break
      }
      let given = Set((server["variables"] as? Fields ?? [:]).keys)
      let missing = (server["missing_variables"] as? [String] ?? []).filter { !given.contains($0) }
      server["missing_variables"] = missing.isEmpty ? nil : missing
      server["revision"] = (server["revision"] as? Int ?? 0) + 1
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
