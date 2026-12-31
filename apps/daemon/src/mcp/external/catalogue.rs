//! The public MCP contract is an explicit subset of user operations. A new control request
//! never becomes callable merely because it was added to the wire schema.

mod parameters;

use std::sync::LazyLock;

use crate::protocol::SessionKind;
use crate::session_tools::catalogue::tool_by_name;
use anyhow::{anyhow, bail, ensure, Result};
use rmcp::model::Tool;
use serde_json::{json, Map, Value};

#[cfg(test)]
pub(super) use parameters::hidden;
pub(super) use parameters::{default_account, renames, wire_arguments};

pub(super) const INSTRUCTIONS: &str = "You act for the user of Octoboard, which runs coding agents \
in sessions. Call list_pending_actions first and again whenever work seems held up: it is the one \
list of everything that waits for the user's decision, whether approvals, folder trust, questions, \
prompts, dialogs open on their devices, or confirmations of your own calls. Tell the user what each \
one does and let them decide. Never choose for them. Answer every kind with answer_pending_action, \
giving what the action's accepts names, then pass \
the revision as since to wait for the next. A call that ends work or deletes something answers \
confirmation_required and has done nothing yet: show the user its details and answer that action. \
get_session and list_sessions also carry pending_actions. A change answers status done with what \
it made or changed.";

const CONTROL: &[(&str, &str)] = &[
    ("open_session", "Start an independent user session. Give workspace alone for a hub, add project for a project session. Use prompt for the user's first message. Set owner only to report to another session. Returns the launched session or the launch error. Use get_session to follow progress. Asks for the user's confirmation first only on an account whose last change of configuration sharing did not finish."),
    ("resume_session", "Resume an interrupted or archived session by ID. Send new instructions separately. Asks for the user's confirmation first only on an account whose last change of configuration sharing did not finish."),
    ("interrupt_session", "Interrupt the current turn, keeping the session and conversation."),
    ("archive_session", "Archive a session. Inspect its branches and processes first. Force removal can discard local changes. Asks for confirmation first when it would cut work short."),
    ("inspect_session_branches", "Inspect what archiving would do to a session's branches and worktrees."),
    ("rename_session", "Rename a session."),
    ("set_session_pinned", "Pin or unpin a session."),
    ("set_session_locked", "Lock or unlock a session against archiving."),
    ("set_session_model", "Change a session's model and reasoning effort. Asks for the user's confirmation first where this restarts a running session."),
    ("switch_session_account", "Switch the account a session runs on. Asks for the user's confirmation first."),
    ("handoff_session", "Hand work to a replacement session, which discards the messages on this one's composer queue. Asks for the user's confirmation first."),
    ("release_session", "Release a child session from its parent. Asks for the user's confirmation first."),
    ("bind_session", "Choose the parent a session reports to. Asks for the user's confirmation first."),
    ("delete_session", "Permanently delete an archived session. Asks for the user's confirmation first."),
    ("list_agent_models", "Get the available models and efforts for an agent and account."),
    ("confirm_connector_sign_in_open", "Confirm that the user's browser opened the authorization_url an answer gave for a connector sign-in. Pass its extension, server and run within 30 seconds."),
    ("list_pages", "Read the report pages of a session, oldest first."),
    ("list_scheduled_tasks", "List scheduled tasks across workspaces."),
    ("list_scheduled_task_runs", "Read a scheduled task's run history."),
    ("create_scheduled_task", "Schedule a future or recurring session as the user."),
    ("update_scheduled_task", "Edit a scheduled task."),
    ("set_scheduled_task_enabled", "Enable or disable a scheduled task."),
    ("run_scheduled_task", "Run a scheduled task now."),
    ("delete_scheduled_task", "Delete a scheduled task. Asks for the user's confirmation first."),
    ("create_workspace", "Create a workspace with a default agent."),
    ("update_workspace", "Change a workspace. Use base_versions from get_workspace for fields being edited."),
    ("delete_workspace", "Remove a workspace after checking its projects and sessions. Asks for the user's confirmation first."),
    ("add_project", "Add a project to a workspace."),
    ("update_project", "Change a project. Use base_versions from get_project for fields being edited."),
    ("inspect_project_removal", "Inspect the effects of removing a project."),
    ("delete_project", "Remove a project. Check inspect_project_removal first. Asks for the user's confirmation first."),
    ("refresh_project_git_status", "Refresh the git status of one project."),
    ("update_settings", "Edit application settings. Use base_versions from get_settings for changed fields. Asks for the user's confirmation first when it turns on an auto_approve_ setting."),
    ("list_memories", "List the saved memory entries for a workspace or project."),
    ("read_memory", "Read a memory entry."),
    ("save_memory", "Create or update a memory entry."),
    ("delete_memory", "Remove a memory entry. Asks for the user's confirmation first."),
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
    ("delete_extension", "Remove a package from the library. Asks for the user's confirmation first."),
    ("add_extension_marketplace", "Add a plugin marketplace."),
    ("refresh_extension_marketplace", "Refresh a plugin marketplace."),
    ("remove_extension_marketplace", "Remove a plugin marketplace. Asks for the user's confirmation first."),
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
        tool("list_pending_actions", "List everything that waits for the user's decision, with what it does, its choices and how to answer. Check this first. Pass the previous revision as since to wait for a change for up to timeout_seconds (default 20).", json!({
            "type":"object","properties":{"since":{"type":"string"},"timeout_seconds":{"type":"integer","minimum":1,"maximum":60}},"additionalProperties":false
        })),
        tool("answer_pending_action", "Give the user's decision on one action from list_pending_actions, with the parameters its accepts names. Ask the user first. Each action_id works once.", json!({
            "type":"object","properties":{"action_id":{"type":"string"},"choice":{"type":"string"},"answers":{"type":["object","array"]},"text":{"type":"string"},"changes":{"type":"object"}},
            "required":["action_id"],"additionalProperties":false
        })),
        tool("get_settings", "Get user settings and field versions.", empty),
        tool("send_message", "Send text as the user to any running session, with no parent or sender header.", json!({
            "type":"object","properties":{"session":{"type":"string"},"text":{"type":"string","minLength":1}},
            "required":["session","text"],"additionalProperties":false
        })),
        shared("list_agents", "List agents, accounts and their availability.", None),
        shared("list_sessions", "List live sessions across workspaces. Use status any to include interrupted sessions, owner for children.", None),
        shared("list_archived_sessions", "Page through archived sessions, newest first.", None),
        shared("get_session", "Read a session's state, recent output and pending_actions, the decisions it waits on the user for. Pass the previous revision as since to wait for a session record change for up to timeout_seconds (default 20). A timeout returns the current state and timed_out true. Output alone does not wake a wait.", Some("session")),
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
        publish(name, &mut schema);
        schema["additionalProperties"] = json!(false);
        let mut needed = Map::new();
        references(&schema, all, &mut needed);
        if !needed.is_empty() {
            schema["$defs"] = Value::Object(needed);
        }
        tools.push(tool(name, description, schema));
    }
    tools.into_iter().map(described).collect()
}

