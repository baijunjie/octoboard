//! The public MCP contract is an explicit subset of user operations. A new control request
//! never becomes callable merely because it was added to the wire schema.

use std::sync::LazyLock;

use crate::protocol::SessionKind;
use crate::session_tools::catalogue::tool_by_name;
use rmcp::model::Tool;
use serde_json::{json, Map, Value};

const CONTROL: &[(&str, &str)] = &[
    ("open_session", "Start an independent user session. Give workspace_id alone for a hub, add project_id for a project session. Use task for the user's first message. Set bound_to only to report to another session. Returns the launched session or the launch error. Use get_session to follow progress."),
    ("resume_session", "Resume an interrupted or archived session by ID. Send new instructions separately."),
    ("interrupt_session", "Interrupt the current turn, keeping the session and conversation."),
    ("archive_session", "Archive a session. Inspect its branches and processes first. Force removal can discard local changes."),
    ("inspect_session_branches", "Inspect what archiving would do to a session's branches and worktrees."),
    ("rename_session", "Rename a session."),
    ("set_session_pinned", "Pin or unpin a session."),
    ("set_session_locked", "Lock or unlock a session against archiving."),
    ("set_session_model", "Change a session's model and reasoning effort."),
    ("switch_session_account", "Switch the account a session runs on."),
    ("handoff_session", "Hand work to a replacement session."),
    ("release_session", "Release a child session from its parent."),
    ("bind_session", "Choose the parent a session reports to."),
    ("delete_session", "Permanently delete an archived session."),
    ("list_agent_models", "Get the available models and efforts for an agent and account."),
    ("answer_session_request", "Approve or decline one pending agent request as the user. Review list_session_requests first. Pass its request_id and approve. For migrate_project this accepts or rejects the exact migration shown. If the request has expired or was replaced, list requests again."),
    ("list_pages", "Read the report pages of a session, oldest first."),
    ("get_question_set", "Read the pending Questions card for a session. The question_set field is null when none is open."),
    ("submit_question_set", "Answer the current Questions card as the user. Pass the question_set ID and a data object keyed by field name."),
    ("answer_interaction", "Answer the current interactive prompt as the user using the interaction ID from get_session."),
    ("list_scheduled_tasks", "List scheduled tasks across workspaces."),
    ("list_scheduled_task_runs", "Read a scheduled task's run history."),
    ("create_scheduled_task", "Schedule a future or recurring session as the user."),
    ("update_scheduled_task", "Edit a scheduled task."),
    ("set_scheduled_task_enabled", "Enable or disable a scheduled task."),
    ("run_scheduled_task", "Run a scheduled task now."),
    ("delete_scheduled_task", "Delete a scheduled task."),
    ("create_workspace", "Create a workspace with a default agent."),
    ("update_workspace", "Change a workspace. Use base_versions from get_workspace for fields being edited."),
    ("delete_workspace", "Remove a workspace after checking its projects and sessions."),
    ("add_project", "Add a project to a workspace."),
    ("update_project", "Change a project. Use base_versions from get_project for fields being edited."),
    ("inspect_project_removal", "Inspect the effects of removing a project."),
    ("delete_project", "Remove a project. Check inspect_project_removal first."),
    ("refresh_project_git_status", "Refresh the git status of one project."),
    ("update_settings", "Edit application settings. Use base_versions from get_settings for changed fields."),
    ("list_memories", "List the saved memory entries for a workspace or project."),
    ("read_memory", "Read a memory entry."),
    ("save_memory", "Create or update a memory entry."),
    ("delete_memory", "Remove a memory entry."),
    ("list_extensions", "List the user's skills, plugins and connectors."),
    ("list_extension_files", "List files in a library package."),
    ("read_extension_file", "Read a file in a library package."),
    ("list_extension_marketplaces", "List the installed marketplaces."),
    ("list_marketplace_plugins", "List plugins in a marketplace."),
    ("install_marketplace_plugin", "Install a marketplace plugin."),
    ("import_extension", "Import a skill or plugin."),
    ("check_extension_updates", "Check the library for updates."),
    ("install_extension_update", "Install an available package update."),
    ("set_extension_auto_update", "Set automatic updates for a package."),
    ("set_extension_enabled", "Enable or disable a package or one of its components."),
    ("get_extension_rules", "Read the launch rules for a package."),
    ("set_extension_rules", "Set the launch rules for a package."),
    ("delete_extension", "Remove a package from the library."),
    ("add_extension_marketplace", "Add a plugin marketplace."),
    ("refresh_extension_marketplace", "Refresh a plugin marketplace."),
    ("remove_extension_marketplace", "Remove a plugin marketplace."),
    ("create_connector", "Create a connector in the library."),
    ("update_connector", "Edit an existing connector."),
    ("test_connector", "Test a connector."),
    ("update_plugin_server", "Configure a plugin's MCP server."),
];

pub(super) fn control(name: &str) -> bool {
    CONTROL.iter().any(|(key, _)| *key == name)
}

fn tool(name: &'static str, description: &'static str, schema: Value) -> Tool {
    Tool::new(
        name,
        description,
        schema.as_object().expect("object tool schema").clone(),
    )
}

