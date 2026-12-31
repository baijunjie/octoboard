//! The catalogue of the Octoboard MCP tools. The server that announces the tools, the one that runs
//! a call and the role descriptions ([`super::role`]) that name them all read this one list, so
//! they cannot drift apart. The hub session's instruction file is held to it by a test in
//! [`super::workspace_instructions`], which fails when a tool it names is not in the catalogue. The
//! names an agent actually shows the model are prefixed per agent — `mcp__octoboard__x` on Claude
//! Code and Codex, `octoboard__x` on Grok (see "Across the agents" in
//! `docs/agent-cli-reference.md`), which is why [`qualified_tool_name`] exists rather than the role
//! text spelling a prefix out.
//!
//! Each tool family's definitions sit in a file of their own; which tools a session is offered,
//! and in what order, is set here.

mod extensions;
mod memory;
mod messages;
mod moves;
mod pages;
mod questions;
mod reads;
mod repository;
mod requests;
mod scheduled_tasks;
mod schemas;
mod sessions;
mod settings;
#[cfg(test)]
mod tests;

use std::sync::LazyLock;

use serde_json::Value;

use crate::protocol::{AgentId, SessionKind};

use extensions::{
    ADD_EXTENSION_MARKETPLACE, CHECK_EXTENSION_UPDATES, CREATE_CONNECTOR, DELETE_EXTENSION,
    EXTENSIONS_GUIDE, IMPORT_EXTENSION, INSTALL_EXTENSION_UPDATE, INSTALL_MARKETPLACE_PLUGIN,
    LIST_EXTENSIONS, LIST_EXTENSION_FILES, LIST_EXTENSION_MARKETPLACES, LIST_MARKETPLACE_PLUGINS,
    READ_EXTENSION_FILE, REFRESH_EXTENSION_MARKETPLACE, REMOVE_EXTENSION_MARKETPLACE,
    SET_EXTENSION_AUTO_UPDATE, SET_EXTENSION_ENABLED, SET_EXTENSION_RULES, SIGN_IN_CONNECTOR,
    TEST_CONNECTOR, UPDATE_CONNECTOR, UPDATE_PLUGIN_SERVER,
};
use memory::{
    PROJECT_DELETE_MEMORY, PROJECT_LIST_MEMORIES, PROJECT_READ_MEMORY, PROJECT_SAVE_MEMORY,
    WORKSPACE_DELETE_MEMORY, WORKSPACE_LIST_MEMORIES, WORKSPACE_READ_MEMORY, WORKSPACE_SAVE_MEMORY,
};
use messages::{INFORM_SESSION, REPORT};
use moves::{
    BIND_TO_SESSION, HANDOFF_SESSION, RELEASE_SESSION, SESSION_MOVES_GUIDE, SET_SESSION_MODEL,
    SWITCH_SESSION_ACCOUNT, TRANSFER_BRANCHES, TRANSFER_PROCESSES, TRANSFER_SESSION,
};
use pages::{DELETE_PAGES, LIST_PAGES, PAGE_GUIDE, SHOW_PAGE};
pub(crate) use questions::{
    field_schema, general_question_schema, question_schema, CHOICE_FIELD, FIELD_TYPES, MAX_FIELDS,
    MAX_IMAGES, MAX_QUESTIONS,
};
use questions::{ASK_QUESTIONS, WITHDRAW_QUESTIONS};
use reads::{
    list_agent_models, list_agents, GET_PROJECT, GET_SESSION, LIST_ARCHIVED_SESSIONS,
    LIST_PROJECTS, LIST_SESSIONS, LIST_WORKSPACES, READ_SESSION_HISTORY,
};
use repository::{
    LIST_PROJECT_BRANCHES, LIST_PROJECT_CHANGES, LIST_SESSION_BRANCHES, READ_PROJECT_DIFF,
};
use requests::{CLAIM_BRANCHES, REQUEST_RESUME_SESSION, REQUEST_SESSION};
use scheduled_tasks::{
    DELETE_SCHEDULED_TASK, LIST_SCHEDULED_TASKS, LIST_SCHEDULED_TASK_RUNS,
    PROJECT_CREATE_SCHEDULED_TASK, PROJECT_UPDATE_SCHEDULED_TASK, RUN_SCHEDULED_TASK,
    SCHEDULED_TASKS_GUIDE, SET_SCHEDULED_TASK_ENABLED, WORKSPACE_CREATE_SCHEDULED_TASK,
    WORKSPACE_UPDATE_SCHEDULED_TASK,
};
use sessions::{
    ARCHIVE_SELF, ARCHIVE_SESSION, INSTRUCT_SESSION, INTERRUPT_SESSION, PROJECT_OPEN_SESSION,
    RENAME_SESSION, RESUME_SESSION, SET_SESSION_PINNED, WORKSPACE_OPEN_SESSION,
};
use settings::{
    ADD_PROJECT, GET_SETTINGS, GET_WORKSPACE, MIGRATE_PROJECT, SETTINGS_GUIDE, UPDATE_PROJECT,
    UPDATE_SETTINGS, UPDATE_WORKSPACE,
};

