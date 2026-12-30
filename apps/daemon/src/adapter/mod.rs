//! The provider behavior registry: one [`AgentProvider`] per agent CLI, beside the static facts of
//! its descriptor (`crate::providers`). Each provider's module assembles the launch of its CLI so
//! Octoboard's capabilities are injected *additionally*, without modifying project files or the
//! user's own configuration, and reads the titles it shows and records; [`provider`] gives an
//! agent's. Knowledge of how one provider behaves lives in its provider: its descriptor and its
//! module here, how its hook events are read, how its records are found, read and watched, how its
//! screens, dialogs and terminal title read, what its accounts can be asked (quota, sign-in, reset
//! credits, shared configuration, thread registry), how its models are listed, and its status line
//! and trust carrying included.
//!
//! Three things are injected into every agent: the status hooks, the Octoboard MCP server, and a
//! role description, plus the library's skills and plugins the session's rules select, and a status
//! line for a provider that declares one
//! (`Capabilities::status_line`; "What is injected on every launch" in
//! `docs/product/launching-agents.md`). The mechanism for each differs per agent and is the
//! adapter's own business; the conditions the shared ones meet are below.
//!
//! Three rules hold for every adapter, each of which fails silently if broken:
//!
//! - **Resume re-injects everything.** For every provider, hooks and the MCP server are resolved
//!   from the launch arguments every time and are lost on a resume that omits them, leaving a
//!   session nobody observes. Adapters therefore assemble the full injection on every launch,
//!   resume included.
//! - **A role cannot be changed after the first turn.** Claude Code records an appended system
//!   prompt on the conversation's first request and replays it verbatim afterwards, so different
//!   text passed on a later launch is silently ignored; Grok persists `--rules` into the session
//!   record. The role text is therefore a function of the session's kind, the owner it had at
//!   launch and its agent alone, and names that owner: a later change of owner is told to the
//!   session in prose and replaces what the text says (a coordinator that sets a hub parent
//!   only after it was launched independent is launched with that parent named from then on). It
//!   is still passed on every launch, because Claude Code re-renders its snapshot from whatever
//!   *that* launch passed after a compaction.
//! - **Hooks must fail fast and silently.** Every agent surfaces a failing hook to the user, and a
//!   hook with no timeout blocks the turn for its full duration. Octoboard owns the hook command
//!   (`hooks::hook_command`; Codex and Grok run it as the per-session `hook_script`, Claude Code
//!   inline, or not at all when its version posts hooks over HTTP itself), which exits 0
//!   unconditionally and writes nothing.
//!
//! The hook command takes no event argument: it derives the event from the payload on stdin, so
//! one constant command serves every event, and adding or removing an event never changes what an
//! adapter has to generate beyond the event name itself.

pub(crate) mod account_cli;
mod agent_choice;
mod agent_definition;
pub mod antigravity;
pub mod claude;
pub mod codex;
mod compatibility_offer;
pub mod copilot;
mod extension_dirs;
pub(crate) mod files;
pub mod grok;
pub(crate) mod helper;
mod hooks;
pub(crate) mod launch_servers;
pub mod opencode;
mod patch;
pub mod pi;
pub mod qwen;
mod skills;
#[cfg(test)]
pub(crate) mod test_provider;
pub(crate) mod user_json;

pub use crate::providers::AgentVersion;
pub(crate) use account_cli::snapshot_home;
pub use account_cli::{
    account_command_of, account_dir, default_account_dir, resolve_account_binary, Unstartable,
};
pub(crate) use extension_dirs::{settle_plugins, trim_plugins};
pub use helper::{helper_command, write_helper_script};
pub use hooks::{
    add_guard_group, ascii_json, guard_command, hook_command, hook_script_path, hook_url,
    write_guard_script, write_hook_script, COMMAND_HOOK_TIMEOUT_SECS, GUARD_HOOK_TIMEOUT_SECS,
    HOOK_ROUND_TRIP_TIMEOUT, HTTP_HOOK_TIMEOUT_SECS,
};
pub(crate) use skills::is_user_only;
pub use skills::SkillScope;

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::Result;
use serde::{Deserialize, Serialize};

pub use agent_definition::{
    AgentDefinition, ModelTier, NamedTool, RequestedModel, ToolKind, Upheld,
};

use crate::agents::models::{ModelCatalogue, NoCatalogue};
use crate::hooks::{HookInterpreter, NoHooks};
use crate::platform::shell::ResolvedBinary;
use crate::protocol::{
    error_code, AgentId, BackgroundTask, CodedError, GitWorkflowSettings, Notice, Session,
    SessionKind, TerminalAppearance,
};
use crate::providers::{NativeMemory, ProviderDescriptor, ProviderSettings};
use crate::records::{NoRecords, RecordStore};
use crate::session::screen::{NoScreen, ScreenReader};
use crate::session_tools::Owner;

/// Everything an adapter needs to assemble one launch.
pub struct LaunchSpec<'a> {
    /// Octoboard's own session id. Not the agent's — it identifies the session to the daemon, and
    /// is what the injected MCP server is launched with.
    pub session_id: &'a str,
    /// Whether this is a hub or a project session, which decides both the role text and the
    /// tools its MCP server announces.
    pub kind: SessionKind,
    /// Who this session reports to, if anyone, which decides what its role text tells it is
    /// waiting on it and which tools its MCP server announces. Never set for a hub session.
    pub owner: Option<Owner>,
    /// The project's effective git workflow settings, read when the launch was assembled, which
    /// shape the development rule in the role text. Never set for a hub session.
    pub git_workflow: Option<GitWorkflowSettings>,
    /// The application setting `ask_questions_as_choices` as it stood when the launch was
    /// assembled, which decides whether a project session's role text asks it to put questions
    /// to the user as options to pick from.
    pub ask_questions_as_choices: bool,
    /// The tag of the language the user's interface is set to, once a client has reported one; it
    /// decides whether a project session's role text names that language.
    pub user_language: Option<&'a str>,
    /// The id to give an agent that can pre-allocate one for a *new* conversation. Freshly
    /// generated per launch: both Claude Code and Grok refuse an id that already has a stored
    /// conversation, so reusing one would make relaunching a session that was opened and never
    /// typed into fail with an opaque launch error.
    pub new_agent_session_id: &'a str,
    /// The agent's own session id, set when this launch resumes an existing conversation.
    pub resume_agent_session_id: Option<&'a str>,
    /// This launch's own id, as its processes are tagged with (`crate::processes::ledger`), which
    /// its status hooks report back with the session's (`crate::holder::protocol::HookMark`): a
    /// report from a launch that has ended is then ignored, whenever it arrives.
    pub launch_id: &'a str,
    pub cwd: &'a Path,
    /// Initial task, rendered as the agent's positional prompt argument. Only on a fresh launch.
    pub task: Option<&'a str>,
    /// Whether the program this launch starts is a script shim
    /// (`crate::platform::shell::is_script_launcher`), which the host starts through `cmd` or
    /// PowerShell: that interpreter reads its command line, ending it at a line break and
    /// limiting its length, so a first task, which is free text of any length, is never put
    /// there ([`place_first_task`]).
    pub script_launcher: bool,
    /// Per-session scratch directory, already created. Adapters may write into it whatever their
    /// injection needs; it is removed when the session's process is gone.
    pub scratch: &'a Path,
    /// Absolute path of the hook script for this session. Written only for a provider that
    /// declares the `hook_script` capability; for any other it is where the script would be,
    /// and nothing is there.
    pub hook_script: &'a Path,
    /// The filtered snapshot of the user's shell environment this launch will use. Adapters read
    /// the user's own settings from here rather than from the daemon's own environment, which may
    /// be that of an agent session the daemon happens to have been started from.
    pub shell_env: &'a HashMap<String, String>,
    /// The configuration directory of this session's own agent that it is pinned to, when it has
    /// one. Each adapter exposes it through its agent's own mechanism (`CLAUDE_CONFIG_DIR`,
    /// `CODEX_HOME`, or the directory Grok's per-session home is built from), layered over whatever
    /// the shell snapshot carries; absent leaves that snapshot untouched. An adapter reads it only
    /// through [`pinned_config_dir`], which refuses a directory that has vanished, and passes the
    /// result on to whatever else needs it.
    pub config_dir: Option<&'a Path>,
    /// The session's own provider's settings in effect when the launch was assembled
    /// (`Store::provider_settings_of`). A provider reads only the ids its descriptor declares.
    pub settings: &'a ProviderSettings,
    /// The compatibility sources this session's provider reads, one for each of its compatibility
    /// switches (`SettingDescriptor::compatibility_with`) that is on, keyed by the agent the switch
    /// names: the MCP servers and instructions of that provider, offered through its
    /// [`CompatibilitySource`]. Read one through [`LaunchSpec::compatibility_source`].
    pub compatibility_sources: Vec<(AgentId, &'static dyn CompatibilitySource)>,
    /// The default account's directory, fully resolved, when the session's account shares the
    /// default configuration (`crate::accounts::shared_config`); `None` for every other launch. An
    /// adapter whose agent keeps per-project memory in its conversation directory points that
    /// memory here, so it lands where the default account keeps it.
    pub shared_default_dir: Option<&'a Path>,
    /// Where the providers' background runs keep the directories they run against
    /// (`AppState::agent_query_homes`), for an adapter to read what such a run left of the account.
    pub run_homes: &'a Path,
    /// The model to launch with, in the agent's own spelling; `None` leaves it to the agent. Read
    /// from the setting for this agent of the session's workspace (a hub session) or of its
    /// project (a project session), and `None` when that setting is unset.
    pub model: Option<&'a str>,
    /// The reasoning effort to launch with, in the agent's own spelling; `None` leaves it to the
    /// agent. Set under the same conditions as [`Self::model`].
    pub effort: Option<&'a str>,
    /// The appearance of the terminal this launch will be shown in. Only the Grok adapter reads
    /// it, to set `GROK_THEME`; absent means follow the operating system.
    pub terminal_appearance: Option<TerminalAppearance>,
    /// The version of the agent binary this launch starts, when it could be told without running
    /// it (see [`AgentProvider::installed_version`]); `None` makes an adapter fall back to what
    /// every version takes.
    pub agent_version: Option<AgentVersion>,
    /// The binary the launch's helpers run, which is the MCP server and the hook forwarder: the
    /// daemon's, or the holder's for a program a holder runs.
    pub self_exe: &'a str,
    /// Where the helpers connect, for the MCP server this launch registers: the daemon's port, or
    /// the holder's for a program a holder runs.
    pub daemon_port: u16,
    /// The key that port requires of every connection, for the one client that cannot read it
    /// from [`Self::key_file`]: Claude Code's own HTTP hook, whose URL carries it.
    pub daemon_key: &'a str,
    /// The owner-only file holding that key, in the scratch directory, which every helper this
    /// launch starts or configures — the MCP server, the hooks and the status line — is given in
    /// place of the key, so that it is in no process's arguments.
    pub key_file: &'a Path,
    /// The token that session's MCP server authenticates to the daemon with.
    pub mcp_token: &'a str,
    /// The cross-project guard to inject, which the launch wrote the list of; absent for a
    /// hub session and while the setting that keeps sessions to their own project is off.
    pub guard: Option<GuardHook<'a>>,
    /// Whether this launch turns the agent's own memory across sessions off. Set by generic code
    /// through [`turns_native_memory_off`], never by an adapter; a provider whose descriptor
    /// declares its memory `NativeMemory::Switchable` applies its own switch when it is set, and
    /// every other provider never sees it set.
    pub native_memory_off: bool,
    /// The index of the session's Octoboard memory at this launch, the most recently updated
    /// first: a project session's place's, which its role description carries as a launch
    /// snapshot. Empty for a hub session, whose index is in its instruction file instead, and
    /// while `memory_enabled` is off.
    pub memory: &'a [crate::protocol::MemoryIndexEntry],
    /// The application setting `memory_enabled` at this launch: whether the session is offered
    /// the memory tools and told of its memory, and its agent's own memory is turned off.
    pub memory_enabled: bool,
    /// The records directories the session's earlier launches selected instead of the account's
    /// (`protocol::Session::record_roots`), in the order first seen: where a provider whose
    /// records move with the environment finds the conversation a resume names.
    pub record_roots: &'a [PathBuf],
    /// What the extension library gives this launch, as the session's assignment rules resolve
    /// it, less what the provider does not take natively (`Capabilities::extensions`): the
    /// skill directories it hands its agent itself, the plugin directories its agent loads whole,
    /// the MCP servers the plugins declare (in the common MCP format) and the connectors, as their
    /// records hold them with the ids of their packages and the values of their secrets read from
    /// the credential store (`crate::extensions::launch`). A provider that writes MCP servers
    /// into the configuration it injects beside Octoboard's own server reads them through
    /// `launch_servers`, which settles every value, leaves out a server of Octoboard's own name
    /// and gives one server a name (a connector's before a plugin's). Set by generic code
    /// (`LaunchExtensions::for_provider`).
    pub extensions: &'a crate::extensions::launch::LaunchExtensions,
    /// The skills given through the skill index, for a provider that takes skills through the
    /// fallback: the role description lists them ([`LaunchSpec::role_options`]).
    pub skill_index: &'a [crate::extensions::launch::LaunchSkill],
}

/// Whether a launch for a provider described by `descriptor` turns the agent's own memory across
/// sessions off: while Octoboard's memory is on (`memory_enabled`, the application setting at the
/// launch), wherever the provider declares a per-launch switch for it, for every session. A
/// hub session keeps what it learns in its workspace's Octoboard memory, and a project session
/// in the memory shared at its project's location, each read by every agent and
/// account; the agent's own memory is split by agent and account, and a second place to save
/// would compete with it. While Octoboard's memory is off, the agent's own memory is left as the
/// agent and the user set it.
pub fn turns_native_memory_off(descriptor: &ProviderDescriptor, memory_enabled: bool) -> bool {
    memory_enabled && descriptor.native_memory == NativeMemory::Switchable
}

/// What a guard's hook command is built from: the installation's entry point, which an update
/// replaces in place, the list in the session's scratch directory it decides from (see
/// `crate::cross_project_guard`), and the per-session script that runs it for an agent that
/// registers a hook by its path.
#[derive(Clone, Copy)]
pub struct GuardHook<'a> {
    pub exe: &'a str,
    pub list: &'a Path,
    pub script: &'a Path,
}

impl LaunchSpec<'_> {
    /// The compatibility source of `agent` this launch reads: `Some` while the switch naming it is
    /// on.
    pub fn compatibility_source(&self, agent: AgentId) -> Option<&'static dyn CompatibilitySource> {
        compatibility_source_in(&self.compatibility_sources, agent)
    }

    /// What the launch adds to the role description beyond the role and owner.
    pub fn role_options(&self) -> crate::session_tools::role::RoleOptions<'_> {
        crate::session_tools::role::RoleOptions {
            git_workflow: self.git_workflow.as_ref(),
            ask_as_choices: self.ask_questions_as_choices,
            user_language: self.user_language,
            memory: self.memory,
            memory_enabled: self.memory_enabled,
            memory_unlisted: false,
            skills: self.skill_index,
            skill_index_room: None,
        }
    }
}

