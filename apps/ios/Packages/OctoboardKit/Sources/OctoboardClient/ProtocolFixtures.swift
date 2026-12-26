import Foundation
import OctoboardProtocol

/// Frames a daemon sends, written as JSON the way the daemon writes them, for tests, previews and the demo device:
/// each record starts from the smallest one the schema accepts, and the caller sets the fields it cares about.
public enum ProtocolFixtures {
  /// A record's fields, as JSON values.
  public typealias Fields = [String: any Sendable]

  public static func snapshot(
    workspaces: [Fields] = [], projects: [Fields] = [], sessions: [Fields] = [], shellTerminals: [Fields] = [],
    providers: [Fields] = [], settings: Fields = [:], attachments: Fields? = nil, messageQueues: [Fields]? = nil,
    heldMessages: [Fields]? = nil,
    gitStatuses: [Fields] = [], pushService: Fields? = nil
  ) -> String {
    var fields: Fields = [
      "type": "snapshot", "hosts": [Fields](), "workspaces": workspaces, "projects": projects, "sessions": sessions,
      "trusted_directories": [String](), "settings": merged(baseSettings, settings), "providers": providers,
      "git_statuses": gitStatuses, "agent_availability": [Fields](), "account_quotas": [Fields](),
      "account_logins": [Fields](), "account_sharing": [Fields](), "agent_cli_statuses": [Fields](),
      "daemon_update": NSNull(), "home_dir": "/home/dev", "host": baseHost, "keep_awake_held": false,
      "shell_terminals": shellTerminals, "remote_access": NSNull(),
    ]
    if let attachments { fields["attachments"] = attachments }
    if let messageQueues { fields["message_queues"] = messageQueues }
    if let heldMessages { fields["held_messages"] = heldMessages }
    if let pushService { fields["push_service"] = pushService }
    return frame(fields)
  }

  public static func workspace(id: String, name: String, createdAt: Int = 0, _ fields: Fields = [:]) -> Fields {
    merged(
      [
        "id": id, "name": name, "workdir": "/home/dev/.octoboard/\(id)", "default_agent": "claude",
        "project_session_agent": NSNull(), "accounts": Fields(), "launch": Fields(), "project_session_launch": Fields(),
        "icon": NSNull(), "hub_session_prompt": NSNull(), "created_at": createdAt, "versions": Fields(),
      ], fields)
  }

  public static func project(id: String, workspace: String, name: String, _ fields: Fields = [:]) -> Fields {
    merged(
      [
        "id": id, "workspace_id": workspace, "host_id": "local", "name": name, "path": "/home/dev/\(name)",
        "default_agent": NSNull(), "source": "local", "remote_url": NSNull(), "accounts": Fields(), "launch": Fields(),
        "trust_consent": false, "pinned": false, "tags": [String](), "description": NSNull(),
        "git_workflow": [
          "development": NSNull(), "squash_before_delivery": NSNull(), "rebase_before_delivery": NSNull(),
          "delivery": NSNull(), "revert_gate": NSNull(),
        ] as Fields, "versions": Fields(),
      ], fields)
  }

  /// A session; `project` nil makes it a hub session.
  public static func session(
    id: String, workspace: String, project: String? = nil, title: String, status: String = "idle",
    startedAt: Int = 0, _ fields: Fields = [:]
  ) -> Fields {
    merged(
      [
        "id": id, "agent": "claude", "agent_session_id": NSNull(), "workspace_id": workspace,
        "project_id": project.map { $0 as any Sendable } ?? NSNull(), "host_id": "local",
        "kind": project == nil ? "hub" : "project", "role": "coordinator", "origin": "user", "title": title,
        "status": status, "has_conversation": false, "bound_to": NSNull(), "colour": NSNull(), "ordinal": NSNull(),
        "account_id": NSNull(), "config_dir": NSNull(), "compatibility": Fields(), "pinned": false, "locked": false,
        "started_at": startedAt, "status_changed_at": 0, "ended_at": NSNull(), "send_mode": "now",
      ], fields)
  }

  public static func shellTerminal(id: String, project: String) -> Fields {
    [
      "id": id, "project_id": project, "worktree": NSNull(), "cwd": "/home/dev", "title": "zsh", "renamed": false,
      "state": "running", "busy": false, "created_at": 0,
    ]
  }