/// Gives a wire request's schema the public parameters of its tool.
fn publish(name: &str, schema: &mut Value) {
    let mut omitted = vec!["type"];
    omitted.extend(parameters::hidden(name));
    let properties = schema["properties"]
        .as_object_mut()
        .expect("request properties");
    for field in &omitted {
        properties.remove(*field);
    }
    for &(field, public) in parameters::renames(name) {
        if let Some(property) = properties.remove(field) {
            properties.insert(public.to_owned(), property);
        }
    }
    let required = schema["required"]
        .as_array_mut()
        .expect("required properties");
    required.extend(parameters::needed(name).iter().map(|field| json!(field)));
    required.retain(|field| !omitted.iter().any(|name| field == name));
    for field in required {
        if let Some((_, public)) = parameters::renames(name)
            .iter()
            .find(|(wire, _)| field == wire)
        {
            *field = json!(public);
        }
    }
}

/// Replaces whatever a parameter's schema said of itself, much of it written for a window or a
/// session, with what an application is told.
fn described(mut tool: Tool) -> Tool {
    let mut schema = tool.input_schema.as_ref().clone();
    let name = tool.name.clone();
    let properties = schema.get_mut("properties").and_then(Value::as_object_mut);
    for (parameter, property) in properties.into_iter().flatten() {
        let property = property.as_object_mut().expect("a property schema");
        property.remove("description");
        if let Some(description) = parameters::description(&name, parameter) {
            property.insert("description".to_owned(), json!(description));
        }
    }
    tool.input_schema = schema.into();
    tool
}

static TOOLS: LazyLock<Vec<Tool>> = LazyLock::new(catalogue);

pub(super) fn list() -> Vec<Tool> {
    TOOLS.clone()
}

/// Refuses a tool that is not offered, a parameter it does not take and a required one left out,
/// naming it.
pub(super) fn check_arguments(name: &str, args: &Map<String, Value>) -> Result<()> {
    let schema = &TOOLS
        .iter()
        .find(|tool| tool.name == name)
        .ok_or_else(|| anyhow!("Unknown tool `{name}`. Check tools/list."))?
        .input_schema;
    if let Some(unknown) = args
        .keys()
        .find(|key| schema["properties"].get(key).is_none())
    {
        bail!("Unknown argument `{unknown}`. Check tools/list.");
    }
    let required = schema.get("required").and_then(Value::as_array);
    for field in required.into_iter().flatten().filter_map(Value::as_str) {
        ensure!(args.contains_key(field), "`{field}` is required");
    }
    Ok(())
}
