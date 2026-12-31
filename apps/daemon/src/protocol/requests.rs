//! What a client sends on `/ws/control`: the request envelope and every request but the browse
//! ones, with the request-only values they carry. See "Client to daemon" in
//! `apps/daemon/PROTOCOL.md`.

use std::collections::BTreeMap;

use serde::Deserialize;

use super::accounts::LoginAnswer;
use super::agents::{AgentId, Change, Launch, LaunchChange, PerAgent};
#[cfg(test)]
use super::bindings;
use super::configuration::{
    AccountResolution, ExportedWorkspaces, ProjectResolution, SettingsSection,
};
use super::daemon_update::DaemonUpdateChannel;
use super::extension_rules::ExtensionRule;
use super::extensions::{ConnectorOAuthInput, ConnectorServerInput, ConnectorValueInput};
use super::fields::{default_true, present_option};
use super::git_workflow::{
    GitWorkflowOverride, GitWorkflowOverrideChanges, GitWorkflowSettingsChanges,
};
use super::records::{HubSessionColour, ProjectAccount, ProjectSource};
use super::scheduled_tasks::{Schedule, ScheduledTaskLaunch, ScheduledTaskScript};
use super::session_branches::SessionBranchTarget;
use super::settings::KeepAwakeWhen;
use crate::providers::SettingValue;

/// The appearance a client has resolved for its window, sent with a launch so Grok's theme matches
/// the terminal that will show it and so that terminal answers its program's colour queries with
/// it until a client reports. It is not stored: a later launch sends its own.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TerminalAppearance {
    Light,
    Dark,
}