  /// A provider with the capabilities most providers declare: accounts of its own, a login flow and a plan quota with
  /// a session and a weekly window.
  public static func provider(id: String, label: String) -> Fields {
    [
      "id": id, "label": label, "short_name": label, "install_url": "", "default_config_dir": "",
      "detection_markers": [String](),
      "capabilities": [
        "preallocates_session_id": false, "hook_script": false, "status_line": false, "reset_credits": false,
        "native_app_scheme": NSNull(), "per_session_trust": false, "config_sharing": false, "owned_accounts": true,
        "login_flow": true, "mcp_inventory": false, "ends_command_groups_on_exit": false,
        "delivery": [
          "confirms_by_reported_prompt": false, "holds_report_for_completion_notice": false,
          "resume_instruction_as_launch_prompt": false,
        ] as Fields,
        "interactions": ["permission": false, "question": false] as Fields,
        "message_images": false, "slash_commands": false, "skill_mention": NSNull(),
        "extensions": [
          "skills": "unsupported", "plugin_mcp_servers": "unsupported", "plugin_agents": "unsupported",
          "plugin_commands": "unsupported", "plugins": "unsupported",
        ] as Fields,
        "overrides_account_mcp_servers": false, "connector_cwd": false,
      ] as Fields,
      "quota_windows": ["kinds": ["session", "weekly"], "session_window": "session", "weekly_all_models": false]
        as Fields,
      "model_display": [
        "family_version": false, "id_prefix": NSNull(), "aliases": [String](), "retired": [String](),
      ] as Fields,
      "native_memory": "absent", "marketplace_format": false,
      "settings": [Fields](),
    ]
  }

  /// The daemon's settings record, with `fields` set over the defaults a snapshot holds.
  public static func settings(_ fields: Fields = [:]) -> Fields {
    merged(baseSettings, fields)
  }

  public static func workspaceUpserted(_ workspace: Fields) -> String {
    frame(["type": "workspace_upserted", "workspace": workspace])
  }

  public static func workspaceDeleted(_ id: String) -> String {
    frame(["type": "workspace_deleted", "workspace": id])
  }

  public static func projectUpserted(_ project: Fields) -> String {
    frame(["type": "project_upserted", "project": project])
  }

  public static func projectDeleted(_ id: String) -> String {
    frame(["type": "project_deleted", "project": id])
  }

  public static func sessionUpserted(_ session: Fields) -> String {
    frame(["type": "session_upserted", "session": session])
  }

  public static func sessionDeleted(_ id: String) -> String {
    frame(["type": "session_deleted", "session": id])
  }

  /// A message of a session's composer queue, waiting `when_idle` unless `fields` say otherwise; its segments are
  /// `text` as one text, none for an empty one, unless `fields` give `segments`.
  public static func queuedMessage(id: String, text: String, _ fields: Fields = [:]) -> Fields {
    merged(
      [
        "id": id, "segments": text.isEmpty ? [Fields]() : [textSegment(text)], "command": false, "mode": "when_idle",
        "state": "waiting", "created_at": 0,
      ], fields)
  }

  /// A text segment of a message.
  public static func textSegment(_ text: String) -> Fields { ["kind": "text", "text": text] }
  /// An image segment of a message.
  public static func imageSegment(_ path: String) -> Fields { ["kind": "image", "path": path] }
  /// A file segment of a message.
  public static func fileSegment(_ path: String) -> Fields { ["kind": "file", "path": path] }
  /// A mention segment of a message; `mention` is `file`, `directory` or `session`.
  public static func mentionSegment(_ mention: String, label: String, content: String) -> Fields {
    ["kind": "mention", "mention": mention, "label": label, "content": content]
  }

  /// A session's whole composer queue, as `snapshot` carries it in `message_queues`.
  public static func messageQueue(session: String, messages: [Fields]) -> Fields {
    ["session": session, "messages": messages]
  }

  /// The `session_message_queue` event: the session's whole queue after a change.
  public static func sessionMessageQueue(session: String, messages: [Fields]) -> String {
    frame(merged(messageQueue(session: session, messages: messages), ["type": "session_message_queue"]))
  }

  /// A session's messages on no composer queue that wait on its input box, as `snapshot` carries them in
  /// `held_messages`.
  public static func heldMessages(session: String, messages: [Fields]) -> Fields {
    ["session": session, "messages": messages]
  }

  /// The `session_held_messages` event: all of the session's after a change.
  public static func sessionHeldMessages(session: String, messages: [Fields]) -> String {
    frame(merged(heldMessages(session: session, messages: messages), ["type": "session_held_messages"]))
  }