/// What an agent's own time limit on a call to Octoboard's tools is set to, for every agent that
/// has such a limit: `session_tools::CALL_TIMEOUT` plus a margin, so Octoboard's forwarding limit is
/// the one that ends a call rather than the agent's own default, whichever side of it that default
/// falls on. Derived from `CALL_TIMEOUT` so it stays above it if that is raised. The margin covers
/// a call in normal operation, not a daemon that stalls partway through a response: `CALL_TIMEOUT`
/// bounds each read, not the call. Why the ordering matters is in apps/daemon/PROTOCOL.md's
/// "`POST /mcp/:token` — Octoboard's MCP tools" section; what each agent does when its own limit
/// passes, and so what the setting prevents, is in that agent's section of
/// `docs/agent-cli-reference.md`. Every agent takes it per server, so no other MCP server of the
/// user's is touched. Claude Code has none to set: it moves a long call to the background rather
/// than ending it.
///
/// Each adapter's tests pin the resulting number, so a change to `CALL_TIMEOUT` is not finished by
/// updating those tests: the new value has to hold for every agent, against what that agent's
/// section records about its own limit.
pub const MCP_TOOL_TIMEOUT_SECS: u64 =
    crate::session_tools::CALL_TIMEOUT.as_secs() + MCP_TOOL_TIMEOUT_MARGIN.as_secs();

const MCP_TOOL_TIMEOUT_MARGIN: Duration = Duration::from_secs(60);

const _: () = assert!(MCP_TOOL_TIMEOUT_SECS > crate::session_tools::CALL_TIMEOUT.as_secs());

/// The command and arguments every adapter registers as this session's MCP server. The session's
/// identity travels in argv: Claude Code and Grok do export a session id to an MCP child, but
/// Codex exports nothing and Grok's `{{session_id}}` templating does not work, so argv is the one
/// route all three agree on. The key is not part of it: the child is given the file that holds it.
pub fn mcp_server_command(spec: &LaunchSpec<'_>) -> (String, Vec<String>) {
    let mut args = vec![
        "mcp".to_string(),
        "--workspace-tools".to_string(),
        "--session".to_string(),
        spec.session_id.to_string(),
        "--kind".to_string(),
        spec.kind.name().to_string(),
        "--port".to_string(),
        spec.daemon_port.to_string(),
        "--key-file".to_string(),
        spec.key_file.to_string_lossy().into_owned(),
        "--token".to_string(),
        spec.mcp_token.to_string(),
    ];
    if spec.owner.as_ref().is_some_and(Owner::of_worker) {
        args.push("--worker".to_string());
    }
    if spec.memory_enabled {
        args.push("--memory".to_string());
    }
    (spec.self_exe.to_string(), args)
}

/// The session's pinned configuration directory, refused when it has gone and this launch is
/// resuming a conversation the agent actually has — `spec.resume_agent_session_id` is set only
/// then (see `protocol::Session::has_conversation` and `coordinator::resume::resume_session`),
/// never for a fresh launch or for resuming a session that never had a turn. Those two launch into
/// the missing directory instead: Claude Code creates it itself, as it would for an unpinned
/// launch, and the Codex adapter creates it before launching.
///
/// Checked here rather than left to the agent: Claude Code would quietly create the missing
/// directory and come up logged out, without the conversation the resume was meant to continue —
/// an outcome that looks like success — and Codex would exit.
pub fn pinned_config_dir<'a>(spec: &LaunchSpec<'a>, agent: AgentId) -> Result<Option<&'a Path>> {
    match spec.config_dir {
        Some(dir) if !dir.is_dir() && spec.resume_agent_session_id.is_some() => {
            Err(CodedError::raised(
                error_code::CONFIG_DIR_UNREACHABLE,
                format!(
                    "the {} config directory `{}` is not a directory the daemon can reach; \
                     recreate it, or point the account at a different directory",
                    agent.label(),
                    dir.display()
                ),
                &[("agent", agent.label()), ("path", &dir.to_string_lossy())],
            ))
        }
        dir => Ok(dir),
    }
}

/// The variable a launch exports to run `agent`'s CLI on the session's pinned account, as
/// `(name, value)` for [`LaunchPlan::env`]: nothing for the default account, which leaves the
/// shell snapshot's own value standing. Refused as [`pinned_config_dir`] refuses a pinned
/// directory that has gone, and where the directory is one the agent's variable cannot name
/// ([`Unstartable::DirNotExportable`]).
pub fn pinned_config_dir_export(
    spec: &LaunchSpec<'_>,
    agent: AgentId,
) -> Result<Option<(String, String)>> {
    let Some(dir) = pinned_config_dir(spec, agent)? else {
        return Ok(None);
    };
    config_dir_export_of(agent, dir).map(Some)
}

/// The variable and value that make `agent`'s CLI use the configuration directory `dir`, as
/// `(name, value)`; refused as [`Unstartable::DirNotExportable`] where the agent's variable cannot
/// name `dir`.
pub fn config_dir_export_of(agent: AgentId, dir: &Path) -> Result<(String, String)> {
    let (var, value) = agent
        .descriptor()
        .layout
        .config_dir_export(dir)
        .ok_or_else(|| Unstartable::DirNotExportable(agent, dir.to_path_buf()).into_error())?;
    Ok((var.to_string(), value.to_string_lossy().into_owned()))
}

/// Whether a launch can include a first task in `args` within the host's argument budget
/// ([`crate::platform::proc::ARGUMENT_BYTES`]) as the host carries them
/// (`crate::platform::term::argument_length`).
pub fn fits_command_line(args: &[String]) -> bool {
    crate::platform::term::argument_length(args) <= crate::platform::proc::ARGUMENT_BYTES
}

/// Whether `args` fit the longest command line the host starts a program with
/// ([`crate::platform::proc::COMMAND_LINE_LIMIT`]) and leave `room` on it: for what a launch can do
/// without, where [`fits_command_line`] keeps a far wider margin.
pub fn fits_beside(args: &[String], room: usize) -> bool {
    crate::platform::term::argument_length(args).saturating_add(room)
        <= crate::platform::proc::COMMAND_LINE_LIMIT
}

/// Whether `args` are past what the host itself starts a program with
/// ([`crate::platform::proc::HOST_ARGUMENT_LIMIT`]). Never on a host that states no such limit.
pub fn past_host_limit(args: &[String]) -> bool {
    crate::platform::proc::HOST_ARGUMENT_LIMIT
        .is_some_and(|limit| crate::platform::term::argument_length(args) > limit)
}

/// Where a plan for `spec` gives a launch's first task `task`, for a provider that takes it on its
/// command line as `task_args`, its last arguments: after `args` where the whole still fits the
/// command line ([`fits_command_line`]), and `None`; else `task` itself, which the plan gives as
/// its [`LaunchPlan::first_message`], leaving `args` as they were. A first task can be of any
/// length (a scheduled task's script result, a pasted document), and beside a role text the
/// provider passes on the command line too it can outgrow a host's (Windows'), where the launch
/// would fail. A launch that starts a script shim ([`LaunchSpec::script_launcher`]) never takes it
/// on the command line, whose interpreter would end it at its first line break. No `task_args` is
/// no task.
pub fn place_first_task(
    spec: &LaunchSpec<'_>,
    args: &mut Vec<String>,
    task_args: Vec<String>,
    task: Option<&str>,
) -> Option<String> {
    if task_args.is_empty() {
        return None;
    }
    let whole = args.len();
    args.extend(task_args);
    if !spec.script_launcher && fits_command_line(args) {
        return None;
    }
    args.truncate(whole);
    task.map(str::to_string)
}

/// How much of Octoboard a launch adds to its agent's CLI, ordered from the floor up: a launch is
/// planned at the highest tier it may use that can be prepared, and walks only downwards
/// (`docs/architecture.md`, "Terminal-first design decisions").
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LaunchTier {
    /// The CLI as a person would start it for this session ([`AgentProvider::bare_plan`]): no
    /// hooks, no MCP server, no role, no settings of Octoboard's. Generic code answers its
    /// per-launch questions as for a provider with no integration (`crate::session::integration`).
    Bare,
    /// A plan a provider gives after an early exit, leaving out what it knows a release may not
    /// take.
    Reduced,
    /// The provider's own plan ([`AgentProvider::plan`]).
    Enhanced,
}

impl LaunchTier {
    /// Whether a launch at this tier carries Octoboard's additions, so that the provider is asked
    /// its per-launch answers.
    pub fn integrated(self) -> bool {
        self != Self::Bare
    }
}

/// When the first hook of a launch is due ([`AgentProvider::first_hook_due`]): what tells a launch
/// whose hooks are not coming from one whose hooks have yet to have a reason to run
/// (`docs/architecture.md`, "Terminal-first design decisions"). A fact of its own beside the trust screen's
/// start signal, which says what ends the startup, not when hooks begin.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FirstHook {
    /// No hook is expected: a provider without hooks, or a launch whose plan left them out.
    #[default]
    Never,
    /// A hook comes as the agent starts, before anything is written into it.
    AtStart,
    /// The first hook comes with the agent's first turn: once a prompt has gone in, or the
    /// terminal has shown a turn running after a person submitted something into it (a program
    /// can show itself busy as it starts, with no turn and no hook).
    WithFirstTurn,
}

/// The launch of a provider's CLI with nothing of Octoboard's in it ([`AgentProvider::bare_plan`]):
/// the conversation to resume, the model and the task, in the CLI's own spelling, and nothing
/// else. The account is not its business: generic code exports the pinned directory through the
/// layout. It carries no approval mode: the CLI's own configuration decides what the session may
/// do. The one exception to "nothing of Octoboard's" is an environment entry a provider needs for
/// even a bare launch to work as the session expects ([`BarePlan::env`]).
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct BarePlan {
    pub args: Vec<String>,
    /// Environment entries the bare launch keeps, which only a provider with a reason to keep one
    /// fills: a bare launch is where a relaunch after an early exit falls to, and a behavior the
    /// entry switches off would otherwise come back there. Never an argument, so it cannot make
    /// the launch fail.
    pub env: Vec<(String, String)>,
    /// See [`LaunchPlan::shaped_prompt`].
    pub shaped_prompt: Option<String>,
    /// See [`LaunchPlan::first_message`].
    pub first_message: Option<String>,
}

impl BarePlan {
    /// This plan as a launch's plan, with nothing beside what it names.
    pub fn into_launch_plan(self) -> LaunchPlan {
        LaunchPlan {
            args: self.args,
            env: self.env,
            shaped_prompt: self.shaped_prompt,
            first_message: self.first_message,
            ..LaunchPlan::default()
        }
    }
}

/// How a launch's CLI exited as it started, before it showed any sign of an interactive program
/// (`docs/architecture.md`, "Terminal-first design decisions"): what it wrote, as plain text within a bound,
/// and its exit status where the terminal backend tells it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EarlyExit {
    pub output: String,
    pub status: Option<i32>,
}

#[derive(Default)]
pub struct LaunchPlan {
    pub args: Vec<String>,
    /// A server of the provider's own that the session's automatic messages go through, started
    /// with the launch; the terminal is then started with the arguments it gives.
    pub private_server: Option<Box<dyn crate::session::term::PrivateServer>>,
    /// Environment entries layered on top of the shell snapshot. The launch sets `TERM` after
    /// these, and in a project session `GIT_CONFIG_PARAMETERS`, `OCTOBOARD_SESSION_ID`,
    /// `OCTOBOARD_DAEMON_PORT` and `OCTOBOARD_DAEMON_CREDENTIAL_PATH` too, so an adapter can
    /// neither see nor override their final values.
    pub env: Vec<(String, String)>,
    /// Codex's user configuration or account override can resolve permissions automatically, so
    /// a permission hook alone does not establish a user interaction. Visible action prompts are
    /// observed separately.
    pub resolves_approvals_itself: bool,
    /// What came of the agents the plan gives the session's own agent, where it gives any one by one:
    /// those left out, and those given on another model. Told of with what the agent's own server
    /// took of the skills (`crate::session::term::StartedServer::given`).
    pub given: Option<crate::extensions::outcome::GivenExtensions>,
    /// Something about this launch the user has to be told, because the agent will not tell them
    /// in a way they can act on. Surfaced once, when the session starts. A launch with more to
    /// tell gives the rest through [`AgentProvider::further_launch_notices`].
    pub notice: Option<Notice>,
    /// The launch's first task, for a launch that cannot give it to the agent on its command line
    /// (an agent that would run it before a startup screen of its own is answered, or that takes
    /// no prompt there, or a task the command line has no room for, [`place_first_task`]): the
    /// launch queues it as the session's first message instead, ahead of
    /// anything else queued for the session and kept in the store until it is written
    /// (`AppState::queue_first_task`), which is once the agent is past its startup
    /// (`crate::session::trust`). No prompt is taken to have been submitted at launch, and the
    /// session reads as idle until the message is in. The provider leaves the task out of `args`.
    pub first_message: Option<String>,
    /// The prompt `args` give the agent, where the provider had to change the task for its CLI to
    /// take it as a prompt; `None` where `args` carry the task as it was given, or no prompt. The
    /// session records it as the prompt submitted at launch, which is matched against what the
    /// agent reports sending, so it is exactly the argument.
    pub shaped_prompt: Option<String>,
    /// Where the agent records the trust its confirmation grants when that record cannot reach the
    /// user's own configuration by itself, and so has to be carried there once the confirmation is
    /// accepted, by Octoboard's press or in the terminal. Only Grok, whose trust store lives in the
    /// per-session home.
    pub carried_trust: Option<std::sync::Arc<dyn crate::session::trust::TrustCarrier>>,
    /// Work the launch leaves for once its process has exited, done before the session's scratch
    /// directory is removed (Grok's copy of the settings a session changed onto the configuration
    /// file its account shares).
    pub after_exit: Option<Box<dyn crate::session::term::AfterExit>>,
    /// What [`AgentProvider::rebuild_launch`] rebuilds `carried_trust` and `after_exit` from when a
    /// daemon that starts after this one adopts the launch: those are objects of this process, and
    /// the launch outlives it. `None` for a launch that has neither.
    pub adoption: Option<serde_json::Value>,
    /// What the library can recheck against the configuration used for this launch.
    pub server_override_check: Option<ServerOverrideCheck>,
}

/// The configuration locations and library server names a provider can check for collisions.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ServerOverrideCheck {
    pub config_home: PathBuf,
    pub cwd: PathBuf,
    pub names: Vec<String>,
}

/// What a daemon that adopts a launch knows of it, for [`AgentProvider::rebuild_launch`].
pub struct AdoptedLaunch<'a> {
    /// What the launch's plan recorded for its adoption ([`LaunchPlan::adoption`]), where it
    /// recorded anything.
    pub adoption: Option<&'a serde_json::Value>,
    pub launch_id: &'a str,
    /// The agent's own id of the session's conversation, as the session's record holds it.
    pub agent_session_id: Option<&'a str>,
    /// The launch's private server, where the holder's welcome lists one with the terminal at an
    /// endpoint this build reads, whether it still runs or not.
    pub server: Option<crate::terminal::server_host::FoundServer>,
}

/// What a provider rebuilds of a launch for a daemon that adopts it: `carried_trust` and
/// `after_exit` from what its plan recorded ([`LaunchPlan::adoption`]), the fields of
/// [`LaunchPlan`] of the same names, and the transport to the server its launch started
/// ([`crate::session::term::StartedServer::transport`]).
#[derive(Default)]
pub struct RebuiltLaunch {
    pub carried_trust: Option<std::sync::Arc<dyn crate::session::trust::TrustCarrier>>,
    pub after_exit: Option<Box<dyn crate::session::term::AfterExit>>,
    /// `None` where the launch has no server to link to again, and the session's messages go to
    /// its terminal.
    pub transport: Option<std::sync::Arc<dyn crate::session::term::MessageTransport>>,
}

/// A title an agent's own record gives its conversation. Of the titles one record gives, the
/// highest `precedence` wins and the last of equal precedence wins.
pub struct NamedTitle {
    pub text: String,
    pub precedence: u8,
}

/// Whether `text` is nothing but a spinner's glyphs, the braille patterns agents animate.
pub fn is_spinner(text: &str) -> bool {
    let mut glyphs = text.chars().filter(|c| !c.is_whitespace()).peekable();
    glyphs.peek().is_some() && glyphs.all(crate::terminal::title::is_braille_spinner_glyph)
}

