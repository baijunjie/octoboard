import Foundation
import OctoboardProtocol

@testable import OctoboardClient

/// Records of a configuration inspection, as the daemon writes them.
enum ConfigurationFixtures {
  typealias Fields = ProtocolFixtures.Fields

  static func offers(exported: String? = nil, defaultClone: String? = nil, clone: String? = nil) -> Fields {
    var offers: Fields = [:]
    if let exported { offers["exported_path"] = exported }
    if let defaultClone { offers["default_clone_dir"] = defaultClone }
    if let clone { offers["clone"] = clone }
    return offers
  }

  static func project(
    _ name: String, path: String? = nil, offers: Fields = [:], default found: String? = nil, remote: String? = nil,
    inDocument: Fields? = nil, fallbacks: [Fields] = []
  ) -> Fields {
    var project: Fields = [
      "name": name, "path": path ?? "/old/\(name)", "foreign_path": false, "offers": offers,
      "account_fallbacks": fallbacks,
    ]
    if let found { project["default"] = found }
    if let remote { project["remote_url"] = remote }
    if let inDocument { project["in_document_clone_dir"] = inDocument }
    return project
  }

  static func workspace(_ name: String, projects: [Fields], fallbacks: [Fields] = []) -> Fields {
    ["name": name, "projects": projects, "account_fallbacks": fallbacks]
  }

  static func fallback(_ name: String, agent: String = "claude") -> Fields { ["agent": agent, "name": name] }

  static func account(
    _ name: String, status: String = "new", directory: String = "~/.work", error: Fields? = nil,
    inUseBy: String? = nil, foreign: Bool = false
  ) -> Fields {
    var account: Fields = [
      "name": name, "directory": directory, "foreign_directory": foreign, "status": status, "disabled": false,
    ]
    if let error { account["error"] = error }
    if let inUseBy { account["in_use_by"] = inUseBy }
    return account
  }

  static func agent(_ agent: String = "claude", accounts: [Fields], namesDefault: String? = nil) -> Fields {
    var fields: Fields = [
      "agent": agent, "accounts": accounts, "default_name_applies": namesDefault != nil,
      "default_disabled_applies": false,
    ]
    if let namesDefault { fields["default_name"] = namesDefault }
    return fields
  }

  static func settings(_ overrides: Fields = [:]) -> Fields {
    let workflow: Fields = [
      "development": "in_place", "squash_before_delivery": false, "rebase_before_delivery": false,
      "delivery": "ask", "revert_gate": false,
    ]
    var settings: Fields = [
      "foreign_default_clone_dir": false, "current_default_clone_dir": "/home/dev/Projects",
      "keep_awake_when": "always", "current_keep_awake_when": "always", "git_workflow": workflow,
      "current_git_workflow": workflow,
    ]
    for field in [
      "auto_close_idle_shell_terminals", "auto_pull_repositories", "auto_delete_unresumable_archives",
      "auto_approve_session_requests", "auto_approve_resume_requests", "auto_approve_branch_claims",
      "auto_approve_account_switches",
      "auto_approve_handoffs", "auto_approve_scheduled_task_changes", "auto_approve_extension_changes",
      "ask_questions_as_choices",
      "keep_sessions_in_own_project",
      "resume_sessions_on_start", "keep_awake",
    ] {
      settings[field] = false
      settings["current_\(field)"] = false
    }
    return ProtocolFixtures.merged(settings, overrides)
  }

  static func agentSettings(tags: Fields = [:]) -> Fields {
    [
      "auto_select_account": true, "current_auto_select_account": false, "auto_switch_on_usage_limit": false,
      "current_auto_switch_on_usage_limit": false, "auto_start_quota_windows": false,
      "current_auto_start_quota_windows": false, "provider_settings": Fields(),
      "current_provider_settings": Fields(), "agent_tags": tags, "current_agent_tags": Fields(),
    ]
  }

  static func inspection(
    workspaces: [Fields] = [], sections: [String] = [], settings: Fields? = nil, accounts: Fields? = nil,
    connectors: [Fields]? = nil
  ) throws -> ImportReviewState.Inspection {
    var fields: Fields = [
      "workspaces": workspaces, "settings_sections": sections, "settings_versions": ["resume_sessions_on_start": 3],
    ]
    if let settings { fields["settings"] = settings }
    if let accounts { fields["accounts"] = accounts }
    if let connectors { fields["connectors"] = connectors }
    return try decoded(fields)
  }

  /// A connector of the document as the inspection describes it.
  static func connector(_ name: String, status: String = "new", secrets: Int = 0, signsIn: Bool = false) -> Fields {
    ["name": name, "status": status, "enabled": true, "secrets_to_set": secrets, "signs_in": signsIn]
  }

  static func accounts(
    agents: [Fields] = [], toAdd: [String] = [], settings: Fields? = nil
  ) -> Fields {
    var accounts: Fields = ["agents_to_add": toAdd, "agents": agents]
    if let settings { accounts["agent_settings"] = settings }
    return accounts
  }
}