fn shared(name: &'static str, description: &'static str, required: Option<&str>) -> Tool {
    let definition = tool_by_name(SessionKind::Hub, false, name).expect("shared read tool");
    let mut schema = (definition.schema)();
    let properties = schema["properties"]
        .as_object_mut()
        .expect("tool properties");
    properties.remove("yours");
    for key in ["workspace", "project", "session", "owner"] {
        if let Some(field) = properties.get_mut(key) {
            *field = json!({"type": "string", "description": format!("The {key} ID.")});
        }
    }
    if let Some(key) = required {
        schema["required"]
            .as_array_mut()
            .expect("required properties")
            .push(json!(key));
    }
    schema["additionalProperties"] = json!(false);
    tool(name, description, schema)
}

/// Copy only definitions reachable from this tool. Including the entire control protocol with
/// every operation would repeat unrelated schemas and overwhelm smaller clients.
fn references(value: &Value, all: &Value, needed: &mut Map<String, Value>) {
    match value {
        Value::Object(fields) => {
            if let Some(key) = fields
                .get("$ref")
                .and_then(Value::as_str)
                .and_then(|s| s.strip_prefix("#/$defs/"))
            {
                if !needed.contains_key(key) {
                    needed.insert(key.to_owned(), all[key].clone());
                    references(&all[key], all, needed);
                }
            }
            for field in fields.values() {
                references(field, all, needed);
            }
        }
        Value::Array(items) => {
            for item in items {
                references(item, all, needed);
            }
        }
        _ => {}
    }
}

fn catalogue() -> Vec<Tool> {
    let empty = json!({"type":"object","properties":{},"additionalProperties":false});
    let mut tools = vec![
        tool("list_workspaces", "List workspace IDs and names, including those without sessions.", empty.clone()),
        tool("list_projects", "List project IDs, names and workspaces. Filter by workspace ID.", json!({
            "type":"object","properties":{"workspace":{"type":"string"}},"additionalProperties":false
        })),
        tool("list_session_requests", "List pending agent approvals, oldest first. Review the requesting session, action and details before calling answer_session_request. For migrate_project review migration.source, destination and check: missing/empty moves files, copy/copy_empty copies and verifies before trashing the source, same/matched/different/unknown only relinks. Verify different or unknown targets with the user. Questions cards use get_question_set and interactive prompts use get_session.", empty.clone()),
        tool("get_settings", "Get user settings and field versions.", empty),
        tool("send_message", "Send text as the user to any running session, with no parent or sender header.", json!({
            "type":"object","properties":{"session":{"type":"string"},"text":{"type":"string","minLength":1}},
            "required":["session","text"],"additionalProperties":false
        })),
        shared("list_agents", "List agents, accounts and their availability.", None),
        shared("list_sessions", "List live sessions across workspaces. Use status any to include interrupted sessions, owner for children.", None),
        shared("list_archived_sessions", "Page through archived sessions, newest first.", None),
        shared("get_session", "Read a session's state, pending interaction, question summary and recent output. Pass the previous revision as since to wait for a session record change for up to timeout_seconds (default 20). A timeout returns the current state and timed_out true. Output alone does not wake a wait.", Some("session")),
        shared("read_session_history", "Read recent conversation messages and progress. Page backwards using before.", Some("session")),
        shared("list_session_branches", "List branches a session is responsible for.", Some("session")),
        shared("list_project_branches", "List branches and worktrees for a project.", Some("project")),
        shared("list_project_changes", "List working tree changes or compare a branch with its base.", Some("project")),
        shared("read_project_diff", "Read a file diff from list_project_changes.", Some("project")),
    ];
    for (name, key, description) in [
        (
            "get_workspace",
            "workspace",
            "Read one workspace and its settings by ID.",
        ),
        (
            "get_project",
            "project",
            "Read one project and its settings and git status by ID.",
        ),
    ] {
        tools.push(tool(name, description, json!({"type":"object","properties":{(key):{"type":"string"}},"required":[key],"additionalProperties":false})));
    }
    let contract: Value = serde_json::from_str(include_str!(
        "../../../../../contracts/protocol/control-input.schema.json"
    ))
    .expect("checked control schema");
    let all = &contract["$defs"];
    let requests = all["RequestBody"]["oneOf"]
        .as_array()
        .expect("request variants");
    for &(name, description) in CONTROL {
        let mut schema = requests
            .iter()
            .find(|r| r["properties"]["type"]["const"] == name)
            .expect("known user request")
            .clone();
        schema.as_object_mut().unwrap().remove("description");
        schema["properties"].as_object_mut().unwrap().remove("type");
        // Reassigning a project's directory changes its trust and memory scope.
        if name == "update_project" {
            let fields = schema["properties"].as_object_mut().unwrap();
            fields.remove("path");
            fields.remove("move_from");
            fields.remove("migration_check");
        }
        schema["required"]
            .as_array_mut()
            .unwrap()
            .retain(|field| field != "type");
        schema["additionalProperties"] = json!(false);
        let mut needed = Map::new();
        references(&schema, all, &mut needed);
        if !needed.is_empty() {
            schema["$defs"] = Value::Object(needed);
        }
        tools.push(tool(name, description, schema));
    }
    tools
}

static TOOLS: LazyLock<Vec<Tool>> = LazyLock::new(catalogue);

pub(super) fn list() -> Vec<Tool> {
    TOOLS.clone()
}

pub(super) fn known_arguments(name: &str, args: &Map<String, Value>) -> bool {
    TOOLS.iter().find(|t| t.name == name).is_some_and(|t| {
        args.keys()
            .all(|key| t.input_schema["properties"].get(key).is_some())
    })
}