/// A skill directory of a [`CompatibilitySource`] or of an agent's own session, and whether the
/// project keeps it (as opposed to the agent's home or the user's own directories): what decides
/// whether a link out of it is the project's to follow or the agent's.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkillDir {
    pub dir: PathBuf,
    pub project_owned: bool,
}

/// Where in an agent's configuration a thing it loads was found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConfigLevel {
    /// The user's own configuration.
    User,
    /// The project's.
    Project,
    /// The plugin of this name, which the user enabled in the agent.
    Plugin(String),
    /// A plugin the extension library gives, named as in [`crate::extensions::launch::PluginDir`].
    LibraryPlugin { name: String, package: String },
}

impl ConfigLevel {
    /// The level of what `plugin`, one of the extension library's, holds.
    pub fn of_library(plugin: &crate::extensions::launch::PluginDir) -> Self {
        Self::LibraryPlugin {
            name: plugin.name.clone(),
            package: plugin.package.clone(),
        }
    }

    /// Where a thing found at this level of the configuration of `agent` comes from, as the user is
    /// told.
    pub fn source(&self, agent: AgentId) -> crate::protocol::ItemSource {
        use crate::protocol::{ItemPlace, ItemSource};
        let (place, plugin) = match self {
            Self::User => (ItemPlace::User, None),
            Self::Project => (ItemPlace::Project, None),
            Self::Plugin(plugin) => (ItemPlace::User, Some(plugin.clone())),
            Self::LibraryPlugin { package, .. } => {
                return ItemSource::library(Some(package.clone()))
            }
        };
        ItemSource {
            place,
            agent: Some(agent.label().to_string()),
            plugin,
        }
    }
}

/// What of the source's own agent a skill, a command or an agent relies on, or where or how it lies,
/// that may keep another agent from taking it: which of these do is the consumer's to say.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Hindrance {
    /// Its text holds shell commands the source's agent runs as it loads it.
    RunsCommands,
    /// It sets hooks that hold while it is in use.
    OwnHooks,
    /// It is the project's, and leads out of the project, through a link or by a path.
    OutsideProject,
    /// Its file is too large, is no text or cannot be read.
    Unreadable,
}

/// The reason a consumer that does not take the item gives.
impl From<Hindrance> for crate::protocol::SkipReason {
    fn from(hindrance: Hindrance) -> Self {
        match hindrance {
            Hindrance::RunsCommands => Self::RunsCommands,
            Hindrance::OwnHooks => Self::OwnHooks,
            Hindrance::OutsideProject => Self::OutsideProject,
            Hindrance::Unreadable => Self::Unreadable,
        }
    }
}

/// A skill found in the configuration of a [`CompatibilitySource`], for a consumer whose agent takes
/// skill directories.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FoundSkill {
    /// Named as its `SKILL.md` states, else after its directory.
    pub skill: crate::extensions::launch::LaunchSkill,
    pub level: ConfigLevel,
    pub hindrance: Option<Hindrance>,
    /// Only the user may invoke it, never the model by itself.
    pub user_only: bool,
}

/// A command found in the configuration of a [`CompatibilitySource`]: a text the user sends by naming
/// it, with arguments. Only the user runs one, never the model by itself.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FoundCommand {
    /// As the source's agent shows it, without the sign it is called with.
    pub name: String,
    pub description: Option<String>,
    /// As written, but for the directories the source's agent writes into it.
    pub text: String,
    /// What the source's agent does to the text once it has the arguments, as steps told to a model
    /// that is to do the same: where the arguments go, and which files the text names to be read.
    pub reading: String,
    pub level: ConfigLevel,
    /// Where one is told, the text and its reading may be missing.
    pub hindrance: Option<Hindrance>,
}

/// What of a [`CompatibilitySource`]'s configuration a consumer can give its agent, of each kind those
/// the source's agent would prefer first; two may have one name.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FoundExtensions {
    /// For a consumer that gives its agent skill directories.
    pub skills: Vec<FoundSkill>,
    /// For one whose agent takes agent definitions.
    pub agents: Vec<AgentDefinition>,
    /// For one that can give its agent a command. Where a skill has a command's name, the source's
    /// agent takes the skill, but in a plugin holding both, the command.
    pub commands: Vec<FoundCommand>,
}

/// What of a [`CompatibilitySource`]'s configuration a consumer's agent was given as its own.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct GivenNatively {
    /// [`FoundExtensions::skills`].
    pub skills: bool,
    /// [`FoundExtensions::agents`].
    pub agents: bool,
    /// [`FoundExtensions::commands`].
    pub commands: bool,
}

/// What a provider offers the providers made compatible with it (`ProviderDescriptor::
/// compatibility_source`): its configuration, read the way it reads it. A consuming provider
/// takes these through this interface and knows nothing of the source's files.
pub trait CompatibilitySource: Send + Sync {
    /// The source's MCP servers in effect for `cwd`, by name, as its own configuration declares
    /// them (scopes merged, approvals and disables applied), each in the common MCP configuration
    /// format: `command`, `args` and `env` for a local server, `type: "http"` or `"sse"` with `url`
    /// and `headers` for a remote one. A `${` in an `args` entry, an `env` value or a header value is
    /// always a reference to an environment variable of the consumer's process (`${NAME}`, or
    /// `${NAME:-default}` where the source's own agent expands that): a source leaves out a server
    /// whose literal value holds one, which a consumer would otherwise expand where the source's
    /// agent does not.
    fn mcp_servers(
        &self,
        shell_env: &HashMap<String, String>,
        cwd: &Path,
    ) -> BTreeMap<String, serde_json::Value>;

    /// The guidance a consuming agent, named `consumer_label` in it, is given to read the source's
    /// instruction files, skills, rules and settings, in the source's own layout.
    fn instructions(&self, consumer_label: &str, shell_env: &HashMap<String, String>) -> String;

    /// [`Self::instructions`] for a consumer whose agent was given what `given` names as its own,
    /// which it is then not sent to look for, but for those it does not have.
    fn instructions_beside(
        &self,
        consumer_label: &str,
        shell_env: &HashMap<String, String>,
        _given: GivenNatively,
    ) -> String {
        self.instructions(consumer_label, shell_env)
    }

    /// What of the source's configuration binds an agent the session's own agent starts, which is
    /// given none of [`Self::instructions`]; `None` for a source that has nothing to say of it.
    fn child_instructions(&self, _shell_env: &HashMap<String, String>) -> Option<String> {
        None
    }

    /// The skills, agents and commands the source's agent would have in `cwd`, found in one search with
    /// one bound. Empty of what the source does not describe. Read afresh at every call.
    /// **Blocks.**
    fn extensions(&self, _shell_env: &HashMap<String, String>, _cwd: &Path) -> FoundExtensions {
        FoundExtensions::default()
    }

    /// What the tool `name` does, one that a definition of the source's agent allows or forbids
    /// ([`AgentDefinition::allowed_tools`]); `None` for one of no kind the agents have in common.
    fn tool(&self, _name: &str) -> Option<NamedTool> {
        None
    }

    /// The agents of `plugin`, a plugin of the extension library, where they are written in the format
    /// of the source's agent; whether the consumer reads the source otherwise does not matter.
    /// **Blocks.**
    fn plugin_agents(
        &self,
        _plugin: &crate::extensions::launch::PluginDir,
    ) -> Vec<AgentDefinition> {
        Vec::new()
    }

    /// The commands of `plugin`, a plugin of the extension library, for a session in `cwd`, where they
    /// are written in the format of the source's agent; whether the consumer reads the source otherwise
    /// does not matter. **Blocks.**
    fn plugin_commands(
        &self,
        _plugin: &crate::extensions::launch::PluginDir,
        _cwd: &Path,
    ) -> Vec<FoundCommand> {
        Vec::new()
    }

    /// The directories of the source's skills in effect for `cwd`, each holding a `SKILL.md`, a
    /// skill named once at its nearest place. Empty for a source that leaves skills to the consumer
    /// to find (`instructions`).
    fn skill_dirs(&self, _shell_env: &HashMap<String, String>, _cwd: &Path) -> Vec<SkillDir> {
        Vec::new()
    }

    /// The source's custom prompts, one Markdown file each, named by the file. Empty for a source
    /// that leaves them to the consumer to find (`instructions`).
    fn command_files(&self, _shell_env: &HashMap<String, String>) -> Vec<PathBuf> {
        Vec::new()
    }
}

/// A provider's status line, the one its launch injects as `octoboardd status-line --provider <id>
/// …` (`Capabilities::status_line`). Core only dispatches the command to it.
pub trait StatusLine: Send + Sync {
    /// Runs one update: reads what the provider wrote on stdin, reports the session's context
    /// window to the daemon at `port` with the key in `key_file`, runs the user's own status line
    /// in its place and returns the exit status to leave with. `args` are the provider's own
    /// arguments after the fixed ones.
    fn run(&self, session: &str, port: u16, key_file: &Path, args: &[String]) -> i32;
}

/// What opening a conversation in a provider's desktop application needs to know.
pub struct NativeAppOpen<'a> {
    /// The session whose conversation is opened, which has no process.
    pub session: &'a Session,
    /// The agent's id of that conversation, a canonical UUID.
    pub conversation: &'a str,
    /// The directory the session works in.
    pub cwd: &'a Path,
    /// The login-shell environment agent programs run in.
    pub shell: &'a HashMap<String, String>,
    /// A directory of the daemon's own the provider may keep a scratch file in: the session's
    /// scratch directory, which may not exist yet.
    pub scratch: &'a Path,
}

/// A provider's desktop application, which opens a conversation by itself or at the provider's
/// request (`Capabilities::native_app_scheme`). Core checks the session and that the application is
/// installed; the provider only asks the application to show the conversation.
pub trait NativeApp: Send + Sync {
    /// Asks the application to open the conversation, answering once it has accepted it. A refusal
    /// is [`native_app_unavailable`], with the reason; any other error is the failure it is.
    fn open(&self, open: &NativeAppOpen<'_>) -> anyhow::Result<()>;
}

/// The refusal for a desktop application that could not be opened, whichever way it was tried:
/// `native_app_unavailable`, naming the reason as `detail`.
pub fn native_app_unavailable(detail: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::NATIVE_APP_UNAVAILABLE,
        format!("The application could not be opened: {detail}"),
        &[("detail", detail)],
    )
}

/// How one provider behaves: launching it and reading what it shows and writes, beside the static
/// facts of its [`ProviderDescriptor`]. Every method but the core has a default, so a provider
/// implements only what it has.
pub trait AgentProvider: Send + Sync {
    /// The provider's static facts.
    fn descriptor(&self) -> &'static ProviderDescriptor;

    /// The library servers currently confirmed to collide with the provider's own configuration.
    fn overridden_servers(
        &self,
        _check: &ServerOverrideCheck,
    ) -> Vec<(String, crate::protocol::ServerOverrideSource)> {
        Vec::new()
    }

