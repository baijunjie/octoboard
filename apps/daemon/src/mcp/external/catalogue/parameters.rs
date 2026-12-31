//! How the tools' parameters differ from the wire's: the public names, the fields only a window can
//! give or act on, and what each parameter is told to be. Only [`wire_arguments`] turns the public
//! names into the wire's.

use serde_json::{Map, Value};

/// The public name of each wire field `tool` takes under another.
pub(in crate::mcp::external) fn renames(tool: &str) -> &'static [(&'static str, &'static str)] {
    const PLACE: [(&str, &str); 2] = [("workspace_id", "workspace"), ("project_id", "project")];
    match tool {
        "open_session" => &[
            PLACE[0],
            PLACE[1],
            ("bound_to", "owner"),
            ("task", "prompt"),
            ("resume_agent_session_id", "conversation"),
        ],
        "add_project" => &[PLACE[0]],
        "create_scheduled_task" | "update_scheduled_task" => &PLACE,
        "archive_session" => &[("keep_process_ids", "keep_processes")],
        _ => &[],
    }
}

/// The wire fields of `tool` that no caller gives: they carry a window's own look, its
/// bookkeeping, or what the confirmation supplies, or they change a project's directory, which
/// moves its trust and memory scope.
pub(in crate::mcp::external) fn hidden(tool: &str) -> &'static [&'static str] {
    match tool {
        "open_session" => &["default_title", "terminal_appearance"],
        "resume_session" | "switch_session_account" | "handoff_session" => &["terminal_appearance"],
        "set_session_model" => &["reapply", "terminal_appearance"],
        // `keep` only silences the window's report of a removal it already listed as refused.
        "archive_session" | "delete_session" => &["keep"],
        "delete_project" => &["inspection", "expected_path"],
        "update_project" => &["path", "move_from", "migration_check"],
        _ => &[],
    }
}

/// The fields `tool` cannot do without that the wire's schema does not require.
pub(super) fn needed(tool: &str) -> &'static [&'static str] {
    match tool {
        "switch_session_account" => &["account"],
        _ => &[],
    }
}

/// The wire arguments of a call of `tool` made with `arguments`.
pub(in crate::mcp::external) fn wire_arguments(
    tool: &str,
    arguments: &Map<String, Value>,
) -> Map<String, Value> {
    let mut wire = arguments.clone();
    // Session and agent reads label the default account "default". An explicit null selects it
    // on the wire, while omission can inherit a project choice.
    if matches!(
        tool,
        "open_session" | "switch_session_account" | "handoff_session" | "list_agent_models"
    ) {
        default_account(&mut wire);
    }
    for &(field, public) in renames(tool) {
        if let Some(value) = wire.remove(public) {
            wire.insert(field.to_owned(), value);
        }
    }
    wire
}

/// Turns the account `default` of `arguments` into the wire's explicit null.
pub(in crate::mcp::external) fn default_account(arguments: &mut Map<String, Value>) {
    if arguments.get("account").and_then(Value::as_str) == Some("default") {
        arguments.insert("account".into(), Value::Null);
    }
}

/// What the parameter `name` of `tool` is, in one sentence.
pub(super) fn description(tool: &str, name: &str) -> Option<&'static str> {
    own_description(tool, name).or_else(|| shared_description(name))
}

