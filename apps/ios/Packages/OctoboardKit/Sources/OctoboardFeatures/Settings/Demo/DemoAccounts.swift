#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol
  import Synchronization

  /// The demo device's Accounts data: the providers its snapshot serves, what it sends after the snapshot (the added
  /// agents, their accounts and tags, the quota readings, the CLI versions), and its replies to the section's requests,
  /// which change what it holds so the screens can be tried. `-demoAccounts agent|account|mcp` opens Agent
  /// accounts on that screen (each step opens the next), and `-demoError <code>` shows that daemon failure as an alert.
  enum DemoAccounts {
    private typealias F = ProtocolFixtures

    /// What the demo changes: the added agents, which accounts and default accounts are turned off, and the accounts
    /// the user removed.
    private struct Held {
      var added = UserDefaults.standard.bool(forKey: "demoNoAgents") ? [] : ["claude", "codex"]
      var disabled: Set<String> = ["t1"]
      var disabledDefaults: Set<String> = []
      var removed: Set<String> = []
      var providerSettings: [String: [String: any Sendable]] = [
        "claude": ["codex_compatibility": true, "simple_shell_commands": false], "codex": ["approval_reviewer": "user"],
      ]

      init() {
        if UserDefaults.standard.bool(forKey: "demoAllAccountsDisabled") {
          disabled = ["w1", "p1", "t1"]
          disabledDefaults = ["claude", "codex"]
        }
        if UserDefaults.standard.bool(forKey: "demoNoQuotaAgent") { added.append("grok") }
      }
    }

    private static let held = Mutex(Held())
    /// The screens `-demoAccounts` has opened, each once, so a screen shown again (Settings steered back to Agent
    /// accounts) is not pushed over again.
    private static let opened = Mutex(Set<String>())

    /// Whether `-demoAccounts` asks for the screen `name` to be opened, which it does once for the one it names and
    /// each screen on the way to it: the agent, the account, then its connectors and MCP servers.
    static func opens(_ name: String) -> Bool {
      asks(name) && opened.withLock { $0.insert(name).inserted }
    }

    private static func asks(_ name: String) -> Bool {
      switch UserDefaults.standard.string(forKey: "demoAccounts") {
      case "agent": name == "agent"
      case "account": ["agent", "account"].contains(name)
      case "mcp": ["agent", "account", "mcp"].contains(name)
      default: false
      }
    }

    // MARK: Providers

    private static func descriptor(_ id: String, _ kind: F.Fields, compatibilityWith: String? = nil) -> F.Fields {
      [
        "id": id, "kind": kind, "exported": true, "shown_to_agents": false,
        "compatibility_with": compatibilityWith.map { $0 as any Sendable } ?? NSNull(),
      ]
    }

    /// A choice of the given values, the last of which asks to be confirmed.
    private static func choice(_ values: [String]) -> F.Fields {
      let choices: [F.Fields] = values.enumerated().map {
        ["value": $0.element, "confirm": $0.offset == values.count - 1]
      }
      return ["type": "choice", "choices": choices]
    }

    private static func provider(
      _ id: String, _ label: String, sharing: Bool, mcp: Bool, resets: Bool = false, composer: Bool = true,
      settings: [F.Fields]
    ) -> F.Fields {
      var fields = F.provider(id: id, label: label)
      var capabilities = fields["capabilities"] as? F.Fields ?? [:]
      capabilities["config_sharing"] = sharing
      capabilities["mcp_inventory"] = mcp
      capabilities["reset_credits"] = resets
      // The composer's requests: images and slash commands, and the prompts answered from a card.
      capabilities["message_images"] = composer
      capabilities["slash_commands"] = composer
      capabilities["interactions"] = ["permission": composer, "question": composer] as F.Fields
      if id == "claude", let mention = DemoAcceptance.skillMention { capabilities["skill_mention"] = mention }
      if id == "grok", UserDefaults.standard.bool(forKey: "demoNoQuotaAgent") {
        capabilities["login_flow"] = false
        fields["quota_windows"] =
          ["kinds": [String](), "session_window": "session", "weekly_all_models": false] as F.Fields
      }
      fields["capabilities"] = capabilities
      fields["settings"] = settings
      switch id {
      case "claude": fields["detection_markers"] = ["CLAUDE.md", ".claude"]
      case "codex": fields["detection_markers"] = [".codex", "AGENTS.md", ".agents"]
      case "grok": fields["detection_markers"] = [".grok", "AGENTS.md", ".agents"]
      default: break
      }
      fields["install_url"] = "https://example.com/install/\(id)"
      fields["default_config_dir"] = ".\(id)"
      return fields
    }

    /// The demo laptop's providers: two with settings of their own, and one that is not added.
    static var providers: [ProtocolFixtures.Fields] {
      let enabled: F.Fields = ["type": "switch", "default": "off"]
      return [
        provider(
          "claude", "Claude Code", sharing: true, mcp: true,
          settings: [
            descriptor("approval_mode", choice(["default", "acceptEdits", "bypassPermissions"])),
            descriptor("codex_compatibility", enabled, compatibilityWith: "codex"),
            descriptor("simple_shell_commands", enabled),
          ]),
        provider(
          "codex", "Codex", sharing: true, mcp: true, resets: true,
          settings: [
            descriptor("approval_reviewer", choice(["user", "auto_review", "full_access"])),
            descriptor("claude_compatibility", enabled, compatibilityWith: "claude"),
          ]),
        provider("grok", "Grok Build", sharing: false, mcp: false, composer: false, settings: []),
      ]
    }

    // MARK: Records

    private static func account(_ id: String, _ agent: String, _ name: String, shared: Bool = false, disabled: Bool)
      -> F.Fields
    {
      [
        "id": id, "agent": agent, "name": name, "config_dir": "/home/dev/.\(agent)-\(id)",
        "share_default_config": shared,
        "share_default_config_incomplete": false, "disabled": disabled, "versions": ["name": 1, "config_dir": 1],
      ]
    }

    private static var settingsFields: F.Fields {
      let state = held.withLock { $0 }
      let base =
        (try? JSONSerialization.jsonObject(with: Data(F.snapshot().utf8)) as? F.Fields)?["settings"] as? F.Fields ?? [:]
      // Preserve the daemon language of the snapshot that this record replaces.
      let language: any Sendable =
        UserDefaults.standard.string(forKey: "demoDaemonLanguage")
        ?? UserDefaults.standard.string(forKey: "demoLanguage") ?? NSNull()
      let accounts = [
        account("w1", "claude", "Work", disabled: state.disabled.contains("w1")),
        account("p1", "claude", "Personal", shared: true, disabled: state.disabled.contains("p1")),
        account("t1", "codex", "Team", disabled: state.disabled.contains("t1")),
      ].filter { !state.removed.contains($0["id"] as? String ?? "") }
      let order: [any Sendable] = ["p1", NSNull(), "w1"]
      return F.merged(
        base,
        [
          "accounts": accounts, "account_order": ["claude": order] as F.Fields, "added_agents": state.added,
          "default_account_names": ["codex": "Main"] as F.Fields,
          "agent_tags": ["claude": ["review", "frontend"]] as F.Fields,
          "disabled_default_accounts": Array(state.disabledDefaults).sorted(),
          "provider_settings": state.providerSettings,
          "versions": ["agent_tags.claude": 1, "agent_tags.codex": 1] as F.Fields,
          "auto_select_account": true, "interface_language": language,
        ])
    }

    private static func quota(_ agent: String, _ account: String?, plan: String?, email: String?, used: Double)
      -> F.Fields
    {
      [
        "agent": agent, "account": account.map { $0 as any Sendable } ?? NSNull(), "fetched_at": 1_763_600_000_000,
        "plan": plan.map { $0 as any Sendable } ?? NSNull(), "email": email.map { $0 as any Sendable } ?? NSNull(),
        "windows": [
          ["kind": "session", "label": NSNull(), "used_percent": used, "resets_at": NSNull(), "window_minutes": 300]
            as F.Fields
        ], "unavailable": NSNull(),
      ]
    }

    static let quotas: [ProtocolFixtures.Fields] = [
      quota("claude", nil, plan: "max", email: "dev@example.com", used: 20),
      quota("claude", "w1", plan: "pro", email: "work@example.com", used: 55),
      [
        "agent": "claude", "account": "p1", "fetched_at": 1_763_600_000_000, "plan": NSNull(), "email": NSNull(),
        "windows": [F.Fields](),
        "unavailable": ["code": "quota_not_signed_in", "params": F.Fields(), "message": "Not signed in"] as F.Fields,
      ],
      quota("codex", nil, plan: "plus", email: "main@example.com", used: 10),
      quota("codex", "t1", plan: "team", email: "team@example.com", used: 70),
    ]

    private static func availability(_ agent: String, _ state: String) -> F.Fields {
      [
        "agent": agent, "availability": state,
        "default_account_dir": state == "available" ? "/home/dev/.\(agent)" as any Sendable : NSNull(),
      ]
    }

    private static func cliStatus(_ agent: String, _ installed: String, latest: String) -> F.Fields {
      [
        "agent": agent, "installed_version": installed, "install_method": "npm", "latest_version": latest,
        "latest_error": NSNull(), "latest_detail": NSNull(), "checked_at": 1_763_600_000_000, "update": NSNull(),
      ]
    }

    static func deliver(on connection: ScriptedConnection) {
      connection.deliver(F.frame(["type": "settings_updated", "settings": settingsFields]))
      connection.deliver(
        F.frame([
          "type": "agent_availability_updated",
          "agent_availability": [
            availability("claude", "available"), availability("codex", "available"), availability("grok", "available"),
          ],
        ]))
      connection.deliver(F.frame(["type": "account_quotas_updated", "account_quotas": quotas]))
      connection.deliver(
        F.frame(["type": "agent_cli_status_updated", "status": cliStatus("claude", "2.1.3", latest: "2.1.9")]))
      connection.deliver(
        F.frame(["type": "agent_cli_status_updated", "status": cliStatus("codex", "0.5.1", latest: "0.5.1")]))
      connection.deliver(F.frame(["type": "account_sharing", "account": "p1", "idle_sessions": 1]))
      if let code = UserDefaults.standard.string(forKey: "demoError") {
        connection.deliver(
          F.error(id: nil, code: code, message: "Account Work is disabled, so a session cannot use it."))
      }
    }

    // MARK: Requests

    private static var inventory: F.Fields {
      [
        "agent": "claude", "account": NSNull(), "read_at": 1_763_600_000_000,
        "connectors": [
          ["id": "c1", "name": "Calendar", "state": "connected", "plugins": [String]()] as F.Fields,
          ["id": "c2", "name": "Mail", "state": "not_connected", "plugins": [String]()] as F.Fields,
        ],
        "servers": [
          [
            "name": "docs", "origin": "https://docs.example.com/mcp", "plugin": NSNull(), "sign_in": "needs_sign_in",
            "runtime": "running", "runtime_message": NSNull(), "tool_count": 6, "oauth_sign_in": true, "copyable": true,
          ] as F.Fields,
          [
            "name": "files", "origin": NSNull(), "plugin": "notes", "sign_in": "not_needed", "runtime": "failed",
            "runtime_message": "spawn ENOENT", "tool_count": NSNull(), "oauth_sign_in": false, "copyable": false,
          ] as F.Fields,
        ],
        "unavailable": NSNull(),
      ]
    }

    /// Answers `request` when it is one of this area's; false leaves it to the others.
    static func reply(_ request: ControlInput.Request, on connection: ScriptedConnection) -> Bool {
      func changed(_ change: (inout Held) -> Void) {
        held.withLock { change(&$0) }
        connection.deliver(F.frame(["type": "settings_updated", "settings": settingsFields]))
        connection.deliver(F.ack(id: request.id))
      }
      switch request.body {
      case .createAccount:
        // `-demoRefuse <code>` refuses a new account with that code, for a failure within Settings and its remedy.
        guard let code = UserDefaults.standard.string(forKey: "demoRefuse") else { return false }
        connection.deliver(F.error(id: request.id, code: code, message: "Refused.", params: ["account": "Work"]))
      case .addAgent(let add): changed { $0.added.append(add.agent) }
      case .removeAgent(let remove): changed { $0.added.removeAll { $0 == remove.agent } }
      case .reorderAgents(let order): changed { $0.added = order.agents }
      case .setAccountDisabled(let set):
        changed {
          if let account = set.account {
            if set.disabled { $0.disabled.insert(account) } else { $0.disabled.remove(account) }
          } else if set.disabled {
            $0.disabledDefaults.insert(set.agent)
          } else {
            $0.disabledDefaults.remove(set.agent)
          }
        }
      case .deleteAccount(let delete): changed { $0.removed.insert(delete.account) }
      case .setProviderSetting(let set):
        changed {
          var values = $0.providerSettings[set.agent] ?? [:]
          switch set.value {
          case .bool(let flag)?: values[set.setting] = flag
          case .string(let text)?: values[set.setting] = text
          case nil: values[set.setting] = NSNull()
          }
          $0.providerSettings[set.agent] = values
        }
      case .readAccountMcpInventory:
        connection.deliver(
          F.frame([
            "type": "account_mcp_inventory_read", "id": request.id.map { $0 as any Sendable } ?? NSNull(),
            "inventory": inventory,
          ]))
      case .inspectAccountTrash:
        connection.deliver(
          F.frame([
            "type": "account_trash_inspected", "id": request.id.map { $0 as any Sendable } ?? NSNull(),
            "outcome": ["status": "ok"] as F.Fields,
          ]))
      default: return false
      }
      return true
    }
  }
#endif
