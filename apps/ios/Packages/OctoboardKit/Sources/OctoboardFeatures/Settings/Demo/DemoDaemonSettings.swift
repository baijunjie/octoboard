#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol

  /// The demo device's DaemonSettings data: what it sends after its snapshot, and its replies to requests. The daemon
  /// updates itself, `-demoUpdate available|installed|manual|failed|current` choosing where its update stands (a newer
  /// version available to begin with).
  enum DemoDaemonSettings {
    private typealias F = ProtocolFixtures

    private static let minute = 60_000

    static func deliver(on connection: ScriptedConnection) {
      connection.deliver(updateEvent(UserDefaults.standard.string(forKey: "demoUpdate") ?? "available"))
      // With `-demoRefuse <code>`, a trusted folder whose removal is refused with that code: a failure alert straight on
      // a page of Settings, not on a sheet.
      if refusal != nil {
        connection.deliver(
          F.frame(["type": "trusted_directories_updated", "trusted_directories": ["/Users/demo/Code/octoboard"]]))
      }
    }

    private static var refusal: String? { UserDefaults.standard.string(forKey: "demoRefuse") }

    /// Answers `request` when it is one of this area's; false leaves it to the others.
    static func reply(_ request: ControlInput.Request, on connection: ScriptedConnection) -> Bool {
      let id = request.id
      switch request.body {
      case .removeTrustedDirectory:
        guard let code = refusal else { return false }
        connection.deliver(F.error(id: id, code: code, message: "Refused.", params: [:]))
      case .checkDaemonUpdate:
        connection.deliver(
          F.frame([
            "type": "daemon_update_check", "id": id ?? "", "started": false,
            "last_check_at": nowMilliseconds() - minute,
          ]))
      case .updateDaemon:
        connection.deliver(F.frame(["type": "daemon_update_started", "id": id ?? "", "started_at": nowMilliseconds()]))
        download(on: connection)
      case .handoverCheck:
        connection.deliver(
          F.frame([
            "type": "handover_check", "id": id ?? "", "known": true, "sessions": ["s-sync"],
            "shell_terminals": [String](), "unreached_shell_terminals": [String](),
          ]))
      case .exportConfiguration:
        connection.deliver(F.frame(["type": "configuration_exported", "id": id ?? "", "document": exported]))
      case .inspectConfiguration:
        connection.deliver(F.frame(inspected(id: id ?? "")))
      case .importConfiguration(let apply):
        importing(apply.importId.value ?? "", id: id ?? "", on: connection)
      default:
        return false
      }
      return true
    }

    // MARK: The daemon's update

    private static func updateEvent(_ scenario: String) -> String {
      var status: F.Fields = ["phase": "idle", "installs_version": true]
      let found: F.Fields = ["version": "0.9.0", "channel": "stable"]
      let checked: F.Fields = ["outcome": "available", "at": nowMilliseconds() - 12 * minute]
      switch scenario {
      case "installed":
        status["phase"] = "installed"
        status["installed"] = ["version": "0.9.0", "holder_floor": "0.8.0"] as F.Fields
        status["last_check"] = checked
      case "manual":
        status["available"] = found
        status["last_check"] = checked
        status["manual"] =
          [
            "reason": "not_writable", "path": "/usr/local/bin/octoboardd",
            "command":
              "curl --proto '=https' --tlsv1.2 -fsSL https://octoboard.dev/install.sh | sh -s -- --bin-dir /usr/local/bin",
          ] as F.Fields
      case "failed":
        status["last_check"] =
          [
            "outcome": "failed", "at": nowMilliseconds() - 3 * minute, "error": "daemon_update_check_failed",
            "detail": "timed out",
          ]
          as F.Fields
      case "current":
        status["last_check"] = ["outcome": "up_to_date", "at": nowMilliseconds() - 12 * minute] as F.Fields
      default:
        status["available"] = found
        status["last_check"] = checked
      }
      return F.frame(["type": "daemon_update_status_updated", "status": status])
    }

    /// The download of the update, then its installation, as the daemon reports them.
    private static func download(on connection: ScriptedConnection) {
      let started = nowMilliseconds()
      Task {
        for downloaded in [20, 55, 90] {
          try? await Task.sleep(for: .milliseconds(700))
          connection.deliver(
            F.frame([
              "type": "daemon_update_status_updated",
              "status": [
                "phase": "downloading", "installs_version": true,
                "available": ["version": "0.9.0", "channel": "stable"] as F.Fields,
                "progress": ["downloaded": downloaded * 1_000_000, "total": 100_000_000] as F.Fields,
                "install": ["state": "running", "started_at": started] as F.Fields,
              ] as F.Fields,
            ]))
        }
        try? await Task.sleep(for: .milliseconds(700))
        connection.deliver(
          F.frame([
            "type": "daemon_update_status_updated",
            "status": [
              "phase": "installed", "installs_version": true,
              "installed": ["version": "0.9.0", "holder_floor": "0.8.0"] as F.Fields,
              "install": ["state": "succeeded", "started_at": started, "finished_at": nowMilliseconds()] as F.Fields,
            ] as F.Fields,
          ]))
      }
    }

    // MARK: Configuration

    private static let exported: F.Fields = [
      "format": "octoboard-configuration", "version": 6, "exported_by": "0.8.0",
      "settings": ["interface_language": "en", "resume_sessions_on_start": true, "keep_awake": false] as F.Fields,
      "workspaces": [
        [
          "name": "Octoboard", "default_agent": "claude", "accounts": F.Fields(), "launch": F.Fields(),
          "project_session_launch": F.Fields(), "projects": [F.Fields](),
        ] as F.Fields
      ],
    ]

    private static func inspectedProject(
      _ name: String, path: String, offers: F.Fields, default found: String?, remote: String? = nil,
      fallbacks: [F.Fields] = []
    ) -> F.Fields {
      var project: F.Fields = [
        "name": name, "path": path, "foreign_path": false, "offers": offers, "account_fallbacks": fallbacks,
      ]
      if let found { project["default"] = found }
      if let remote { project["remote_url"] = remote }
      return project
    }

    private static func inspected(id: String) -> F.Fields {
      let workflow: F.Fields = [
        "development": "in_place", "squash_before_delivery": false, "rebase_before_delivery": false,
        "delivery": "ask", "revert_gate": false,
      ]
      var wanted = workflow
      wanted["delivery"] = "pull_request"
      let settings: F.Fields = [
        "auto_close_idle_shell_terminals": true, "current_auto_close_idle_shell_terminals": false,
        "auto_pull_repositories": true, "current_auto_pull_repositories": true,
        "auto_delete_unresumable_archives": false, "current_auto_delete_unresumable_archives": false,
        "auto_approve_session_requests": false, "current_auto_approve_session_requests": false,
        "auto_approve_resume_requests": false, "current_auto_approve_resume_requests": false,
        "auto_approve_branch_claims": false, "current_auto_approve_branch_claims": false,
        "auto_approve_account_switches": false, "current_auto_approve_account_switches": false,
        "auto_approve_handoffs": false, "current_auto_approve_handoffs": false,
        "auto_approve_scheduled_task_changes": false, "current_auto_approve_scheduled_task_changes": false,
        "auto_approve_extension_changes": false, "current_auto_approve_extension_changes": false,
        "ask_questions_as_choices": false, "current_ask_questions_as_choices": false,
        "keep_sessions_in_own_project": false, "current_keep_sessions_in_own_project": false,
        "resume_sessions_on_start": true, "current_resume_sessions_on_start": false,
        "keep_awake": false, "current_keep_awake": false, "keep_awake_when": "always",
        "current_keep_awake_when": "always", "git_workflow": wanted, "current_git_workflow": workflow,
        "default_clone_dir": "/Users/dev/Code", "foreign_default_clone_dir": false,
        "current_default_clone_dir": "/Users/dev/Projects",
      ]
      let accounts: F.Fields = [
        "agents_to_add": [String](),
        "agents": [
          [
            "agent": "claude", "default_name_applies": false, "default_disabled_applies": false,
            "accounts": [
              [
                "name": "work", "directory": "~/.claude-work", "foreign_directory": false,
                "proposed_directory": "/Users/dev/.claude-work", "status": "new", "disabled": false,
              ] as F.Fields,
              [
                "name": "side", "directory": "~/.claude", "foreign_directory": false,
                "proposed_directory": "/Users/dev/.claude", "status": "directory_in_use", "in_use_by": "Default",
                "disabled": false,
              ] as F.Fields,
            ],
          ] as F.Fields
        ],
        "agent_settings": [
          "auto_select_account": true, "current_auto_select_account": false, "auto_switch_on_usage_limit": false,
          "current_auto_switch_on_usage_limit": false, "auto_start_quota_windows": false,
          "current_auto_start_quota_windows": false, "provider_settings": F.Fields(),
          "current_provider_settings": F.Fields(), "agent_tags": F.Fields(), "current_agent_tags": F.Fields(),
        ] as F.Fields,
      ]
      return [
        "type": "configuration_inspected", "id": id, "settings": settings,
        "settings_sections": ["general", "appearance", "git"], "accounts": accounts,
        "settings_versions": ["resume_sessions_on_start": 1] as F.Fields,
        "workspaces": [
          [
            "name": "Octoboard", "account_fallbacks": [["agent": "claude", "name": "work"] as F.Fields],
            "projects": [
              inspectedProject(
                "octoboard", path: "/Users/old/octoboard",
                offers: [
                  "exported_path": "/Users/dev/Code/octoboard", "default_clone_dir": "/Users/dev/Projects/octoboard",
                ],
                default: "exported_path"),
              inspectedProject(
                "website", path: "website", offers: ["clone": "/Users/dev/Projects/website"], default: "clone",
                remote: "git@example.com:team/website.git"),
              inspectedProject("scratch", path: "/Users/old/scratch", offers: F.Fields(), default: nil),
            ],
          ] as F.Fields
        ],
      ]
    }

    /// The progress of an import and its result.
    private static func importing(_ importId: String, id: String, on connection: ScriptedConnection) {
      func progress(_ item: F.Fields, _ state: String) -> String {
        F.frame(["type": "configuration_import_progress", "import_id": importId, "item": item, "state": state])
      }
      let items: [F.Fields] = [
        ["kind": "account", "agent": "claude", "account": 0], ["kind": "workspace", "workspace": 0],
        ["kind": "project", "workspace": 0, "project": 0], ["kind": "project", "workspace": 0, "project": 1],
        ["kind": "settings"],
      ]
      Task {
        for item in items { connection.deliver(progress(item, "waiting")) }
        for item in items {
          try? await Task.sleep(for: .milliseconds(400))
          connection.deliver(progress(item, "creating"))
          try? await Task.sleep(for: .milliseconds(400))
          connection.deliver(progress(item, "done"))
        }
        connection.deliver(
          F.frame([
            "type": "configuration_imported", "id": id,
            "settings_applied": [
              "interface_language": "en", "appearance": "dark", "terminal_font_size": 18,
              "session_order": ["sessions": "started", "active_projects": "name", "inactive_projects": "used"]
                as F.Fields,
            ] as F.Fields,
            "accounts": [
              "agents_added": [String](),
              "agents": [
                [
                  "agent": "claude", "default_name_applied": false,
                  "accounts": [["name": "work", "status": "created", "account": "a-work"] as F.Fields],
                ] as F.Fields
              ],
            ] as F.Fields,
            "workspaces": [
              [
                "workspace": "c-new", "name": "Octoboard", "status": "created", "account_fallbacks": [F.Fields](),
                "projects": [
                  [
                    "name": "octoboard", "status": "created", "via": "exported_path", "project": "p-1",
                    "account_fallbacks": [F.Fields](),
                  ]
                    as F.Fields,
                  [
                    "name": "website", "status": "created", "via": "clone", "project": "p-2",
                    "account_fallbacks": [F.Fields](),
                  ]
                    as F.Fields,
                  ["name": "scratch", "status": "left_out", "account_fallbacks": [F.Fields]()] as F.Fields,
                ],
              ] as F.Fields
            ],
          ]))
      }
    }
  }
#endif