/// One control-socket frame from the client: an optional request id the daemon echoes back, plus
/// the request itself. The id lets the UI pair a reply with the request that caused it; state
/// changes are broadcast to every client instead and carry no id.
///
/// `id` belongs to the envelope alone. Inside a request, what it acts on is named for its kind —
/// `workspace`, `project`, `session` — because one flattened object carries both: a request field
/// named `id` would collide with the envelope's and silently lose one of the two, leaving the
/// daemon acting on the request id as if it were a record id.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Deserialize)]
pub struct Request {
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub id: Option<String>,
    #[serde(flatten)]
    #[cfg_attr(test, schemars(with = "super::schema::Flattened<RequestBody>"))]
    pub body: RequestBody,
}

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RequestBody {
    GetExternalMcp,
    /// Read the managed profile without moving or starting a tunnel.
    RefreshExternalMcpProfiles,
    SetExternalMcp {
        enabled: bool,
    },
    SetExternalMcpPort {
        port: std::num::NonZeroU16,
    },
    IssueExternalMcpToken {
        name: String,
    },
    /// Bind explicit consent to the exact secure profile in the private status reply.
    EnableExternalMcpInternet {
        audience: String,
    },
    /// Approve the installed service only while offline. A competing approval wins.
    EnableManagedExternalMcp {
        audience: String,
    },
    /// Wake only the currently approved tunnel. Never restore a withdrawn approval.
    RetryExternalMcpInternet {
        audience: String,
    },
    DisableExternalMcpInternet,
    IssueExternalMcpInternetToken {
        name: String,
        audience: String,
    },
    /// Change the secure endpoint allowed for one app without rotating its secret.
    SetExternalMcpTokenInternet {
        token_id: String,
        audience: String,
        enabled: bool,
    },
    /// Rename just the grant's display name, keeping the same key and use history.
    RenameExternalMcpToken {
        token_id: String,
        name: String,
    },
    RevokeExternalMcpToken {
        token_id: String,
    },
    CreateWorkspace {
        name: String,
        default_agent: AgentId,
        /// Absent means project sessions follow `default_agent`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        project_session_agent: Option<AgentId>,
        /// Each agent's account, by id; an agent left out, or `null`, has its default account. A
        /// reference that names no account of that agent is refused with `unknown_account`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable, as = "bindings::PartialPerAgent<String>"))]
        accounts: PerAgent<Option<String>>,
        /// Each agent's model and reasoning effort for the workspace's hub sessions; an agent
        /// or a field left out, or blank, means the agent's own default.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable, as = "bindings::PartialPerAgent<bindings::LaunchRequest>"))]
        launch: PerAgent<Launch>,
        /// Each agent's model and reasoning effort for the workspace's project sessions whose
        /// project and session name none, with the same rule as `launch`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable, as = "bindings::PartialPerAgent<bindings::LaunchRequest>"))]
        project_session_launch: PerAgent<Launch>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        icon: Option<String>,
        /// Absent or blank means no addition to the hub session's instructions.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        hub_session_prompt: Option<String>,
    },
    UpdateWorkspace {
        workspace: String,
        #[cfg_attr(test, ts(optional))]
        name: Option<String>,
        #[cfg_attr(test, ts(optional))]
        default_agent: Option<AgentId>,
        /// Absent leaves the setting alone; an explicit `null` makes project sessions follow
        /// `default_agent` again.
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        project_session_agent: Option<Option<AgentId>>,
        /// Each agent's account: an agent left out is left alone; an explicit `null` clears it
        /// back to that agent's default account. A reference that names no account of that agent
        /// is refused with `unknown_account`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable, as = "bindings::PartialPerAgent<Change<String>>"))]
        accounts: PerAgent<Change<String>>,
        /// Each agent's hub session model and effort: an agent or a field left out is left
        /// alone; an explicit `null` (or a blank string) clears it back to the agent's own
        /// default.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable, as = "bindings::PartialPerAgent<LaunchChange>"))]
        launch: PerAgent<LaunchChange>,
        /// Each agent's project session model and effort, with the same rule as `launch`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable, as = "bindings::PartialPerAgent<LaunchChange>"))]
        project_session_launch: PerAgent<LaunchChange>,
        /// Absent leaves the avatar alone; an explicit `null` (or a blank string) clears it back
        /// to the default glyph.
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        icon: Option<Option<String>>,
        /// Absent leaves the addition alone; an explicit `null` (or a blank string) clears it.
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        hub_session_prompt: Option<Option<String>>,
        /// The version of each field this request changes that the client read it at (the
        /// record's `versions`), by path. Absent or empty means the write is not checked. A path
        /// that is not a versioned field of the record is refused with `unreadable_request`; any
        /// path whose version is no longer current refuses the whole request with
        /// `write_conflict`, applying nothing.
        #[serde(default)]
        #[cfg_attr(test, ts(optional, type = "Record<string, number>"))]
        base_versions: Option<BTreeMap<String, u64>>,
    },
    DeleteWorkspace {
        workspace: String,
    },
    AddProject {
        workspace_id: String,
        source: ProjectSource,
        #[cfg_attr(test, ts(optional))]
        path: Option<String>,
        #[cfg_attr(test, ts(optional))]
        remote_url: Option<String>,
        #[cfg_attr(test, ts(optional))]
        name: Option<String>,
        #[cfg_attr(test, ts(optional))]
        default_agent: Option<AgentId>,
        /// Each agent's account as a [`ProjectAccount`]; an agent left out, or `null`, inherits
        /// the workspace's reference. An account that names none of that agent's is refused with
        /// `unknown_account`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable, as = "bindings::PartialPerAgent<ProjectAccount>"))]
        accounts: PerAgent<Option<ProjectAccount>>,
        /// Each agent's model and reasoning effort for the project's sessions; an agent or a
        /// field left out, or blank, means the agent's own default.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable, as = "bindings::PartialPerAgent<bindings::LaunchRequest>"))]
        launch: PerAgent<Launch>,
        /// Whether an absent `default_agent` is filled in from the directory's marker files. Absent
        /// is true; a client that has already shown the user the detection, and so sends what it
        /// showed, sends false to have "inherit from workspace" kept as chosen.
        #[serde(default = "default_true")]
        #[cfg_attr(test, ts(optional = nullable))]
        detect_default_agent: bool,
        /// Absent means no tags.
        #[cfg_attr(test, ts(optional))]
        tags: Option<Vec<String>>,
        /// Absent or blank means no description. Ignored when a parent directory adds more than
        /// one project, as `name` is.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        description: Option<String>,
        /// The project's own git workflow settings; the object, or an item in it, absent or `null`
        /// follows the application-wide value. A parent directory gives the same values to every
        /// project it adds. A `development` that is none of `in_place`, `branch` or `worktree`, or
        /// a `delivery` that is none of `ask`, `merge`, `merge_and_push` or `pull_request`, is
        /// refused.
        #[serde(default)]
        #[cfg_attr(
            test,
            ts(optional, type = "Partial<GitWorkflowOverride> | null"),
            schemars(transform = super::schema::nullable)
        )]
        git_workflow: Option<GitWorkflowOverride>,
    },
    UpdateProject {
        project: String,
        /// Reassociate with an existing directory. The path cannot be cleared.
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        path: Option<Option<String>>,
        /// Explicit approval to move this exact source folder to an absent path.
        #[cfg_attr(test, ts(optional))]
        move_from: Option<String>,
        /// The migration result the user confirmed. A different result requires a fresh decision.
        #[cfg_attr(test, ts(optional))]
        migration_check: Option<String>,
        #[cfg_attr(test, ts(optional))]
        name: Option<String>,
        /// Absent leaves the project's default agent alone; an explicit `null` clears it, which is
        /// how the project goes back to following the workspace's project session agent (else its
        /// `default_agent`). The attribute is what keeps those two apart: serde otherwise reads a
        /// present `null` into the outer `Option` as `None`, exactly as if the field had not been
        /// sent.
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        default_agent: Option<Option<AgentId>>,
        /// Each agent's account as a [`ProjectAccount`]: an agent left out is left alone; an
        /// explicit `null` puts it back to inheriting the workspace's reference. An account that
        /// names none of that agent's is refused with `unknown_account`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable, as = "bindings::PartialPerAgent<Change<ProjectAccount>>"))]
        accounts: PerAgent<Change<ProjectAccount>>,
        /// Each agent's model and effort for the project's sessions: an agent or a field left out
        /// is left alone; an explicit `null` (or a blank string) clears it back to the agent's own
        /// default.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable, as = "bindings::PartialPerAgent<LaunchChange>"))]
        launch: PerAgent<LaunchChange>,
        /// Absent leaves the project's pin alone.
        #[cfg_attr(test, ts(optional))]
        pinned: Option<bool>,
        /// Absent leaves the project's tags alone; a present array replaces them wholesale.
        #[cfg_attr(test, ts(optional))]
        tags: Option<Vec<String>>,
        /// Absent leaves the description alone; an explicit `null` (or a blank string) clears it.
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        description: Option<Option<String>>,
        /// Absent leaves the project's git workflow settings alone. Within it, per item: absent
        /// leaves it alone, an explicit `null` goes back to following the application-wide value,
        /// and a value sets the project's own. An unknown `development` or `delivery` is refused.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        git_workflow: Option<GitWorkflowOverrideChanges>,
        /// The version of each field this request changes that the client read it at (the
        /// record's `versions`), by path. Absent or empty means the write is not checked. A path
        /// that is not a versioned field of the record is refused with `unreadable_request`; any
        /// path whose version is no longer current refuses the whole request with
        /// `write_conflict`, applying nothing.
        #[serde(default)]
        #[cfg_attr(test, ts(optional, type = "Record<string, number>"))]
        base_versions: Option<BTreeMap<String, u64>>,
    },
    DeleteProject {
        project: String,
        /// The path the user confirmed, to prevent a stale removal after migration.
        #[cfg_attr(test, ts(optional))]
        expected_path: Option<String>,
        /// Ends the project's running sessions first, as `archive_session` does, instead of
        /// refusing while there are any. Absent is false.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        stop_sessions: bool,
        /// Moves the project's directory to the system Trash once its sessions are stopped,
        /// and removes the project only if that worked. Absent is false.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        trash_directory: bool,
        /// With `trash_directory`, the locked worktrees to take along as well, and the branches
        /// that go, each at the `tip` shown (see `inspect_project_removal`); absent means none.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        force_remove: Vec<SessionBranchTarget>,
        /// With `trash_directory`, the `inspection` token of the `inspect_project_removal`
        /// refusal this removal was confirmed after, which it then repeats; absent means none.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        inspection: Option<String>,
        /// Deletes the memory of the project's place as well (see `list_memories`). Refused with
        /// `memory_place_in_use` while another project, of any workspace, is at the same place.
        /// Absent is false, which keeps it: `list_orphaned_memories` finds it afterwards.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        delete_memory: bool,
    },
    ListDir {
        path: String,
    },
    /// Which agent the directory at `path` is set up for, answered with `agent_detected`, or
    /// refused as `add_project` refuses a `local` path that is not an existing directory.
    DetectDirectoryAgent {
        path: String,
        /// Inspect a migration destination for this project instead of detecting an agent.
        #[cfg_attr(test, ts(optional))]
        migration_project: Option<String>,
    },
    /// Whether the git remote `remote_url` can be read with the user's credentials, and which
    /// agent its top level is set up for, answered with `agent_detected` or, when it cannot be
    /// read, `git_remote_unreachable`. `asked_by_person` is set when a person pressed Try again
    /// rather than the client asking as the user types: a `git` the cached shell snapshot does not
    /// find is then looked for once more in a fresh one.
    ProbeGitRemote {
        remote_url: String,
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        asked_by_person: bool,
    },
    /// The models `agent` offers right now, answered with `agent_models`. `account` names the
    /// account whose catalogue to read, by id; absent is the default account. An account that
    /// does not exist or belongs to another agent is refused with `unknown_account`; anything
    /// that goes wrong while asking the agent is not a refusal but an empty answer with a reason.
    ListAgentModels {
        agent: AgentId,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        account: Option<String>,
    },
    /// The families of models the account of `agent` offers, for its `model_family` settings,
    /// answered with `model_families`. Reading them can take seconds and may run the agent's CLI,
    /// so a client asks when it shows such a setting's choices. As for `list_agent_models`,
    /// what goes wrong is an empty answer with a reason.
    ListModelFamilies {
        agent: AgentId,
    },
    /// Where the conversation `agent_session_id` (an id the agent wrote, as `open_session`'s
    /// `resume_agent_session_id`) is held, for the new-session dialog of the project `project`,
    /// answered with `conversation_located`. A session that records it comes first, whatever its
    /// agent or project: an archived session of `project` (to reopen), another session of
    /// `project` (running already), or a session outside `project`. Otherwise the on-disk record
    /// is looked for in the default account and every account of each agent that is available
    /// and added, in the directory a launch would use, and a conversation recorded in more than
    /// one is placed in the one whose record was written to last. An id that is not a UUID is
    /// refused with `resume_id_invalid`, a `project` that does not exist with `unknown_project`.
    /// Reads the disk only.
    LocateConversationToResume {
        project: String,
        agent_session_id: String,
    },
    /// The configuration document, answered with `configuration_exported`: the regions picked by
    /// `workspaces` (`one`, the workspace `workspace`; `all`; or `none`), `settings_sections` (the
    /// application settings of those sections of Settings, written in one `settings` region) and
    /// `include_accounts` (the account structure, never a credential). Absent fields keep their
    /// older meaning: `workspaces` is `one` when `workspace` is given and `all` otherwise,
    /// `settings_sections` is every section exactly when every workspace is exported (none
    /// otherwise; an empty list writes no `settings` region), and `include_accounts` is false.
    /// A section is written with the keys the daemon holds, so General carries only
    /// `interface_language`, and only when the daemon holds one. A request that would export
    /// nothing is refused with `export_empty`, `workspaces: "one"` without a `workspace` with
    /// `field_required`, and a workspace that does not exist with `unknown_workspace`. `workspace` is
    /// read only for `one`. Reads what is stored; touches no session, runs no `git`.
    /// `projects`, read only for `one`, lists the ids of the workspace's projects to export; absent
    /// is every one of them, empty is none, and an id that is not a project of that workspace is
    /// refused with `unknown_project`.
    /// `include_paths` says whether each project's absolute directory path is written; absent is
    /// true. False writes only the directory's name, and a remote that cannot be cloned from (a
    /// local path) is left out, so the file reveals no project path of this machine. An account
    /// directory is always written, whatever it says.
    /// `include_connectors` says whether the extension library's connectors are written, each
    /// with its definition, on/off state and rules, a secret only as one that is not set and no
    /// sign-in; absent is false.
    ExportConfiguration {
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        workspace: Option<String>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        workspaces: Option<ExportedWorkspaces>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        projects: Option<Vec<String>>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        settings_sections: Option<Vec<SettingsSection>>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        include_accounts: Option<bool>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        include_connectors: Option<bool>,
        #[serde(default = "default_true")]
        #[cfg_attr(test, ts(optional = nullable))]
        include_paths: bool,
    },
    /// Reads a configuration document and answers with `configuration_inspected`: for each project
    /// which directories it could be placed in on this machine, for each account reference that
    /// matches no account here (it then falls back to the agent's default account; one the
    /// document's accounts would create is listed too, and the client tells them apart from
    /// `accounts`), and, when the document carries accounts, what importing each of them would do.
    /// Changes nothing. `document` is the JSON a client read from a file and is checked here, not
    /// trusted: a `format` that is not a configuration document, a `version` newer than this daemon
    /// reads, or a body that cannot be read is refused with `configuration_not_recognised`,
    /// `configuration_version_unsupported` or `configuration_unreadable`.
    InspectConfiguration {
        #[cfg_attr(test, ts(type = "unknown"))]
        document: serde_json::Value,
    },
    /// Applies a configuration document and answers with `configuration_imported`: creates a new
    /// workspace for each workspace in it, and associates each project with the directory its
    /// `resolutions` entry chooses. A project with no entry is left out. The document is refused
    /// as `inspect_configuration` refuses it, and a resolution naming a workspace or project the
    /// document does not have, naming one twice, or choosing a `directory` that is neither an
    /// absolute path nor starts with `~/`, is refused with `import_resolution_invalid`; all of
    /// that before anything is created.
    ///
    /// With `apply_accounts` the document's accounts are created first, so the workspaces' and
    /// projects' account references bind to them, then the workspaces and projects, then the
    /// settings. `account_resolutions` give a document account another directory or leave it out.
    ImportConfiguration {
        #[cfg_attr(test, ts(type = "unknown"))]
        document: serde_json::Value,
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        resolutions: Vec<ProjectResolution>,
        /// The sections of Settings whose application settings of the document to apply to this
        /// machine; absent or empty applies none, and a section listed twice counts once. Listing
        /// a section the document does not carry is refused with `import_settings_missing`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        apply_settings: Vec<SettingsSection>,
        /// Whether to create the document's accounts on this machine; absent means false. Asking
        /// for them of a document that carries none is refused with `import_accounts_missing`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        apply_accounts: bool,
        /// The agents whose part of the document's accounts to apply, with `apply_accounts`: the
        /// agent's place in the added agents, its default account's name and flag, its accounts,
        /// its provider settings and its tags. Absent applies every agent the document carries,
        /// and one listed twice counts once; the Agent accounts switches are applied whichever
        /// are listed. Listing an agent the document carries nothing for is refused with
        /// `import_agent_missing`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable), schemars(transform = super::schema::nullable))]
        apply_agents: Option<Vec<AgentId>>,
        /// The choices for document accounts; one that names an account the document lacks,
        /// names one twice, gives both or neither of `directory` and `leave_out`, or gives a
        /// `directory` that is neither an absolute path nor starts with `~/`, is refused with
        /// `import_resolution_invalid`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        account_resolutions: Vec<AccountResolution>,
        /// Whether to create the document's workspaces and projects; absent means true. Without
        /// them no workspace or project is created and `resolutions` are not read.
        #[serde(default = "default_true")]
        #[cfg_attr(test, ts(optional = nullable))]
        apply_workspaces: bool,
        /// Whether to create the document's connectors in the extension library, after the
        /// workspaces; absent means false. A connector whose name the library has already is kept
        /// as it is. Asking for them of a document that carries none is refused with
        /// `import_connectors_missing`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        apply_connectors: bool,
        /// A token of the client's own choosing that names this import in the
        /// `configuration_import_progress` events broadcast while it runs; absent means none are
        /// sent.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable), schemars(transform = super::schema::nullable))]
        import_id: Option<String>,
        /// Whether, applying the `git` section, to take the document's default clone directory;
        /// absent means true. Without it this machine's own stays, and the clones this import makes
        /// go there. It is written before the projects are placed, whatever the rest of the
        /// settings come to.
        #[serde(default = "default_true")]
        #[cfg_attr(test, ts(optional = nullable))]
        apply_clone_dir: bool,
        /// The settings versions the client's `configuration_inspected` reply carried
        /// (`settings_versions`). Given, an import that writes settings is refused with
        /// `write_conflict`, before anything is created, when any settings field it would write
        /// has changed since; the settings write itself is checked again as it is applied, and a
        /// conflict then is reported as that write's failure. Absent means unchecked.
        #[serde(default)]
        #[cfg_attr(test, ts(optional, type = "Record<string, number>"))]
        settings_versions: Option<BTreeMap<String, u64>>,
    },
    OpenSession {
        workspace_id: String,
        #[cfg_attr(test, ts(optional))]
        project_id: Option<String>,
        /// The session's agent; absent takes the project's default, else the workspace's project
        /// session agent, else its `default_agent`.
        #[cfg_attr(test, ts(optional))]
        agent: Option<AgentId>,
        /// The account this session's agent reads, by id. Absent leaves the choice to the
        /// project's reference for that agent, else the workspace's, else the default account; an
        /// explicit `null` chooses the default account outright, whatever the project or workspace
        /// refers to. A reference that names no account of the session's agent is refused with
        /// `unknown_account`.
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        account: Option<Option<String>>,
        /// Absent inherits the project's (or workspace's) current setting; null or blank uses the
        /// agent's own default. A string is trimmed and kept for every later launch.
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        model: Option<Option<String>>,
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        effort: Option<Option<String>>,
        /// The compatibility switches (provider settings declaring `compatibility_with`) the
        /// session holds its own value for, by setting id, with the rule `effort` has: absent for a
        /// switch leaves what the session has, `true` or `false` holds that value, `null` goes back
        /// to following the project's (else the workspace's, else the agent's). An unknown setting,
        /// or one a launch cannot hold, is refused with `unreadable_request`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        compatibility: Option<BTreeMap<String, Option<bool>>>,
        #[cfg_attr(test, ts(optional))]
        task: Option<String>,
        #[cfg_attr(test, ts(optional))]
        title: Option<String>,
        /// Localized default name to keep even when the session is named or renamed.
        #[cfg_attr(test, ts(optional))]
        default_title: Option<String>,
        /// The session this (project) session should report to. Absent means none: a session the
        /// user opens by hand stays outside the orchestration unless they choose one. Ignored for
        /// the hub session itself, which is never bound. Must name a hub session of
        /// `workspace_id`, or an unbound project session of `project_id`, or the request is refused
        /// with `unknown_session`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        bound_to: Option<String>,
        /// The agent's own id of a conversation started outside Octoboard, to continue in this
        /// session. Trimmed, blank meaning absent. Only a project session takes one, never
        /// together with `bound_to`; it must be a UUID (kept lowercase and hyphenated), found in
        /// the session's account directory and recorded by no session already. Each refusal has a
        /// code of its own (see `apps/daemon/PROTOCOL.md`'s "Coded messages" section) and leaves
        /// no session behind.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        resume_agent_session_id: Option<String>,
        /// The appearance the asking client's terminal is showing. It sets Grok's theme and the
        /// colours the session's terminal answers its program's queries with until a client
        /// reports. Absent (a session an agent opens, or a client that does not send it) leaves
        /// Grok following the operating system and the terminal on what the daemon last saw. Not
        /// recorded on the session.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        terminal_appearance: Option<TerminalAppearance>,
    },
    ResumeSession {
        session: String,
        /// See `OpenSession::terminal_appearance`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        terminal_appearance: Option<TerminalAppearance>,
    },
    ArchiveSession {
        session: String,
        /// Bound branches and worktrees to remove even though git would refuse it (see
        /// `SessionBranchTarget`); absent means none.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        force_remove: Vec<SessionBranchTarget>,
        /// The ones the confirmation listed as refused and the user chose to keep, as they were
        /// listed: one left in that state is not reported. Absent means none.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        keep: Vec<SessionBranchTarget>,
        /// The ids of process trees (see `ProcessTree`) the confirmation listed and the user chose
        /// to keep running: they are made the user's before the processes are ended, and never
        /// stopped by the daemon. Absent means none.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        keep_process_ids: Vec<String>,
    },
    /// Moves a session to another account of its own agent: ends its process, copies its
    /// conversation record into the target account's directory, records the account on the
    /// session and relaunches it as a resume does. `account` is required: an id, or an explicit
    /// `null` for the default account. See `coordinator::account_switch::switch_session_account`.
    SwitchSessionAccount {
        session: String,
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(
            test,
            ts(type = "string | null"),
            schemars(transform = super::schema::required_nullable)
        )]
        account: Option<Option<String>>,
        /// See `OpenSession::terminal_appearance`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        terminal_appearance: Option<TerminalAppearance>,
    },
    /// Changes the model and reasoning effort of a session that is not archived, as its own
    /// choice: each absent keeps what the session has, an explicit `null` (or blank) leaves it to
    /// the agent, a string pins it; at least one is given. A running session is restarted on its
    /// account, resuming its conversation with them, as an account switch does without moving it;
    /// an interrupted one has them recorded for its next resume, the model and effort its records
    /// showed it running forgotten. Answered with `session_model_set`. See `coordinator::model_change::set_session_model`.
    SetSessionModel {
        session: String,
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        model: Option<Option<String>>,
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        effort: Option<Option<String>>,
        /// The compatibility switches (provider settings declaring `compatibility_with`) the
        /// session holds its own value for, by setting id, with the rule `effort` has: absent for a
        /// switch leaves what the session has, `true` or `false` holds that value, `null` goes back
        /// to following the project's (else the workspace's, else the agent's). An unknown setting,
        /// or one a launch cannot hold, is refused with `unreadable_request`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        compatibility: Option<BTreeMap<String, Option<bool>>>,
        /// Treats values the session already holds as a change: a session with a process is
        /// restarted as a change restarts it, its stored choices left as they are, for a process
        /// whose agent was switched to other values from inside (the records show them as
        /// `observed_model` and `observed_effort`); an interrupted session has them recorded
        /// again, answered `recorded`, with those observations forgotten. Absent is false.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        reapply: bool,
        /// See `OpenSession::terminal_appearance`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        terminal_appearance: Option<TerminalAppearance>,
    },
    /// Hands a session off to a new session of another agent, which takes its whole place: kind,
    /// project or workspace, role, owner, the branches it is responsible for and the sessions it
    /// owns. `agent` is required and must differ from the session's own (moving to another account
    /// of the same agent is `switch_session_account`). `account`, `model` and `effort` are as in
    /// `open_session`. The session must exist, not be archived, locked or starting, and not be busy:
    /// in the middle of a turn, waiting for the user (a usage-limit dialog is not a wait) or
    /// showing its background agents (`session_working`). Work left running in the background, and
    /// sessions it owns that are at work, do not stop it: the receiving session is told of the
    /// tasks, and the owned sessions report to it from then on. Answered with `session_opened` for
    /// the receiving session once it is running and the place has moved. See
    /// `crate::coordinator::handoff`.
    HandoffSession {
        session: String,
        agent: AgentId,
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        account: Option<Option<String>>,
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        model: Option<Option<String>>,
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        effort: Option<Option<String>>,
        /// The compatibility switches (provider settings declaring `compatibility_with`) the
        /// session holds its own value for, by setting id, with the rule `effort` has: absent for a
        /// switch leaves what the session has, `true` or `false` holds that value, `null` goes back
        /// to following the project's (else the workspace's, else the agent's). An unknown setting,
        /// or one a launch cannot hold, is refused with `unreadable_request`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        compatibility: Option<BTreeMap<String, Option<bool>>>,
        /// See `OpenSession::terminal_appearance`. Applied to the receiving session's launch.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        terminal_appearance: Option<TerminalAppearance>,
    },
    /// Fresh native-record presence for exactly the supplied sessions, aggregated across accounts.
    InspectSessionRecords {
        sessions: Vec<String>,
    },
    /// The user-facing history of one session, read from the agent's own conversation record.
    ReadSessionHistory {
        session: String,
    },
    /// Starts following a session's conversation on this connection: answered with
    /// `session_conversation_subscribed`, and the changes of it follow as events until the session
    /// is unsubscribed or the connection ends. Handled by the connection itself
    /// (`crate::coordinator::conversation_feed`), which holds the subscriptions.
    SubscribeSessionConversation {
        session: String,
        /// How many of the latest entries the first page holds; 50 when absent, at most 200.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        limit: Option<u32>,
    },
    /// Stops following a session's conversation on this connection; answered with `ack`, also for
    /// a session that was not followed.
    UnsubscribeSessionConversation {
        session: String,
    },
    /// A page of the entries before `before` of a session this connection follows, answered with
    /// `session_conversation`.
    ReadSessionConversation {
        session: String,
        /// The `epoch` the client's entries belong to.
        epoch: u64,
        /// The `seq` of the earliest entry the client holds: the page ends just before it.
        before: u64,
        /// How many entries the page holds at most; 50 when absent, at most 200.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        limit: Option<u32>,
    },
    /// What removing `project` with its folder moved to the Trash would also remove: the linked
    /// worktrees outside the folder (every one when the folder holds the repository, those bound
    /// to the project's sessions otherwise) and, when the repository outlives the folder, the bound
    /// branches. Refused as `delete_project` with `trash_directory` would be. See
    /// `branch_cleanup::project`.
    InspectProjectRemoval {
        project: String,
    },
    /// The git branches and linked worktrees bound to exactly the supplied sessions, as an archive
    /// or a deletion of them would find them now. See `branch_cleanup`.
    InspectSessionBranches {
        sessions: Vec<String>,
        /// Also answer with the process trees of these sessions that an archive would stop and
        /// that have run long enough to ask about (`crate::coordinator::processes::ASK_AFTER`).
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        processes: bool,
    },
    /// The process trees a session's launch started, or those of every running session of a
    /// project followed by the project's processes, the trees no session owns: its leftovers and
    /// the trees kept under it (`kept: true`). See `crate::coordinator::processes`.
    ListProcesses {
        #[serde(flatten)]
        #[cfg_attr(test, schemars(with = "super::schema::Flattened<ProcessTarget>"))]
        target: ProcessTarget,
    },
    /// How many process trees each project and each hub session has: running sessions' trees,
    /// leftovers and kept trees alike. See `crate::coordinator::processes`.
    ListAllProcesses,
    /// Stops the process trees `ids` name that still qualify: a tree of a launch being followed,
    /// a leftover of a local project, or a kept tree, which is the user's no more once stopped.
    /// See `crate::coordinator::processes`.
    StopProcesses {
        ids: Vec<String>,
    },
    /// Makes the process trees `ids` name the user's, with what descends from them: no session
    /// owns them, and the daemon stops them only when `stop_processes` names them or their
    /// project is removed. They are listed among their project's processes with `kept: true`.
    /// See `crate::coordinator::processes`.
    KeepProcesses {
        ids: Vec<String>,
    },
    /// Removes Octoboard's record of one session, archived or never used. A session that is not
    /// archived is deleted only while it has had no turn and nothing is bound to it or from it, and
    /// its process is stopped. Unused sessions' agent records are moved to the Trash automatically;
    /// `trash_agent_records` also moves the records of used sessions.
    DeleteSession {
        session: String,
        /// Requires the atomic unused-session delete, including when the session is archived.
        /// Never falls back to an archived-session cascade.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        only_if_unused: bool,
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        trash_agent_records: bool,
        /// As `ArchiveSession`'s.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        force_remove: Vec<SessionBranchTarget>,
        /// As `ArchiveSession`'s.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        keep: Vec<SessionBranchTarget>,
    },
    /// Removes every archived session of `project`, or every archived session under
    /// `hub_session` (bound to it, or to an archived coordinator bound to it), or, with
    /// neither, every archived hub session of `workspace`. Naming both is refused as
    /// unreadable.
    DeleteArchivedSessions {
        workspace: String,
        #[cfg_attr(test, ts(optional))]
        project: Option<String>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        hub_session: Option<String>,
        /// Moves native records to the Trash for every session deleted; defaults to false.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        trash_agent_records: bool,
        /// As `ArchiveSession`'s.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        force_remove: Vec<SessionBranchTarget>,
        /// As `ArchiveSession`'s.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        keep: Vec<SessionBranchTarget>,
    },
    SetSessionPinned {
        session: String,
        pinned: bool,
    },
    SetSessionLocked {
        session: String,
        locked: bool,
    },
    /// Refused for a project session, which carries no colour.
    SetSessionColour {
        session: String,
        colour: HubSessionColour,
    },
    /// The user's own message into a running session, `segments` in order
    /// ([`super::MessageSegment`]): each image a path `save_pasted_image` answered for this session,
    /// for a provider that declares `message_images`, any number; each file written as its path.
    /// Refused with `session_waiting_for_user` while the session waits on the user,
    /// `session_trust_pending` while its folder-trust confirmation may be up,
    /// `unreadable_request` (`field: segments`) for an image path that is not one of this
    /// session's, `field_required` (`field: segments`) for nothing to
    /// send, and `provider_unsupported` for images to a provider that takes none.
    SendMessage {
        session: String,
        segments: Vec<super::MessageSegment>,
    },
    /// Writes a slash command, `command`, one line beginning with `/` and its arguments, into a
    /// running session for its agent to run as one of its own commands, for a provider that
    /// declares `slash_commands`. Answered with `ack` once written. Refused as `send_message` is,
    /// with `command_not_recognised` where the agent would run another command in its place (its
    /// completion offers a different one), and with `command_not_found` where its list says it has
    /// no such command, the command then cleared from the input box.
    SendCommand {
        session: String,
        command: String,
    },
    /// Lists the skills the session's agent offers (and, for an agent whose custom commands act
    /// as skills, those commands), as its launch would find them: the session's own account and
    /// working directory, and the skills of the extension library's packages its rules give the
    /// launch, where its agent takes them natively. Answered with `session_skills_listed`. An agent that declares no
    /// `skill_mention` answers an empty list. Read from the disk afresh each time. Refused with
    /// `unknown_session`, with `session_skills_timed_out` when the scan did not finish in time
    /// (nothing is then listed), and, as the session's launch would refuse it, for an account
    /// directory its agent's variable cannot name (an uncoded error, raised only for a layout whose
    /// variable names the parent of the directory). See "Session skills" in
    /// `PROTOCOL.md`.
    ListSessionSkills {
        session: String,
    },
    /// Puts one of the user's messages at the end of the session's composer queue, for any session
    /// that is not archived. `mode` defaults to the session's `send_mode`; `now` hands it to
    /// delivery at once, as `send_queued_message` does. `segments` are the message in order
    /// ([`super::MessageSegment`]); its images (any number, each saved for this session by
    /// `save_pasted_image`) and files (paths, an attachment saved for this session among them) are
    /// moved into the session's composer directory. A `command` is one text, the command's.
    /// Answered with `queued_message_created`. Refused, with nothing moved, with `unknown_session`,
    /// `session_archived`, `field_required` (`field: segments`) for nothing to send or a command
    /// with images or files, `unreadable_request` (`field: segments`) for an image that is not this
    /// session's, or a path named twice or gone, `provider_unsupported` for images
    /// to a provider that takes none or a command to one that runs none, and `limit_exceeded`
    /// (`queued_messages`).
    CreateQueuedMessage {
        session: String,
        segments: Vec<super::MessageSegment>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        command: bool,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        mode: Option<super::SendMode>,
    },
    /// Changes a waiting queued message: a field left out is left alone, `segments` given
    /// replaces the message's whole. Clears its `failure`. Refused as `create_queued_message` is,
    /// with `queued_message_not_found` and `queued_message_sending`. With `base`, refuses a change
    /// to content edited elsewhere with `write_conflict` and answers with `queued_message_updated`
    /// on success. Without `base`, answers with `ack`.
    UpdateQueuedMessage {
        session: String,
        message: String,
        #[cfg_attr(test, ts(optional))]
        base: Option<super::QueuedMessageBase>,
        #[cfg_attr(test, ts(optional))]
        segments: Option<Vec<super::MessageSegment>>,
        #[cfg_attr(test, ts(optional))]
        command: Option<bool>,
    },
    /// Sets the mode a waiting queued message waits in, clearing its `failure`. Answered with
    /// `ack`. Refused with `queued_message_not_found` and `queued_message_sending`.
    /// With `base`, refuses a change to content edited elsewhere with `write_conflict`.
    SetQueuedMessageMode {
        session: String,
        message: String,
        mode: super::QueuedMode,
        #[cfg_attr(test, ts(optional))]
        base: Option<super::QueuedMessageBase>,
    },
    /// Moves a queued message to `position` in the queue, counted from 0 among the messages after
    /// it is taken out; past the end puts it last. Answered with `ack`. Refused with
    /// `queued_message_not_found`, and a negative `position` with `unreadable_request`.
    MoveQueuedMessage {
        session: String,
        message: String,
        position: u32,
    },
    /// Sends a waiting queued message now, whatever its mode and the session's status, through the
    /// session's message delivery under its own holds. A session with no process is resumed as
    /// `resume_session` resumes it, and the message handed over once it can take one. Answered
    /// with `ack` once delivery has taken the message (written or queued) or the resume has
    /// started; a refusal is answered with its error and also set as the message's `failure`.
    /// For a message waiting on the session's input box (`QueuedMessage::wait`), ends its wait and
    /// those of the messages before it, as `send_waiting_message` does. Refused with
    /// `queued_message_not_found` and `queued_message_sending`.
    SendQueuedMessage {
        session: String,
        message: String,
    },
    /// Ends the wait on the session's input box of the held message `message` (`HeldMessage`) and of
    /// every message that waits before it, as if their time had run out, and writes them out in
    /// their order; every other hold on them stands, and a frame not yet drawn whole still holds
    /// one for about two seconds. Those after it wait as they did. Answered with `ack` once the
    /// attempt is over, also where the message waits no longer (written or withdrawn since), with
    /// nothing done. Where another write has the session's queue, `ack` comes before the attempt,
    /// which that write or the queue's next retry, within about two seconds, makes.
    SendWaitingMessage {
        session: String,
        message: String,
    },
    /// Withdraws a queued message: one waiting, one a send now waits to hand over once the session
    /// it resumes can take it, or one delivery holds queued and has not written. Answered with
    /// `ack`. Refused with `queued_message_not_found`, and with `queued_message_sending` for one
    /// being handed over or written.
    WithdrawQueuedMessage {
        session: String,
        message: String,
    },
    /// Moves a queued message to the end of another session's queue, as a new message: `to` must
    /// be a different session that is not archived and of the same level as `session`: a project
    /// session's message goes only to another session of the same project, a hub session's
    /// only to another hub session of the same workspace. The new message keeps the mode, is
    /// `waiting` with no `failure`, and has an id of its own; the images and files it has in
    /// `session`'s composer directory are copied into
    /// `to`'s (the source's removed as `withdraw_queued_message` removes them, none for a message
    /// written already), any other path kept as it is. Answered with `queued_message_created`
    /// (`message` the new id); both queues are broadcast. Refused, with nothing changed, with
    /// `unknown_session` (for either), `session_archived`, `queued_message_not_found` (also for a
    /// message whose content changed while it was copied), `queued_message_sending`,
    /// `unreadable_request` (`field: to`) for `to` being `session`, of the other level or out of
    /// its project or workspace, (`field: segments`) for a file gone meanwhile, `field_required`,
    /// `provider_unsupported` as `create_queued_message` is for the agent of `to`, and
    /// `limit_exceeded` (`queued_messages`) for a full queue of `to`.
    TransferQueuedMessage {
        session: String,
        message: String,
        to: String,
    },
    /// Sets the session's default send mode for new messages (`Session.send_mode`). Answered with
    /// `ack`; every client is sent `session_upserted`. Refused with `unknown_session`.
    SetSessionSendMode {
        session: String,
        mode: super::SendMode,
    },
    /// The user's answer to the session's `interaction`, named by its `id`: `choice` for a
    /// `permission` prompt (with `text` for a choice that takes it), `answers` for a `question`
    /// prompt (one per question, in order), or `dismiss` to decline a dismissible question. The
    /// daemon presses it into the agent's terminal and answers with `ack` once the prompt is seen
    /// gone. Refused with `interaction_not_waiting` when that prompt is no longer up (answered
    /// already, in the terminal or elsewhere, or replaced), `interaction_answer_failed` when the
    /// keys could not be pressed or did not take (also broadcast as a `session_notice`; the prompt
    /// is left for the terminal), `field_required` or `unreadable_request` for an answer that does
    /// not fit the prompt, and `provider_unsupported`.
    AnswerInteraction {
        session: String,
        interaction: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        choice: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        text: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        answers: Option<Vec<super::QuestionAnswer>>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        #[cfg_attr(test, ts(optional = nullable))]
        dismiss: bool,
    },
    /// Saves an image the user pasted into the terminal of a session, or attached to a message of
    /// its composer, as a file on the daemon host (in its composer directory for an interrupted
    /// session), for its agent to read by path: `data` is the image as a PNG, JPEG, GIF or WebP
    /// file, base64-encoded, of at most 10 MiB decoded (see `crate::session::pasted_image`), or
    /// `upload` names an upload of this connection whose parts hold it; exactly one of the two is
    /// given. Answered with `pasted_image_saved`. Refused with `unknown_session` or
    /// `session_not_running` (a session archived, starting or ending), with
    /// `provider_unsupported` (operation `message_images`) for a session whose provider takes no
    /// images, and for an upload with `upload_unavailable` or `upload_parts_mismatch`.
    SavePastedImage {
        session: String,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        data: Option<String>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        upload: Option<String>,
    },
    /// Starts uploading a pasted image of `size` bytes (1 to 10 MiB) in parts, for a running
    /// session; served on the control connection, which holds the parts. Answered with
    /// `pasted_image_upload_created`. Refused with `unknown_session`, `session_not_running`,
    /// `provider_unsupported` (as `save_pasted_image` is), or `limit_exceeded` (`image_uploads`,
    /// `image_upload_bytes`). See `crate::session::upload`.
    CreatePastedImageUpload {
        session: String,
        size: u64,
    },
    /// Adds the next part of an upload: `data` is base64, at most 1 MiB decoded, and `offset` the
    /// bytes received before it. Answered with `ack`. Refused with `upload_unavailable`,
    /// `upload_parts_mismatch` or `limit_exceeded` (`upload_part_bytes`), discarding the upload.
    WritePastedImagePart {
        upload: String,
        offset: u64,
        data: String,
    },
    /// Discards an upload. Answered with `ack`, also for an upload this connection no longer holds.
    DeletePastedImageUpload {
        upload: String,
    },
    /// Starts uploading a file of `size` bytes (1 to 100 MiB), called `name` where it came from, in
    /// parts, to attach it to a running or interrupted session; served on the control connection,
    /// which holds the upload. Answered with `attachment_upload_created`. Refused with
    /// `unknown_session`, `session_not_running` (a session archived, starting or ending), or
    /// `limit_exceeded` (`attachment_uploads`, `attachment_upload_bytes`). See
    /// `crate::session::attachment`.
    CreateAttachmentUpload {
        session: String,
        /// The file's name where it came from; the saved file is named after a safe form of it.
        name: String,
        size: u64,
    },
    /// Adds the next part of an attachment upload: `data` is base64, at most 1 MiB decoded, and
    /// `offset` the bytes received before it. Answered with `ack`. Refused with
    /// `upload_unavailable`, `upload_parts_mismatch` or `limit_exceeded` (`upload_part_bytes`),
    /// discarding the upload.
    WriteAttachmentPart {
        upload: String,
        offset: u64,
        data: String,
    },
    /// Saves the file an attachment upload of this connection holds (in the session's composer
    /// directory for an interrupted session), for the session's agent to read by path.
    /// Answered with `attachment_saved`. Refused with `unknown_session`, `session_not_running` (a
    /// session archived, starting or ending), `upload_unavailable` or `upload_parts_mismatch`.
    SaveAttachment {
        session: String,
        upload: String,
    },
    /// Discards an attachment upload. Answered with `ack`, also for an upload this connection no
    /// longer holds.
    DeleteAttachmentUpload {
        upload: String,
    },
    /// Stops the turn the session's agent is running, keeping its process and conversation; see
    /// `crate::session::interrupt`.
    InterruptSession {
        session: String,
    },
    RenameSession {
        session: String,
        title: String,
    },
    /// Unbinds a bound project session from its owner: it becomes the user's own, unbound session
    /// (see `crate::coordinator::bindings::release_session`).
    ReleaseSession {
        session: String,
    },
    /// Binds an unbound project session to an owner at the user's request: a hub session of
    /// its workspace or a coordinator of its project (see
    /// `crate::coordinator::bindings::bind_session`).
    BindSession {
        session: String,
        owner: String,
    },
    /// The pages a session pushed. `session` is the session that pushed them, a hub session
    /// or a project session.
    ListPages {
        session: String,
    },
    /// The index of a memory, a workspace's (`workspace`) or a project's place's (`project`): every
    /// entry without its content, the most recently updated first. Answered with `memory_list`.
    /// Neither or both of `workspace` and `project` is refused with `field_required` (`field`
    /// `workspace`) or `unreadable_request`.
    ListMemories {
        /// The workspace whose memory this is; exactly one of `workspace` and `project` is given.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        workspace: Option<String>,
        /// A project whose place's memory this is (its host and stored path, shared by every
        /// project there); exactly one of `workspace` and `project` is given.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        project: Option<String>,
    },
    /// One entry of a memory, content included, by its id. Answered with `memory_content`;
    /// refused with `unknown_memory` when the memory has no entry of that id.
    ReadMemory {
        /// The workspace whose memory this is; exactly one of `workspace` and `project` is given.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        workspace: Option<String>,
        /// A project whose place's memory this is (its host and stored path, shared by every
        /// project there); exactly one of `workspace` and `project` is given.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        project: Option<String>,
        /// The entry's id.
        memory: String,
    },
    /// Creates an entry of a memory, or updates one, written by the user. Without `memory` and
    /// `version` it creates an entry, with an id the daemon assigns; with both, it updates the
    /// entry `memory` when `version` is its current version, refused with `memory_changed` when
    /// it is not and with `unknown_memory` when there is no such entry. One of the two without the
    /// other is refused with `field_required`, naming the missing one. An entry breaking a rule is
    /// refused with `invalid_memory_summary`, `memory_content_empty` or
    /// `memory_content_too_long`; a new one past the memory's limit with `memory_full`. Answered
    /// with `ack`; every client hears of the entry saved, with its id, from `memory_saved`.
    SaveMemory {
        /// The workspace whose memory this is; exactly one of `workspace` and `project` is given.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        workspace: Option<String>,
        /// A project whose place's memory this is (its host and stored path, shared by every
        /// project there); exactly one of `workspace` and `project` is given.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        project: Option<String>,
        /// The id of the entry to update; absent creates one.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        memory: Option<String>,
        /// One sentence summing up the content, the entry's label.
        summary: String,
        /// Markdown.
        content: String,
        /// Whether a workspace's entry holds only on this machine: absent is false for a new entry
        /// and keeps the entry's value on an update. Ignored for project memory, which is never exported.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        local: Option<bool>,
        /// The version of the entry the update is based on; absent creates the entry.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        version: Option<i64>,
    },
    /// Deletes one entry of a memory by its id, refused with `unknown_memory` when there is no
    /// such entry. Answered with `ack`; every client hears of it from `memories_deleted`.
    DeleteMemory {
        /// The workspace whose memory this is; exactly one of `workspace` and `project` is given.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        workspace: Option<String>,
        /// A project whose place's memory this is (its host and stored path, shared by every
        /// project there); exactly one of `workspace` and `project` is given.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        project: Option<String>,
        /// The entry's id.
        memory: String,
    },
    /// Deletes every entry of a memory. Answered with `ack`; every client hears of the entries
    /// deleted from `memories_deleted`, unless there were none.
    DeleteMemories {
        /// The workspace whose memory this is; exactly one of `workspace` and `project` is given.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        workspace: Option<String>,
        /// A project whose place's memory this is (its host and stored path, shared by every
        /// project there); exactly one of `workspace` and `project` is given.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        project: Option<String>,
    },
    /// The places whose memory no project is at any more, with how many entries each holds, the
    /// most recently updated first. Answered with `orphaned_memory_list`.
    ListOrphanedMemories,
    /// Deletes the memory of a place no project is at any more, refused with
    /// `memory_place_in_use` while a project is at it. Answered with `ack`; every client hears of
    /// the entries deleted from `memories_deleted` and of what is left behind from
    /// `orphaned_memory_list`.
    DeleteOrphanedMemory {
        host_id: String,
        path: String,
    },
    /// Deletes the memory of every place no project is at any more, at once; a place a project is
    /// added at meanwhile keeps its memory. Answered with `ack`; every client hears of the entries
    /// deleted from `memories_deleted`, one per place, and of what is left behind from one
    /// `orphaned_memory_list`.
    DeleteOrphanedMemories,
    /// The extension library, every package with its versions. Answered with `extension_list`.
    ListExtensions,
    /// Imports a skill or plugin package into the extension library from `path`: a folder or a
    /// zip archive on the daemon's host (absolute, or starting with `~`), or a git source, which
    /// is shallow-cloned with the user's `git` and imported as the folder it holds. A git source
    /// is a git URL (`https://`, `ssh://`, `file://` or scp-like, never `http://` or `git://`), a
    /// GitHub repository as `owner/repo`, a folder inside one as `owner/repo/<path>`, the
    /// repository's `https://github.com/owner/repo` URL, or `https://github.com/owner/repo/tree/<ref>/<path>`
    /// (the first segment after `tree/` is the branch or tag, the rest the folder). A folder or
    /// archive holding a `plugin.json` manifest (at its top, or in `.claude-plugin/` or
    /// `.codex-plugin/`) is a plugin, one holding a `SKILL.md` is a skill; an archive whose top is
    /// a single folder is read from that folder. The package is copied into the library and
    /// never changed there. Refused with `path_not_absolute` for a source that is neither, `path_not_found`,
    /// `extension_not_recognised`, `extension_manifest_invalid`, `extension_archive_unreadable`,
    /// `extension_package_unsafe`, `extension_too_large`,
    /// `extension_marketplace_fetch_failed` for a repository that cannot be cloned, or
    /// `extension_name_taken` when an imported package of the same name is in the library; nothing
    /// is left behind by a refused import. Answered with `extension_imported`; every client hears
    /// of the library from `extension_list`.
    ImportExtension {
        path: String,
    },
    /// Looks at what `source` holds before it is imported: a folder, a zip archive or a git
    /// source, in any form `import_extension`'s `path` takes. When the source (the folder inside
    /// the repository, for a git source naming one) is itself a package, as `import_extension`
    /// would accept, the reply names it; otherwise it lists every skill below it, one per folder
    /// holding a `SKILL.md`, found at most 6 folders deep and at most 500 of them, never inside
    /// a hidden folder, `node_modules` or another skill, and never through a link. A git source
    /// is cloned once and kept for 10 minutes, for the requests that follow on it. The search looks
    /// at no more than 20,000 entries and runs no longer than 10 seconds: where that stops it,
    /// the reply says `truncated` and lists what was found, possibly nothing, and is not refused;
    /// `truncated` is also set where the list was cut at 500. Refused as `import_extension` is for
    /// a source that cannot be read, and with `extension_not_recognised` for one that is neither a
    /// package, nor holds a skill, nor holds a marketplace's catalogue at its top (which is
    /// answered with no `package`, no `skills` and `marketplace` true). `marketplace` is true only for a source `add_extension_marketplace`
    /// takes as given: a folder, or a git repository at its top (no folder inside it, no
    /// reference); a zip archive, a folder of a repository and a reference are never reported as
    /// marketplaces. Answered with `extension_source_inspected`.
    InspectExtensionSource {
        source: String,
    },
    /// Imports each of `skills`, folders of `source` as `inspect_extension_source` lists them
    /// (`path`, below the source's top), as a skill package of its own, imported as
    /// `import_extension` imports one. All or nothing: every skill is staged and checked before
    /// any is installed, and the first refusal refuses the whole request, as does a failure to
    /// install one, which removes those installed by then. Refused with `field_required` for no
    /// `skills`, `extension_not_recognised` for a path that holds no `SKILL.md`,
    /// `extension_package_unsafe` for one that leaves the source or is not a folder inside it,
    /// `extension_name_taken` for a name already in the library or given twice in the request,
    /// and as `import_extension` is. Answered with `extension_skills_imported`; every client
    /// hears of the library from one `extension_list`.
    ImportExtensionSkills {
        source: String,
        skills: Vec<String>,
    },
    /// The file tree of the current version of the package `extension`. Answered with
    /// `extension_files`; refused with `unknown_extension`.
    ListExtensionFiles {
        extension: String,
    },
    /// One file of the current version of the package `extension`, read only: `path` below the
    /// package's directory, in the wire form of paths. Answered with `extension_file_read`;
    /// refused with `unknown_extension`, or with `extension_file_not_found` for a path that is no
    /// regular file of the package.
    ReadExtensionFile {
        extension: String,
        path: String,
    },
    /// Deletes the package `extension` as a whole, its record and every stored version. Answered
    /// with `ack`; refused with `unknown_extension`. Every client hears of the library from
    /// `extension_list`.
    DeleteExtension {
        extension: String,
    },
    /// The plugin marketplaces recorded. Answered with `extension_marketplace_list`.
    ListExtensionMarketplaces,
    /// Records the plugin marketplace at `source`: an absolute folder on the daemon's host (or
    /// one starting with `~`), a git repository's URL, or a GitHub repository as `owner/repo`. Its
    /// catalogue is read in `format`, the id of a provider whose `marketplace_format` is set, or,
    /// where `format` is absent, in the one it has (the first such provider's, in the order of
    /// `providers`, where it has several). A git repository is cloned into the library's own
    /// directory. Refused with `provider_unsupported` (`operation` `marketplace_format`) for a
    /// `format` whose provider defines none, `path_not_found`, `path_not_a_directory` and
    /// `directory_unreadable` for a folder source that is none or cannot be read,
    /// `extension_marketplace_not_recognised` for a source with no catalogue of the format,
    /// `extension_marketplace_manifest_invalid`, `extension_marketplace_fetch_failed` for a
    /// repository that cannot be cloned, or `extension_marketplace_name_taken`. Answered with `extension_marketplace_added`; every
    /// client hears of the marketplaces from `extension_marketplace_list`.
    AddExtensionMarketplace {
        source: String,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        format: Option<super::AgentId>,
    },
    /// Reads the marketplace `marketplace`'s catalogue again (a git repository fetched afresh).
    /// Answered with `extension_marketplace_refreshed`; refused with
    /// `unknown_extension_marketplace` and as `add_extension_marketplace` is for a catalogue
    /// that cannot be read.
    RefreshExtensionMarketplace {
        marketplace: String,
    },
    /// Removes the marketplace `marketplace`. The packages installed from it stay in the library,
    /// no longer updatable. Answered with `ack`; refused with `unknown_extension_marketplace`.
    RemoveExtensionMarketplace {
        marketplace: String,
    },
    /// Removes the marketplace `marketplace` together with every package installed from it, each as
    /// `delete_extension` deletes it. `extensions` names the packages the user confirmed, in any
    /// order: exactly those whose `marketplace` is this one. A failure leaves every record as it was
    /// and moves the files back, though not across the daemon ending abruptly meanwhile.
    /// Answered with `ack`; refused with `unknown_extension_marketplace`, or with
    /// `extension_marketplace_plugins_changed` where `extensions` is not the packages the
    /// marketplace has now, for the user to confirm again. Every client hears of the marketplaces
    /// from `extension_marketplace_list` and of the library from `extension_list`.
    RemoveExtensionMarketplaceWithPlugins {
        marketplace: String,
        extensions: Vec<String>,
    },
    /// The plugins the marketplace `marketplace`'s catalogue offers, as last read. Answered with
    /// `marketplace_plugins_listed`; refused with `unknown_extension_marketplace`.
    ListMarketplacePlugins {
        marketplace: String,
    },
    /// Installs the plugin `plugin` (its name in the catalogue) of the marketplace `marketplace`
    /// into the library, fetched by the daemon itself. Answered with `extension_installed`;
    /// refused with `unknown_extension_marketplace`, `unknown_marketplace_plugin`,
    /// `marketplace_plugin_source_unsupported`, `extension_marketplace_fetch_failed`,
    /// `extension_name_taken` when the library holds that marketplace's package of the name, and
    /// the refusals of `import_extension` for what was fetched.
    InstallMarketplacePlugin {
        marketplace: String,
        plugin: String,
    },
    /// Tests the connection to the connector `extension`'s MCP server, or with `server` to that
    /// MCP server of the plugin `extension`: connects to it as a launch would give it to an agent
    /// (its values and secrets settled, signed in to where Octoboard signs in to it), lists its
    /// tools and lets go, within twenty seconds. A test of the server already running is joined, not
    /// started again. Answered with `connector_tested` after the `extension_list` that carries the
    /// result. Refused with `unknown_extension` for a package that is no connector, or no plugin
    /// declaring `server`.
    TestConnector {
        extension: String,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        server: Option<String>,
    },
    /// Reads every marketplace's catalogue again and tells which marketplace packages it offers
    /// another version of. Installs nothing. Answered with `extension_updates_checked`.
    CheckExtensionUpdates,
    /// Installs the version the marketplace now offers of the package `extension` beside the
    /// versions it holds and makes it current: sessions started from then on are given it, and
    /// running sessions keep the one they were given. A package that is up to date is left as it
    /// is. Answered with `extension_installed`; refused with `unknown_extension`,
    /// `extension_not_updatable` for a package of no recorded marketplace, and as
    /// `install_marketplace_plugin` is.
    InstallExtensionUpdate {
        extension: String,
    },
    /// Turns the automatic updates of the package `extension` on or off. Answered with `ack`;
    /// refused with `unknown_extension`, or `extension_not_updatable` for turning them on for a
    /// package of no recorded marketplace.
    SetExtensionAutoUpdate {
        extension: String,
        auto_update: bool,
    },
    /// Turns the package `extension` on or off, whatever its origin. A package that is off reaches
    /// no session and keeps its rules; the change reaches new and restarted sessions only. With
    /// `skill`, turns on or off that one skill of the plugin instead (the package's
    /// `disabled_skills`); with `server`, that one MCP server of the plugin (the package's
    /// `disabled_servers`). Answered with `ack`; refused with `unknown_extension`, which also
    /// answers a `skill` the package's current version does not hold, a `server` it does not
    /// declare, or a package that is no plugin, and with `unreadable_request` for both a `skill`
    /// and a `server`. Turning on a name the package lists as off is let through whatever the
    /// current version holds. Every client hears of the library from `extension_list`.
    SetExtensionEnabled {
        extension: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        skill: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        server: Option<String>,
        enabled: bool,
    },
    /// The assignment rules of the package `extension`, which say which sessions it reaches.
    /// Answered with `extension_rules`; refused with `unknown_extension`.
    GetExtensionRules {
        extension: String,
    },
    /// Replaces the assignment rules of the package `extension` with `rules`, in order; an empty
    /// list leaves the package reaching no session. Reaches new and restarted sessions only.
    /// Refused with `unknown_extension`, `unknown_workspace` for a rule naming a workspace there is
    /// none of, `limit_exceeded` (`limit` `extension_rules`) past `max_rules` (of the
    /// `extension_rules` event) rules, and `extension_rules_changed` when `base_revision` is given
    /// and the rules are no longer at it. Answered with `extension_rules`; every client hears of
    /// the change from an `extension_rules` broadcast.
    SetExtensionRules {
        extension: String,
        rules: Vec<ExtensionRule>,
        /// The `revision` of the rules this replaces, as an `extension_rules` event gave it; absent
        /// replaces them whatever revision they are at.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        base_revision: Option<i64>,
    },
    /// Creates a connector in the extension library: the MCP server `server`, named `name` (1 to 64
    /// letters, digits, `-` and `_`, never `octoboard`), with the default rule an imported package
    /// is given. A secret value of `server` is kept in the system's credential store, or in
    /// Octoboard's secrets file where there is none or it refuses the secret, the connector holding
    /// only a reference to it. Refused with `connector_invalid` for a name or a field of `server`
    /// that breaks the rules, `connector_secret_file_failed` where the secrets file cannot keep a
    /// secret the store did not take, and `extension_name_taken` while a connector of the same
    /// name, compared without regard to case, is in the library. Answered with `connector_created`;
    /// every client hears of the library from `extension_list` first.
    CreateConnector {
        /// Check once after creation whether this server requires OAuth and enable it if confirmed.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        detect_oauth: bool,
        name: String,
        /// A description of what the server offers; absent or blank for none.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        description: Option<String>,
        server: ConnectorServerInput,
    },
    /// Changes the connector `extension`: its name, its description, or its server as a whole,
    /// each left alone where absent. Reaches new and restarted sessions only. Answered with `ack`;
    /// refused with `unknown_extension` for a package that is no connector,
    /// `connector_changed` when `base_revision` is given and the connector is no longer at
    /// it, and as `create_connector` is. Every client hears of the library from `extension_list`
    /// first.
    UpdateConnector {
        extension: String,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        name: Option<String>,
        /// Absent leaves the description alone; an explicit `null` (or a blank string) clears it.
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        description: Option<Option<String>>,
        /// The server that replaces the connector's whole. A secret it sends with `set: true` and no
        /// value keeps the one the same entry has; a secret it drops, replaces or clears is removed
        /// from the credential store or the secrets file.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        server: Option<ConnectorServerInput>,
        /// The `connector_revision` of the connector this changes, as the library listed it;
        /// absent changes it whatever revision it is at.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        base_revision: Option<i64>,
    },
    /// Configures the MCP server `server` of the plugin `extension`: the values given to its
    /// variables, environment variables or request headers, and whether Octoboard signs in to it;
    /// nothing of its definition, which is the plugin's, is changed. Each of `variables`, `env` (a
    /// local server) and `headers` (a remote one) replaces the values given whole: absent leaves
    /// them alone, and `null` or an empty map takes every one back. `oauth`: absent leaves it
    /// alone, `null` leaves signing in to the agent, an object has Octoboard sign in to the server.
    /// With `base_revision` (the `revision` of the server's `plugin_servers` entry as the client
    /// read it), refused with `plugin_server_changed` unless the server is still at that revision.
    /// Reaches new and restarted sessions only. Answered with `ack`; refused with
    /// `unknown_extension` for a package that is no plugin or a server its current version does not
    /// declare, `connector_invalid` for values or a sign-in the server cannot be given, and
    /// `connector_secret_file_failed` where the secrets file cannot keep a secret the credential
    /// store did not take. Every client hears of the library from `extension_list` first.
    UpdatePluginServer {
        extension: String,
        server: String,
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        variables: Option<Option<BTreeMap<String, ConnectorValueInput>>>,
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        env: Option<Option<BTreeMap<String, ConnectorValueInput>>>,
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        headers: Option<Option<BTreeMap<String, ConnectorValueInput>>>,
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        oauth: Option<Option<ConnectorOAuthInput>>,
        /// The `revision` of the server's `plugin_servers` entry this changes; absent changes it
        /// whatever revision it is at.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        base_revision: Option<i64>,
    },
    /// Reads the MCP servers an MCP JSON holds as connector definitions, without storing them, so
    /// a client can show what `create_connector` would create: `text`, pasted, or the file at `path`
    /// on the daemon's host (absolute, or starting with `~`), exactly one of the two, at most
    /// 1 MiB. The JSON is an object holding `mcpServers`, or that map of servers itself. Answered
    /// with `mcp_json_parsed`, every server in the JSON's order, each with its definition or why it
    /// would be skipped (a name taken by a connector or by an earlier server of the JSON, a name a
    /// connector cannot have, or a form a launch cannot give). Refused with `mcp_json_invalid` for
    /// text that is not JSON or holds no map of servers, for both or neither of `text` and `path`,
    /// and for a file that cannot be read; `path_not_absolute` for a relative `path`.
    ParseMcpJson {
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        text: Option<String>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        path: Option<String>,
    },
    /// Signs Octoboard in to the server of the connector `extension`, which signs in with OAuth,
    /// for the whole application: finds the server's authorization server, registers a client
    /// where the connector names none, and waits for the browser's sign-in on a loopback address of
    /// the daemon's host for up to ten minutes. Answered with `connector_sign_in_started`, carrying
    /// the address the client opens in the user's browser; the sign-in's end reaches every client
    /// as the connector's `connector_sign_in` in `extension_list`. A sign-in already waiting for
    /// the connector is cancelled. Refused with `unknown_extension` for a package that is no
    /// connector, `connector_invalid` (field `oauth`) for one that does not sign in with OAuth,
    /// `connector_secret_failed` or `connector_secret_file_failed` where its client secret cannot
    /// be read, and `connector_sign_in_failed` where the server's authorization server cannot be
    /// found or gives no client.
    ///
    /// With `server`, the sign-in is to that MCP server of the plugin `extension`, which Octoboard
    /// signs in to, for the address its URL settles to as the request is made; refused with
    /// `unknown_extension` for a package that is no plugin declaring `server`, and with
    /// `connector_invalid` (field `oauth`) for a server Octoboard does not sign in to, one whose
    /// URL names a variable nothing fills, and one whose URL settles to an `http` address other
    /// than a loopback one, and with `connector_secret_failed` or `connector_secret_file_failed`
    /// where a secret its URL names cannot be read.
    SignInConnector {
        extension: String,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        server: Option<String>,
        /// Whether to wait for the client to confirm that it opened the authorization page.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        confirm_browser_open: Option<bool>,
    },
    /// Confirms that the browser opened this connector sign-in's authorization page. Starts
    /// the browser authorization wait once and answers with `ack`; refused with
    /// `connector_sign_in_not_running` if this run is no longer waiting.
    ConfirmConnectorSignInOpen {
        extension: String,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        server: Option<String>,
        run: u64,
    },
    /// Ends the sign-in waiting for the connector `extension`'s browser sign-in. Answered with
    /// `ack`; refused with `connector_sign_in_not_running` where none waits.
    ///
    /// With `server`, the sign-in of that MCP server of the plugin `extension`.
    CancelConnectorSignIn {
        extension: String,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        server: Option<String>,
        /// Where given, cancel only this sign-in run.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        run: Option<u64>,
    },
    /// Brings the address the browser was sent back to by the sign-in page of the connector
    /// `extension`'s waiting sign-in (or with `server`, of that MCP server of the plugin
    /// `extension`), pasted by a user whose browser runs on another computer, to the loopback
    /// address the sign-in waits on: the daemon requests it once there, as a browser on its host
    /// would have. Only an address on a loopback host whose port and path are the sign-in's
    /// `callback` is requested, at that callback, its query unchanged. Answered with `ack` once the
    /// sign-in's listener has answered; the sign-in's own outcome follows as
    /// `connector_sign_in_ended`. Refused, with no request made, with
    /// `connector_sign_in_not_running` where none waits, `sign_in_callback_not_loopback` and
    /// `sign_in_callback_mismatch`; with `sign_in_callback_not_answered` where the listener did not
    /// answer.
    SubmitConnectorSignInCallback {
        extension: String,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        server: Option<String>,
        /// The address as pasted.
        address: String,
    },
    /// Signs Octoboard out of the server of the connector `extension`: its tokens are removed from
    /// the system's credential store or the secrets file, and the sessions' requests to it fail,
    /// saying to sign in, from then on. Signing out of a connector not signed in succeeds. Answered
    /// with `ack`; refused as `sign_in_connector` is for a package that is no OAuth connector.
    ///
    /// With `server`, signs out of that MCP server of the plugin `extension`.
    SignOutConnector {
        extension: String,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        server: Option<String>,
    },
    /// What a report panel form was submitted with. No page takes a submission any more: a page
    /// is a report, and the user is asked with question sets. Kept, as the protocol only grows,
    /// and refused for every page: `page_not_current`, or `unknown_page` for one that does not
    /// exist.
    SubmitPage {
        page: String,
        /// The version the user filled in. Omission names the original version (zero).
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        #[allow(dead_code)]
        content_revision: usize,
        #[cfg_attr(test, ts(type = "unknown"))]
        #[allow(dead_code)]
        data: serde_json::Value,
    },
    /// The unanswered question set of a session, which `ask_questions` stored. Answered with
    /// `question_set`; refused with `unknown_session` for a session that does not exist. A client
    /// asks when `Session.pending_question_set` shows an id it holds no set for, and need not ask
    /// again for that id: a set never changes under its id.
    GetQuestionSet {
        session: String,
    },
    /// What a question set was answered with: the user's answers, delivered to the session that
    /// asked as a message and the set taken off the session, which is no longer waiting for them.
    /// `data` is an object as `submit_page`'s, read against the set's `content`. Answered with
    /// `ack`. A set takes one answer: the daemon marks it as being delivered before it writes the
    /// message, and of several submissions racing for it exactly one is.
    ///
    /// `segments`, optional, gives a written answer as the composer's message segments
    /// ([`super::MessageSegment`]) by the name of its text area in the set, with files and
    /// images saved for the session. A field given there stands in `data` as its text, each image
    /// as its path, and is written to the agent as a composer message is: images as images for a
    /// provider that declares `message_images`, any number over all the fields. Refused, with the
    /// set left answerable, with `unreadable_request` (`field: segments`) for a key that is no text
    /// area of the set or an image that is not one saved for the session,
    /// and with `provider_unsupported` for images to a provider that takes none. Absent or empty,
    /// the request is as it was without it.
    SubmitQuestionSet {
        question_set: String,
        #[cfg_attr(test, ts(type = "unknown"))]
        data: serde_json::Value,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        segments: Option<std::collections::BTreeMap<String, Vec<super::MessageSegment>>>,
    },
    /// The user's answer to a `trust_prompt`: Octoboard may press that session's trust
    /// confirmation. `remember` also records the project's consent, so a later confirmation of any
    /// agent in the project is pressed without asking; `trust_parent_dir` records the project's
    /// parent directory as trusted instead, so every project under it is, and when set `remember`
    /// adds nothing. The directory is the daemon's to derive from the session's project, never the
    /// client's to name. Either is recorded only once the confirmation has been pressed.
    ConfirmTrust {
        session: String,
        remember: bool,
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        trust_parent_dir: bool,
    },
    /// Stops trusting a directory. Projects' own consents are left as they are.
    RemoveTrustedDirectory {
        path: String,
    },
    /// The user's answer to a `session_request`. `approve` starts the session the request
    /// describes, unbound; anything else, dismissing the dialog included, refuses it and changes
    /// nothing. The first answer wins: one for a request already answered, timed out or withdrawn
    /// changes nothing and is refused. An approval is answered with `session_opened` for the
    /// session it started, a refusal with an ack. For the request of a `switch` or a `handoff`
    /// the user may change what it asks for in the dialog, and an approval carries the values the
    /// dialog ended on: `agent` (a handoff only), `account` (a switch's target account or a
    /// handoff's receiving account; null for the agent's default account), and `model` and
    /// `effort`, each absent to leave what the request had, null for the agent's own default, or a
    /// value. Every other request ignores them.
    AnswerSessionRequest {
        request_id: String,
        approve: bool,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        agent: Option<AgentId>,
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        account: Option<Option<String>>,
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        model: Option<Option<String>>,
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        effort: Option<Option<String>>,
        /// The compatibility switches (provider settings declaring `compatibility_with`) the
        /// session holds its own value for, by setting id, with the rule `effort` has: absent for a
        /// switch leaves what the session has, `true` or `false` holds that value, `null` goes back
        /// to following the project's (else the workspace's, else the agent's). An unknown setting,
        /// or one a launch cannot hold, is refused with `unreadable_request`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        compatibility: Option<BTreeMap<String, Option<bool>>>,
    },
    /// Each settable field absent means "leave it alone". Broadcasts `settings_updated` only when
    /// something actually changed, as `remove_trusted_directory` does.
    UpdateSettings {
        #[cfg_attr(test, ts(optional))]
        auto_close_idle_shell_terminals: Option<bool>,
        #[cfg_attr(test, ts(optional))]
        auto_pull_repositories: Option<bool>,
        #[cfg_attr(test, ts(optional))]
        auto_delete_unresumable_archives: Option<bool>,
        #[cfg_attr(test, ts(optional))]
        auto_approve_session_requests: Option<bool>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        auto_approve_resume_requests: Option<bool>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        auto_approve_branch_claims: Option<bool>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        auto_approve_extension_changes: Option<bool>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        auto_approve_account_switches: Option<bool>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        auto_approve_handoffs: Option<bool>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        auto_approve_scheduled_task_changes: Option<bool>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        ask_questions_as_choices: Option<bool>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        keep_sessions_in_own_project: Option<bool>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        memory_enabled: Option<bool>,
        /// A tag the interface offers (`interface_language::display_name` knows it); any other
        /// is refused.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        interface_language: Option<String>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        keep_awake: Option<bool>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        keep_awake_when: Option<KeepAwakeWhen>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        auto_select_account: Option<bool>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        auto_switch_on_usage_limit: Option<bool>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        auto_start_quota_windows: Option<bool>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        resume_sessions_on_start: Option<bool>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        daemon_update_check: Option<bool>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        daemon_update_channel: Option<DaemonUpdateChannel>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        notify_session_waiting: Option<bool>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        notify_scheduled_task_failed: Option<bool>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        notify_scheduled_task_condition_not_met: Option<bool>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        notify_scheduled_task_started: Option<bool>,
        /// A blank value goes back to the built-in default.
        #[cfg_attr(test, ts(optional))]
        default_clone_dir: Option<String>,
        /// Absent leaves the git workflow settings alone; within it, each item absent is left
        /// alone.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        git_workflow: Option<GitWorkflowSettingsChanges>,
        /// Per agent, by wire name: its tags, replacing the ones it has, normalised as a project's
        /// are (trimmed, empty ones dropped, case-insensitive duplicates dropped keeping the first
        /// spelling); an empty list clears them. An agent left out is left alone; an unknown name
        /// is refused.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, ts(type = "Partial<Record<Agent, Array<string>>>"))]
        agent_tags: Option<std::collections::BTreeMap<String, Vec<String>>>,
        /// The version of each field this request changes that the client read it at (the
        /// record's `versions`), by path. Absent or empty means the write is not checked. A path
        /// that is not a versioned field of the record is refused with `unreadable_request`; any
        /// path whose version is no longer current refuses the whole request with
        /// `write_conflict`, applying nothing.
        #[serde(default)]
        #[cfg_attr(test, ts(optional, type = "Record<string, number>"))]
        base_versions: Option<BTreeMap<String, u64>>,
    },
    /// Both fields are required: an account always has a name and a directory. Broadcasts
    /// `settings_updated`.
    CreateAccount {
        agent: AgentId,
        name: String,
        config_dir: String,
    },
    /// Renames the account, repoints it, or both, independently; either field absent leaves it
    /// alone. Broadcasts `settings_updated`.
    UpdateAccount {
        account: String,
        #[cfg_attr(test, ts(optional))]
        name: Option<String>,
        #[cfg_attr(test, ts(optional))]
        config_dir: Option<String>,
        /// The version of each field this request changes that the client read it at (the
        /// record's `versions`), by path. Absent or empty means the write is not checked. A path
        /// that is not a versioned field of the record is refused with `unreadable_request`; any
        /// path whose version is no longer current refuses the whole request with
        /// `write_conflict`, applying nothing.
        #[serde(default)]
        #[cfg_attr(test, ts(optional, type = "Record<string, number>"))]
        base_versions: Option<BTreeMap<String, u64>>,
    },
    /// Clears the reference of every workspace that refers to this account, which puts each one back
    /// on its agent's default account, then removes the account. A session holding it is left
    /// alone — it already carries its own copy of the directory it launches with. Broadcasts
    /// `settings_updated`, and a `workspace_upserted` for every workspace whose reference was cleared.
    ///
    /// With `trash_directory`, the account's config directory is moved to the system Trash first
    /// (never deleted outright), and the account removed only if that worked. Judged once before
    /// anything is changed, and again once the account is locked, after its sharing was turned
    /// off, so a refusal from the second judgement leaves sharing turned off. Refused with
    /// `account_has_running_sessions` while a session of the account has a process or is being
    /// launched, resumed or switched, `account_directory_protected` and `account_directory_shared`
    /// for a directory that must stay, and `account_directory_trash_failed` when it cannot be
    /// looked at or the account's sign-in does not end in time; a move that fails keeps the
    /// account. While it runs, a sign-in for the account is refused with `account_being_removed`.
    /// A directory that does not exist is skipped.
    DeleteAccount {
        account: String,
        /// Absent is false: only the record goes.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        trash_directory: bool,
    },
    /// What `delete_account` with `trash_directory` would do with the account's config directory
    /// now, judged as it judges it before changing anything, and answered as
    /// `account_trash_inspected` data rather than a refusal. Running sessions are not counted: a
    /// client lists them itself, and `delete_account` still refuses them. See
    /// `crate::accounts::trash`.
    InspectAccountTrash {
        account: String,
    },
    /// Puts an agent at the end of `Settings.added_agents`. Refused with `agent_already_added` when
    /// it is there, with `agent_not_installed` when it has been determined not installed, and with
    /// `agent_availability_pending` while that is not yet determined. Broadcasts `settings_updated`.
    AddAgent {
        agent: AgentId,
    },
    /// Takes an agent off `Settings.added_agents`; its accounts, and the workspaces, projects and
    /// sessions that use it, are left as they are. An undecided list is first filled, as for
    /// `add_agent`, and the request is refused with `added_agents_undecided` while it stays
    /// undecided. Answered with `ack` and no `settings_updated` of its own when the agent is not
    /// on the list; otherwise broadcasts `settings_updated`.
    RemoveAgent {
        agent: AgentId,
    },
    /// Puts `Settings.added_agents` in the given order, which must name exactly the agents on it,
    /// each once. Refused with `agent_order_invalid` when an agent is missing, repeated or not
    /// added, and with `added_agents_undecided` while the list is undecided (it is first filled, as
    /// for `add_agent`). A request that leaves the order as it is answers with `ack` and no
    /// `settings_updated` of its own; otherwise broadcasts `settings_updated`.
    ReorderAgents {
        agents: Vec<AgentId>,
    },
    /// Sets the order of all accounts of the agent, including its default (null), each
    /// exactly once. Refused with `account_order_invalid` for stale or mismatched lists.
    /// Broadcasts `settings_updated` only when the stored order changed.
    ReorderAccounts {
        agent: AgentId,
        accounts: Vec<Option<String>>,
    },
    /// Names an agent's default account, or with a blank `name`, or `Default` in any letter case,
    /// clears the name back to the client's own word for it. The name is trimmed and compared like an account's: refused with
    /// `account_name_taken` when another account of the agent has it. Broadcasts `settings_updated`
    /// when the name changed.
    SetDefaultAccountName {
        agent: AgentId,
        name: String,
    },
    /// Turns an account off for new work, or back on. A null account names `agent`'s default
    /// account. Broadcasts `settings_updated` when the stored flag changed; sessions already on the
    /// account are not affected.
    SetAccountDisabled {
        agent: AgentId,
        #[cfg_attr(
            test,
            ts(type = "string | null"),
            schemars(transform = super::schema::required_nullable)
        )]
        account: Option<String>,
        disabled: bool,
    },
    /// Sets the user's choice for a setting of a provider (see `ProviderInfo::settings`). `value`
    /// is a switch's `true` or `false` or a choice's text, and null clears the choice: a switch
    /// goes back to its default, a choice follows each account's own configuration. Takes
    /// effect on the next launch or resume. Refused with `unreadable_request` for a setting the
    /// provider does not declare, a value of the other kind, or a choice it does not offer.
    /// Broadcasts `settings_updated` only when the stored choice changed. The daemon does not
    /// require the confirmation a choice declares; the client asks before saving it.
    SetProviderSetting {
        agent: AgentId,
        setting: String,
        #[cfg_attr(
            test,
            ts(type = "boolean | string | null"),
            schemars(transform = super::schema::required_nullable)
        )]
        value: Option<SettingValue>,
    },
    /// Sets whether an account shares the agent's default configuration. A null account names
    /// the default account, which is refused. The change is carried out at once and answered when
    /// it ends, or refused: while sessions of the account run or start, or it is being signed in
    /// (`account_in_use`), and while a change of it already runs (`account_sharing_in_progress`).
    /// Turning sharing on for an account of an agent whose provider lacks `config_sharing` is
    /// refused with `provider_unsupported` (operation `config_sharing`).
    SetAccountSharing {
        #[cfg_attr(
            test,
            ts(type = "string | null"),
            schemars(transform = super::schema::required_nullable)
        )]
        account: Option<String>,
        share: bool,
    },
    /// Re-reads the plan quotas of the accounts it selects whose last reading is older than the
    /// polling interval (and not backed off after failures): `agent` limits it to one agent's
    /// accounts, `account` (an account id) to that one account, and with neither it covers every
    /// account of every available agent. An `account` that does not exist or belongs to another
    /// `agent` is refused with `unknown_account`. Answered with `ack` at once; each reading that
    /// finishes follows as `account_quotas_updated`.
    RefreshAccountQuotas {
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        agent: Option<AgentId>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        account: Option<String>,
    },
    /// Signs an account in with its agent's own CLI, run in the background against the account's
    /// config directory (no terminal, no window): `account` is an account id, null for the agent's
    /// default account, whose directory is whatever the agent resolves on its own. Answered with
    /// `ack` once the CLI has started; its progress and outcome follow as `account_login_updated`.
    /// An `account` that does not exist or belongs to another `agent` is refused with
    /// `unknown_account`, an agent determined unavailable with `agent_not_available`, a login shell
    /// whose environment could not be captured with `shell_environment_timeout`, a CLI that does
    /// not resolve with `binary_not_found`, an account that is already being signed in with
    /// `login_already_running`, a second login of a provider whose sign-in takes one account at a
    /// time with the code it declares (`provider.codex.login_busy` while a Codex login runs for any
    /// account), an account whose removal is moving its directory to the Trash with
    /// `account_being_removed`, and an agent with no sign-in flow with `provider_unsupported`
    /// (operation `sign_in`). A success re-reads the account's quota at once.
    StartAccountLogin {
        agent: AgentId,
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable), schemars(transform = super::schema::nullable))]
        account: Option<String>,
        /// The client can ask the user to confirm the authorization page is open, where the
        /// provider's flow supports it.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        confirm_browser_open: bool,
    },
    /// Uses one of an account's rate limit reset credits, after the user confirmed it: the credit
    /// of the held reading that expires first (one with no expiry last), or the one the backend
    /// picks when the reading holds no details. `agent` is the provider that has the credit.
    /// `account` is an account id, null for the agent's default account. Answered with
    /// `reset_credit_used` once the provider has answered, and the account's quota is then read
    /// again. A credit is never used on any other path. Refused with `unknown_account` for an
    /// account that does not exist or is not `agent`'s, `provider_unsupported` (operation
    /// `reset_credit`) for an agent that offers none, `agent_not_available` for an agent that is
    /// not available, `shell_environment_timeout`, `binary_not_found`,
    /// `reset_credit_not_signed_in` for an account the provider says is signed in to nothing,
    /// `reset_credit_in_progress` while a use of the same account is running,
    /// `daemon_shutting_down`, `reset_credit_timed_out` and `reset_credit_failed`.
    UseResetCredit {
        agent: AgentId,
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable), schemars(transform = super::schema::nullable))]
        account: Option<String>,
    },
    /// Reads the MCP servers and platform connectors of an account through the agent's own CLI
    /// (`codex app-server`, `claude mcp list`). `agent` is the provider, `account` an account id,
    /// null for the agent's default account. `refresh` asks the agent to refetch what it
    /// caches (Codex's Apps) instead of reading what it holds. Answered with
    /// `account_mcp_inventory_read` once the CLI has answered, which can take a minute (a minute
    /// and a quarter for Claude Code, whose sign-in is checked first): every server is connected
    /// to. A second request for the same account while one is running joins it and gets the same
    /// inventory. Nothing the account holds is written. Refused with `unknown_account` for an
    /// account that does not exist or is not `agent`'s, and with `provider_unsupported` (operation
    /// `mcp_inventory`) for a provider that cannot list; every other failure (not signed in, CLI
    /// missing, timeout) is the inventory's `unavailable`. See "Account MCP inventory" in
    /// `PROTOCOL.md`.
    ReadAccountMcpInventory {
        agent: AgentId,
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable), schemars(transform = super::schema::nullable))]
        account: Option<String>,
        #[serde(default)]
        refresh: bool,
    },
    /// Reads the definition of the MCP server `server` (its name as the inventory lists it) from
    /// the configuration of an account, for a copy into the extension library: its command,
    /// arguments, environment and working directory, or its URL, transport and headers, each value
    /// as the configuration writes it. Offered for the servers whose `LocalMcpServer.copyable` is
    /// true. Nothing is stored and no server is started. Answered with `account_mcp_server_read`;
    /// refused with `unknown_account`, `provider_unsupported` (operation `mcp_inventory`), and
    /// `account_mcp_server_unreadable` where the configuration cannot be read, holds no server of
    /// that name, or gives it in a form no connector has.
    ReadAccountMcpServer {
        agent: AgentId,
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable), schemars(transform = super::schema::nullable))]
        account: Option<String>,
        server: String,
    },
    /// Signs an account in to a locally configured MCP server that uses OAuth, through the agent's
    /// own login command (`codex mcp login`), run under the account's home; the agent opens the
    /// browser itself. `agent` is the provider, `account` an account id, null for the agent's
    /// default account, `server` the server's name as the inventory lists it
    /// (`LocalMcpServer.oauth_sign_in` says whether it is offered). Answered with
    /// `account_mcp_server_auth_ended` once the CLI has ended, which can take up to ten minutes.
    /// A second request for the same server of the same account while one is running joins it and
    /// gets the same outcome. The inventory is not read again; the client does that after the
    /// answer. Refused with `unknown_account`, `provider_unsupported` (operation `mcp_sign_in`),
    /// `agent_not_available`, `shell_environment_timeout`, `binary_not_found`,
    /// `account_being_removed` and `mcp_server_auth_busy` while a sign-out of the same server is
    /// running. See "Account MCP inventory" in `PROTOCOL.md`.
    SignInAccountMcpServer {
        agent: AgentId,
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable), schemars(transform = super::schema::nullable))]
        account: Option<String>,
        server: String,
    },
    /// Signs an account out of an MCP server, through the agent's own command
    /// (`codex mcp logout`); a server with no stored sign-in counts as signed out. Answered with
    /// `account_mcp_server_auth_ended` once the CLI has ended, within a minute. It cannot be
    /// cancelled. A second request for the same server joins the first. Refused as
    /// `sign_in_account_mcp_server` is, with `mcp_server_auth_busy` while a sign-in of the same
    /// server is running.
    SignOutAccountMcpServer {
        agent: AgentId,
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable), schemars(transform = super::schema::nullable))]
        account: Option<String>,
        server: String,
    },
    /// Ends a running `sign_in_account_mcp_server` and its CLI with it. Answered with `ack`; the
    /// sign-in request is then answered with status `cancelled`. Refused with
    /// `mcp_sign_in_not_running` when no sign-in of that server runs for the account.
    CancelAccountMcpSignIn {
        agent: AgentId,
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable), schemars(transform = super::schema::nullable))]
        account: Option<String>,
        server: String,
    },
    /// Ends the login of an account that is being signed in, and its CLI with it. Answered with
    /// `ack`; the `cancelled` update follows. Refused with `login_not_running` when there is none.
    CancelAccountLogin {
        agent: AgentId,
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable), schemars(transform = super::schema::nullable))]
        account: Option<String>,
    },
    /// Brings the user's answer to the question an account's login waits on (`AccountLogin`'s
    /// `question`): `question` is that question's `id`, so an answer to one that is no longer asked
    /// is not taken for the next. Answered with `ack`; the login goes on, and its next
    /// `account_login_updated` no longer carries the question. The daemon never answers a question
    /// by itself: a login whose question nobody answers ends as any other does, cancelled or timed
    /// out. Refused with `login_not_running` when the account has no login running, and with
    /// `login_question_not_open` when its login is not waiting on that question.
    AnswerAccountLoginQuestion {
        agent: AgentId,
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable), schemars(transform = super::schema::nullable))]
        account: Option<String>,
        question: String,
        answer: LoginAnswer,
    },
    /// Brings the address the browser was sent back to by an account's login page, pasted by a
    /// user whose browser runs on another computer, to the loopback address the login's CLI waits
    /// on (`AccountLogin`'s `callback`): the daemon requests it once there, as a browser on its host
    /// would have. Only an address on a loopback host whose port and path are the login's
    /// `callback` is requested, at that callback, its query unchanged. Answered with `ack` once the
    /// CLI's listener has answered; the login's own outcome follows as `account_login_updated`.
    /// Refused, with no request made, with `login_not_running` when the account has no login
    /// running, `sign_in_callback_not_loopback` and `sign_in_callback_mismatch` (also for a login
    /// with no `callback`); with `sign_in_callback_not_answered` where the listener did not answer.
    SubmitAccountLoginCallback {
        agent: AgentId,
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable), schemars(transform = super::schema::nullable))]
        account: Option<String>,
        /// The address as pasted.
        address: String,
    },
    /// Checks the installed CLI of the agents it selects, in the background: its version, how it
    /// was installed (which decides what updates it) and the latest version published for that.
    /// `agent` limits it to one agent, and with none it covers every agent not known to be missing
    /// (one whose availability is not determined yet included). Answered with `ack` at once; each
    /// agent's result follows as `agent_cli_status_updated`, and nothing follows for the round
    /// when the shell environment cannot be taken. An agent already being checked or updated, or
    /// checked or updated within the last 30 seconds, is left alone. Looking up the latest version is
    /// best-effort: a failure is carried in the status, not sent as an `error`. See "Agent CLI
    /// versions" in `PROTOCOL.md`.
    CheckAgentClis {
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable), schemars(transform = super::schema::nullable))]
        agent: Option<AgentId>,
    },
    /// Updates an agent's installed CLI with the command its install method names (`<cli> update`
    /// for the CLI's own installer, `npm install -g`, `brew upgrade`), run in the background and
    /// allowed to take ten minutes. Sessions of the agent that run are left alone: they keep the
    /// process they have, and sessions started afterwards use the new version. Answered with `ack`
    /// once the update has started; its progress and outcome follow as `agent_cli_status_updated`
    /// (`update`). Refused with `agent_not_added` for an agent not on the added list,
    /// `provider_unsupported` (operation `cli_update`) for a provider that knows no way to update
    /// its CLI, `agent_not_installed` for a CLI that does not resolve, `shell_environment_timeout`
    /// for a login shell whose environment could not be captured, `agent_cli_update_unsupported`
    /// for an install method that is not recognised, and `agent_cli_update_running` while an update
    /// of the agent runs. The daemon never updates a CLI on its own.
    UpdateAgentCli {
        agent: AgentId,
    },
    /// Checks the release manifest of the daemon's channel for a newer daemon, in the background.
    /// Answered with `daemon_update_check` once it is known whether the check started; the result
    /// follows as `daemon_update_status_updated`, which also announces that the check started. A
    /// check is not started while one or the download runs, while one ended in the last 30
    /// seconds, or once an update has been installed; the request then changes nothing and is
    /// answered with `started` false. Refused with `daemon_update_unavailable` where this daemon
    /// does not update itself (`snapshot.daemon_update` is null). The user's own check; the
    /// automatic ones follow `Settings.daemon_update_check`. See "Daemon updates" in `PROTOCOL.md`.
    CheckDaemonUpdate,
    /// Downloads the daemon update the last check found, or a newer one its channel names by the
    /// time the download starts, checks it and replaces the daemon's
    /// executable with it, in the background; the daemon keeps running the build it started as
    /// until `restart_daemon`. Answered with `daemon_update_started` once it has started; its
    /// progress and outcome follow as `daemon_update_status_updated` (`progress`, `install`,
    /// `phase`), the install's `started_at` being the one the reply gives. Refused with
    /// `daemon_update_unavailable` where this daemon does not update itself,
    /// `daemon_update_running` while a download or an update from the command line runs,
    /// `daemon_update_installed` once one has been installed, `daemon_update_nothing_to_install`
    /// when the last check found none, `daemon_update_not_writable` (`path`) when the daemon may
    /// not replace its executable, and `daemon_shutting_down` once the daemon is stopping. The
    /// daemon never does this on its own.
    ///
    /// With `version` set, installs exactly that release as `octoboardd update --to` does, whatever
    /// the last check found, with no look at a newer one: refused with `daemon_update_not_newer`
    /// for a version that is not newer than the running build, `daemon_update_no_release` for one
    /// with no archive for this machine, and `daemon_update_lookup_failed` when that could not be
    /// found out; `daemon_update_nothing_to_install` does not apply. A daemon that does not send
    /// `installs_version` in `daemon_update` ignores the field and installs the newest
    /// release instead, so a client sets it only for one that does.
    UpdateDaemon {
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        version: Option<String>,
    },
    /// Restarts the daemon in place, the planned restart `octoboardd restart` makes: every session
    /// keeps running under the daemon that takes over, on the same address. Answered with `ack`;
    /// the connection then closes and comes back to the new daemon. Refused with
    /// `daemon_update_unavailable` where this daemon does not update itself,
    /// `daemon_update_running` while it downloads an update, `daemon_shutting_down` while a stop,
    /// restart or handover is under way, `holders_in_service` where a service manager runs the
    /// daemon and a holder running programs is inside the daemon's own systemd service, and
    /// `agent_update_running` while an update of an agent's CLI runs. A client that restarts after
    /// an update asks `handover_check` first, to tell the user which sessions the restart
    /// interrupts.
    RestartDaemon,
    /// Manage Direct on authenticated application connections. A paired client cannot disable
    /// Direct or revoke its own pairing. Answered privately with `direct_result`.
    Direct {
        operation: super::DirectOperation,
    },
    /// Turns Allow remote access on or off for the desktop application's daemon: whether another
    /// computer reaches it over its owner socket (on Windows, its owner pipe), apart from Allow
    /// browser access. Answered with `ack` once it has taken effect, and broadcast as
    /// `remote_access_updated` (also when the way in could not be opened, which `failure` says).
    /// Refused with `remote_access_unavailable` where the snapshot carries no `remote_access` or the
    /// daemon is the server form's, and with `remote_access_refused_to_browser` when the caller would
    /// close its own socket or pipe. Turning it off closes the owner socket or pipe and
    /// every connection made through it, and refuses the owner key once browser access is off too.
    /// Not offered to agents' settings tools.
    SetRemoteAccess {
        allowed: bool,
    },
    /// Turns Allow browser access on or off: whether the daemon serves the browser at its loopback
    /// browser port (`remote_access.browser_port`), apart from Allow remote access. Answered with
    /// `ack` once it has taken effect, and broadcast as `remote_access_updated` (also when the port
    /// could not be opened, which `browser_failure` says). Refused with `remote_access_unavailable`
    /// where the snapshot's `remote_access` carries no `browser_port`, and with
    /// `remote_access_refused_to_browser` when the caller would close its own browser port. Turning it off
    /// closes the port and every connection made through it, and refuses the owner key once remote
    /// access is off too (the server form's daemon always holds it). Not offered to agents'
    /// settings tools.
    SetBrowserAccess {
        allowed: bool,
    },
    /// Replaces the owner key with a new one, as `octoboardd address --rotate` does: every page
    /// opened with the old one is cut off. Answered with `ack`, and broadcast as
    /// `remote_access_updated` with the new address. Refused with `remote_access_unavailable` where
    /// the daemon offers no access settings or holds no owner key. The server keeps the key
    /// while its owner socket serves. Refused with `remote_access_refused_to_browser` on an owner socket, pipe or browser port.
    RotateOwnerKey,
    /// Sets the loopback port the daemon serves the browser at while browser access is on
    /// (`remote_access.browser_port`), whether or not it is on now. Takes effect at once: while
    /// browser access is on, the old port is let go, every connection made through it is closed,
    /// and the new port is listened on (a port already in use is said as `browser_failure`).
    /// Answered with `ack`, and broadcast as `remote_access_updated`. Refused with
    /// `remote_access_unavailable` where the snapshot's `remote_access` carries no `browser_port`,
    /// and with `remote_access_refused_to_browser` on the browser port; port 0
    /// does not read as a request. Not offered to agents' settings tools.
    SetRemoteAccessPort {
        port: std::num::NonZeroU16,
    },
    /// Asks for the connection details another device reaches this daemon with at `host` (a
    /// machine name or an address, one of `remote_access.server_addresses` or any other the owner
    /// types) and `ssh_port` (absent is 22), as `octoboardd connection --host <host> --ssh-port
    /// <port>` prints them: the details of `remote_access.connection` with that host and port. The
    /// `name` of the entry is left out where it is the host. Answered with `connection_details`.
    /// Available to authenticated application connections.
    /// Refused with `field_required` (`field` is `host`) for a blank host and
    /// `field_too_long` (`field` is `host`, `limit` 253) for a longer one; port 0 does not read as a
    /// request. Not offered to agents' settings tools.
    ConnectionDetails {
        host: String,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        ssh_port: Option<std::num::NonZeroU16>,
    },
    /// Asks the push service the daemon is configured with (`snapshot.push_service`) for a binding
    /// that lets it send alerts to one app installation, once the user has agreed to it on that
    /// phone. The service's address is never the client's to name. Answered with
    /// `push_binding_created`; the binding sends nothing until the app has enrolled its push token
    /// with the service itself and reported it (`update_push_binding`). Refused with
    /// `push_binding_unavailable`.
    CreatePushBinding {
        /// The installation's Ed25519 public key, 32 bytes as base64url without padding: the
        /// binding can be enrolled with that key alone.
        installation: String,
    },
    /// Reports what the push service answered the app's enrollment or refresh of a binding with,
    /// which the first time lets the daemon send to it. Sent again on every connection, it changes
    /// nothing the daemon already has. A `generation` below the one the daemon holds changes
    /// nothing, and no report brings back a binding that is being revoked or was. Answered
    /// with `push_binding`, whose `state` is `unknown` for a binding the daemon does not hold.
    UpdatePushBinding {
        binding: String,
        /// The generation the service gave: how often the phone's token has changed.
        generation: u32,
        /// When the binding ends unless it is refreshed.
        expires_at: i64,
    },
    /// Reads the binding and delivery status without reporting a token or revoking the binding.
    /// Answered with `push_binding`.
    GetPushBinding {
        binding: String,
    },
    /// Stops sending to a binding at once and has the daemon ask the push service to revoke it, for
    /// as long as it takes. Answered with `push_binding` without waiting for the service: `state` is
    /// `revoking` until it has confirmed, and asking again says where it stands. A connection
    /// closing revokes nothing.
    RevokePushBinding {
        binding: String,
    },
    /// Asks what an alert was about, by the two identifiers it carried. Answered with
    /// `push_occurrence`, whose `state` is `unknown` unless the daemon sent that occurrence to that
    /// binding.
    GetPushOccurrence {
        binding: String,
        occurrence: String,
    },
    /// Checks every project of this workspace's current git status against its remote, concurrently.
    /// Answered with `ack` at once; the statuses follow as `project_git_status` broadcasts, one per
    /// project as its check finishes. A project already being checked — by an earlier call this
    /// client raced ahead of, or one from another client — is not checked again.
    RefreshGitStatus {
        workspace: String,
    },
    /// Checks one project against its remote and pulls its current branch right now, ignoring the
    /// one-minute floor and whether `auto_pull_repositories` is on. Without `merge`, the check
    /// (a fetch) is the one a re-check would run, started after the request arrived, and the
    /// branch is fast-forwarded when it is behind with no commits of its own. A branch that has
    /// diverged is left alone and reported as `needs_merge` for the person to confirm; with `merge`
    /// (absent is false) there is no fetch, the branch header is read again and a diverged branch
    /// has its upstream merged in (a merge commit, whatever `pull.rebase`, `merge.ff` and
    /// `branch.<name>.mergeOptions` say); a merge with conflicts is aborted, leaving the working
    /// tree as it was. A branch whose upstream no longer exists is refused with
    /// `no_upstream_to_pull`. Answered with `project_branch_pulled` once done, the statuses
    /// broadcast as `project_git_status` meanwhile. A project already being checked gets one more
    /// check once that check ends; a `merge` request waits, up to ten minutes, for the project's
    /// check to end instead, since it takes the project's claim. Refused with `unknown_project`,
    /// `not_a_git_repository`, `binary_not_found`, `not_on_a_branch`, `no_upstream_to_pull`,
    /// `pull_merge_conflict` or `git_pull_failed`.
    PullProjectBranch {
        project: String,
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        merge: bool,
    },
    /// Checks one project's git status against its remote right now, as `refresh_git_status` does
    /// for each project of a workspace, but ignoring the one-minute floor, looking once more for a
    /// `git` the cached shell snapshot does not find, and never fast-forwarding, whether or not
    /// `auto_pull_repositories` is on. Answered with `project_git_rechecked` once that check has
    /// ended, its statuses broadcast as `project_git_status` meanwhile. A project already being
    /// checked gets the check once the one under way ends.
    RefreshProjectGitStatus {
        project: String,
    },
    /// Starts a shell terminal for exactly one of `project` and `workspace` (both, or neither, is
    /// refused: `conflicting_fields`, `field_required`). With `workspace` it is a workspace-level
    /// terminal, started in the home directory; `worktree` and a non-empty `path` are refused
    /// with `conflicting_fields`, and an unknown workspace with `unknown_workspace`. With `project`
    /// it starts in the project's directory, or with `worktree` in the project's
    /// place in that worktree of its repository (the same scoped root as browsing). A non-empty
    /// `path`, a canonical wire path as in `reveal_project_path`, starts it in that folder below
    /// there instead; a path that is not a folder is refused with `path_not_a_directory`. Answered
    /// with `shell_terminal_created`, and broadcast as `shell_terminal_upserted`. `cols` and
    /// `rows`, given together, are the grid the client will show it at, which the shell starts
    /// at instead of the daemon's default; a size out of the supported range, or only one of the
    /// two, is ignored (a value outside `u16` fails to read, refusing the request).
    CreateShellTerminal {
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        project: Option<String>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        workspace: Option<String>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        worktree: Option<String>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        path: String,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        cols: Option<u16>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        rows: Option<u16>,
    },
    /// Renames a shell terminal; from then on the shell's own titles no longer change it. The
    /// title is stored trimmed and cannot be blank.
    RenameShellTerminal {
        shell_terminal: String,
        title: String,
    },
    /// Ends a shell terminal's shell, if it still runs, and removes the terminal; broadcast as
    /// `shell_terminal_deleted`.
    CloseShellTerminal {
        shell_terminal: String,
        /// Checks the live process state and leaves busy terminals in place. A terminal already
        /// gone is also acknowledged, so concurrent cleanups are harmless.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        only_if_idle: bool,
    },
    /// Opens the system terminal at the project's directory, on the daemon's host. Answered with
    /// `ack` once the terminal has been asked to open, not when its window closes. Refused with
    /// `terminal_unavailable` when the directory is missing, the operating system has none, or the
    /// launch fails.
    OpenProjectTerminal {
        project: String,
    },
    /// Opens a session's conversation in its agent's own desktop application (the Claude app for
    /// Claude Code, the Codex app for Codex) on the daemon's host. Answered with `ack` once the
    /// application has been asked to open. An archived session is opened as it is. Any other is
    /// archived first, as a user's `archive_session` does it, so that nothing resumes the
    /// conversation the application holds: the sessions bound to it are archived with it, running
    /// ones included, and the open waits until its own process is gone; no branch or worktree is
    /// removed. A session with a process must be at rest (waiting for instructions, or stopped on
    /// its account's usage limit). The process trees in `keep_process_ids` are kept running, as an
    /// archive keeps them. The session stays archived if the application then fails to open, or
    /// its process does not end in time. Refused, with nothing archived, with `session_working`
    /// while the session is at work (starting, mid-turn, waiting for the user, showing its
    /// background agents or running work in the background), with `session_locked` for it or a
    /// session bound to it, with `session_already_starting` while a launch or another operation
    /// holds it, with `account_sharing_in_progress` while a change of its account's sharing moves
    /// the account's directory, with `daemon_shutting_down` once a planned stop has begun, with
    /// `process_shares_agent_console` or `process_in_agent_command_group` for a tree that cannot
    /// be kept, with `provider_unsupported` (operation `native_app`) for an agent with no such
    /// application, with `native_app_unavailable` for one that is not installed, a session with no
    /// conversation yet and a conversation id the agent would not take, and with
    /// `shell_environment_timeout` when the shell environment cannot be captured;
    /// `native_app_unavailable` also answers a failed launch, and `session_did_not_stop` (param
    /// `cause` `open_in_app`) a process that does not end, after the archive. A
    /// `session_working` found only by the check repeated after the chosen trees were kept leaves
    /// them kept, and the session running. Where the application may not see the conversation (the
    /// default account's directory, the only one it reads, does not hold its latest record, which
    /// `probe_native_apps` tells) it is opened all the same. An unknown session is
    /// `unknown_session`.
    OpenSessionInApp {
        session: String,
        /// The ids of process trees (see `ProcessTree`) the user chose to keep running when the
        /// session's process is ended by the archive the open makes; ignored for an archived
        /// session. Absent means none.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        keep_process_ids: Vec<String>,
    },
    /// Asks which agents' desktop applications are installed on the daemon's host, and, for the
    /// `sessions` named (at most 200 are judged), which ones' conversations the applications can
    /// see: those whose latest record the default account's directory holds. Absent means none.
    /// Answered with `native_apps`.
    ProbeNativeApps {
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        sessions: Vec<String>,
    },
    /// Opens the project's directory in the system file manager on the daemon's host. Answered
    /// with `ack` once `open` succeeds on macOS, or once `xdg-open` is spawned on Linux (later
    /// failures are not observed). Refused with `directory_unavailable` if validation or launch fails.
    OpenProjectDirectory {
        project: String,
    },
    /// Reveals an existing live path in the daemon host's file manager: a file is selected in its
    /// folder, a folder is opened (a symbolic link counts as a file, and a folder macOS treats as
    /// a package is selected in its parent, as opening it would launch it).
    /// Uses the same canonical wire path and optional worktree identity as live browsing.
    RevealProjectPath {
        project: String,
        path: String,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        worktree: Option<String>,
    },
    /// Opens an existing live path with its default application on the daemon host.
    OpenProjectPath {
        project: String,
        path: String,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        worktree: Option<String>,
    },
    /// Asks what each of `paths` names on the daemon host: a file, a folder or nothing reachable
    /// (see `crate::path_links`). A path is judged by where it resolves to, in a project root, in a
    /// temp root or anywhere else; a network or device path as written, or one a symbolic link on
    /// the way leads to (outside the project's own roots), is never looked at. Each is looked at
    /// within a deadline, grouped by the place they lie on and looked at a few places at a time:
    /// the paths of a place that has not answered by then (a stalled mount) are nothing, and the
    /// others are answered unless as many places stall as run at once, when those not yet started
    /// are nothing too. Answered with `path_links`.
    ProbePathLinks {
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        project: Option<String>,
        paths: Vec<String>,
    },
    /// Opens a path `probe_path_links` found, wherever on the host it lies, with its default
    /// application on the daemon host; a folder opens in the file manager. A look the host
    /// does not answer within a deadline is refused as `unanswered`. Refused with
    /// `file_not_found` (`root` says where it was spelled: `project`, `temporary` or `host`) when
    /// nothing is there any more.
    OpenPathLink {
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        project: Option<String>,
        path: String,
    },
    /// Shows a path `probe_path_links` found in the file manager on the daemon host: a file is selected
    /// in its folder, a folder is opened. Resolved as `open_path_link` does, but a file only the viewer
    /// shows is accepted, since nothing is launched. A symbolic link at the end of the path is
    /// selected by its own name in its folder, not followed, when it lies inside a project root
    /// (for a path in a project), or inside the temp root holding the path and then only when its
    /// folder and it are the daemon user's and its folder is closed to others (a file link in a
    /// project is not checked), and always for a path elsewhere on the host; a root, any other
    /// link, and a path ending in `/`, `/.` or `..` are shown as what they resolve to.
    RevealPathLink {
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        project: Option<String>,
        path: String,
    },
    /// Pushes the project's current branch, and only that branch, never with `--force`. Answered
    /// with `ack` once `git push` has exited; a success is followed by `project_git_status` from a
    /// local re-read, with no fetch. Refused with `not_a_git_repository`, `not_on_a_branch`,
    /// `no_commits_to_push`, `no_push_remote`, `upstream_not_a_remote`, `push_in_progress` or
    /// `git_push_failed`.
    PushProjectBranch {
        project: String,
    },
    /// Switches to an existing local branch in canonical wire form. A success publishes a local
    /// status re-read, without fetching or fast-forwarding. Answered after Git exits.
    SwitchProjectBranch {
        project: String,
        branch: String,
    },
    /// Every scheduled task. Answered with `scheduled_tasks_listed`.
    ListScheduledTasks,
    /// Creates a scheduled task and answers `scheduled_task_saved`. See "Scheduled tasks" in
    /// `apps/daemon/PROTOCOL.md` for what is refused.
    CreateScheduledTask {
        workspace_id: String,
        /// Absent makes a task that starts a hub session of `workspace_id`; a project must be
        /// one of that workspace's.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        project_id: Option<String>,
        /// Absent is every launch setting left to its default.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        launch: Option<ScheduledTaskLaunch>,
        /// May be blank only for a task whose script's condition is `never`.
        prompt: String,
        schedule: Schedule,
        /// Absent is true. A task created with false has no next run until it is turned on.
        #[serde(default = "default_true")]
        #[cfg_attr(test, ts(optional = nullable))]
        enabled: bool,
        /// Absent is false: the sessions the task's runs start are left in the sidebar.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        auto_archive: bool,
        /// Absent is 0: a missed run is not made up. Otherwise one of `CATCH_UP_HOURS`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        catch_up_hours: u32,
        /// Absent makes a task whose runs start the session at once.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        script: Option<ScheduledTaskScript>,
    },
    /// Changes a scheduled task and answers `scheduled_task_saved`. A field left out is left
    /// alone; `launch` replaces the task's launch settings whole.
    UpdateScheduledTask {
        task: String,
        /// Present moves the task to that workspace; its project stays only when `project_id` is
        /// absent and the project belongs to the new workspace, else `unknown_project`.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        workspace_id: Option<String>,
        /// Absent leaves the project alone; an explicit `null` makes a workspace task; a value makes
        /// a task of that project, which must belong to the resulting workspace.
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        project_id: Option<Option<String>>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        launch: Option<ScheduledTaskLaunch>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        prompt: Option<String>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        schedule: Option<Schedule>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        auto_archive: Option<bool>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        catch_up_hours: Option<u32>,
        /// Absent leaves the script step alone; a value replaces it whole; an explicit `null`
        /// clears it.
        #[serde(default, deserialize_with = "present_option")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        script: Option<Option<ScheduledTaskScript>>,
    },
    /// Turns a scheduled task on or off and answers `scheduled_task_saved`.
    SetScheduledTaskEnabled {
        task: String,
        enabled: bool,
    },
    DeleteScheduledTask {
        task: String,
    },
    /// Runs a scheduled task once now, whatever its schedule and whether it is enabled, and
    /// answers `ack` once the task is found; the run itself is announced with
    /// `scheduled_task_run_added` once its launch has settled.
    RunScheduledTask {
        task: String,
    },
    /// A scheduled task's kept runs. Answered with `scheduled_task_runs_listed`.
    ListScheduledTaskRuns {
        task: String,
    },
    /// Discards this project's staged and unstaged tracked changes against HEAD, including
    /// staged additions. Untracked files, ignored files and submodules are preserved. Requires
    /// client confirmation. Answered with `ack` after Git exits; commits and branch stay put.
    RestoreProjectChanges {
        project: String,
        #[cfg_attr(test, ts(optional))]
        expected_path: Option<String>,
    },
    /// Lends a blocking dialog this client shows to the external applications that act for the user
    /// (`list_pending_actions` of the external MCP server), until the client withdraws it, its
    /// connection ends or it is answered. Answered with `ack`. An answer arrives as
    /// `client_dialog_answered`, and the client still decides whether to act on it. `dialog` is a
    /// fresh random id: contents that change are withdrawn and published under a new one, so that
    /// an answer never lands on text its author did not read. With `local_only` only the choices
    /// that dismiss the dialog are offered. Refused with `client_dialog_refused` for an id
    /// already published, contents over the limits, or a connection with too many dialogs.
    PublishClientDialog {
        dialog: String,
        /// What the client calls itself, to tell the user's devices apart.
        client: String,
        title: String,
        /// The dialog's text and the state of its options, as shown.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        message: Option<String>,
        /// The dialog can be confirmed only on the device.
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        local_only: bool,
        choices: Vec<super::client_dialogs::ClientDialogChoice>,
    },
    /// Takes back a dialog this connection published. Answered with `ack`, also for one already
    /// gone.
    WithdrawClientDialog {
        dialog: String,
    },
    /// The client's heartbeat: answered with `ack` and changes nothing, so that a client hears from
    /// the daemon within its heartbeat timeout even when nothing else happens.
    Ping,
    Shutdown,
    /// Stops the daemon with every terminal handed over to its holder, the sessions left running
    /// for the next daemon to adopt with their screens exact; starts no successor. Answered with
    /// `ack`; refused with `holders_in_service` where a service manager runs the daemon and a
    /// holder running programs is inside the daemon's own systemd service.
    PlannedStop,
    /// Asks which running sessions and shell terminals a planned stop followed by a daemon that
    /// adopts holders from `holder_floor` up to `target_version` (the next daemon's own, both
    /// inclusive) would not carry over, so that they would end up interrupted or closed.
    /// `holder_floor` is the oldest holder version the next daemon adopts; either is `null` when
    /// the caller does not know it, which counts every one and answers `known: false`. Answered
    /// with `handover_check`; never refused.
    HandoverCheck {
        #[cfg_attr(test, schemars(transform = super::schema::required_nullable))]
        holder_floor: Option<String>,
        #[cfg_attr(test, schemars(transform = super::schema::required_nullable))]
        target_version: Option<String>,
    },
}