    /// How the provider's hook events are read.
    fn hooks(&self) -> &'static dyn HookInterpreter {
        &NoHooks
    }

    /// What marks the processes of a background task among the agent's own children, as the text
    /// its direct child's command line carries (every argument joined with a space), for a task
    /// that has a command: how the daemon finds the processes a task runs, to see whether it is a
    /// service listening on a port (`BackgroundTask::standing`). `None` where the agent runs its
    /// tasks in a way no child of it tells, which leaves its tasks never detected as services.
    fn task_process_marker(&self, _task: &BackgroundTask) -> Option<String> {
        None
    }

    /// Whether the provider's hooks or its own signals give its sessions their status. Where they
    /// do, they win over the status a program reports through OSC 7501, which then moves no status
    /// and only says whether a turn runs (`crate::session::program_status`,
    /// `crate::session::title_activity`); where they do not, OSC 7501 is the status's source.
    fn has_status_integration(&self) -> bool {
        false
    }

    /// [`Self::has_status_integration`] for one launch, as planned: for a provider whose status
    /// integration a launch can be without (its hooks switched off by the user's own settings,
    /// which the launch does not override), so that such a launch takes its whole status from the
    /// program's reports, turns opened and closed included, as a provider with no integration
    /// does. Asked once per launch, after `plan`, and kept for the launch's whole life, a daemon
    /// that adopts it included. By default the provider's answer for all its launches.
    fn launch_has_status_integration(&self, _spec: &LaunchSpec<'_>, _plan: &LaunchPlan) -> bool {
        self.has_status_integration()
    }

    /// [`ScreenReader::cancel_drops_held_messages`] for one launch, as planned: for a provider a
    /// launch of which can be without what that declaration relies on, a report of each held
    /// message the turn takes, as a prompt sent with its text (its hooks switched off by the
    /// user's own settings, say). Such a launch has nothing queued again at a cancel, since a
    /// message the turn took before it could not be told from one the cancel dropped, and would
    /// be written twice. Asked once per launch, after `plan`, and kept for the launch's whole
    /// life, a daemon that adopts it included. By default the reader's declaration, for all the
    /// provider's launches.
    fn launch_cancel_drops_held_messages(
        &self,
        _spec: &LaunchSpec<'_>,
        _plan: &LaunchPlan,
    ) -> bool {
        self.screen().cancel_drops_held_messages()
    }

    /// How long the launch's first message, and anything else written into the session, waits
    /// for the session's MCP server to have answered a listing of its tools: for a provider
    /// whose agent offers Octoboard's tools to its model only from then on, so that a message
    /// written the moment its input box is up would run a turn without them. The wait ends with
    /// the listing or after the time given, whichever comes first, so a server that is never
    /// asked holds nothing for good. Asked once per launch, after `plan`; a daemon that adopts
    /// the launch does not wait. `None` by default: nothing waits.
    fn awaits_tool_listing(&self, _spec: &LaunchSpec<'_>, _plan: &LaunchPlan) -> Option<Duration> {
        None
    }

    /// What else the user has to be told about this launch, beside [`LaunchPlan::notice`]: for a
    /// provider with more than one thing to say of one launch (two files of the user's it does
    /// not read, say), each a notice of its own, shown in this order after the plan's. Asked once
    /// per launch, after `plan`, like the plan's notice surfaced once, when the session starts.
    /// None by default.
    fn further_launch_notices(&self, _spec: &LaunchSpec<'_>, _plan: &LaunchPlan) -> Vec<Notice> {
        Vec::new()
    }

    /// When the first hook of this launch, as planned, is due: as the agent starts, with its first
    /// turn, or never (a provider without hooks, or a plan that left them out). Asked once per
    /// launch, after `plan`, and kept in the terminal's meta. A launch whose hook was due and did
    /// not come within the trust module's `HOOK_FALLBACK` is then read as a launch without hooks
    /// (`crate::session::hook_absence`). `Never` by default, which changes nothing for the launch.
    fn first_hook_due(&self, _spec: &LaunchSpec<'_>, _plan: &LaunchPlan) -> FirstHook {
        FirstHook::Never
    }

    /// What the provider's OSC 7501 reports say beside its status integration
    /// ([`Self::has_status_integration`]): that a `blocked` report is its wait on the user, that
    /// `idle` straight after `working` is a cancelled turn (`crate::session::program_status`).
    /// Neither, by default: the reports of a provider with a status integration then say only
    /// whether a turn runs. Not read for a provider whose status the reports give.
    fn reported_signals(&self) -> crate::session::ReportedSignals {
        crate::session::ReportedSignals::NONE
    }

    /// For a launch whose status its OSC 7501 reports give: that a `done` straight after `working`
    /// may be a gap between two model calls of one turn rather than the turn's end, and how long
    /// such a gap lasts at most, as measured for its agent. The reports path then holds that
    /// `done` for this long: a `working` within it passes the `done` over, as if the agent had
    /// never left the turn, and anything else, or the bound running out, has the `done` end the
    /// turn (`crate::session::program_status`, "A `done` inside a turn"). `None` by default: a
    /// `done` ends the turn at once. Not read for a launch whose hooks give the status.
    fn reported_done_gap(&self) -> Option<Duration> {
        None
    }

    /// How the provider's own records of a session are found, read and watched.
    fn records(&self) -> &'static dyn RecordStore {
        &NoRecords
    }

    /// How the provider's terminal screens, input box and terminal title read.
    fn screen(&self) -> &'static dyn ScreenReader {
        &NoScreen
    }

    /// How the prompts its agent shows while a session waits on the user are read and answered
    /// (`crate::session::interaction`), for the kinds its descriptor declares
    /// (`Capabilities::interactions`); `None` publishes and answers nothing.
    fn interactions(&self) -> Option<&'static dyn crate::session::interaction::InteractionReader> {
        None
    }

    /// What the provider's accounts can be asked beyond launching: their quota, the email they
    /// sign in with, signing in and the configuration they share. `None` for a provider whose
    /// accounts are none of that.
    fn accounts(&self) -> Option<&'static dyn crate::accounts::AccountOps> {
        None
    }

    /// How the provider's models are listed, and which of them a session gets by default.
    fn catalogue(&self) -> &'static dyn ModelCatalogue {
        &NoCatalogue
    }

    /// The provider's status line, when it shows one Octoboard can feed
    /// (`Capabilities::status_line`).
    fn status_line(&self) -> Option<&'static dyn StatusLine> {
        None
    }

    /// The provider's desktop application, when it has one a conversation can be opened in
    /// (`Capabilities::native_app_scheme`).
    fn native_app(&self) -> Option<&'static dyn NativeApp> {
        None
    }

    /// Runs this provider's helper `name`, a command its launch names for the agent to run
    /// ([`helper_command`]), with `args`, the helper's own arguments: it reads what the agent
    /// writes on stdin and prints what the agent reads, and returns the exit status to leave with.
    /// `None` for a helper the provider does not have, which runs nothing.
    fn run_helper(&self, _name: &str, _args: &[String]) -> Option<i32> {
        None
    }

    /// What the provider offers a provider made compatible with it; `Some` exactly when its
    /// descriptor declares `compatibility_source`.
    fn compatibility_source(&self) -> Option<&'static dyn CompatibilitySource> {
        None
    }

    /// The skills (and custom commands that act as skills) this provider's agent offers a session
    /// in `scope`, found as its launch finds them, each name once, sorted by name. Reads the disk,
    /// so it is called off the async runtime. Empty for a provider that declares no
    /// `Capabilities::skill_mention`.
    fn skills(&self, _scope: &SkillScope<'_>) -> Vec<crate::protocol::SessionSkill> {
        Vec::new()
    }

    /// What stops every launch of this session, a plain terminal's included: what the provider's
    /// CLI cannot do for this session whatever Octoboard adds (an account directory for an agent
    /// that has the default account only). Asked before [`Self::plan`], for every tier. A refusal
    /// here needs "a plain terminal would fail the same way" to be true; anything else belongs in
    /// `plan`, whose error degrades. Nothing is refused by default.
    fn launch_refusal(&self, _spec: &LaunchSpec<'_>) -> Result<()> {
        Ok(())
    }

    /// What every launch of this session is checked for before it is planned, at every tier: the
    /// refusal of [`Self::launch_refusal`], or else what the same reading found that the user has
    /// to be told whichever tier the launch starts at, a bare one's included (a resume the CLI
    /// could not be asked about, say). A provider whose check finds something to tell overrides
    /// this rather than `launch_refusal`. By default `launch_refusal`, with nothing to tell.
    fn check_launch(&self, spec: &LaunchSpec<'_>) -> Result<Vec<Notice>> {
        self.launch_refusal(spec).map(|()| Vec::new())
    }

    /// The enhanced launch: the CLI with Octoboard's additions. An error never refuses the launch;
    /// it means the enhanced launch is unavailable, and the launch falls to [`Self::bare_plan`]
    /// with a notice nesting the error (`crate::session::term::plan_launch`). What stops every
    /// launch is [`Self::launch_refusal`]'s.
    fn plan(&self, spec: &LaunchSpec<'_>) -> Result<LaunchPlan>;

    /// The CLI as a person would start it for this session: the conversation `spec` resumes (a new
    /// conversation is the CLI's own, given no id), the model, and the task, in the CLI's own
    /// spelling and nothing else. It reads nothing it could fail on and writes nothing, and names
    /// only arguments every measured version takes, so it cannot fail. Required: a default could
    /// only start the CLI without the conversation a resume names, which would silently open a new
    /// one.
    fn bare_plan(&self, spec: &LaunchSpec<'_>) -> BarePlan;

    /// The launch after the enhanced one exited as it started (`exit`): a plan that leaves out
    /// what the provider knows a release of its CLI may not take, exactly what a measured refusal
    /// line in `exit` names where it has one, else everything it marked as version-sensitive. The
    /// plan carries its own notice of what it leaves out. `None` for a provider with nothing to
    /// leave out, whose launch then goes to [`Self::bare_plan`].
    fn reduced_plan(&self, _spec: &LaunchSpec<'_>, _exit: &EarlyExit) -> Option<LaunchPlan> {
        None
    }

    /// A version that exercises the provider's launch features in tests with no installed CLI.
    #[cfg(test)]
    fn launch_fixture_version(&self) -> Option<AgentVersion> {
        None
    }

    /// Whether the agent this launch starts runs an extension of the provider's that opens the
    /// session's channel (`crate::session::channel`). The plan names the helper to the extension
    /// and the session's automatic messages go through the channel wherever no
    /// [`LaunchPlan::private_server`] took its place. The extension starts the helper, sends each
    /// line of its standard output as a user message and writes what came of it to its standard
    /// input (`apps/daemon/PROTOCOL.md`, "`POST /channel/:session`"); it holds no key, speaks no
    /// HTTP and prints nothing. A provider whose agent runs no such extension has none.
    fn extension_channel(&self, _spec: &LaunchSpec<'_>, _plan: &LaunchPlan) -> bool {
        false
    }

    /// Work the agent's own CLI does before the session's terminal starts, run with the resolved
    /// `binary` in the launch's `environment` (the shell snapshot with the plan's entries): freeing
    /// a conversation being resumed from a process of the agent's that holds it and would make
    /// the resume fail. Best effort: what it cannot do it logs, and the launch goes on. A provider
    /// with nothing to do before a launch does nothing.
    fn before_launch(
        &self,
        _spec: &LaunchSpec<'_>,
        _binary: &ResolvedBinary,
        _environment: &HashMap<String, String>,
    ) {
    }

    /// Rebuilds, for the daemon that adopts `launch`, what its plan and its server gave the
    /// session: the `carried_trust` and `after_exit` from the `adoption` its plan recorded, and
    /// the transport to the server found with its terminal. A provider whose plan records nothing
    /// and whose launch starts no server has nothing to rebuild; so has one whose record no longer
    /// reads. A server found and not linked to is left as it is: its holder ends it with the
    /// terminal.
    fn rebuild_launch(&self, _launch: AdoptedLaunch<'_>) -> RebuiltLaunch {
        RebuiltLaunch::default()
    }

    /// Refuses an account directory this provider cannot launch against, ahead of anything being
    /// done in it: the same rule `plan` applies at launch, asked beforehand so a switch can refuse
    /// before it copies a conversation into the directory. The copy would otherwise create files
    /// that make a directory that was never set up pass the check at launch (a Grok home's
    /// `sessions/`), which is exactly the silent failure that check exists to prevent. `pinned` is
    /// the account's own directory; the default account pins nothing and is not checked.
    fn refuse_unlaunchable_account(&self, _pinned: Option<&Path>) -> Result<()> {
        Ok(())
    }

    /// The version of the resolved `binary`, read from where it is installed instead of by running
    /// it: a process start is exactly what the caller is trying to avoid, and on a machine whose
    /// endpoint security stalls every exec a `--version` probe costs seconds. `None` when this
    /// agent's launch does not depend on its version, or when the install does not tell it; the
    /// caller then asks the host to run the binary where the host does (`platform::shell::probe_version`).
    fn installed_version(&self, _binary: &str) -> Option<AgentVersion> {
        None
    }

    /// The version the account whose directory is `home` runs of the resolved `binary`, for an
    /// agent whose accounts can run different versions of one install (each updating itself in
    /// its own directory), read from the files as [`Self::installed_version`] is. `None` where the
    /// agent's version does not depend on the account, or nothing tells it; the caller then takes
    /// the install's version.
    fn account_version(&self, _binary: &str, _home: &Path) -> Option<AgentVersion> {
        None
    }

    /// How the provider's CLI is installed and updated, which `crate::agents::cli` reads to tell
    /// an install's method and to run its update. A provider that does not say gets
    /// [`CliPackaging::NONE`]: its CLI's install is not recognised and no update of it is offered.
    fn cli_packaging(&self) -> &'static CliPackaging {
        &CliPackaging::NONE
    }

    /// The program that starts the provider's CLI in place of the resolved `binary`, when `binary`
    /// is a launcher the CLI should not be started through. `None` starts `binary` itself; an
    /// error is a launcher whose native program cannot be found, which a launch takes as a reason
    /// to start `binary` bare.
    fn native_binary(&self, _binary: &ResolvedBinary) -> Result<Option<ResolvedBinary>> {
        Ok(None)
    }

    /// The command for an interactive terminal whose arguments cannot pass through the ordinary
    /// launcher. Install detection and background queries still use the ordinary launcher. An
    /// error is taken by a launch as a reason to start the ordinary launcher bare.
    fn terminal_binary(
        &self,
        binary: ResolvedBinary,
        _shell_env: &HashMap<String, String>,
    ) -> Result<ResolvedBinary> {
        Ok(binary)
    }

    /// The task title a raw terminal title carries, or `None` when it carries none: agents decorate
    /// their titles with status glyphs, activity and their own or the project's name.
    /// `project_names` are the names the project may appear under, given only to an agent that
    /// `names_project`. An agent nobody has taught the shape of gets the title as sent.
    fn task_title(&self, raw: &str, _project_names: &[String]) -> Option<String> {
        let title = raw.trim();
        (!title.is_empty()).then(|| title.to_owned())
    }

    /// Whether the agent's terminal title carries the project's name, which `task_title` has to
    /// know to take it off.
    fn names_project(&self) -> bool {
        false
    }

    /// The title one line of the conversation's own append-only record names it with, if it is
    /// such a line.
    fn named_title(&self, _line: &str) -> Option<NamedTitle> {
        None
    }

    /// The conversation and its title named by one line of a file shared by all of an account's
    /// conversations, if it is such a line.
    fn indexed_title(&self, _line: &str) -> Option<(String, String)> {
        None
    }

    /// The prompt the user typed, when one line of the conversation's own record is it. Only for an
    /// agent that can leave a conversation without a title of its own to fall back on.
    fn prompt_text(&self, _line: &str) -> Option<String> {
        None
    }

    /// The title a conversation's summary file names it with.
    fn summary_title(&self, _summary: &serde_json::Value) -> Option<String> {
        None
    }
}

/// The behavior registry: each registered provider's behavior, by id. Registering a provider is
/// one line here and one in `crate::providers`' descriptor registry; a test checks the two list
/// the same providers.
static PROVIDERS: &[(AgentId, &dyn AgentProvider)] = &[
    (AgentId::CLAUDE, &claude::ClaudeProvider),
    (AgentId::CODEX, &codex::CodexProvider),
    (AgentId::GROK, &grok::GrokProvider),
    (AgentId::ANTIGRAVITY, &antigravity::AntigravityProvider),
    (AgentId::COPILOT, &copilot::CopilotProvider),
    (AgentId::OPENCODE, &opencode::OpenCodeProvider),
    (AgentId::QWEN, &qwen::QwenProvider),
    (AgentId::PI, &pi::PiProvider),
    #[cfg(test)]
    (AgentId::TEST, &test_provider::TestProvider),
];

/// `agent`'s behavior.
pub fn provider(agent: AgentId) -> &'static dyn AgentProvider {
    PROVIDERS
        .iter()
        .find(|(id, _)| *id == agent)
        .map(|(_, provider)| *provider)
        .expect("every registered provider has a behavior")
}

/// The version of `agent`'s resolved `binary` that the account whose directory is `home` runs,
/// read without running it: the account's own ([`AgentProvider::account_version`]), else the
/// install's ([`AgentProvider::installed_version`]). `None` where neither tells it; the caller
/// then asks the binary.
pub fn version_for_account(agent: AgentId, binary: &str, home: &Path) -> Option<AgentVersion> {
    let provider = provider(agent);
    provider
        .account_version(binary, home)
        .or_else(|| provider.installed_version(binary))
}

/// The version of `agent`'s CLI that `program` (the program the CLI runs as: the native program in
/// place of a launcher, else the binary) runs for the account at `config_dir` (the default account
/// when `None`), as a launch reads it ([`version_for_account`], else what the program prints where
/// the platform asks it). `None` where it cannot be told.
pub fn version_of_program(
    agent: AgentId,
    program: &ResolvedBinary,
    config_dir: Option<&Path>,
    shell_env: &HashMap<String, String>,
) -> Option<AgentVersion> {
    version_for_account(
        agent,
        &program.program.to_string_lossy(),
        &account_dir(agent, config_dir, shell_env),
    )
    .or_else(|| version_from_output(&crate::platform::shell::probe_version(program, shell_env)?))
}

/// The version of `agent`'s CLI a launch on the account at `config_dir` would start now, resolved
/// on `shell_env` as the launch resolves it ([`version_of_program`]); `None` where the CLI does not
/// resolve or its version cannot be told.
#[cfg_attr(test, allow(dead_code))]
pub fn installed_version_for(
    agent: AgentId,
    config_dir: Option<&Path>,
    shell_env: &HashMap<String, String>,
) -> Option<AgentVersion> {
    let ordinary = crate::env_shell::resolve_binary(agent.descriptor().binary, shell_env).ok()?;
    let program = match provider(agent).native_binary(&ordinary) {
        Ok(Some(native)) => native,
        _ => ordinary,
    };
    version_of_program(agent, &program, config_dir, shell_env)
}

/// What starts `agent`'s CLI: the binary its name resolves to on `shell_env`'s `PATH`, or the
/// native program the provider starts in place of it ([`AgentProvider::native_binary`]).
pub fn resolve_binary(
    agent: AgentId,
    shell_env: &HashMap<String, String>,
) -> Result<ResolvedBinary> {
    let binary = crate::env_shell::resolve_binary(agent.descriptor().binary, shell_env)?;
    starting_program(agent, binary)
}

/// What starts `agent`'s CLI where its binary resolved to `binary`: `binary` itself, or the native
/// program the provider starts in place of it, or the provider's coded refusal of a launcher whose
/// native program is missing.
pub(crate) fn starting_program(agent: AgentId, binary: ResolvedBinary) -> Result<ResolvedBinary> {
    Ok(provider(agent).native_binary(&binary)?.unwrap_or(binary))
}