/// The parameters that mean something of their own in one tool.
fn own_description(tool: &str, name: &str) -> Option<&'static str> {
    Some(match (tool, name) {
        ("list_projects", "workspace") => "Only this workspace's projects, by id; left out, all.",
        ("list_sessions" | "list_archived_sessions", "workspace") => {
            "Only sessions of this workspace, by id or name."
        }
        ("list_sessions" | "list_archived_sessions", "project") => {
            "Only sessions of this project, by id."
        }
        ("list_sessions" | "list_archived_sessions", "owner") => {
            "Only sessions reporting to this session id."
        }
        ("open_session", "workspace") => {
            "Workspace id; without `project` the session is a hub session."
        }
        ("open_session", "project") => "Project id to open a project session in.",
        ("open_session", "owner") => {
            "Id of the session the new project session reports to; left out, it is on its own."
        }
        ("open_session", "prompt") => {
            "The user's first message; left out, the session waits for one."
        }
        ("open_session", "title") => {
            "The session's name; left out, it is named after what it works on."
        }
        ("switch_session_account", "account") => {
            "Account id from `list_agents`, or `default`, to move the session to."
        }
        ("update_workspace", "default_agent") => "Agent id its sessions run; left out, unchanged.",
        ("update_workspace", "project_session_agent") => {
            "Agent id project sessions run; null follows the default agent, left out unchanged."
        }
        ("update_workspace", "project_session_launch") => {
            "Model and effort per agent for project sessions, to change; null clears one."
        }
        ("open_session", "account") => {
            "Account id from `list_agents`, or `default`; left out, the project's or workspace's \
             choice applies."
        }
        ("open_session", "model") => {
            "Model id from `list_agent_models`; null uses the agent's default, left out follows \
             the project or workspace."
        }
        ("open_session", "effort") => {
            "Reasoning effort of the model; null uses the agent's default, left out follows the \
             project or workspace."
        }
        ("open_session", "compatibility") => {
            "Agent compatibility switches by setting id, true or false; left out or null follows \
             the project or workspace."
        }
        ("handoff_session", "agent") => "Agent id to hand the work to, other than the current one.",
        ("handoff_session", "account") => "Account id of the new agent, or `default`.",
        ("bind_session", "owner") => "Id of the hub or project session to report to.",
        ("list_agent_models", "account") => {
            "Account id of the agent, or `default`, which leaving it out also reads."
        }
        ("list_agents", "agent") => "Only this agent; left out, every added agent.",
        ("list_agents", "refresh") => {
            "Read the accounts' quotas anew before answering, which can take some seconds."
        }
        ("get_session", "since") => "The `revision` of a previous answer, to wait for a change.",
        ("list_pending_actions", "since") => {
            "The `revision` of a previous answer, to wait for the list to change."
        }
        ("read_session_history", "before") => {
            "Only entries older than this `index`; left out, the latest ones."
        }
        ("read_session_history", "limit") => "Entries to return, 1 to 100; 20 when left out.",
        ("list_archived_sessions", "before") => {
            "The `next` of the previous page, for older sessions; left out, the newest."
        }
        ("list_archived_sessions", "limit") => "Sessions to return, 1 to 200; 50 when left out.",
        ("list_project_changes", "limit") => "Changes to return, 1 to 1000; 200 when left out.",
        ("list_project_changes", "offset") => {
            "Changes to skip, a previous answer's `next_offset`; 0 when left out."
        }
        ("list_project_branches", "limit") => "Branches to return, 1 to 1000; 200 when left out.",
        ("list_project_branches", "offset") => {
            "Branches to skip, a previous answer's `next_offset`; 0 when left out."
        }
        ("list_project_changes", "branch") => {
            "A local branch, to list what it changed since it forked from `base`."
        }
        ("list_project_changes", "worktree") => {
            "Path or branch of another worktree, to list its uncommitted changes."
        }
        ("list_project_changes", "commit") => {
            "With `branch`, the id of one listed commit, to list that commit's changes."
        }
        ("read_project_diff", "worktree") => {
            "With `group`, the worktree of the change; left out, the project's directory."
        }
        ("read_project_diff", "commit") => {
            "Full id of the commit holding the new version; not with `group`."
        }
        ("read_project_diff", "path") => {
            "The changed file, as `list_project_changes` gives it, relative to the project."
        }
        ("read_project_diff", "offset") => {
            "Byte to start at, a previous answer's `next_offset`; 0 when left out."
        }
        ("archive_session", "force_remove") | ("delete_session", "force_remove") => {
            "Branches and worktrees to remove with their unsaved work, each as a confirmation or \
             inspection listed it; left out, none."
        }
        ("delete_project", "force_remove") => {
            "With `trash_directory`, locked worktrees and branches to remove too, as \
             `inspect_project_removal` listed them."
        }
        ("set_session_model", "model") => {
            "Model id from `list_agent_models`; null uses the agent's default, left out keeps it."
        }
        ("set_session_model" | "handoff_session", "effort") => {
            "Reasoning effort; null uses the agent's default, left out keeps the current choice."
        }
        ("set_session_model" | "handoff_session", "compatibility") => {
            "Agent compatibility switches by setting id; true or false holds a value, null follows \
             the project, left out keeps it."
        }
        ("handoff_session", "model") => {
            "Model id of the new agent; null or left out uses its default."
        }
        ("add_project", "name") => "Project name; left out, the directory's name.",
        ("add_project", "path") => {
            "Directory: the project's, the one holding the repositories, or where to clone into."
        }
        ("create_workspace", "default_agent") => "Agent id the workspace's sessions run.",
        ("create_workspace", "accounts") => {
            "Account id per agent; an agent left out or null uses its default account."
        }
        ("update_workspace", "accounts") => {
            "Account id per agent to change; null goes back to the default account."
        }
        ("add_project", "accounts") => {
            "Account choice per agent; an agent left out or null follows the workspace."
        }
        ("update_project", "accounts") => {
            "Account choice per agent to change; null goes back to following the workspace."
        }
        ("create_workspace" | "add_project", "launch") => {
            "Model and effort per agent; left out, the agent's defaults."
        }
        ("update_workspace" | "update_project", "launch") => {
            "Model and effort per agent to change; null or blank goes back to the agent's default."
        }
        ("add_project", "default_agent") => "Agent id the project's sessions run.",
        ("add_project", "description") => "What the project is; left out, none.",
        ("add_project", "tags") => "The project's tags; left out, none.",
        ("add_project", "git_workflow") => {
            "The project's own git workflow settings; left out, the application's."
        }
        ("update_project", "git_workflow") => {
            "Git workflow items to change; null goes back to the application's setting."
        }
        ("create_scheduled_task", "workspace") => "Workspace id the task's sessions open in.",
        ("update_scheduled_task", "workspace") => "Workspace id to move the task to.",
        ("create_scheduled_task", "project") => {
            "Project id for a project session; left out, the task starts a hub session."
        }
        ("update_scheduled_task", "project") => {
            "Project id to move the task to; null makes it a hub session task."
        }
        ("create_scheduled_task", "launch") => {
            "Agent, account, model and other launch settings; left out, the defaults."
        }
        ("update_scheduled_task", "launch") => "Launch settings that replace the task's whole.",
        ("create_scheduled_task", "prompt") => "The first message of each session the task starts.",
        ("update_scheduled_task", "prompt") => "The new first message of the task's sessions.",
        ("create_scheduled_task", "schedule") | ("update_scheduled_task", "schedule") => {
            "When the task runs, in the daemon machine's local time; `run_at` is in epoch \
             milliseconds."
        }
        ("create_scheduled_task", "script") => {
            "A script run before each session starts; left out, none."
        }
        ("update_scheduled_task", "script") => {
            "A script that replaces the task's; null removes it."
        }
        ("set_scheduled_task_enabled", "enabled") => "Whether the task runs on its schedule.",
        ("set_extension_enabled", "enabled") => "Whether sessions are given it.",
        ("set_extension_enabled", "skill") => "Only this skill of the plugin; left out, not one.",
        ("set_extension_enabled", "server") => {
            "Only this MCP server of the plugin; left out, not one."
        }
        ("test_connector" | "confirm_connector_sign_in_open", "server") => {
            "A plugin's MCP server by name; left out, the connector itself."
        }
        ("update_plugin_server", "server") => "Name of the plugin's MCP server.",
        ("create_connector", "server") => "How to reach the MCP server.",
        ("update_connector", "server") => {
            "A server definition that replaces the connector's whole."
        }
        ("create_connector", "name") => "Connector name of 1 to 64 letters, digits, `-` and `_`.",
        ("update_connector", "name") => "The connector's new name.",
        ("create_connector", "description") => "What the server offers; left out, none.",
        ("update_connector" | "update_project", "description") => {
            "New description; null or blank clears it, left out keeps it."
        }
        ("update_connector", "base_revision") => {
            "The `connector_revision` this change is based on; left out, not checked."
        }
        ("set_extension_rules", "base_revision") => {
            "The `revision` of the rules this replaces; left out, not checked."
        }
        ("update_plugin_server", "base_revision") => {
            "The `revision` of the server's `plugin_servers` entry; left out, not checked."
        }
        ("read_extension_file", "path") => "The file, as `list_extension_files` gives it.",
        ("import_extension", "path") => {
            "A folder or zip archive on the daemon's machine, or a git source."
        }
        ("add_extension_marketplace", "source") => {
            "A folder on the daemon's machine, a git URL or a GitHub `owner/repo`."
        }
        ("add_extension_marketplace", "format") => {
            "Agent id whose catalogue format the source is in; left out, detected."
        }
        ("add_project", "source") => {
            "`local` for one directory, `parent` for every repository in one, `git` to clone."
        }
        ("rename_session", "title") => "The session's new name.",
        ("send_message", "text") => "The message, sent as the user.",
        ("update_workspace" | "update_project", "name") => "The new name; left out, unchanged.",
        ("create_workspace", "name") => "The workspace's name.",
        ("save_memory", "local") => {
            "Whether a workspace entry stays on this machine; left out, false or unchanged."
        }
        ("save_memory", "memory") => {
            "Id of the entry to update, with `version`; left out, a new entry is created."
        }
        _ => return None,
    })
}