  /// A message on no queue that waits on its session's input box; `source` is its writer, the app itself by default.
  public static func heldMessage(
    id: String, text: String, source: Fields = ["kind": "octoboard"], wait: Fields
  ) -> Fields {
    ["id": id, "source": source, "text": text, "wait": wait]
  }

  /// A wait on the input box: why, at which place, and within how many milliseconds where the daemon names a time.
  public static func boxWait(_ reason: String, place: Int = 0, withinMs: Int? = nil) -> Fields {
    var wait: Fields = ["reason": reason, "place": place]
    if let withinMs { wait["within_ms"] = withinMs }
    return wait
  }

  public static func ack(id: String?) -> String {
    frame(["type": "ack", "id": id.map { $0 as any Sendable } ?? NSNull()])
  }

  public static func error(id: String?, code: String, message: String, params: [String: String] = [:]) -> String {
    var fields: Fields = ["type": "error", "code": code, "message": message, "params": params]
    if let id { fields["id"] = id }
    return frame(fields)
  }

  /// A `project_file` reply carrying `text`, read live.
  public static func projectFile(id: String?, project: String, path: String, text: String) -> String {
    var fields: Fields = [
      "type": "project_file", "project": project, "path": path,
      "source": ["kind": "live", "root_id": "root-1", "version": "v-\(text.utf8.count)"] as Fields,
      "file": ["size": text.utf8.count, "kind": "text", "media_type": NSNull(), "text": text] as Fields,
    ]
    if let id { fields["id"] = id }
    return frame(fields)
  }

  /// The part of `reply` from `offset`, at most `partBytes` bytes, as a daemon holding it under the handle `handle`
  /// sends it in answer to the request `id`.
  public static func replyPart(id: String?, handle: String, of reply: String, offset: Int, partBytes: Int) -> String {
    let bytes = Array(reply.utf8)
    let end = min(bytes.count, offset + partBytes)
    let slice = offset < bytes.count ? Data(bytes[offset..<end]) : Data()
    var fields: Fields = [
      "type": "reply_part", "reply": handle, "total": bytes.count, "offset": min(offset, bytes.count),
      "data": slice.base64EncodedString(),
    ]
    if let id { fields["id"] = id }
    return frame(fields)
  }

  /// `fields` written as one JSON frame.
  public static func frame(_ fields: Fields) -> String {
    guard let data = try? JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys]) else {
      preconditionFailure("A fixture is not JSON: \(fields)")
    }
    return String(decoding: data, as: UTF8.self)
  }

  /// `base` with `fields` written over it.
  public static func merged(_ base: Fields, _ fields: Fields) -> Fields {
    base.merging(fields) { _, new in new }
  }

  private static let baseHost: Fields = [
    "os": "linux", "path_style": "unix", "file_links": false, "trash": "trash", "settings": "settings",
    "keep_awake": false, "application": false, "export_projects": true,
  ]

  private static let baseSettings: Fields = [
    "auto_close_idle_shell_terminals": false, "auto_pull_repositories": false,
    "auto_delete_unresumable_archives": false, "auto_approve_session_requests": false,
    "auto_approve_resume_requests": false, "auto_approve_branch_claims": false,
    "auto_approve_account_switches": false, "auto_approve_handoffs": false,
    "auto_approve_scheduled_task_changes": false, "auto_approve_extension_changes": false,
    "ask_questions_as_choices": false,
    "keep_sessions_in_own_project": false, "memory_enabled": false, "interface_language": NSNull(),
    "keep_awake": false, "keep_awake_when": "always", "auto_select_account": false,
    "auto_switch_on_usage_limit": false, "auto_start_quota_windows": false, "resume_sessions_on_start": false,
    "daemon_update_check": false, "daemon_update_channel": "stable", "notify_session_waiting": true,
    "notify_scheduled_task_failed": true, "notify_scheduled_task_condition_not_met": false,
    "notify_scheduled_task_started": false, "default_clone_dir": "/home/dev",
    "accounts": [Fields](), "account_order": Fields(), "added_agents": NSNull(), "provider_settings": Fields(),
    "agent_tags": Fields(), "default_account_names": Fields(), "disabled_default_accounts": [String](),
    "git_workflow": [
      "development": "in_place", "squash_before_delivery": false, "rebase_before_delivery": false, "delivery": "ask",
      "revert_gate": false,
    ] as Fields,
    "versions": Fields(),
  ]
}