/// The compatibility source of `agent` among `sources`, as [`compatibility_sources_of`] gives them.
pub fn compatibility_source_in(
    sources: &[(AgentId, &'static dyn CompatibilitySource)],
    agent: AgentId,
) -> Option<&'static dyn CompatibilitySource> {
    sources
        .iter()
        .find(|(source, _)| *source == agent)
        .map(|(_, source)| *source)
}

/// The compatibility sources `agent` reads under `settings`: one for each of its compatibility
/// switches (`SettingDescriptor::compatibility_with`) that is on, keyed by the agent it names;
/// none while none is.
pub fn compatibility_sources_of(
    agent: AgentId,
    settings: &ProviderSettings,
) -> Vec<(AgentId, &'static dyn CompatibilitySource)> {
    agent
        .descriptor()
        .settings
        .iter()
        .filter(|setting| settings.switch(setting.id))
        .filter_map(|setting| {
            let source = AgentId::from_wire_name(setting.compatibility_with?)?;
            Some((source, provider(source).compatibility_source()?))
        })
        .collect()
}

/// The facts of how a provider's CLI is installed and updated, from which an install's method is
/// told by where the resolved binary lies and the command that updates it is chosen
/// (`crate::agents::cli`).
#[derive(Debug)]
pub struct CliPackaging {
    /// Directory names, outermost first, that mark the layout the CLI's own installer leaves, each
    /// layout a run of consecutive components of the binary's path once its links are followed, or
    /// of a path its links pass through on the way, matched ignoring case (`.local/share/claude/versions`). An installer whose directory can
    /// have any name is told by a file it leaves instead
    /// (`native_markers`).
    pub native_layouts: &'static [&'static [&'static str]],
    /// Files that mark an install the CLI's own installer made where that install's directory can
    /// have any name, so no run of directory names (`native_layouts`) tells it: each a path from
    /// the directory holding the binary, once its links are followed or at a path its links pass
    /// through, `..` naming a parent. A
    /// binary beside an existing regular file of one of them is a native install, updated as one
    /// of those layouts is.
    pub native_markers: &'static [&'static [&'static str]],
    /// The arguments that make a CLI of that layout update itself, after its binary; empty where
    /// it does not.
    pub native_update: &'static [&'static str],
    /// How a CLI of that layout reports the latest version itself, when it can.
    pub native_latest: Option<NativeLatest>,
    /// Where the CLI's maker publishes the latest version of a CLI of that layout, read where the
    /// CLI has no check of its own (`native_latest`).
    pub native_manifest: Option<ManifestLatest>,
    /// The top-level packages that ship the CLI. An npm install uses the package its binary
    /// resolves under. A native install without its own version source can use the registry
    /// when there is exactly one package.
    pub npm_packages: &'static [&'static str],
    /// The Homebrew formula and the cask that install the CLI, each when one exists.
    pub homebrew_formula: Option<&'static str>,
    pub homebrew_cask: Option<&'static str>,
}

/// A CLI's own check for the latest version: a command whose stdout is a JSON object holding it.
#[derive(Debug)]
pub struct NativeLatest {
    /// The arguments after the CLI's binary; the command only checks and changes nothing.
    pub args: &'static [&'static str],
    /// The field of the JSON object that holds the version.
    pub version_field: &'static str,
}

/// A manifest the CLI's maker publishes for its own installer and updater: a JSON object, fetched
/// over HTTPS, holding the latest version for one platform.
#[derive(Debug)]
pub struct ManifestLatest {
    /// The manifest of each platform it is published for. A platform with none has no latest
    /// version read.
    pub urls: &'static [ManifestUrl],
    /// The field of the JSON object that holds the version.
    pub version_field: &'static str,
}

/// The manifest of one platform, named as Rust names the platform the daemon runs on
/// (`std::env::consts::OS` and `ARCH`: `macos`, `linux`, `windows`; `aarch64`, `x86_64`).
#[derive(Debug)]
pub struct ManifestUrl {
    pub os: &'static str,
    pub arch: &'static str,
    pub url: &'static str,
}

impl ManifestLatest {
    /// The manifest of the platform the daemon runs on, if one is published for it.
    pub fn url_here(&self) -> Option<&'static str> {
        self.url_for(std::env::consts::OS, std::env::consts::ARCH)
    }

    /// The manifest of the platform `os` and `arch` name.
    pub fn url_for(&self, os: &str, arch: &str) -> Option<&'static str> {
        self.urls
            .iter()
            .find(|manifest| manifest.os == os && manifest.arch == arch)
            .map(|manifest| manifest.url)
    }
}

impl CliPackaging {
    /// A provider whose install is not recognised and whose CLI is not updated.
    pub const NONE: CliPackaging = CliPackaging {
        native_layouts: &[],
        native_markers: &[],
        native_update: &[],
        native_latest: None,
        native_manifest: None,
        npm_packages: &[],
        homebrew_formula: None,
        homebrew_cask: None,
    };

    /// Whether this says nothing about how the CLI is installed.
    pub fn is_none(&self) -> bool {
        self.native_layouts.is_empty()
            && self.native_markers.is_empty()
            && self.npm_packages.is_empty()
            && self.homebrew_formula.is_none()
            && self.homebrew_cask.is_none()
    }
}

/// The version a binary's `--version` output names: the first word that is a version, with or
/// without a leading `v` (`2.1.318 (Claude Code)`, `codex-cli 0.166.0`).
pub fn version_from_output(text: &str) -> Option<AgentVersion> {
    text.split_whitespace()
        .find_map(|word| parse_version(word.strip_prefix('v').unwrap_or(word)))
}

/// Reads a version that is exactly `major.minor.patch` and nothing else.
fn parse_version(text: &str) -> Option<AgentVersion> {
    let mut parts = text.split('.');
    let version = (
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
    );
    parts.next().is_none().then_some(version)
}

#[cfg(test)]
pub mod tests {
    use std::collections::HashMap;
    use std::path::{Path, PathBuf};

    use super::LaunchSpec;
    use crate::protocol::TerminalAppearance;
    use crate::session_tools::Owner;

    /// Asserts that `agent` says its session has started with the hook event `announcing` and no
    /// other, whatever the payload holds.
    pub(crate) fn only_announces_session_start(agent: crate::protocol::AgentId, announcing: &str) {
        let hooks = super::provider(agent).hooks();
        let payload = serde_json::json!({"source": "startup"});
        assert!(hooks.announces_session_start(announcing, &payload));
        assert!(hooks.announces_session_start(announcing, &serde_json::Value::Null));
        for event in [
            "UserPromptSubmit",
            "Stop",
            "PreToolUse",
            "PostToolUse",
            "Notification",
            "sessionstart",
            "SessionStarted",
            "",
        ] {
            if event == announcing {
                continue;
            }
            assert!(
                !hooks.announces_session_start(event, &payload),
                "{agent:?} {event:?}"
            );
        }
    }

    /// Arguments are past the host's limit one unit beyond what the host states they may take, and
    /// never where it states none.
    #[test]
    fn arguments_are_past_the_host_limit_only_beyond_what_the_host_states() {
        // One argument, which takes one unit beside its own on each host: the space before it on
        // Windows, its NUL elsewhere.
        let of = |units: usize| vec!["a".repeat(units - 1)];
        match crate::platform::proc::HOST_ARGUMENT_LIMIT {
            Some(limit) => {
                assert!(!super::past_host_limit(&of(limit)));
                assert!(super::past_host_limit(&of(limit + 1)));
            }
            None => assert!(!super::past_host_limit(&of(1 << 20))),
        }
    }

    /// While Octoboard's memory is on, every session's launch turns the agent's own memory off,
    /// workspace and project alike, for a provider that declares a per-launch switch for it; while
    /// it is off, no launch does. Which provider it is decides nothing else.
    #[test]
    fn a_launch_turns_native_memory_off_only_while_memory_is_on_and_a_switch_is_declared() {
        use crate::protocol::AgentId;
        use crate::providers::NativeMemory;

        let mut declaring = 0;
        for descriptor in crate::providers::descriptors() {
            let switchable = descriptor.native_memory == NativeMemory::Switchable;
            assert_eq!(
                super::turns_native_memory_off(descriptor, true),
                switchable,
                "{}",
                descriptor.id
            );
            assert!(
                !super::turns_native_memory_off(descriptor, false),
                "{}",
                descriptor.id
            );
            declaring += usize::from(switchable);
        }
        // Both sides are covered: a provider with the switch and one without it.
        assert!(declaring > 0);
        assert_ne!(
            AgentId::TEST.descriptor().native_memory,
            NativeMemory::Switchable
        );
    }

    /// The MCP server is told whether Octoboard's memory was on at the launch, which decides
    /// whether it offers the memory tools.
    #[test]
    fn the_mcp_server_is_told_whether_memory_is_on() {
        let fixture = spec_fixture();
        let mut spec = fixture.spec();
        assert!(!super::mcp_server_command(&spec)
            .1
            .contains(&"--memory".to_string()));
        spec.memory_enabled = true;
        assert!(super::mcp_server_command(&spec)
            .1
            .contains(&"--memory".to_string()));
    }

    /// The file cases [`agent_file`] makes on this host: a FIFO only where there are FIFOs.
    pub(crate) const FILE_CASES: &[&str] = &[
        "regular",
        "linked",
        #[cfg(unix)]
        "fifo",
        "oversized",
    ];