/// The tools whose call the daemon has to learn the agent cancelled: a session request, or a
/// switch, a handoff, a claim on branches, a change to a scheduled task or a change to the
/// extension library the user is asked to approve, waits in front of the user and is withdrawn when its call's connection to the daemon
/// goes. One that runs without asking finishes on a task of its own, so the connection going
/// leaves it alone.
pub(crate) const WITHDRAWN_ON_CANCEL: &[&str] = &[
    "request_session",
    "request_resume_session",
    "claim_branches",
    "migrate_project",
    "switch_session_account",
    "handoff_session",
    "create_scheduled_task",
    "update_scheduled_task",
    "set_scheduled_task_enabled",
    "delete_scheduled_task",
    "run_scheduled_task",
    "add_extension_marketplace",
    "remove_extension_marketplace",
    "install_marketplace_plugin",
    "import_extension",
    "install_extension_update",
    "set_extension_auto_update",
    "set_extension_enabled",
    "delete_extension",
    "set_extension_rules",
    "create_connector",
    "update_connector",
    "update_plugin_server",
    "sign_in_connector",
];

/// The extension library tools that read, which every session is offered.
const EXTENSION_READS: [ToolDef; 6] = [
    EXTENSIONS_GUIDE,
    LIST_EXTENSIONS,
    LIST_EXTENSION_FILES,
    READ_EXTENSION_FILE,
    LIST_EXTENSION_MARKETPLACES,
    LIST_MARKETPLACE_PLUGINS,
];

/// Whether `tool`'s call runs on the task serving its connection, and so stops wherever it is when
/// that connection goes: the calls in [`WITHDRAWN_ON_CANCEL`], and `set_session_model`, which runs
/// its operation on a task of its own and tells its caller the outcome when the call is gone. Every
/// other call runs to its end.
pub(crate) fn runs_on_the_call(tool: &str) -> bool {
    WITHDRAWN_ON_CANCEL.contains(&tool) || tool == "set_session_model"
}

/// The key the adapters register the server under. It must not collide with a server the project
/// defines: on Claude Code a colliding key means the *project's* definition is silently never
/// spawned.
pub const SERVER_KEY: &str = "octoboard";

/// One tool, as both sides of the stdio bridge see it.
#[derive(Clone, Copy)]
pub struct ToolDef {
    pub name: &'static str,
    pub description: &'static str,
    /// The tool's JSON Schema, built on demand rather than stored: `rmcp` wants an owned object
    /// and the catalogue is walked once per `tools/list`.
    pub schema: fn() -> Value,
}

/// The tools a session may call, by session kind and orchestration capability. Nothing else is
/// announced to it: workers cannot manage child sessions, and hub sessions cannot report.
///
/// `worker` is `Session::is_worker`, not the presence of a parent: a project coordinator
/// reporting to a hub session still has the coordinator set. The daemon checks the current capability
/// on every call, and the MCP child is told when its catalogue changes.
pub fn tools_for(kind: SessionKind, worker: bool) -> &'static [ToolDef] {
    match (kind, worker) {
        (SessionKind::Hub, _) => HUB_SESSION_TOOLS.as_slice(),
        (SessionKind::Project, true) => WORKER_PROJECT_SESSION_TOOLS.as_slice(),
        (SessionKind::Project, false) => COORDINATOR_PROJECT_SESSION_TOOLS.as_slice(),
    }
}