/// The parameters that mean the same in every tool that takes them.
fn shared_description(name: &str) -> Option<&'static str> {
    Some(match name {
        "session" => "Session id.",
        "sessions" => "Session ids.",
        "workspace" => "Workspace id.",
        "project" => "Project id.",
        "agent" => "Agent id, as `list_agents` gives it.",
        "account" => "Account id from `list_agents`, or `default`.",
        "model" => "Model id from `list_agent_models`; null uses the agent's default.",
        "effort" => "Reasoning effort of the model; null uses the agent's default.",
        "task" => "Scheduled task id from `list_scheduled_tasks`.",
        "extension" => "Extension id from `list_extensions`.",
        "marketplace" => "Marketplace id from `list_extension_marketplaces`.",
        "memory" => "Memory entry id from `list_memories`.",
        "base_versions" => {
            "The `versions` read for the fields being changed, to refuse a stale write; left out, \
             not checked."
        }
        "timeout_seconds" => "Longest wait in seconds, 1 to 60; 20 when left out.",
        "output_bytes" => "Bytes of recent output to return, 1 to 65536; 8192 when left out.",
        "conversation" => {
            "The agent's own id of a conversation started outside Octoboard, to continue it."
        }
        "keep_processes" => {
            "Ids of processes to keep running, where `can_be_kept` is true; left out, all stop."
        }
        "processes" => "Also list the long-running processes that would stop.",
        "pinned" => "Whether it is pinned.",
        "locked" => "Whether the session is protected from being archived.",
        "only_if_unused" => {
            "Delete only a session that was never used, and nothing below it; false when left out."
        }
        "trash_agent_records" => {
            "Also remove the agent's own records of the conversations; false when left out."
        }
        "run" => "The `run` number of the `authorization_url` answer.",
        "prompt" => "The first message of the session.",
        "auto_archive" => "Whether the task's sessions are archived when done.",
        "catch_up_hours" => "Hours within which a missed run is still made up; 0 never does.",
        "enabled" => "Whether it is on; true when left out.",
        "name" => "Its name.",
        "default_agent" => {
            "Agent id its sessions run; null follows the workspace, left out unchanged."
        }
        "project_session_agent" => {
            "Agent id project sessions run; null or left out follows the default agent."
        }
        "project_session_launch" => {
            "Model and effort per agent for project sessions; null or left out, unset."
        }
        "icon" => "Avatar as an image `data:` URL; null removes it.",
        "hub_session_prompt" => "Text added to hub sessions' instructions; null or blank for none.",
        "remote_url" => "Git URL to clone, for `git`.",
        "detect_default_agent" => {
            "Whether a left-out `default_agent` is detected from the directory; true when left out."
        }
        "tags" => "Tags that replace the current ones; left out, unchanged.",
        "stop_sessions" => "End the project's running sessions first; false when left out.",
        "trash_directory" => "Also move the project's folder to the Trash; false when left out.",
        "delete_memory" => "Also delete the project's memory; false when left out.",
        "summary" => "One sentence summing up the entry.",
        "content" => "The entry's text in Markdown.",
        "version" => "The `version` of the entry being updated; left out, a new entry.",
        "plugin" => "Plugin name from `list_marketplace_plugins`.",
        "auto_update" => "Whether it is updated automatically.",
        "rules" => "Rules that replace the current ones; an empty list reaches no session.",
        "detect_oauth" => {
            "Check once whether the server needs OAuth and turn it on if so; false when left out."
        }
        "variables" => "Values of the server's variables; left out, unchanged.",
        "env" => "Values of the server's environment variables; left out, unchanged.",
        "headers" => "Values of the server's request headers; left out, unchanged.",
        "oauth" => "OAuth sign-in settings; left out, unchanged.",
        "status" => "`live` (default), `interrupted` or `any`.",
        "kind" => "Only `hub` or only `project` sessions.",
        "branch" => "Only sessions responsible for the local branch of this name.",
        "check_resumable" => {
            "Also say whether each conversation can still be resumed; false when left out."
        }
        "base" => "With `branch`, the branch to compare with; left out, its recorded target.",
        "base_remote" => "Whether `base` is a remote-tracking branch; false when left out.",
        "max_bytes" => "Most bytes of the diff to return, 1 to 131072; 32768 when left out.",
        "old_path" => "A renamed file's former path.",
        "group" => "Which uncommitted change; not with `commit`.",
        "parent" => "With `commit`, the id of the commit holding the old version.",
        "action_id" => "The `action_id` of an entry of `list_pending_actions`.",
        "choice" => "The `id` of one of the action's `choices`.",
        "answers" => "The answers to a question, as the action's `accepts` describes them.",
        "changes" => "What to change of a session request before approving it.",
        "text" => "Words to go with a choice that takes them.",
        "auto_close_idle_shell_terminals" => {
            "Close idle shell terminals when their panel is closed."
        }
        "auto_pull_repositories" => "Fast-forward project repositories automatically.",
        "auto_delete_unresumable_archives" => {
            "Delete archived sessions whose conversation is gone."
        }
        "auto_approve_session_requests" => "Let sessions request new sessions without asking.",
        "auto_approve_resume_requests" => "Let sessions resume conversations without asking.",
        "auto_approve_branch_claims" => "Let sessions claim branches without asking.",
        "auto_approve_extension_changes" => "Let sessions change extensions without asking.",
        "auto_approve_account_switches" => "Let sessions switch accounts without asking.",
        "auto_approve_handoffs" => "Let sessions hand off without asking.",
        "auto_approve_scheduled_task_changes" => {
            "Let sessions change scheduled tasks without asking."
        }
        "ask_questions_as_choices" => "Ask sessions to put questions as options to pick from.",
        "keep_sessions_in_own_project" => "Keep project sessions from writing in other projects.",
        "memory_enabled" => "Whether Octoboard's memory is on.",
        "interface_language" => "Tag of the language the interface and sessions use.",
        "keep_awake" => "Keep the daemon's machine from sleeping.",
        "keep_awake_when" => "When to keep it awake: while sessions work, or always.",
        "auto_select_account" => "Pick the account of a new session by its quota.",
        "auto_switch_on_usage_limit" => "Switch accounts when a turn hits a usage limit.",
        "auto_start_quota_windows" => "Start an account's usage window once it has reset.",
        "resume_sessions_on_start" => "Resume interrupted sessions when the daemon starts.",
        "daemon_update_check" => "Check for daemon updates automatically.",
        "daemon_update_channel" => "Release line the update check follows.",
        "notify_session_waiting" => "Notify when a session waits for the user.",
        "notify_scheduled_task_failed" => "Notify when a scheduled run fails.",
        "notify_scheduled_task_condition_not_met" => {
            "Notify when a scheduled run's condition is not met."
        }
        "notify_scheduled_task_started" => "Notify when a scheduled run starts a session.",
        "default_clone_dir" => "Directory repositories are cloned into; blank for the default.",
        "git_workflow" => "Application-wide git workflow items to change.",
        "agent_tags" => "Tags per agent id that replace its tags; agents left out keep theirs.",
        _ => return None,
    })
}