    /// Runs each file case in a killable process: a regressed FIFO open must not strand a test
    /// thread. The parent owns the temporary root, including fixtures a killed child cannot drop.
    pub(crate) fn bounded_file_cases(name: &str, cases: &[&str], check: impl Fn(&str)) {
        const CASE: &str = "OCTOBOARDD_TEST_FILE_CASE";
        const DONE: &str = "OCTOBOARDD_TEST_FILE_DONE";
        if let Ok(case) = std::env::var(CASE) {
            check(&case);
            std::fs::write(std::env::var_os(DONE).unwrap(), "done").unwrap();
            return;
        }
        let mut failures = Vec::new();
        for case in cases {
            let root = crate::test_support::ScratchDir::new("bounded-file-case");
            let done = root.join("done");
            let mut command = std::process::Command::new(std::env::current_exe().unwrap());
            command
                .args(["--exact", name, "--nocapture", "--test-threads=1"])
                .env(CASE, case)
                .env(DONE, &done)
                .env("TMPDIR", &*root);
            let bounds = crate::processes::subprocess::Bounds {
                timeout: crate::test_support::PATIENCE,
                stdout_limit: 64 * 1024,
                stderr_limit: 64 * 1024,
                reach: crate::platform::proc::Reach::Group,
                term_grace: std::time::Duration::ZERO,
            };
            match crate::processes::subprocess::run_bounded(
                &mut command,
                &bounds,
                &std::sync::atomic::AtomicBool::new(false),
            ) {
                Ok(output) if output.status.success() && done.is_file() => {}
                Ok(output) => failures.push(format!(
                    "{case}: {}\n{}\n{}",
                    output.status,
                    String::from_utf8_lossy(&output.stdout),
                    String::from_utf8_lossy(&output.stderr)
                )),
                Err(error) => failures.push(format!("{case}: {error}")),
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    /// Replaces a fixture with readable text, a regular symlink, a FIFO or valid oversized text.
    pub(crate) fn agent_file(path: &std::path::Path, case: &str, text: &str, limit: usize) {
        std::fs::remove_file(path).ok();
        match case {
            #[cfg(unix)]
            "fifo" => crate::test_support::mkfifo(path),
            "oversized" => std::fs::write(path, format!("{text}{}", " ".repeat(limit))).unwrap(),
            "linked" => {
                let target = path.with_extension("target");
                std::fs::write(&target, text).unwrap();
                crate::test_support::symlink(target, path).unwrap();
            }
            "regular" => std::fs::write(path, text).unwrap(),
            _ => panic!("unknown file case {case}"),
        }
    }

    /// A launch to plan against, with a real temporary directory standing in for the session's
    /// scratch space — the Grok adapter writes into it, so it cannot be a fiction.
    pub struct SpecFixture {
        pub session_id: String,
        pub kind: crate::protocol::SessionKind,
        pub owner: Option<Owner>,
        pub git_workflow: Option<crate::protocol::GitWorkflowSettings>,
        pub ask_questions_as_choices: bool,
        pub user_language: Option<String>,
        pub new_agent_session_id: String,
        pub cwd: PathBuf,
        pub scratch: crate::test_support::ScratchDir,
        pub hook_script: PathBuf,
        pub key_file: PathBuf,
        pub shell_env: HashMap<String, String>,
        pub config_dir: Option<PathBuf>,
        pub settings: crate::providers::ProviderSettings,
        pub compatibility_sources: Vec<(
            crate::protocol::AgentId,
            &'static dyn super::CompatibilitySource,
        )>,
        pub shared_default_dir: Option<PathBuf>,
        pub run_homes: PathBuf,
        pub model: Option<String>,
        pub effort: Option<String>,
        pub terminal_appearance: Option<TerminalAppearance>,
        pub agent_version: Option<super::AgentVersion>,
        pub self_exe: String,
        pub mcp_token: String,
        pub extensions: crate::extensions::launch::LaunchExtensions,
        pub skill_index: Vec<crate::extensions::launch::LaunchSkill>,
    }

    impl SpecFixture {
        pub fn spec(&self) -> LaunchSpec<'_> {
            LaunchSpec {
                session_id: &self.session_id,
                kind: self.kind,
                owner: self.owner.clone(),
                git_workflow: self.git_workflow,
                ask_questions_as_choices: self.ask_questions_as_choices,
                user_language: self.user_language.as_deref(),
                new_agent_session_id: &self.new_agent_session_id,
                launch_id: "launch-1",
                resume_agent_session_id: None,
                cwd: &self.cwd,
                task: None,
                script_launcher: false,
                scratch: &self.scratch,
                hook_script: &self.hook_script,
                key_file: &self.key_file,
                shell_env: &self.shell_env,
                config_dir: self.config_dir.as_deref(),
                settings: &self.settings,
                compatibility_sources: self.compatibility_sources.clone(),
                shared_default_dir: self.shared_default_dir.as_deref(),
                run_homes: &self.run_homes,
                model: self.model.as_deref(),
                effort: self.effort.as_deref(),
                terminal_appearance: self.terminal_appearance,
                agent_version: self.agent_version,
                self_exe: &self.self_exe,
                daemon_port: 4321,
                daemon_key: "feedface",
                mcp_token: &self.mcp_token,
                guard: None,
                native_memory_off: false,
                memory: &[],
                memory_enabled: false,
                record_roots: &[],
                extensions: &self.extensions,
                skill_index: &self.skill_index,
            }
        }
    }

    /// Whether a Codex launch for the account whose directory is `config_dir` (`None` for the
    /// default account), resumed when `resume` names a thread, keeps MCP OAuth tokens in the
    /// account's own home: the overrides `-c mcp_oauth_credentials_store="file"` adds to its plan,
    /// counted. The default account's home is a scratch one, so no real Codex home is read.
    pub fn codex_file_credential_overrides(
        config_dir: Option<&Path>,
        resume: Option<&str>,
    ) -> usize {
        let mut fixture = spec_fixture();
        let default_home = fixture.scratch.join("default-codex-home");
        std::fs::create_dir_all(&default_home).expect("default codex home");
        fixture.shell_env.insert(
            "CODEX_HOME".to_string(),
            default_home.to_string_lossy().into_owned(),
        );
        fixture.config_dir = config_dir.map(Path::to_path_buf);
        let mut spec = fixture.spec();
        spec.resume_agent_session_id = resume;
        let args = super::provider(crate::protocol::AgentId::CODEX)
            .plan(&spec)
            .expect("a plan")
            .args;
        args.windows(2)
            .filter(|pair| pair[0] == "-c" && pair[1] == super::codex::MCP_FILE_CREDENTIALS_STORE)
            .count()
    }

    pub fn spec_fixture() -> SpecFixture {
        let root = crate::test_support::ScratchDir::new("adapter-test");
        let cwd = root.join("project");
        std::fs::create_dir_all(&cwd).expect("project directory");
        let hook_script = root.join("hook");
        let key_file = root.join("key");
        std::fs::write(&hook_script, "#!/bin/sh\nexit 0\n").expect("hook script");

        SpecFixture {
            session_id: "session-1".to_string(),
            kind: crate::protocol::SessionKind::Project,
            owner: Some(Owner::Hub),
            git_workflow: Some(crate::protocol::GitWorkflowSettings::default()),
            ask_questions_as_choices: true,
            user_language: None,
            new_agent_session_id: format!("agent-{}", std::process::id()),
            cwd,
            run_homes: root.join("agent-query-homes"),
            scratch: root,
            hook_script,
            key_file,
            shell_env: HashMap::new(),
            config_dir: None,
            settings: Default::default(),
            compatibility_sources: Vec::new(),
            shared_default_dir: None,
            model: None,
            effort: None,
            terminal_appearance: None,
            agent_version: None,
            self_exe: "/opt/octoboard/octoboardd".to_string(),
            mcp_token: "token-1".to_string(),
            extensions: Default::default(),
            skill_index: Vec::new(),
        }
    }

    /// The environment of a session launched over `shell_env` with `plan`, as far as the plan
    /// sets it, recorded as the launch records it.
    pub fn launched(
        shell_env: &HashMap<String, String>,
        plan: &super::LaunchPlan,
    ) -> HashMap<String, String> {
        crate::env_shell::session_environment(shell_env, &plan.env)
    }

    /// The shell environment of a daemon started inside the session `launched` gives: what its
    /// snapshot makes of the environment it inherits.
    pub fn nested_shell_env(
        shell_env: &HashMap<String, String>,
        plan: &super::LaunchPlan,
    ) -> HashMap<String, String> {
        crate::env_shell::outside_session(launched(shell_env, plan))
    }

    /// Whatever a registered provider's plan sets for a session, on a pinned account that shares
    /// the default one's directory and with the agent's own memory off, a daemon started inside
    /// that session inherits none of it: its shell environment is the user's again. A provider
    /// that declares the default account only (`Capabilities::owned_accounts` off) is planned on
    /// that account, with no directory of an account's own and none to share.
    #[test]
    fn nothing_any_providers_plan_sets_reaches_a_daemon_started_inside_the_session() {
        for agent in crate::protocol::AgentId::ALL {
            let mut fixture = spec_fixture();
            let home = fixture.scratch.join("home");
            let layout = agent.descriptor().layout;
            let account = fixture
                .scratch
                .join("accounts/work")
                .join(layout.required_dir_name().unwrap_or_default());
            let shared = fixture.scratch.join("shared");
            // With the records directory a provider may take as the sign of a directory in use.
            let records = account.join(layout.records().unwrap_or_default());
            for dir in [&home, &records, &shared] {
                std::fs::create_dir_all(dir).expect("directory");
            }
            fixture.shell_env = HashMap::from([
                ("HOME".to_string(), home.to_string_lossy().into_owned()),
                ("FOO".to_string(), "bar".to_string()),
            ]);
            if agent.descriptor().capabilities.owned_accounts {
                fixture.config_dir = Some(account);
                fixture.shared_default_dir = Some(shared);
            }
            let provider = super::provider(agent);
            fixture.agent_version = provider.launch_fixture_version();
            let mut spec = fixture.spec();
            spec.native_memory_off = true;
            let plan = provider
                .plan(&spec)
                .unwrap_or_else(|err| panic!("{agent:?}: {err:#}"));

            let session = launched(&fixture.shell_env, &plan);
            for (name, value) in &plan.env {
                assert_eq!(&session[name], value, "{agent:?}: {name}");
            }
            assert_eq!(
                nested_shell_env(&fixture.shell_env, &plan),
                fixture.shell_env,
                "{agent:?}"
            );

            // What the provider declares its CLI sets for the commands it runs: a daemon started
            // from such a command holds each at its declared value, and gets the user's shell
            // back, a value of the user's own that the CLI replaced included; a value the
            // variable was given since is kept.
            let declared = agent.descriptor().command_environment;
            let mut shell = fixture.shell_env.clone();
            if let Some((name, _)) = declared.first() {
                shell.insert(name.to_string(), "the user's own".to_string());
            }
            let session = crate::env_shell::session_environment_with(&shell, &plan.env, declared);
            let mut command = session.clone();
            for (name, value) in declared {
                assert_eq!(session.get(*name), shell.get(*name), "{agent:?}: {name}");
                command.insert(name.to_string(), value.to_string());
            }
            assert_eq!(
                crate::env_shell::outside_session(command.clone()),
                shell,
                "{agent:?}"
            );
            if let Some((name, _)) = declared.last() {
                command.insert(name.to_string(), "set since".to_string());
                assert_eq!(
                    crate::env_shell::outside_session(command)[*name],
                    "set since",
                    "{agent:?}"
                );
            }
        }
    }

    /// Every provider's bare plan is built over a hostile fixture without failing or touching
    /// anything: no scratch directory, a home whose files cannot be read, no version, a pinned
    /// directory that has gone. It names the conversation a resume continues, gives a new
    /// conversation's task (on the command line or as the first message), names no id for a new
    /// conversation, and carries nothing of Octoboard's: no session id, launch id, MCP token,
    /// helper program, hook script or key file.
    #[test]
    fn every_providers_bare_plan_is_built_over_a_hostile_fixture() {
        for agent in crate::protocol::AgentId::ALL {
            let mut fixture = spec_fixture();
            let root = fixture.scratch.to_path_buf();
            let no_scratch = root.join("no-scratch");
            let (hook, key) = (no_scratch.join("hook"), no_scratch.join("key"));
            // A home that is a file: nothing under it can be read.
            let home = root.join("home-is-a-file");
            std::fs::write(&home, "not a directory").expect("home file");
            fixture.shell_env = HashMap::from([
                ("HOME".to_string(), home.to_string_lossy().into_owned()),
                (
                    "USERPROFILE".to_string(),
                    home.to_string_lossy().into_owned(),
                ),
            ]);
            fixture.config_dir = Some(root.join("gone"));
            fixture.agent_version = None;
            fixture.model = Some("model-a".to_string());
            let provider = super::provider(agent);
            let octoboards = [
                fixture.session_id.clone(),
                fixture.mcp_token.clone(),
                fixture.self_exe.clone(),
                "launch-1".to_string(),
                fixture.new_agent_session_id.clone(),
            ];
            let carries_nothing_of_octoboards = |plan: &super::BarePlan| {
                for arg in &plan.args {
                    for ours in &octoboards {
                        assert!(!arg.contains(ours.as_str()), "{agent:?}: {arg}");
                    }
                    assert!(!arg.contains("no-scratch"), "{agent:?}: {arg}");
                }
            };

            let mut spec = fixture.spec();
            (spec.scratch, spec.hook_script, spec.key_file) = (&no_scratch, &hook, &key);
            spec.resume_agent_session_id = Some("conversation-1");
            let resumed = provider.bare_plan(&spec);
            assert!(
                resumed
                    .args
                    .iter()
                    .any(|arg| arg.contains("conversation-1")),
                "{agent:?}: {:?}",
                resumed.args
            );
            carries_nothing_of_octoboards(&resumed);

            let mut spec = fixture.spec();
            (spec.scratch, spec.hook_script, spec.key_file) = (&no_scratch, &hook, &key);
            spec.task = Some("write the tests");
            let fresh = provider.bare_plan(&spec);
            let task_given = fresh.args.iter().any(|arg| arg.contains("write the tests"))
                || fresh.first_message.as_deref() == Some("write the tests");
            assert!(task_given, "{agent:?}: {fresh:?}");
            carries_nothing_of_octoboards(&fresh);

            assert!(!no_scratch.exists(), "{agent:?} wrote a scratch directory");
            assert!(
                !root.join("gone").exists(),
                "{agent:?} made the pinned directory"
            );
        }
    }

    /// The launch tiers are ordered Enhanced above Reduced above Bare, and only the bare one lacks
    /// Octoboard's additions.
    #[test]
    fn the_launch_tiers_are_ordered_and_only_the_bare_one_is_not_integrated() {
        use super::LaunchTier::{Bare, Enhanced, Reduced};
        assert!(Enhanced > Reduced && Reduced > Bare);
        assert!(Enhanced.integrated());
        assert!(Reduced.integrated());
        assert!(!Bare.integrated());
    }

    /// A launch expects no hook unless its provider says it does.
    #[test]
    fn a_launch_expects_no_hook_by_default() {
        assert_eq!(super::FirstHook::default(), super::FirstHook::Never);
    }

    /// The user is told of the library without an agent, and of an agent's configuration by the
    /// agent's name, each with the plugin that holds the item.
    #[test]
    fn a_level_of_configuration_is_told_of_as_the_place_it_is() {
        use super::ConfigLevel::{LibraryPlugin, Plugin, Project, User};
        use crate::protocol::{AgentId, ItemPlace, ItemSource};
        let agents = |place, plugin: Option<&str>| ItemSource {
            place,
            agent: Some(AgentId::TEST.label().to_string()),
            plugin: plugin.map(str::to_string),
        };
        for (level, told) in [
            (User, agents(ItemPlace::User, None)),
            (Project, agents(ItemPlace::Project, None)),
            (
                Plugin("kit".to_string()),
                agents(ItemPlace::User, Some("kit")),
            ),
            (
                LibraryPlugin {
                    name: "tool-kit".to_string(),
                    package: "kit".to_string(),
                },
                ItemSource::library(Some("kit".to_string())),
            ),
        ] {
            assert_eq!(level.source(AgentId::TEST), told, "{level:?}");
        }
    }

    /// A bare plan becomes a launch plan carrying its arguments, environment, shaped prompt and
    /// first message and nothing else: no hooks, MCP server or notice.
    #[test]
    fn a_bare_plan_becomes_a_launch_plan_with_only_what_it_names() {
        let plan = super::BarePlan {
            args: vec!["--resume".to_string(), "c-1".to_string()],
            env: vec![("KEPT".to_string(), "1".to_string())],
            shaped_prompt: Some(" update".to_string()),
            first_message: Some("hello".to_string()),
        }
        .into_launch_plan();
        assert_eq!(plan.args, ["--resume", "c-1"]);
        assert_eq!(plan.shaped_prompt.as_deref(), Some(" update"));
        assert_eq!(plan.first_message.as_deref(), Some("hello"));
        assert_eq!(plan.env, [("KEPT".to_string(), "1".to_string())]);
        assert!(plan.notice.is_none());
        assert!(plan.private_server.is_none());
    }

    /// Every registered provider's behavior is registered under the descriptor of its own agent.
    #[test]
    fn every_registered_provider_answers_with_its_own_descriptor() {
        for agent in crate::protocol::AgentId::ALL {
            let provider = super::provider(agent);
            assert!(std::ptr::eq(provider.descriptor(), agent.descriptor()));
        }
    }

    /// A provider whose store recognises no record (`RecordStore::recognises_records`) names no
    /// share of a context window, like the store of a provider without records (`NoRecords`); one
    /// that recognises its records may or may not, as its own tests pin.
    #[test]
    fn a_store_that_recognises_no_records_names_no_context_share() {
        use crate::records::RecordStore;
        assert_eq!(crate::records::NoRecords.used_percent(1_000, 1_000), None);
        for agent in crate::protocol::AgentId::ALL {
            let records = super::provider(agent).records();
            if !records.recognises_records() {
                assert_eq!(
                    records.used_percent(1_000_000, 1_000_000),
                    None,
                    "{agent:?}"
                );
            }
        }
    }

    /// A provider reads a compatibility source only through a switch of its descriptor that names
    /// one: with none on, or none declared (the test-only provider declares none), it reads none.
    #[test]
    fn a_compatibility_source_is_read_only_through_a_switch_naming_one() {
        use crate::providers::{ProviderSettings, SettingValue};
        for agent in crate::protocol::AgentId::ALL {
            let none = ProviderSettings::default();
            assert!(
                super::compatibility_sources_of(agent, &none).is_empty(),
                "{agent:?}"
            );
            let all_on = ProviderSettings::new(
                agent
                    .descriptor()
                    .settings
                    .iter()
                    .map(|setting| (setting.id.to_string(), Some(SettingValue::Switch(true)))),
            );
            let declares = agent
                .descriptor()
                .settings
                .iter()
                .any(|setting| setting.compatibility_with.is_some());
            assert_eq!(
                !super::compatibility_sources_of(agent, &all_on).is_empty(),
                declares,
                "{agent:?}"
            );
        }
        let test = crate::protocol::AgentId::TEST;
        assert!(!test.descriptor().compatibility_source);
        assert!(super::provider(test).compatibility_source().is_none());
    }

    /// A provider with only a launch plan and a sign-in reading launches with nothing of the
    /// optional kinds: no private server, no carried trust, no work after its exit, no notice, no
    /// status line and no hook script.
    #[test]
    fn the_test_provider_launches_without_any_optional_part() {
        let fixture = spec_fixture();
        let test = super::provider(crate::protocol::AgentId::TEST);
        let plan = test.plan(&fixture.spec()).expect("a plan");
        assert!(plan.args.is_empty() && plan.env.is_empty());
        assert!(plan.private_server.is_none());
        assert!(plan.carried_trust.is_none());
        assert!(plan.after_exit.is_none());
        assert!(plan.notice.is_none());
        assert!(!plan.resolves_approvals_itself);
        assert!(test.status_line().is_none());
        let accounts = test.accounts().expect("accounts that only read a sign-in");
        assert!(accounts.quota_probe().is_none() && accounts.login().is_none());
        assert!(accounts.kick_command().is_none() && accounts.shared_items().is_empty());
        assert!(!test.has_status_integration());
        assert!(test
            .refuse_unlaunchable_account(Some(Path::new("/nowhere")))
            .is_ok());
        assert_eq!(test.installed_version("octoboard-test-agent"), None);
        assert_eq!(
            test.account_version("octoboard-test-agent", Path::new("/h")),
            None
        );
        assert_eq!(test.run_helper("title", &[]), None);
        assert_eq!(
            test.task_title("  a title ", &[]).as_deref(),
            Some("a title")
        );
        assert_eq!(test.task_title("   ", &[]), None);
    }

    /// A launch has the status integration its provider has, for every registered provider and
    /// the launch the fixture plans: a provider answers otherwise only for a launch it found
    /// without (the test-only provider, when a test has it say so).
    #[test]
    fn a_launch_has_its_providers_status_integration_unless_the_provider_says_otherwise() {
        let fixture = spec_fixture();
        let plan = super::LaunchPlan::default();
        for (agent, provider) in super::PROVIDERS.iter() {
            // The plan the provider makes of the fixture, at the version its launch features are
            // exercised at: a provider may read from its plan whether the launch carries what its
            // integration rests on. The fixture's home is an empty scratch directory, and the
            // agent's own configuration-directory variable, as its layout names it, the default
            // directory inside that home, so that no agent configuration of this machine's own is
            // read.
            let mut versioned = spec_fixture();
            versioned.agent_version = provider.launch_fixture_version();
            let home = versioned.scratch.join("home");
            std::fs::create_dir_all(&home).expect("home");
            versioned
                .shell_env
                .insert("HOME".to_string(), home.to_string_lossy().into_owned());
            let layout = agent.descriptor().layout;
            if let Some((variable, value)) =
                layout.config_dir_export(&home.join(layout.default_dir))
            {
                versioned
                    .shell_env
                    .insert(variable.to_string(), value.to_string_lossy().into_owned());
            }
            let planned = provider
                .plan(&versioned.spec())
                .unwrap_or_else(|err| panic!("{agent:?}: {err:#}"));
            assert_eq!(
                provider.launch_has_status_integration(&versioned.spec(), &planned),
                provider.has_status_integration(),
                "{agent:?}"
            );
        }
        let test = super::provider(crate::protocol::AgentId::TEST);
        let _integration = crate::test_support::test_provider::declaring_reported_signals(
            crate::session::ReportedSignals::NONE,
        );
        assert!(test.launch_has_status_integration(&fixture.spec(), &plan));
        let _without =
            crate::test_support::test_provider::declaring_launch_without_status_integration();
        assert!(test.has_status_integration());
        assert!(!test.launch_has_status_integration(&fixture.spec(), &plan));
    }

    /// A launch's cancel drops held messages as its provider's reader declares, for every
    /// registered provider and the launch the fixture plans: a provider answers otherwise only for
    /// a launch it found without the reports the declaration relies on (the test-only provider,
    /// when a test has its launch go without its status integration).
    #[test]
    fn a_launch_drops_held_messages_as_its_reader_declares_unless_the_provider_says_otherwise() {
        static DROPPING: Dropping = Dropping;
        struct Dropping;
        impl crate::session::screen::ScreenReader for Dropping {
            fn cancel_drops_held_messages(&self) -> bool {
                true
            }
        }
        let fixture = spec_fixture();
        let plan = super::LaunchPlan::default();
        for (agent, provider) in super::PROVIDERS.iter() {
            assert_eq!(
                provider.launch_cancel_drops_held_messages(&fixture.spec(), &plan),
                provider.screen().cancel_drops_held_messages(),
                "{agent:?}"
            );
        }
        let test = super::provider(crate::protocol::AgentId::TEST);
        let _reader = crate::test_support::test_provider::declaring_screen(&DROPPING);
        assert!(test.launch_cancel_drops_held_messages(&fixture.spec(), &plan));
        let _without =
            crate::test_support::test_provider::declaring_launch_without_status_integration();
        assert!(test.screen().cancel_drops_held_messages());
        assert!(!test.launch_cancel_drops_held_messages(&fixture.spec(), &plan));
    }

    /// The provider can add notices and hold messages while tools are listed.
    #[test]
    fn a_launch_tells_and_waits_for_nothing_more_unless_its_provider_says_so() {
        use std::time::Duration;

        use crate::protocol::{AgentId, Notice};
        let fixture = spec_fixture();
        let plan = super::LaunchPlan::default();
        let test = super::provider(AgentId::TEST);
        assert!(test
            .further_launch_notices(&fixture.spec(), &plan)
            .is_empty());
        assert_eq!(test.awaits_tool_listing(&fixture.spec(), &plan), None);
        let _wait =
            crate::test_support::test_provider::declaring_tool_listing_wait(Duration::from_secs(7));
        let _notices = crate::test_support::test_provider::declaring_further_launch_notices(|| {
            vec![
                Notice::new(crate::protocol::notice_code::DRAFT_DISCARDED, "one", &[]),
                Notice::new(
                    crate::protocol::notice_code::MESSAGE_WAITS_ON_INPUT,
                    "two",
                    &[],
                ),
            ]
        });
        assert_eq!(
            test.awaits_tool_listing(&fixture.spec(), &plan),
            Some(Duration::from_secs(7))
        );
        assert_eq!(test.further_launch_notices(&fixture.spec(), &plan).len(), 2);
    }

    /// The two registries list the same providers in the same order.
    #[test]
    fn the_descriptor_and_behavior_registries_agree() {
        let behaviors: Vec<_> = super::PROVIDERS.iter().map(|(agent, _)| *agent).collect();
        assert_eq!(behaviors, crate::protocol::AgentId::ALL);
        let descriptors: Vec<_> = crate::providers::descriptors().map(|d| d.id).collect();
        let ids: Vec<_> = crate::protocol::AgentId::ALL
            .iter()
            .map(|a| a.wire_name())
            .collect();
        assert_eq!(descriptors, ids);
    }

    /// The child starts its catalogue from its own arguments, so a worker has to say so there, and
    /// a coordinator, with a hub parent or without a parent, must not; after launch it follows
    /// the daemon's answers.
    #[test]
    fn the_mcp_child_is_told_whether_the_session_is_a_worker() {
        let mut fixture = spec_fixture();
        let (_, owned) = super::mcp_server_command(&fixture.spec());
        assert!(owned.contains(&"--worker".to_string()));
        // The child reads the key it authenticates to the daemon with from a file, and is never
        // given the key itself.
        let at = owned
            .iter()
            .position(|arg| arg == "--key-file")
            .expect("--key-file");
        assert_eq!(Path::new(&owned[at + 1]), fixture.key_file);
        assert!(!owned
            .iter()
            .any(|arg| arg == "--key" || arg.contains("feedface")));
        fixture.owner = Some(Owner::HubOfCoordinator);
        let (_, coordinator) = super::mcp_server_command(&fixture.spec());
        assert!(!coordinator.contains(&"--worker".to_string()));
        fixture.owner = None;
        let (_, independent) = super::mcp_server_command(&fixture.spec());
        assert!(!independent.contains(&"--worker".to_string()));
    }

    /// Arguments can be listed by every user of the machine, so no provider's plan holds the key,
    /// whatever the helpers it configures are given in its place.
    #[test]
    fn no_providers_arguments_hold_the_key() {
        for agent in crate::protocol::AgentId::ALL {
            let mut fixture = spec_fixture();
            let provider = super::provider(agent);
            fixture.agent_version = provider.launch_fixture_version();
            let home = fixture.scratch.join("home");
            std::fs::create_dir_all(&home).expect("home");
            for variable in ["HOME", "CODEX_HOME"] {
                fixture
                    .shell_env
                    .insert(variable.to_string(), home.to_string_lossy().into_owned());
            }
            let plan = provider.plan(&fixture.spec()).expect("a plan");
            for arg in &plan.args {
                assert!(
                    arg != "--key" && !arg.contains("feedface"),
                    "{agent:?}: {arg}"
                );
            }
        }
    }

    /// A launch fixture for `agent`'s plan whose home, and the default account's directory its
    /// layout exports, are scratch directories, so that no plan reads the user's own.
    pub(crate) fn fixture_with_home(agent: crate::protocol::AgentId) -> SpecFixture {
        let mut fixture = spec_fixture();
        fixture.agent_version = super::provider(agent).launch_fixture_version();
        let home = fixture.scratch.join("home");
        let layout = agent.descriptor().layout;
        let config = home.join(
            layout
                .required_dir_name()
                .unwrap_or(std::ffi::OsStr::new("agent-config")),
        );
        std::fs::create_dir_all(&config).expect("home");
        fixture
            .shell_env
            .insert("HOME".to_string(), home.to_string_lossy().into_owned());
        if let Some((variable, value)) = layout.config_dir_export(&config) {
            fixture
                .shell_env
                .insert(variable.to_string(), value.to_string_lossy().into_owned());
        }
        fixture
    }

    /// Whether `needle` is anywhere a plan puts what it gives the agent: its arguments, its
    /// environment, or a file it wrote under the fixture's scratch directory (where its home is).
    /// Backslashes are left out of the comparison: a Windows path has its own doubled wherever it
    /// is written as a JSON or TOML string.
    fn plan_gives(plan: &super::LaunchPlan, scratch: &Path, needle: &str) -> bool {
        fn holds(text: &str, needle: &str) -> bool {
            text.replace('\\', "").contains(needle)
        }
        fn in_files(dir: &Path, needle: &str) -> bool {
            let Ok(entries) = std::fs::read_dir(dir) else {
                return false;
            };
            entries.filter_map(Result::ok).any(|entry| {
                let path = entry.path();
                match std::fs::symlink_metadata(&path) {
                    Ok(meta) if meta.is_dir() => in_files(&path, needle),
                    Ok(meta) if meta.is_file() => std::fs::read(&path)
                        .is_ok_and(|bytes| holds(&String::from_utf8_lossy(&bytes), needle)),
                    _ => false,
                }
            })
        }
        let needle = &needle.replace('\\', "");
        plan.args.iter().any(|arg| holds(arg, needle))
            || plan.env.iter().any(|(_, value)| holds(value, needle))
            || in_files(scratch, needle)
    }

    /// Whether a link under `dir` leads to `target`.
    fn links_to(dir: &Path, target: &Path) -> bool {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return false;
        };
        entries.filter_map(Result::ok).any(|entry| {
            let path = entry.path();
            match std::fs::symlink_metadata(&path) {
                Ok(meta) if meta.file_type().is_symlink() => {
                    crate::hostfs::is_same_path(&path, target)
                }
                Ok(meta) if meta.is_dir() => links_to(&path, target),
                _ => false,
            }
        })
    }

    /// Every registered provider takes skills, plugins and plugin MCP servers as its descriptor
    /// declares, given what generic code hands it (`LaunchExtensions::for_provider`): a session of
    /// a provider that takes skills through the fallback has the skill index in its role
    /// description, a hub session as well as a project session, and one that takes them
    /// natively is given the skill's directory instead; one that loads plugins whole is given the
    /// plugin, and otherwise the plugin's MCP servers are in the MCP configuration its launch
    /// injects.
    #[test]
    fn every_providers_launch_gives_the_skills_plugins_and_servers_it_declares() {
        use crate::providers::ExtensionDelivery;
        let library = crate::test_support::ScratchDir::new("adapter-extensions-every-provider");
        let skill_dir = library.join("probe-skill");
        std::fs::create_dir_all(&skill_dir).unwrap();
        std::fs::write(
            skill_dir.join("SKILL.md"),
            "---\nname: probe-skill\ndescription: Probes the launch.\n---\n",
        )
        .unwrap();
        let plugin_dir = library.join("probe-plugin");
        std::fs::create_dir_all(plugin_dir.join(".claude-plugin")).unwrap();
        std::fs::write(
            plugin_dir.join(".claude-plugin/plugin.json"),
            r#"{"name": "probe-plugin"}"#,
        )
        .unwrap();
        let skill_file = skill_dir.join("SKILL.md");
        let gathered = crate::extensions::launch::LaunchExtensions {
            agent_plugins: Vec::new(),
            command_plugins: Vec::new(),
            skills: vec![crate::extensions::launch::LaunchSkill {
                plugin: None,
                name: "probe-skill".to_string(),
                description: Some("Probes the launch.".to_string()),
                dir: skill_dir.clone(),
            }],
            plugins: vec![crate::extensions::launch::LaunchPlugin {
                name: "probe-plugin".to_string(),
                plugin_name: "probe-plugin".to_string(),
                dir: plugin_dir.clone(),
                omitted_skills: Vec::new(),
                omitted_servers: Vec::new(),
                configured: Default::default(),
                mcp_servers: Default::default(),
            }],
            mcp_servers: std::collections::BTreeMap::from([(
                "plugin-probe".to_string(),
                serde_json::json!({"type": "stdio", "command": "probe-server-command", "args": ["--probe"]}),
            )]),
            connectors: std::collections::BTreeMap::from([(
                "connector-probe".to_string(),
                crate::protocol::ConnectorServer::Local {
                    command: "probe-connector-command".to_string(),
                    args: Vec::new(),
                    env: std::collections::BTreeMap::new(),
                    cwd: None,
                },
            )]),
            connector_secrets: Default::default(),
            connector_ids: Default::default(),
            plugin_servers: Default::default(),
        };
        let mut checked = 0;
        for (agent, provider) in super::PROVIDERS.iter() {
            let support = agent.descriptor().capabilities.extensions;
            let (extensions, index) = gathered
                .clone()
                .for_provider(support, agent.descriptor().capabilities.connector_cwd);
            for kind in [
                crate::protocol::SessionKind::Project,
                crate::protocol::SessionKind::Hub,
            ] {
                let mut fixture = fixture_with_home(*agent);
                fixture.kind = kind;
                fixture.skill_index = index.clone();
                fixture.extensions = extensions.clone();
                let plan = provider
                    .plan(&fixture.spec())
                    .unwrap_or_else(|err| panic!("{agent:?}: {err:#}"));
                let indexed =
                    plan_gives(&plan, &fixture.scratch, &skill_file.display().to_string());
                match support.skills {
                    ExtensionDelivery::Fallback => {
                        assert!(indexed, "{agent:?} {kind:?}: the skill index");
                    }
                    // A provider taking skills natively may still index them itself for an
                    // agent version that has no way in (OpenCode 2).
                    ExtensionDelivery::Native => assert!(
                        indexed
                            || plan_gives(
                                &plan,
                                &fixture.scratch,
                                &skill_dir.display().to_string()
                            )
                            || links_to(&fixture.scratch, &skill_dir),
                        "{agent:?} {kind:?}: the skill's directory"
                    ),
                    ExtensionDelivery::Unsupported => {
                        assert!(!indexed, "{agent:?} {kind:?}: no skill index");
                    }
                }
                let plugin_given = plan_gives(&plan, &fixture.scratch, "probe-plugin")
                    || links_to(&fixture.scratch, &plugin_dir);
                assert_eq!(
                    plugin_given,
                    support.plugins == ExtensionDelivery::Native,
                    "{agent:?} {kind:?}: the plugin"
                );
                let server_given = plan_gives(&plan, &fixture.scratch, "probe-server-command")
                    && plan_gives(&plan, &fixture.scratch, "plugin-probe");
                assert_eq!(
                    server_given,
                    support.plugin_mcp_servers != ExtensionDelivery::Unsupported
                        && support.plugins != ExtensionDelivery::Native,
                    "{agent:?} {kind:?}: the plugin's MCP server beside the plugin"
                );
                // A connector reaches every provider that takes MCP servers at all.
                let connector_given =
                    plan_gives(&plan, &fixture.scratch, "probe-connector-command")
                        && plan_gives(&plan, &fixture.scratch, "connector-probe");
                assert_eq!(
                    connector_given,
                    support.plugin_mcp_servers != ExtensionDelivery::Unsupported,
                    "{agent:?} {kind:?}: the connector"
                );
                checked += usize::from(indexed || plugin_given);
            }
        }
        assert!(checked > 0, "no provider was shown to take any");
    }

    /// The plan `agent`'s provider makes of a new session given `task`, with a role text as long
    /// as a launch makes it: every owner tried, under the development rule, with the sections on
    /// asking and on the user's language, and the memory index filled to its limit; the plan whose
    /// arguments are the longest is kept.
    pub(crate) fn plan_with_the_longest_role(
        agent: crate::protocol::AgentId,
        task: &str,
    ) -> super::LaunchPlan {
        let memory: Vec<crate::protocol::MemoryIndexEntry> = (0..200)
            .map(|at| crate::protocol::MemoryIndexEntry {
                id: format!("memory-{at:04}"),
                summary: "s".repeat(200),
                local: true,
                created_at: 0,
                updated_at: 0,
                updated_by: crate::protocol::MemoryWriter::User,
                creator_session_id: None,
                version: 1,
            })
            .collect();
        // The skill index filled past its limit too.
        let skills: Vec<crate::extensions::launch::LaunchSkill> = (0..200)
            .map(|at| crate::extensions::launch::LaunchSkill {
                plugin: None,
                name: format!("skill-{at:04}"),
                description: Some("s".repeat(400)),
                dir: PathBuf::from(format!("/library/skill-{at:04}")),
            })
            .collect();
        let owners = [
            None,
            Some(Owner::Hub),
            Some(Owner::HubOfCoordinator),
            Some(Owner::Project {
                session_id: "0".repeat(36),
            }),
        ];
        let mut fixture = fixture_with_home(agent);
        fixture.ask_questions_as_choices = true;
        fixture.user_language = Some("ja".to_string());
        owners
            .into_iter()
            .map(|owner| {
                fixture.owner = owner;
                let mut spec = fixture.spec();
                spec.task = Some(task);
                spec.memory = &memory;
                spec.memory_enabled = true;
                spec.skill_index = &skills;
                super::provider(agent)
                    .plan(&spec)
                    .unwrap_or_else(|err| panic!("{agent:?}: {err:#}"))
            })
            .max_by_key(|plan| crate::platform::term::argument_length(&plan.args))
            .expect("a plan")
    }

    /// The first task of a scheduled task's session with the longest script result it can be
    /// handed after a long prompt, every character of both `filler`.
    pub(crate) fn the_longest_script_result(filler: char) -> String {
        use crate::protocol::{ScriptEnd, ScriptOutcome, SCRIPT_OUTPUT_TAIL_BYTES};
        let tail = filler.to_string().repeat(SCRIPT_OUTPUT_TAIL_BYTES);
        let result = ScriptOutcome {
            end: ScriptEnd::Exited { code: Some(1) },
            stdout_tail: tail.clone(),
            stderr_tail: tail,
            stdout_cut: true,
            stderr_cut: true,
            condition_held: true,
        };
        crate::messaging::script_result::prompt_with_result(
            &filler.to_string().repeat(2_000),
            &result,
        )
    }

    /// Whether `plan` gives `task` at most once. A task on the command line must leave the entire
    /// argument list within the budget for adding a task there.
    fn gives_task_within_the_command_line(
        agent: crate::protocol::AgentId,
        plan: &super::LaunchPlan,
        task: &str,
    ) -> bool {
        let on_command_line = plan.args.iter().any(|arg| arg.contains(task));
        let as_message = plan.first_message.as_deref() == Some(task);
        assert!(
            (cfg!(windows) && !on_command_line) || super::fits_command_line(&plan.args),
            "{agent:?}: {} > {}",
            crate::platform::term::argument_length(&plan.args),
            crate::platform::proc::ARGUMENT_BYTES
        );
        assert!(!(on_command_line && as_message), "{agent:?}: given twice");
        on_command_line || as_message
    }

    /// The plan and the bare plan of `agent`'s new session given `task`.
    fn plans_given(agent: crate::protocol::AgentId, task: &str) -> [super::LaunchPlan; 2] {
        let fixture = fixture_with_home(agent);
        let mut spec = fixture.spec();
        spec.task = Some(task);
        let provider = super::provider(agent);
        let plan = provider
            .plan(&spec)
            .unwrap_or_else(|err| panic!("{agent:?}: {err:#}"));
        [plan, provider.bare_plan(&spec).into_launch_plan()]
    }

    /// A first task goes after the arguments where the whole fits the command line, and is
    /// answered as the first message, the arguments left as they were, where it does not. No task
    /// arguments is no task.
    #[test]
    fn a_first_task_goes_on_the_command_line_only_where_it_fits() {
        let budget = crate::platform::proc::ARGUMENT_BYTES;
        let base = vec!["--role".to_string(), "r".repeat(budget / 2)];
        let fixture = spec_fixture();
        let spec = fixture.spec();

        let mut args = base.clone();
        let fits = super::place_first_task(
            &spec,
            &mut args,
            vec!["--".into(), "do it".into()],
            Some("do it"),
        );
        assert_eq!(fits, None);
        assert_eq!(args[2..], ["--", "do it"]);

        let long = "t".repeat(budget / 2);
        let mut args = base.clone();
        let moved = super::place_first_task(
            &spec,
            &mut args,
            vec!["--".into(), long.clone()],
            Some(&long),
        );
        assert_eq!(moved.as_deref(), Some(long.as_str()));
        assert_eq!(args, base);

        let mut args = base.clone();
        assert_eq!(
            super::place_first_task(&spec, &mut args, Vec::new(), None),
            None
        );
        assert_eq!(args, base);
    }

    /// Placing a first task for a launch that starts a script shim leaves the arguments as they
    /// were and answers the task whole, however short or long; no task arguments, or no task, is
    /// still no task.
    #[test]
    fn placing_a_first_task_for_a_script_shim_leaves_the_arguments_alone() {
        let fixture = spec_fixture();
        let mut spec = fixture.spec();
        spec.script_launcher = true;
        let base = vec!["--role".to_string(), "r".to_string()];
        let long = "t".repeat(crate::platform::proc::ARGUMENT_BYTES * 2);
        for task in ["do it", "first line\nsecond line", long.as_str()] {
            let mut args = base.clone();
            let placed = super::place_first_task(
                &spec,
                &mut args,
                vec!["--".into(), task.to_string()],
                Some(task),
            );
            assert_eq!(placed.as_deref(), Some(task));
            assert_eq!(args, base);
        }

        let mut args = base.clone();
        assert_eq!(
            super::place_first_task(&spec, &mut args, Vec::new(), Some("do it")),
            None
        );
        assert_eq!(args, base);
        assert_eq!(
            super::place_first_task(&spec, &mut args, vec!["--".into(), "x".into()], None),
            None
        );
        assert_eq!(args, base);
    }

    /// A launch that starts a script shim never takes a first task on its command line, however
    /// short: every provider's plan that gives a task, and every bare plan, gives it whole as the
    /// session's first message, a multi-line one and one past `cmd`'s 8191 characters alike, and
    /// leaves no part of it in the arguments. Every bare plan gives a new session's task, which a
    /// bare launch through a script shim relies on.
    #[test]
    fn a_first_task_through_a_script_shim_is_the_first_message() {
        let long = format!("first line\n{}", "x".repeat(8_191));
        for agent in crate::protocol::AgentId::ALL {
            let short = "write the tests";
            let [plan_gives, bare_gives] = plans_given(agent, short)
                .map(|plan| gives_task_within_the_command_line(agent, &plan, short));
            assert!(bare_gives, "{agent:?}: the bare plan gives no task");
            for task in ["do it", "first line\nsecond line", long.as_str()] {
                let fixture = fixture_with_home(agent);
                let mut spec = fixture.spec();
                spec.task = Some(task);
                spec.script_launcher = true;
                let provider = super::provider(agent);
                let plans = [
                    provider
                        .plan(&spec)
                        .unwrap_or_else(|err| panic!("{agent:?}: {err:#}")),
                    provider.bare_plan(&spec).into_launch_plan(),
                ];
                for (plan, gives) in plans.iter().zip([plan_gives, bare_gives]) {
                    assert!(
                        !plan
                            .args
                            .iter()
                            .any(|arg| arg.contains("do it") || arg.contains("first line")),
                        "{agent:?}: {:?}",
                        plan.args
                    );
                    if gives {
                        assert_eq!(plan.first_message.as_deref(), Some(task), "{agent:?}");
                    }
                }
            }
        }
    }

    /// Every provider's plan and bare plan keep within the host's command line however long a new
    /// session's first task is, and one that gives a short task gives one as long as the whole
    /// budget too, of the character a Windows command line quotes at twice its length: as the
    /// session's first message, the command line having no room for it.
    #[test]
    fn every_providers_first_task_of_any_length_keeps_within_the_command_line() {
        let long = "\"".repeat(crate::platform::proc::ARGUMENT_BYTES);
        for agent in crate::protocol::AgentId::ALL {
            let short_plans = plans_given(agent, "write the tests");
            let long_plans = plans_given(agent, &long);
            for (short_plan, long_plan) in short_plans.iter().zip(&long_plans) {
                let gives_short =
                    gives_task_within_the_command_line(agent, short_plan, "write the tests");
                assert_eq!(
                    gives_task_within_the_command_line(agent, long_plan, &long),
                    gives_short,
                    "{agent:?}"
                );
                if gives_short {
                    assert_eq!(
                        long_plan.first_message.as_deref(),
                        Some(long.as_str()),
                        "{agent:?}"
                    );
                }
            }
        }
    }

    /// The longest script result a scheduled task hands its session, beside the longest role text
    /// a provider passes on its command line too, keeps every provider's launch within the host's
    /// command line, every character a `"` included, and is given wherever a short task is: on the
    /// command line where it fits, else as the session's first message. On Windows the command
    /// line the terminal starts the agent with holds it within the 32767 UTF-16 units a command
    /// line takes, its terminating NUL included.
    #[test]
    fn every_providers_plan_with_the_longest_role_and_script_result_fits_the_command_line() {
        for filler in ['x', '"'] {
            let task = the_longest_script_result(filler);
            for agent in crate::protocol::AgentId::ALL {
                let [short_plan, _] = plans_given(agent, "write the tests");
                let gives_short =
                    gives_task_within_the_command_line(agent, &short_plan, "write the tests");
                let plan = plan_with_the_longest_role(agent, &task);
                assert_eq!(
                    gives_task_within_the_command_line(agent, &plan, &task),
                    gives_short,
                    "{agent:?} {filler:?}"
                );
                #[cfg(windows)]
                {
                    let mut command = crate::platform::term::Command::new(Path::new(
                        r"C:\Users\octoboard-test\AppData\Local\Programs\agent\bin\agent.exe",
                    ));
                    command.args(&plan.args);
                    let line = crate::platform::term::process_parameters(&command)
                        .expect("a command line")
                        .line;
                    assert!(line.len() <= 32_767, "{agent:?} {filler:?}: {}", line.len());
                }
            }
        }
    }

    #[test]
    fn a_version_is_the_first_word_of_the_output_that_is_one() {
        for (text, version) in [
            ("2.1.318 (Claude Code)\n", Some((2, 1, 318))),
            ("codex-cli 0.166.0\r\n", Some((0, 166, 0))),
            ("grok v1.2.3", Some((1, 2, 3))),
            ("tool 1.2 beta", None),
            ("", None),
        ] {
            assert_eq!(super::version_from_output(text), version, "{text:?}");
        }
    }

    /// A provider that does not override `before_launch` (the test provider) runs nothing before a
    /// launch, even given a resume of a high version.
    #[test]
    fn the_default_before_launch_runs_nothing() {
        let fixture = spec_fixture();
        let dir = crate::test_support::ScratchDir::new("adapter-before-launch");
        let environment = crate::test_support::fake_agent(
            &dir,
            "agent",
            &format!("echo ran >> '{}'", dir.join("ran").display()),
        );
        let binary = crate::platform::shell::resolve_binary("agent", &environment).expect("fake");
        let mut spec = fixture.spec();
        spec.resume_agent_session_id = Some("conversation");
        spec.agent_version = Some((9, 9, 9));
        super::provider(crate::protocol::AgentId::TEST).before_launch(&spec, &binary, &environment);
        assert!(!dir.join("ran").exists(), "the CLI ran");
    }

    /// A pinned account's directory is exported under the layout's variable, and the default
    /// account exports nothing, so the shell snapshot's own value stands.
    #[test]
    fn a_pinned_directory_is_exported_and_the_default_account_exports_nothing() {
        let test = crate::protocol::AgentId::TEST;
        let mut fixture = spec_fixture();
        assert_eq!(
            super::pinned_config_dir_export(&fixture.spec(), test).expect("the default account"),
            None
        );

        let pinned = fixture.scratch.join("account");
        std::fs::create_dir_all(&pinned).expect("the account's directory");
        fixture.config_dir = Some(pinned.clone());
        let var = test.descriptor().layout.config_dir_var.to_string();
        let exported = Some((var, pinned.to_string_lossy().into_owned()));
        assert_eq!(
            super::pinned_config_dir_export(&fixture.spec(), test).expect("a pinned account"),
            exported
        );
        // Resuming a conversation in a directory that is there exports the same.
        let mut spec = fixture.spec();
        spec.resume_agent_session_id = Some("conversation");
        assert_eq!(
            super::pinned_config_dir_export(&spec, test).expect("a resume"),
            exported
        );
    }

    /// Where the layout's variable names the directory's parent, the parent is what is exported,
    /// and a directory the variable cannot name refuses the launch instead of exporting another.
    #[test]
    fn a_layout_that_names_the_parent_exports_the_parent_or_refuses() {
        let test = crate::protocol::AgentId::TEST;
        let _parent = crate::providers::test_provider::config_dir_naming_parent();
        let layout = test.descriptor().layout;
        let mut fixture = spec_fixture();

        let named = fixture.scratch.join("home").join(layout.default_dir);
        std::fs::create_dir_all(&named).expect("the account's directory");
        fixture.config_dir = Some(named.clone());
        let home = fixture.scratch.join("home").to_string_lossy().into_owned();
        assert_eq!(
            super::pinned_config_dir_export(&fixture.spec(), test).expect("a pinned account"),
            Some((layout.config_dir_var.to_string(), home))
        );
        assert_eq!(
            Some(named.as_path()),
            super::pinned_config_dir_export(&fixture.spec(), test)
                .expect("a pinned account")
                .map(|(_, value)| layout.config_dir_of_export(Path::new(&value)))
                .as_deref()
        );

        let other = fixture.scratch.join("home").join("another-name");
        std::fs::create_dir_all(&other).expect("a directory of another name");
        fixture.config_dir = Some(other);
        let refused = super::pinned_config_dir_export(&fixture.spec(), test)
            .expect_err("a directory the variable cannot name");
        let message = refused.to_string();
        assert!(message.contains("another-name"), "{message}");
        assert!(message.contains(layout.default_dir), "{message}");
    }

    /// A pinned directory that has gone refuses resuming a conversation there, as
    /// `pinned_config_dir` does, and is exported for a launch with none to resume, which the agent
    /// creates it for.
    #[test]
    fn a_pinned_directory_that_has_gone_refuses_a_resume_and_is_exported_otherwise() {
        let test = crate::protocol::AgentId::TEST;
        let mut fixture = spec_fixture();
        let missing = fixture.scratch.join("missing");
        fixture.config_dir = Some(missing.clone());
        assert_eq!(
            super::pinned_config_dir_export(&fixture.spec(), test).expect("nothing to resume"),
            Some((
                test.descriptor().layout.config_dir_var.to_string(),
                missing.to_string_lossy().into_owned()
            ))
        );

        let mut spec = fixture.spec();
        spec.resume_agent_session_id = Some("conversation");
        let refused = super::pinned_config_dir_export(&spec, test).expect_err("the directory");
        let coded = refused
            .downcast_ref::<crate::protocol::CodedError>()
            .expect("a coded refusal");
        assert_eq!(
            coded.code,
            crate::protocol::error_code::CONFIG_DIR_UNREACHABLE
        );
        assert_eq!(coded.params["path"], missing.to_string_lossy());
    }

    /// The helper exports what the launch plans export: for every provider the helper exports the
    /// configuration-directory variable of a pinned account for, the plan sets that variable to
    /// the helper's value or leaves it to the launch, which exports the helper's value
    /// (`session::term::plan_launch`), never to anything else; and the helper exports nothing of
    /// the variable for the default account.
    #[test]
    fn the_export_helper_agrees_with_the_plans_that_write_the_block_out() {
        use crate::protocol::AgentId;
        for agent in AgentId::ALL {
            let var = agent.descriptor().layout.config_dir_var;
            let provider = super::provider(agent);
            let of_plan = |spec: &LaunchSpec<'_>| -> Vec<(String, String)> {
                // A plan that refuses the account's directory sets nothing.
                provider.plan(spec).map_or_else(
                    |_| Vec::new(),
                    |plan| {
                        plan.env
                            .into_iter()
                            .filter(|(name, _)| name == var)
                            .collect()
                    },
                )
            };
            let mut fixture = spec_fixture();
            fixture.agent_version = provider.launch_fixture_version();
            let default = super::pinned_config_dir_export(&fixture.spec(), agent).expect("default");
            assert_eq!(default, None, "{agent:?}");

            let pinned = fixture.scratch.join("account");
            std::fs::create_dir_all(&pinned).expect("the account's directory");
            fixture.config_dir = Some(pinned);
            // A directory the agent's variable cannot name is refused by the helper and the plan alike.
            let exported = super::pinned_config_dir_export(&fixture.spec(), agent)
                .ok()
                .flatten();
            let Some(exported) = exported else {
                continue;
            };
            let planned = of_plan(&fixture.spec());
            assert!(
                planned.is_empty() || planned == [exported.clone()],
                "{agent:?}: {planned:?} against {exported:?}"
            );
        }
    }
}