/// The memory tools, offered only while the application setting `memory_enabled` is on.
pub const MEMORY_TOOLS: [&str; 4] = [
    "save_memory",
    "list_memories",
    "read_memory",
    "delete_memory",
];

/// Whether `name` is one of the [`MEMORY_TOOLS`].
pub fn is_memory_tool(name: &str) -> bool {
    MEMORY_TOOLS.contains(&name)
}

/// The tools a session is offered: [`tools_for`] its kind and binding, without the memory tools
/// while `memory` (the application setting `memory_enabled`, as it stood at the session's launch)
/// is off.
pub fn tools_offered(kind: SessionKind, worker: bool, memory: bool) -> Vec<&'static ToolDef> {
    tools_for(kind, worker)
        .iter()
        .filter(|tool| memory || !is_memory_tool(tool.name))
        .collect()
}

pub fn tool_by_name(kind: SessionKind, worker: bool, name: &str) -> Option<&'static ToolDef> {
    tools_for(kind, worker)
        .iter()
        .find(|tool| tool.name == name)
}

/// How the agent presents one of these tools to its model. Only the prefix and the separator its
/// descriptor names differ between the agents, but a role description that names the wrong one
/// sends the model looking for a tool it cannot see.
pub fn qualified_tool_name(agent: AgentId, tool: &str) -> String {
    let descriptor = agent.descriptor();
    format!(
        "{}{SERVER_KEY}{}{tool}",
        descriptor.tool_name_prefix, descriptor.tool_name_separator
    )
}

static HUB_SESSION_TOOLS: LazyLock<Vec<ToolDef>> = LazyLock::new(|| {
    vec![
        LIST_PROJECTS,
        SETTINGS_GUIDE,
        ADD_PROJECT,
        UPDATE_PROJECT,
        MIGRATE_PROJECT,
        GET_WORKSPACE,
        UPDATE_WORKSPACE,
        GET_SETTINGS,
        UPDATE_SETTINGS,
        WORKSPACE_SAVE_MEMORY,
        WORKSPACE_LIST_MEMORIES,
        WORKSPACE_READ_MEMORY,
        WORKSPACE_DELETE_MEMORY,
        WORKSPACE_OPEN_SESSION,
        INSTRUCT_SESSION,
        INTERRUPT_SESSION,
        GET_SESSION,
        RENAME_SESSION,
        SET_SESSION_PINNED,
        ARCHIVE_SESSION,
        ARCHIVE_SELF,
        LIST_ARCHIVED_SESSIONS,
        RESUME_SESSION,
        SESSION_MOVES_GUIDE,
        HANDOFF_SESSION,
        TRANSFER_BRANCHES,
        TRANSFER_PROCESSES,
        SWITCH_SESSION_ACCOUNT,
        SET_SESSION_MODEL,
        TRANSFER_SESSION,
        RELEASE_SESSION,
        REQUEST_SESSION,
        REQUEST_RESUME_SESSION,
        SCHEDULED_TASKS_GUIDE,
        LIST_SCHEDULED_TASKS,
        LIST_SCHEDULED_TASK_RUNS,
        WORKSPACE_CREATE_SCHEDULED_TASK,
        WORKSPACE_UPDATE_SCHEDULED_TASK,
        SET_SCHEDULED_TASK_ENABLED,
        DELETE_SCHEDULED_TASK,
        RUN_SCHEDULED_TASK,
        LIST_SESSIONS,
        LIST_SESSION_BRANCHES,
        LIST_PROJECT_CHANGES,
        LIST_PROJECT_BRANCHES,
        READ_PROJECT_DIFF,
        READ_SESSION_HISTORY,
        list_agent_models(),
        LIST_WORKSPACES,
        INFORM_SESSION,
        list_agents(),
        LIST_PAGES,
        SHOW_PAGE,
        PAGE_GUIDE,
        DELETE_PAGES,
        ASK_QUESTIONS,
        WITHDRAW_QUESTIONS,
    ]
    .into_iter()
    .chain(EXTENSION_READS)
    .chain([
        REFRESH_EXTENSION_MARKETPLACE,
        CHECK_EXTENSION_UPDATES,
        TEST_CONNECTOR,
        SIGN_IN_CONNECTOR,
        ADD_EXTENSION_MARKETPLACE,
        REMOVE_EXTENSION_MARKETPLACE,
        INSTALL_MARKETPLACE_PLUGIN,
        IMPORT_EXTENSION,
        INSTALL_EXTENSION_UPDATE,
        SET_EXTENSION_AUTO_UPDATE,
        SET_EXTENSION_ENABLED,
        DELETE_EXTENSION,
        SET_EXTENSION_RULES,
        CREATE_CONNECTOR,
        UPDATE_CONNECTOR,
        UPDATE_PLUGIN_SERVER,
    ])
    .collect()
});