impl super::DirectOperation {
    pub fn authority(&self) -> crate::authority::Authority {
        use crate::authority::Authority;
        match self {
            Self::Issue { detached: true, .. } => Authority::DetachedPairing,
            Self::Status | Self::List => Authority::DirectRead,
            Self::Disable { .. } => Authority::DisableDirect,
            Self::Enable { .. }
            | Self::Issue {
                detached: false, ..
            }
            | Self::Pending { .. }
            | Self::Cancel { .. }
            | Self::Approve { .. }
            | Self::Reject { .. }
            | Self::Rename { .. }
            | Self::Revoke { .. } => Authority::DirectManagement,
        }
    }
}

impl RequestBody {
    /// Every new request must choose who can send it.
    pub fn authority(&self) -> crate::authority::Authority {
        match self {
            Self::Direct { operation } => operation.authority(),
            // Connection details identify the SSH target without sharing a credential.
            Self::ConnectionDetails { .. } => crate::authority::Authority::DirectRead,
            Self::GetExternalMcp
            | Self::RefreshExternalMcpProfiles
            | Self::SetExternalMcp { .. }
            | Self::SetExternalMcpPort { .. }
            | Self::IssueExternalMcpToken { .. }
            | Self::EnableExternalMcpInternet { .. }
            | Self::EnableManagedExternalMcp { .. }
            | Self::RetryExternalMcpInternet { .. }
            | Self::DisableExternalMcpInternet
            | Self::IssueExternalMcpInternetToken { .. }
            | Self::SetExternalMcpTokenInternet { .. }
            | Self::RenameExternalMcpToken { .. }
            | Self::RevokeExternalMcpToken { .. } => crate::authority::Authority::LaunchOnly,
            Self::SetRemoteAccess { allowed: true } | Self::SetBrowserAccess { allowed: true } => {
                crate::authority::Authority::EnableAccess
            }
            Self::SetRemoteAccess { allowed: false } => crate::authority::Authority::DisableSsh,
            Self::SetBrowserAccess { allowed: false } | Self::SetRemoteAccessPort { .. } => {
                crate::authority::Authority::ChangeBrowserPort
            }
            Self::RotateOwnerKey => crate::authority::Authority::RotateOwnerKey,
            Self::CreateWorkspace { .. }
            | Self::UpdateWorkspace { .. }
            | Self::DeleteWorkspace { .. }
            | Self::AddProject { .. }
            | Self::UpdateProject { .. }
            | Self::DeleteProject { .. }
            | Self::ListDir { .. }
            | Self::DetectDirectoryAgent { .. }
            | Self::ProbeGitRemote { .. }
            | Self::ListAgentModels { .. }
            | Self::ListModelFamilies { .. }
            | Self::LocateConversationToResume { .. }
            | Self::ExportConfiguration { .. }
            | Self::InspectConfiguration { .. }
            | Self::ImportConfiguration { .. }
            | Self::OpenSession { .. }
            | Self::ResumeSession { .. }
            | Self::ListScheduledTasks
            | Self::CreateScheduledTask { .. }
            | Self::UpdateScheduledTask { .. }
            | Self::SetScheduledTaskEnabled { .. }
            | Self::DeleteScheduledTask { .. }
            | Self::RunScheduledTask { .. }
            | Self::ListScheduledTaskRuns { .. }
            | Self::ArchiveSession { .. }
            | Self::SwitchSessionAccount { .. }
            | Self::SetSessionModel { .. }
            | Self::HandoffSession { .. }
            | Self::InspectSessionRecords { .. }
            | Self::ReadSessionHistory { .. }
            | Self::SubscribeSessionConversation { .. }
            | Self::UnsubscribeSessionConversation { .. }
            | Self::ReadSessionConversation { .. }
            | Self::InspectProjectRemoval { .. }
            | Self::InspectSessionBranches { .. }
            | Self::ListProcesses { .. }
            | Self::ListAllProcesses
            | Self::StopProcesses { .. }
            | Self::KeepProcesses { .. }
            | Self::DeleteSession { .. }
            | Self::DeleteArchivedSessions { .. }
            | Self::SetSessionPinned { .. }
            | Self::SetSessionLocked { .. }
            | Self::SetSessionColour { .. }
            | Self::SendMessage { .. }
            | Self::SendCommand { .. }
            | Self::ListSessionSkills { .. }
            | Self::CreateQueuedMessage { .. }
            | Self::UpdateQueuedMessage { .. }
            | Self::SetQueuedMessageMode { .. }
            | Self::MoveQueuedMessage { .. }
            | Self::SendQueuedMessage { .. }
            | Self::SendWaitingMessage { .. }
            | Self::WithdrawQueuedMessage { .. }
            | Self::TransferQueuedMessage { .. }
            | Self::SetSessionSendMode { .. }
            | Self::AnswerInteraction { .. }
            | Self::InterruptSession { .. }
            | Self::RenameSession { .. }
            | Self::ReleaseSession { .. }
            | Self::BindSession { .. }
            | Self::ListPages { .. }
            | Self::ListExtensions
            | Self::ImportExtension { .. }
            | Self::InspectExtensionSource { .. }
            | Self::ImportExtensionSkills { .. }
            | Self::ListExtensionFiles { .. }
            | Self::ReadExtensionFile { .. }
            | Self::DeleteExtension { .. }
            | Self::ListExtensionMarketplaces
            | Self::AddExtensionMarketplace { .. }
            | Self::RefreshExtensionMarketplace { .. }
            | Self::RemoveExtensionMarketplace { .. }
            | Self::RemoveExtensionMarketplaceWithPlugins { .. }
            | Self::ListMarketplacePlugins { .. }
            | Self::InstallMarketplacePlugin { .. }
            | Self::CheckExtensionUpdates
            | Self::TestConnector { .. }
            | Self::InstallExtensionUpdate { .. }
            | Self::SetExtensionAutoUpdate { .. }
            | Self::SetExtensionEnabled { .. }
            | Self::GetExtensionRules { .. }
            | Self::SetExtensionRules { .. }
            | Self::CreateConnector { .. }
            | Self::UpdateConnector { .. }
            | Self::UpdatePluginServer { .. }
            | Self::ParseMcpJson { .. }
            | Self::SignInConnector { .. }
            | Self::ConfirmConnectorSignInOpen { .. }
            | Self::CancelConnectorSignIn { .. }
            | Self::SubmitConnectorSignInCallback { .. }
            | Self::SignOutConnector { .. }
            | Self::ListMemories { .. }
            | Self::ReadMemory { .. }
            | Self::SaveMemory { .. }
            | Self::DeleteMemory { .. }
            | Self::DeleteMemories { .. }
            | Self::ListOrphanedMemories
            | Self::DeleteOrphanedMemory { .. }
            | Self::DeleteOrphanedMemories
            | Self::SubmitPage { .. }
            | Self::GetQuestionSet { .. }
            | Self::SubmitQuestionSet { .. }
            | Self::ConfirmTrust { .. }
            | Self::RemoveTrustedDirectory { .. }
            | Self::AnswerSessionRequest { .. }
            | Self::UpdateSettings { .. }
            | Self::CreateAccount { .. }
            | Self::UpdateAccount { .. }
            | Self::DeleteAccount { .. }
            | Self::InspectAccountTrash { .. }
            | Self::AddAgent { .. }
            | Self::RemoveAgent { .. }
            | Self::ReorderAgents { .. }
            | Self::ReorderAccounts { .. }
            | Self::SetDefaultAccountName { .. }
            | Self::SetAccountDisabled { .. }
            | Self::SetProviderSetting { .. }
            | Self::SetAccountSharing { .. }
            | Self::RefreshAccountQuotas { .. }
            | Self::StartAccountLogin { .. }
            | Self::UseResetCredit { .. }
            | Self::ReadAccountMcpInventory { .. }
            | Self::ReadAccountMcpServer { .. }
            | Self::SignInAccountMcpServer { .. }
            | Self::SignOutAccountMcpServer { .. }
            | Self::CancelAccountMcpSignIn { .. }
            | Self::CancelAccountLogin { .. }
            | Self::AnswerAccountLoginQuestion { .. }
            | Self::SubmitAccountLoginCallback { .. }
            | Self::CheckAgentClis { .. }
            | Self::UpdateAgentCli { .. }
            | Self::CheckDaemonUpdate
            | Self::UpdateDaemon { .. }
            | Self::RestartDaemon
            | Self::RefreshGitStatus { .. }
            | Self::PullProjectBranch { .. }
            | Self::RefreshProjectGitStatus { .. }
            | Self::CreateShellTerminal { .. }
            | Self::RenameShellTerminal { .. }
            | Self::CloseShellTerminal { .. }
            | Self::OpenProjectTerminal { .. }
            | Self::OpenProjectDirectory { .. }
            | Self::OpenSessionInApp { .. }
            | Self::ProbeNativeApps { .. }
            | Self::RevealProjectPath { .. }
            | Self::OpenProjectPath { .. }
            | Self::ProbePathLinks { .. }
            | Self::OpenPathLink { .. }
            | Self::RevealPathLink { .. }
            | Self::PushProjectBranch { .. }
            | Self::SwitchProjectBranch { .. }
            | Self::RestoreProjectChanges { .. }
            | Self::PublishClientDialog { .. }
            | Self::WithdrawClientDialog { .. }
            | Self::Ping
            | Self::Shutdown
            | Self::PlannedStop
            | Self::HandoverCheck { .. }
            | Self::CreatePushBinding { .. }
            | Self::UpdatePushBinding { .. }
            | Self::GetPushBinding { .. }
            | Self::RevokePushBinding { .. }
            | Self::GetPushOccurrence { .. }
            | Self::SavePastedImage { .. }
            | Self::CreatePastedImageUpload { .. }
            | Self::WritePastedImagePart { .. }
            | Self::DeletePastedImageUpload { .. }
            | Self::CreateAttachmentUpload { .. }
            | Self::WriteAttachmentPart { .. }
            | Self::SaveAttachment { .. }
            | Self::DeleteAttachmentUpload { .. } => crate::authority::Authority::Application,
        }
    }
}

/// What a `list_processes` asks about: one session, or one project.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum ProcessTarget {
    /// The trees of the session's current launch.
    Session { session_id: String },
    /// The trees of every running session of the project, then the project's processes: its
    /// leftovers and the trees kept under it.
    Project { project_id: String },
}

#[cfg(test)]
mod tests;