/// Workers report to a parent and cannot manage child sessions. They keep the shared reads,
/// information sharing, the project-settings read and the session requests the user approves.
static WORKER_PROJECT_SESSION_TOOLS: LazyLock<Vec<ToolDef>> = LazyLock::new(|| {
    vec![
        REPORT,
        GET_SESSION,
        LIST_SESSIONS,
        LIST_SESSION_BRANCHES,
        LIST_PROJECT_CHANGES,
        LIST_PROJECT_BRANCHES,
        READ_PROJECT_DIFF,
        READ_SESSION_HISTORY,
        list_agent_models(),
        LIST_WORKSPACES,
        LIST_PROJECTS,
        LIST_ARCHIVED_SESSIONS,
        INFORM_SESSION,
        GET_PROJECT,
        list_agents(),
        REQUEST_SESSION,
        REQUEST_RESUME_SESSION,
        CLAIM_BRANCHES,
        PROJECT_SAVE_MEMORY,
        PROJECT_LIST_MEMORIES,
        PROJECT_READ_MEMORY,
        PROJECT_DELETE_MEMORY,
        ASK_QUESTIONS,
        WITHDRAW_QUESTIONS,
    ]
    .into_iter()
    .chain(EXTENSION_READS)
    .collect()
});

/// Project coordinators manage child sessions in their own project and have report-panel tools.
/// Their catalogue stays the same with or without a hub parent: `report` refuses independent
/// sessions, and `archive_self` refuses a coordinator with a parent, which finishes with a report.
static COORDINATOR_PROJECT_SESSION_TOOLS: LazyLock<Vec<ToolDef>> = LazyLock::new(|| {
    vec![
        PROJECT_OPEN_SESSION,
        INSTRUCT_SESSION,
        INTERRUPT_SESSION,
        GET_SESSION,
        ARCHIVE_SESSION,
        ARCHIVE_SELF,
        LIST_ARCHIVED_SESSIONS,
        RESUME_SESSION,
        RENAME_SESSION,
        SET_SESSION_PINNED,
        SESSION_MOVES_GUIDE,
        HANDOFF_SESSION,
        TRANSFER_BRANCHES,
        TRANSFER_PROCESSES,
        SWITCH_SESSION_ACCOUNT,
        SET_SESSION_MODEL,
        TRANSFER_SESSION,
        RELEASE_SESSION,
        BIND_TO_SESSION,
        REQUEST_SESSION,
        REQUEST_RESUME_SESSION,
        CLAIM_BRANCHES,
        SCHEDULED_TASKS_GUIDE,
        LIST_SCHEDULED_TASKS,
        LIST_SCHEDULED_TASK_RUNS,
        PROJECT_CREATE_SCHEDULED_TASK,
        PROJECT_UPDATE_SCHEDULED_TASK,
        SET_SCHEDULED_TASK_ENABLED,
        DELETE_SCHEDULED_TASK,
        RUN_SCHEDULED_TASK,
        REPORT,
        LIST_SESSIONS,
        LIST_SESSION_BRANCHES,
        LIST_PROJECT_CHANGES,
        LIST_PROJECT_BRANCHES,
        READ_PROJECT_DIFF,
        READ_SESSION_HISTORY,
        list_agent_models(),
        LIST_WORKSPACES,
        LIST_PROJECTS,
        INFORM_SESSION,
        GET_PROJECT,
        list_agents(),
        LIST_PAGES,
        SHOW_PAGE,
        PAGE_GUIDE,
        DELETE_PAGES,
        ASK_QUESTIONS,
        WITHDRAW_QUESTIONS,
        PROJECT_SAVE_MEMORY,
        PROJECT_LIST_MEMORIES,
        PROJECT_READ_MEMORY,
        PROJECT_DELETE_MEMORY,
    ]
    .into_iter()
    .chain(EXTENSION_READS)
    .collect()
});
