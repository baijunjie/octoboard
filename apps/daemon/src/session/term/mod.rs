//! Launching an agent in a PTY, and writing messages into a running one.

mod image_path;
mod invisible;
mod tiers;

use tiers::recorded_conversation;
#[cfg(all(test, unix))]
pub(crate) use tiers::retried_plain;
pub(crate) use tiers::{plan_launch, PlannedLaunch};

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Context, Result};
use uuid::Uuid;

use crate::adapter::{self, AgentVersion, EarlyExit, LaunchSpec, LaunchTier};
use crate::env_shell;
use crate::extensions::outcome::GivenExtensions;
use crate::paths;
use crate::platform::shell::ResolvedBinary;
use crate::platform::term::{self as host_term, Input, PartialWrite};
use crate::protocol::{error_code, AgentId, CodedError, Notice, SessionKind, TerminalAppearance};
use crate::providers::ProviderSettings;
use crate::session::{self, LiveSession, NewSession};
use crate::session_git_hooks;
use crate::terminal::backend::{self, Helpers, Launching, LocalHelpers};
use crate::terminal::pty;

pub struct Launch {
    pub session: Arc<LiveSession>,
    /// The agent's own session id when the adapter could pre-allocate it. Codex cannot, and learns
    /// it from its first hook payload instead.
    pub agent_session_id: Option<String>,
    /// What the user has to be told about this launch, in the order to tell it: those its caller
    /// handed it (`LaunchRequest::notices`), those the provider's check of every launch found
    /// (`adapter::AgentProvider::check_launch`), the plan's notice (`adapter::LaunchPlan::notice`),
    /// then the provider's further ones (`adapter::AgentProvider::further_launch_notices`). Each
    /// is raised as it says: a standing one is kept on the session's record.
    pub notices: Vec<Notice>,
    /// When the launch's standing notices were raised, as its terminal's meta keeps them for a
    /// daemon that adopts it.
    pub notices_at: i64,
    /// The first task, to be queued as the session's first message; see
    /// `adapter::LaunchPlan::first_message`.
    pub first_message: Option<String>,
    /// The records directory the launch's environment selected instead of the account's, for the
    /// session to keep (`protocol::Session::record_roots`); `None` for none.
    pub record_root: Option<PathBuf>,
    /// The configuration behind the launch's library MCP servers, for later collision checks.
    pub server_override_check: Option<adapter::ServerOverrideCheck>,
    /// The login shell's environment the launch ran with, where it was captured (not a fallback
    /// for a failed capture): what the library's plugin servers' sign-ins are judged against.
    pub captured_environment: Option<HashMap<String, String>>,
}

impl Launch {
    /// The tier the launch was started at.
    pub fn tier(&self) -> LaunchTier {
        self.session.integration().tier
    }

    /// The version of the agent's CLI the launch started, where it could be told.
    pub fn agent_version(&self) -> Option<AgentVersion> {
        self.session.integration().agent_version
    }
}

/// What starts an agent process for a launch request: [`launch`] outside the tests, which cannot
/// start an agent. A launch one tier down after an early exit is started through one of these
/// (`crate::coordinator::launch::relaunch_after_early_exit`).
pub type Relauncher = Arc<dyn Fn(LaunchRequest) -> Result<Launch> + Send + Sync + 'static>;

/// One agent process to start. Owned rather than borrowed: launching snapshots the user's shell
/// environment and forks, so it runs on a blocking thread and the values have to travel to it.
pub struct LaunchRequest {
    pub session_id: String,
    pub agent: AgentId,
    pub kind: SessionKind,
    /// Who the session reports to, if anyone; see `LaunchSpec::owner`.
    pub owner: Option<crate::session_tools::Owner>,
    /// The project's effective git workflow settings; see `LaunchSpec::git_workflow`.
    pub git_workflow: Option<crate::protocol::GitWorkflowSettings>,
    /// See `LaunchSpec::ask_questions_as_choices`.
    pub ask_questions_as_choices: bool,
    /// See `LaunchSpec::user_language`.
    pub user_language: Option<String>,
    /// See `LaunchSpec::memory`.
    pub memory: Vec<crate::protocol::MemoryIndexEntry>,
    /// See `LaunchSpec::memory_enabled`.
    pub memory_enabled: bool,
    /// What the extension library gives the session, as its assignment rules resolve it, whatever
    /// its provider takes of it: the launch keeps what the provider declares it takes and moves
    /// skills it takes through the fallback into the skill index (see `LaunchSpec::extensions`).
    pub extensions: crate::extensions::launch::LaunchExtensions,
    pub cwd: PathBuf,
    /// Initial task, only on a fresh launch.
    pub task: Option<String>,
    /// Set when this relaunches an existing agent conversation rather than starting a new one.
    pub resume_agent_session_id: Option<String>,
    /// The configuration directory of the session's own agent that it is pinned to; see
    /// `protocol::Session::config_dir`.
    pub config_dir: Option<PathBuf>,
    /// See `LaunchSpec::settings`.
    pub settings: ProviderSettings,
    /// The default account's directory, fully resolved, when the session's account shares it;
    /// see `LaunchSpec::shared_default_dir`.
    pub shared_default_dir: Option<PathBuf>,
    /// See `LaunchSpec::run_homes`.
    pub run_homes: PathBuf,
    /// The model to launch with; see `LaunchSpec::model`.
    pub model: Option<String>,
    /// The reasoning effort to launch with; see `LaunchSpec::effort`.
    pub effort: Option<String>,
    /// See `LaunchSpec::terminal_appearance`.
    pub terminal_appearance: Option<TerminalAppearance>,
    /// What the launched terminal answers its program's colour queries with until a client reports
    /// a display, stamped as the launch begins, before its preparation (`crate::terminal::display`).
    pub display: crate::terminal::display::DisplaySeed,
    /// A shell environment already snapshotted for this launch, used as it is instead of taking
    /// another. Only a caller that has already resolved something from one passes it — a switch
    /// to the default account, which resolved that account's directory from it to copy the
    /// conversation there and must launch against the same value. It carries the fallback it
    /// took where the login shell's environment could not be read, which the launch tells.
    pub preresolved_shell_env: Option<env_shell::LaunchEnv>,
    /// The daemon's own port, which the launch's helpers call when the program runs in this
    /// process; a program run by a holder is given the holder's instead (see `backend::Helpers`).
    pub daemon_port: u16,
    /// The daemon's own key, which the launch's helpers carry; see `daemon_port`.
    pub daemon_key: String,
    /// The daemon's own executable, which the launch's helpers run; see `daemon_port`.
    pub self_exe: String,
    /// The installation's entry point, which a project session's git hook dispatchers start
    /// whoever runs the program; see `AppState::install_exe`.
    pub install_exe: String,
    pub mcp_token: String,
    /// The list the cross-project guard decides from, for a project session launched with the
    /// setting that keeps sessions to their own project on (`crate::cross_project_guard`).
    pub guard: Option<crate::cross_project_guard::GuardList>,
    /// What every process of this launch carries, whatever the agent and the session's kind; see
    /// `crate::processes::ledger`.
    pub process_tag: crate::processes::ledger::ProcessTag,
    /// What the caller already knows the user has to be told about this launch, from a reading
    /// made before it: told with the launch's own notices and, where standing, kept with them in
    /// the terminal's meta.
    pub notices: Vec<Notice>,
    /// The highest tier the launch may use ([`plan_launch`]): the enhanced one unless an earlier
    /// launch of the same request showed a higher one does not stay up.
    pub highest_tier: LaunchTier,
    /// How the launch of the tier above exited as it started, when this launch follows one
    /// (`docs/architecture.md`, "Terminal-first design decisions"): a reduced plan is given it.
    pub early_exit: Option<EarlyExit>,
    /// The lower tiers that stayed up after an early exit (`session::relaunch::LowerTiers`): a
    /// launch of a program and version found there starts at that tier.
    pub lower_tiers: Arc<session::relaunch::LowerTiers>,
    /// See `LaunchSpec::record_roots`.
    pub record_roots: Vec<PathBuf>,
}

/// What a launch prepared for its helpers before it is planned ([`prepare_helpers`]).
struct HelperFiles {
    /// The session's scratch directory, cleared and made anew.
    scratch: PathBuf,
    /// The key file, where it was written: what the git hook dispatchers carry, whatever the tier.
    written_key_file: Option<PathBuf>,
    /// Where the key file is, written or not.
    key_file: PathBuf,
    /// The hook script, or where it would be.
    hook_script: PathBuf,
    /// The program the launch starts: the one that carries the enhanced arguments, or the ordinary
    /// launcher where that one could not be found.
    program: ResolvedBinary,
    /// The first failure among them, which is the reason the launch is bare
    /// ([`plan_launch`]'s `prepared`).
    prepared: Result<()>,
}

/// Prepares what the launch of session `session_id` (its launch `launch_id`) gives its helpers:
/// its scratch directory cleared and made anew, the key file `helpers` carry written there (the
/// helpers are given this file rather than the key: arguments can be listed by every user of the
/// machine, and the file is the owner's alone from its first byte), the hook script where the
/// provider has one (`hook_script`), and the program to start, `launcher`, else the `ordinary`
/// one. Nothing here refuses the launch: each failure leaves the enhanced tier unavailable, and
/// the first is kept as the reason.
fn prepare_helpers(
    session_id: &str,
    launch_id: &str,
    hook_script: bool,
    helpers: &Helpers,
    launcher: Result<ResolvedBinary>,
    ordinary: &ResolvedBinary,
) -> HelperFiles {
    let mut prepared: Result<()> = Ok(());
    let mut fail = |err: anyhow::Error| {
        if prepared.is_ok() {
            prepared = Err(err);
        }
    };
    let scratch = paths::session_scratch(session_id);
    let scratch_made = (|| -> Result<()> {
        if let Err(err) = std::fs::remove_dir_all(&scratch) {
            if err.kind() != std::io::ErrorKind::NotFound {
                return Err(err).with_context(|| format!("clearing {}", scratch.display()));
            }
        }
        std::fs::create_dir_all(&scratch).with_context(|| format!("creating {}", scratch.display()))
    })();
    let written_key_file = match scratch_made.and_then(|()| {
        crate::key_file::write(&scratch, &helpers.key).context("writing the session's key file")
    }) {
        Ok(key_file) => Some(key_file),
        Err(err) => {
            fail(err);
            None
        }
    };
    let key_file = crate::key_file::path(&scratch);
    let hook_script = match &written_key_file {
        Some(key_file) if hook_script => match adapter::write_hook_script(
            &scratch,
            &helpers.exe,
            session_id,
            launch_id,
            helpers.port,
            key_file,
            None,
        ) {
            Ok(script) => script,
            Err(err) => {
                fail(err.context("writing the session's hook script"));
                adapter::hook_script_path(&scratch)
            }
        },
        _ => adapter::hook_script_path(&scratch),
    };
    let program = match launcher {
        Ok(program) => program,
        Err(err) => {
            fail(err);
            ordinary.clone()
        }
    };
    HelperFiles {
        scratch,
        written_key_file,
        key_file,
        hook_script,
        program,
        prepared,
    }
}

/// The environment an agent's process is launched with: the shell snapshot, then what the
/// provider's plan sets, what a project session's git reports with, the launch's process tag,
/// the terminal's `TERM` and what the plan's private server gave for its terminal, a later one
/// winning. All of it is set for this session alone, so it is laid through
/// `env_shell::session_environment`, which records it: a daemon started inside the session then
/// gets the snapshot's own values back instead of taking the session's for the user's.
/// `command_environment` is what the provider declares its CLI sets for the commands it runs
/// (`ProviderDescriptor::command_environment`), recorded beside it and not set.
fn launch_environment(
    shell_env: &HashMap<String, String>,
    plan_env: &[(String, String)],
    hooks_env: &[(String, String)],
    tag_env: &[(String, String)],
    server_env: &[(String, String)],
    command_environment: &[(&str, &str)],
) -> HashMap<String, String> {
    let term = [("TERM".to_string(), pty::TERM.to_string())];
    let overlay = [plan_env, hooks_env, tag_env, &term, server_env].concat();
    env_shell::session_environment_with(shell_env, &overlay, command_environment)
}

/// What a launch for the provider `descriptor` gives of `extensions`: what the provider declares it
/// takes, the skills it takes through the fallback moved into the skill index, and no plugin server
/// under the name of Octoboard's own, which the session's tools must keep. A plugin the agent loads
/// whole that has skills turned off is given as a copy without them, made in `scratch`.
fn extensions_for(
    extensions: crate::extensions::launch::LaunchExtensions,
    descriptor: &crate::providers::ProviderDescriptor,
    scratch: &std::path::Path,
) -> (
    crate::extensions::launch::LaunchExtensions,
    Vec<crate::extensions::launch::LaunchSkill>,
) {
    if !descriptor.capabilities.connector_cwd {
        for name in extensions.connectors_with_cwd() {
            tracing::warn!(connector = %name, "leaving out a connector with a working directory of its own: the agent cannot start a server in one");
        }
    }
    let (mut given, index) = extensions.for_provider(
        descriptor.capabilities.extensions,
        descriptor.capabilities.connector_cwd,
    );
    given
        .mcp_servers
        .remove(crate::session_tools::catalogue::SERVER_KEY);
    adapter::trim_plugins(&mut given, scratch);
    (given, index)
}

/// Starts one agent process. A resume assembles the full injection just as a fresh launch does,
/// because hooks and the MCP server are resolved from the launch arguments every time and a resume
/// that omits them silently produces a session nobody observes.
pub fn launch(request: LaunchRequest) -> Result<Launch> {
    let LaunchRequest {
        session_id,
        agent,
        kind,
        owner,
        git_workflow,
        ask_questions_as_choices,
        user_language,
        memory,
        memory_enabled,
        extensions,
        cwd,
        task,
        resume_agent_session_id,
        config_dir,
        settings,
        shared_default_dir,
        run_homes,
        model,
        effort,
        terminal_appearance,
        display,
        preresolved_shell_env,
        daemon_port,
        daemon_key,
        self_exe,
        install_exe,
        mcp_token,
        guard,
        process_tag,
        notices: caller_notices,
        highest_tier,
        early_exit,
        lower_tiers,
        record_roots,
    } = request;
    let session_id = session_id.as_str();
    let cwd = cwd.as_path();
    if crate::hostfs::require_directory(cwd).is_err() {
        // The terminal backend may fall back to the home directory for a cwd that does not exist,
        // which would silently start a write-capable agent in `$HOME`.
        return Err(CodedError::raised(
            error_code::DIRECTORY_UNREACHABLE,
            format!(
                "`{}` is not a directory the daemon can reach. A packaged application needs file \
                 access granted per volume, and the prompt may not have been answered yet.",
                cwd.display()
            ),
            &[("path", &cwd.to_string_lossy())],
        ));
    }

    // Never refused for want of a snapshot: a fallback environment is told with the launch.
    let env_shell::LaunchEnv {
        vars: shell_env,
        fallback: shell_fallback,
    } = preresolved_shell_env.unwrap_or_else(env_shell::launch_env);

    // What a plain terminal would also fail on: the CLI is not on `PATH`. On a fallback
    // environment the refusal says why the CLI may not have been found.
    let ordinary =
        env_shell::resolve_binary(agent.descriptor().binary, &shell_env).map_err(|err| {
            match &shell_fallback {
                Some(fallback) => fallback.explain_not_found(err),
                None => err,
            }
        })?;
    let adapter = adapter::provider(agent);
    let capabilities = adapter.descriptor().capabilities;
    // The program the enhanced arguments are given to: the native program in place of a launcher
    // the CLI should not be started through, or a command whose arguments pass where the ordinary
    // launcher's cannot. Either failing is a reason for the bare tier, which starts the ordinary
    // launcher; the version is read from the program the CLI runs as.
    let native = adapter.native_binary(&ordinary);
    let version_program = match &native {
        Ok(Some(native)) => native.clone(),
        _ => ordinary.clone(),
    };
    let launcher = native
        .map(|native| native.unwrap_or_else(|| ordinary.clone()))
        .and_then(|binary| adapter.terminal_binary(binary, &shell_env));

    // Asked for before anything names it: the holder that is to run the program issues the key its
    // helpers carry. Dropped unused if the launch fails before the program starts, which revokes
    // the key.
    let helpers = Helpers::issue(
        session_id,
        &mcp_token,
        process_tag.containment(),
        LocalHelpers {
            port: daemon_port,
            key: &daemon_key,
            exe: &self_exe,
        },
    )?;
    // What the launch prepares for its helpers belongs to the enhanced tier: a failure here
    // starts the agent bare.
    let HelperFiles {
        scratch,
        written_key_file,
        key_file,
        hook_script,
        program,
        prepared,
    } = prepare_helpers(
        session_id,
        process_tag.launch_id(),
        capabilities.hook_script,
        &helpers,
        launcher,
        &ordinary,
    );

    // The guard fails open: a list or script that cannot be written launches the session without
    // it, since the git layer of the same setting catches what the edit layer would have.
    let guard_files = guard.filter(|_| written_key_file.is_some()).and_then(|list| {
        let written = crate::cross_project_guard::write(&scratch, &list.with_launch(cwd, &shell_env))
            .and_then(|file| {
                let script = adapter::write_guard_script(&scratch, &install_exe, &file)
                    .context("writing the cross-project guard script")?;
                Ok((file, script))
            });
        match written {
            Ok(files) => Some(files),
            Err(err) => {
                tracing::warn!(session = %session_id, error = ?err, "cross-project guard: launching without it");
                None
            }
        }
    });

    let new_agent_session_id = Uuid::new_v4().to_string();
    // Read ahead of the plan because the agent's version, read from where the binary is
    // installed, decides how some adapters inject.
    let agent_version =
        adapter::version_of_program(agent, &version_program, config_dir.as_deref(), &shell_env);
    let (mut extensions, skill_index) = extensions_for(extensions, adapter.descriptor(), &scratch);
    // Settled here, not in `extensions_for`: a server Octoboard signs in to is given as the bridge,
    // which names the daemon's port, the key file and the launch's token.
    adapter::settle_plugins(
        &mut extensions,
        &adapter::launch_servers::Settling {
            self_exe: &helpers.exe,
            daemon_port: helpers.port,
            key_file: &key_file,
            mcp_token: &mcp_token,
            shell_env: &shell_env,
        },
        &scratch,
    );
    let spec = LaunchSpec {
        session_id,
        kind,
        owner,
        git_workflow,
        ask_questions_as_choices,
        user_language: user_language.as_deref(),
        new_agent_session_id: &new_agent_session_id,
        resume_agent_session_id: resume_agent_session_id.as_deref(),
        launch_id: process_tag.launch_id(),
        cwd,
        task: task.as_deref(),
        script_launcher: crate::platform::shell::is_script_launcher(&program),
        scratch: &scratch,
        hook_script: &hook_script,
        key_file: &key_file,
        shell_env: &shell_env,
        config_dir: config_dir.as_deref(),
        settings: &settings,
        compatibility_sources: adapter::compatibility_sources_of(agent, &settings),
        shared_default_dir: shared_default_dir.as_deref(),
        run_homes: &run_homes,
        model: model.as_deref(),
        effort: effort.as_deref(),
        terminal_appearance,
        // The version the session's account runs, which for some agents is the account's own.
        agent_version,
        self_exe: &helpers.exe,
        daemon_port: helpers.port,
        daemon_key: &helpers.key,
        mcp_token: &mcp_token,
        guard: guard_files
            .as_ref()
            .map(|(list, script)| adapter::GuardHook {
                exe: &install_exe,
                list,
                script,
            }),
        native_memory_off: adapter::turns_native_memory_off(adapter.descriptor(), memory_enabled),
        memory: &memory,
        memory_enabled,
        record_roots: &record_roots,
        extensions: &extensions,
        skill_index: &skill_index,
    };
    // A lower tier that stayed up for this program and version a moment ago is where the launch
    // starts, with the early exit it followed.
    let remembered_as = session::relaunch::LowerTierKey {
        agent,
        program: program.program.clone(),
        version: agent_version,
    };
    let (highest_tier, early_exit) = match lower_tiers.recalled(&remembered_as) {
        Some(recalled) if recalled.tier < highest_tier => {
            tracing::info!(
                session = %session_id,
                tier = ?recalled.tier,
                "starting the agent at the tier that stayed up after it last exited as it started"
            );
            (recalled.tier, early_exit.or(Some(recalled.exit)))
        }
        _ => (highest_tier, early_exit),
    };
    let PlannedLaunch {
        tier,
        mut plan,
        notice: tier_notice,
        checked: checked_notices,
    } = plan_launch(
        agent,
        adapter,
        &spec,
        &program,
        highest_tier,
        early_exit.as_ref(),
        prepared,
    )?;
    // Asked once, of the launch as planned, and kept with the terminal for a daemon that adopts
    // it; a bare launch takes those of a provider with no integration without asking.
    let crate::session::integration::LaunchAnswers {
        integration,
        native_stash,
        tool_listing_wait,
        extension_channel: declares_channel,
        further_notices,
    } = crate::session::integration::LaunchAnswers::of(adapter, tier, &spec, &plan);
    let binary = program;

    {
        let mut planned = shell_env.clone();
        planned.extend(plan.env.iter().cloned());
        adapter.before_launch(&spec, &binary, &planned);
    }
    // Set through the environment, which cannot make a CLI exit, so whatever the tier.
    // A project session that cannot be given its git hook dispatchers starts without them, and
    // its user is told why.
    let (hooks_env, hooks_notice) = match &written_key_file {
        Some(key_file) if kind == SessionKind::Project => match session_git_hooks::session_env(
            &shell_env,
            &install_exe,
            session_id,
            helpers.port,
            key_file,
        ) {
            Ok(env) => (env, None),
            Err(why) => (Vec::new(), Some(why.notice())),
        },
        // The key file the dispatchers' report needs could not be written.
        None if kind == SessionKind::Project => (
            Vec::new(),
            Some(session_git_hooks::Unavailable::Other.notice()),
        ),
        _ => (Vec::new(), None),
    };
    let mut tag_env = HashMap::new();
    process_tag.containment().prepare(&mut tag_env);
    let tag_env: Vec<(String, String)> = tag_env.into_iter().collect();
    let command_environment = adapter.descriptor().command_environment;
    let mut environment = launch_environment(
        &shell_env,
        &plan.env,
        &hooks_env,
        &tag_env,
        &[],
        command_environment,
    );
    // Where the plan's private server runs: none where the holder that is to run the terminal
    // runs no companions, and the launch is then the ordinary one.
    let host = helpers.server_host(
        process_tag.containment(),
        process_tag.instance_id(),
        process_tag.launch_id(),
    );
    let mut taken = None;
    let (args, transport, companion) = match (&plan.private_server, &host) {
        (Some(server), Some(host)) => {
            match server.start(&binary, &environment, cwd, &**host, process_tag.launch_id()) {
                Ok(started) => {
                    environment = launch_environment(
                        &shell_env,
                        &plan.env,
                        &hooks_env,
                        &tag_env,
                        &started.env,
                        command_environment,
                    );
                    taken = started.given;
                    (started.args, Some(started.transport), host.companion())
                }
                // The ordinary launch stands on its own: a server that does not come up costs the
                // session only the delivery that would have gone through it.
                Err(err) => {
                    tracing::warn!(
                        session = %session_id,
                        error = %format!("{err:#}"),
                        "the agent's own server could not be started; launching its terminal on its own"
                    );
                    host.end();
                    taken = server.learned();
                    (plan.args.clone(), None, false)
                }
            }
        }
        (Some(_), None) => {
            tracing::info!(
                session = %session_id,
                "the holder runs no companions; launching the agent's terminal without its own \
                 server"
            );
            (plan.args.clone(), None, false)
        }
        (None, _) => (plan.args.clone(), None, false),
    };
    let (transport, has_channel) =
        crate::session::channel::transport_of(transport, declares_channel);
    // It borrows the launch's credentials, which the spawn takes.
    drop(host);
    // Read from what the program is given, so it is the directory the agent itself writes to.
    let record_root = crate::records::locate::launch_record_root(agent, &environment, cwd);
    let mut cmd = host_term::Command::new(&binary.program);
    cmd.args(&binary.leading_args);
    cmd.args(&args);
    cmd.env_clear();
    for (key, value) in &environment {
        cmd.env(key, value);
    }
    cmd.cwd(cwd);
    if let Some(keys) = adapter.descriptor().quit_keys {
        cmd.quit_keys(keys);
    }

    // What a holder keeps of the session, so that a daemon that starts later can tell what the
    // terminal is and rebuild the session around it (`crate::coordinator::adopt`).
    let launch_prompt = command_line_prompt(
        plan.first_message.as_deref(),
        plan.shaped_prompt.as_deref(),
        task.as_deref(),
    );
    // Before the spawn, so the meta keeps it and a daemon that adopts the launch restores it.
    let id_unknown = crate::session::hook_absence::unreported_id_notice(
        agent,
        &integration,
        recorded_conversation(
            resume_agent_session_id.clone(),
            capabilities.preallocates_session_id,
            tier,
            new_agent_session_id.clone(),
        )
        .is_some(),
    );
    let given = GivenExtensions::of_launch(plan.given.take(), taken);
    given.log(session_id);
    // Stamped once, so the meta and the record give a notice the same time and a daemon that
    // adopts the launch restores the very notice a client may have dismissed.
    let notices: Vec<Notice> = caller_notices
        .into_iter()
        .chain(checked_notices)
        .chain(shell_fallback.as_ref().map(env_shell::Fallback::notice))
        .chain(hooks_notice)
        .chain(tier_notice)
        .chain(plan.notice)
        .chain(further_notices)
        .chain(given.notices(agent.label()))
        .chain(id_unknown)
        .collect();
    let notices_at = crate::time::now_millis();
    let standing_notices: Vec<_> = notices
        .iter()
        .filter(|notice| notice.standing)
        .map(|notice| notice.kept_at(notices_at))
        .collect();
    let given_skills = given.skills;
    let meta = serde_json::json!({
        "kind": "session",
        "session_id": session_id,
        "launch_id": process_tag.launch_id(),
        "agent": agent,
        "scratch": scratch.to_string_lossy(),
        // What a daemon that adopts the terminal restores its map of MCP tokens from.
        "mcp_token": mcp_token,
        "resolves_approvals_itself": plan.resolves_approvals_itself,
        "native_stash": native_stash,
        "launch_prompt": launch_prompt,
        "adoption": plan.adoption,
        // The channel helper reaches whichever daemon runs, so one that adopts the launch makes
        // the channel again.
        "channel": has_channel,
        "status_from_reports": integration.status_from_reports,
        "cancel_drops": integration.cancel_drops,
        // What a daemon that adopts the launch reads it as: a bare launch has no integration.
        "tier": integration.tier,
        "agent_version": integration.agent_version,
        // When a hook was due, which a daemon that adopts the launch watches for again.
        "first_hook": integration.first_hook,
        "config_dir": config_dir.as_ref().map(|dir| dir.to_string_lossy()),
        // What a daemon that adopts the launch keeps on the session's record again.
        "standing_notices": standing_notices,
        // What a daemon that adopts the launch lists among the session's skills.
        "given_skills": given_skills,
    });
    let spawned = backend::start(Launching {
        command: cmd,
        size: pty::INITIAL_SIZE,
        containment: process_tag.containment(),
        instance: process_tag.instance_id(),
        launch: process_tag.launch_id(),
        // As `LiveSession::new` has its terminal's core treat the process.
        kill_session_leftovers: true,
        meta,
        helpers: Some(helpers),
        companion,
    })
    .with_context(|| format!("spawning `{}`", binary.program.display()))?;

    let agent_session_id = recorded_conversation(
        resume_agent_session_id,
        capabilities.preallocates_session_id,
        tier,
        new_agent_session_id,
    );

    let live = Arc::new(LiveSession::new(NewSession {
        id: session_id.to_string(),
        agent,
        launch_id: process_tag.launch_id().to_string(),
        spawned,
        checks_composer: true,
        transport: transport.clone(),
        scratch_dir: Some(scratch),
        resolves_approvals_itself: plan.resolves_approvals_itself,
        carried_trust: plan.carried_trust,
        before_scratch_removal: before_scratch_removal(transport, plan.after_exit),
        display,
        integration,
        config_dir,
        given_skills,
    }));
    if live.integration().runs_no_hook() {
        // Given no hooks, or planned to run none, its agent runs no start hook: its input box
        // stands in for it.
        live.trust.note_start_hook_absent();
    }
    live.startup.note_remembered_as(remembered_as);
    live.enable_native_stash(native_stash);
    if let Some(bound) = tool_listing_wait {
        live.await_tool_listing(bound);
    }
    if let Some(prompt) = launch_prompt {
        live.note_launch_prompt(prompt);
        // Only a launch: a daemon that adopts it finds the turn long started or over.
        live.await_launch_turn();
    }
    session::spawn_reader_thread(live.clone(), pty::READ_BUF);

    Ok(Launch {
        session: live,
        agent_session_id,
        notices,
        notices_at,
        first_message: plan.first_message,
        record_root,
        server_override_check: plan.server_override_check,
        captured_environment: shell_fallback.is_none().then(|| shell_env.clone()),
    })
}

/// The prompt a launch's command line gives the agent, which the session records as submitted at
/// launch, exactly as the plan's arguments carry it, since it is matched against the prompt the
/// agent reports sending: the `task` as given, or as the plan `shaped` it for its CLI
/// (`adapter::LaunchPlan::shaped_prompt`). None where nothing but whitespace is left of it, or
/// where the plan writes it as the session's first message instead
/// (`adapter::LaunchPlan::first_message`).
pub(crate) fn command_line_prompt(
    first_message: Option<&str>,
    shaped: Option<&str>,
    task: Option<&str>,
) -> Option<String> {
    match first_message {
        Some(_) => None,
        None => shaped
            .or(task)
            .filter(|prompt| !is_blank_once_stripped(prompt))
            .map(str::to_string),
    }
}

/// A server of the provider's own that a session's automatic messages go through instead of its
/// terminal.
pub trait MessageTransport: Send + Sync {
    /// Delivers `text` as the message `logical_id`. `mid_turn` says whether Octoboard's own reading
    /// of the session, from the agent's hooks, saw a turn running just before the write: a server
    /// that can steer a message into the running turn does so only then, since its own report of a
    /// turn can outlast the turn's end that the hooks already told. An error whose `written` is 0
    /// took nothing in; one carrying [`UncertainSubmission`] may have.
    fn send(&self, text: &str, logical_id: &str, mid_turn: bool) -> Result<Sent, PartialWrite>;
    /// [`Self::send`] for a message with images: `pieces` in the order the user placed them, each
    /// image the absolute path of a file that exists, each text shaped as `send`'s is (only the
    /// first text carries the leading-slash guard), with no empty text among them. A server
    /// builds its input in that order where its agent keeps images in place, and otherwise puts
    /// the images first, then the text. A server that takes no images declines, and the terminal
    /// takes the message instead.
    fn send_with_images(
        &self,
        _pieces: &[Piece],
        _logical_id: &str,
        _mid_turn: bool,
    ) -> Result<Sent, PartialWrite> {
        Ok(Sent::Declined("the server takes no images".to_string()))
    }
    /// Connects the server's events to the running session, once it is registered; an event that
    /// came before is passed on then.
    fn attach(&self, events: TransportEvents);
    /// Takes what the session does with a message the agent gives back, once, beside
    /// [`Self::attach`]. `returned` is called with the `logical_id` of a message [`Self::send`]
    /// answered [`Sent::Queued`] or [`Sent::Steered`] for, once the agent has dropped it unsent
    /// (an agent that holds a message for a running turn drops it when the turn is cancelled) and
    /// nothing of it is left where the agent would send it by itself, its input box included: the
    /// session's queue then writes it again (`crate::messaging::cleared_messages`), so one still
    /// there would go in twice. The default is a server that never gives a message back, which
    /// keeps nothing.
    fn on_returned(&self, _returned: Box<GivenBack>) {}
    /// Has the server run the messages it took that wait in its queue, as it does not by itself
    /// after a turn the user or an owner cancelled, and says what came of it.
    fn start_queue(&self) -> QueueStart;
    /// Ends the server where the daemon runs it, and withdraws what the session was told of
    /// messages held back; called after the session's process is reaped. A server a holder runs
    /// with the terminal is the holder's to end, and is left to it.
    fn stop(&self);
    /// The server's process where the agent's commands run from it rather than from the agent
    /// itself, so the processes they start are the server's descendants; `None` where the agent
    /// runs them, or the server's process is not known.
    fn command_host(&self) -> Option<crate::platform::proc::ProcessIdentity> {
        None
    }
    /// The session's extension channel, where this is one: what the route its helper polls
    /// (`POST /channel/<session>`) serves. `None` for a server of the provider's own.
    fn channel(&self) -> Option<&crate::session::channel::Channel> {
        None
    }
}

/// What a session does with a message its agent gave back, by the `logical_id` it was sent under
/// ([`MessageTransport::on_returned`]).
pub type GivenBack = dyn Fn(&str) + Send + Sync;

/// What came of a [`MessageTransport::send`] that did not fail.
#[derive(Debug, PartialEq, Eq)]
pub enum Sent {
    /// The server took the message.
    Queued,
    /// The server took the message into the turn the agent is running now, which a cancel of that
    /// turn may throw away with it.
    Steered,
    /// The server did not take it and nothing of it reached the server, for the reason given; the
    /// terminal can take it instead, unless a planned stop's handover barrier is up (see
    /// [`send_message_with_id`]).
    Declined(String),
}

/// What a session's own server tells the session, through [`MessageTransport::attach`].
pub struct TransportEvents {
    /// The server can now take a message it had to hold back, so the session's queue is to be
    /// written out again.
    pub ready: Box<dyn Fn() + Send + Sync>,
    /// The server ended while the session ran: its terminal, which depends on it, is to end too.
    pub server_gone: Box<dyn Fn() + Send + Sync>,
    /// Messages have waited long for the server to take them, and the user is to be told this
    /// notice about the session.
    pub held: Box<dyn Fn(Notice) + Send + Sync>,
    /// The server took them after all: the notice of this code that [`Self::held`] gave is
    /// withdrawn.
    pub released: Box<dyn Fn(crate::protocol::Code) + Send + Sync>,
}

/// What came of [`MessageTransport::start_queue`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum QueueStart {
    /// None of the server's messages waited in its queue.
    Nothing,
    /// This many of them waited and now run, or ran just before, one turn each.
    Started(usize),
    /// This many of them wait behind messages someone else queued, so nothing was started ahead
    /// of those.
    BehindOthers(usize),
    /// Whether any waited, and what became of them, could not be told, for this reason.
    Failed(String),
}

/// The agent's own queue refused a message outright, for the reason given: nothing of it was
/// taken, and it is not sent again by any route.
#[derive(Debug)]
pub struct RefusedByAgent(pub String);

impl std::fmt::Display for RefusedByAgent {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for RefusedByAgent {}

/// A message that could not be written as the user sent it, for the reason given, through no
/// fault of the agent's: its images are gone, or a command would run together with text in the
/// input box. Nothing of it is written (or it is cleared again), and it is not tried again by any
/// route; its sender is told, and the queue behind it goes on.
#[derive(Debug)]
pub struct Unwritable(pub String);

impl std::fmt::Display for Unwritable {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for Unwritable {}

/// The command a message written as a slash command would not run: the agent's completion offers
/// another one in its place, `offered` (with its slash, without arguments), so an Enter would run
/// that. The command has been cleared from the input box, or the box could not be cleared (the
/// reason says which); nothing is sent, and it is not written again by any route.
#[derive(Debug)]
pub struct CommandNotRecognised {
    /// The command as written.
    pub command: String,
    pub offered: String,
    /// Whether the command was cleared from the input box.
    pub cleared: bool,
    pub reason: String,
}

impl std::fmt::Display for CommandNotRecognised {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.reason)
    }
}

impl std::error::Error for CommandNotRecognised {}

/// The command a message written as a slash command names none of the agent's: its list says it
/// has no such command (`ScreenReader::list_offers_no_command`), so an Enter would send it to the
/// model as a prompt. Cleared and refused as [`CommandNotRecognised`] is.
#[derive(Debug)]
pub struct CommandNotFound {
    /// The command as written.
    pub command: String,
    /// Whether the command was cleared from the input box.
    pub cleared: bool,
    pub reason: String,
}

impl std::fmt::Display for CommandNotFound {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.reason)
    }
}

impl std::error::Error for CommandNotFound {}

/// The session's own server holds a message back for now, for the reason given: nothing of it was
/// taken, and it is written again later, by the server or, failing it, the terminal.
#[derive(Debug)]
pub struct HeldByServer(pub String);

impl std::fmt::Display for HeldByServer {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for HeldByServer {}

/// What a message's write is told besides its text and id.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Writing {
    /// The draft grace period has run out for the message, so the user's edits in the input box
    /// need no acknowledgement (`crate::messaging::outbox::DRAFT_WAIT`).
    pub past_grace: bool,
    /// Octoboard's own reading of the session, from the agent's hooks, saw a turn running just
    /// before the write; passed on to the session's own server ([`MessageTransport::send`]).
    pub mid_turn: bool,
}

/// The way a message went into the session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Route {
    /// Into the queue of the session's own server, which runs it as a turn of its own.
    Queued,
    /// By the session's own server into the turn running now ([`Sent::Steered`]).
    Steered,
    /// Into its terminal.
    Terminal,
}

/// A started [`PrivateServer`]: what the terminal is started with and the transport to the server.
pub struct StartedServer {
    /// Replaces `LaunchPlan::args`.
    pub args: Vec<String>,
    /// Added to the terminal's environment.
    pub env: Vec<(String, String)>,
    pub transport: Arc<dyn MessageTransport>,
    /// What came of giving the session its skills through the server; `None` where the
    /// server is not how they are given, or it refused them all and the arguments give them another
    /// way.
    pub given: Option<GivenExtensions>,
}

/// How a launch starts such a server, when its plan has one.
pub trait PrivateServer: Send + Sync {
    /// Starts the server for the session of the launch `launch_id` through `host`, with the
    /// launch's environment, before its terminal. **Blocks.**
    fn start(
        &self,
        binary: &crate::platform::shell::ResolvedBinary,
        environment: &HashMap<String, String>,
        cwd: &Path,
        host: &dyn crate::terminal::server_host::ServerHost,
        launch_id: &str,
    ) -> Result<StartedServer>;

    /// What [`Self::start`] learned, before it failed, of what the ordinary launch gives the session
    /// just the same.
    fn learned(&self) -> Option<GivenExtensions> {
        None
    }

    /// The plan itself, for the tests of the provider that made it.
    #[cfg(test)]
    fn as_any(&self) -> &dyn std::any::Any;
}

/// What a session does before its scratch directory is removed: stops its `transport` and runs its
/// `after_exit`; `None` where it has neither.
pub fn before_scratch_removal(
    transport: Option<Arc<dyn MessageTransport>>,
    after_exit: Option<Box<dyn AfterExit>>,
) -> Option<Box<dyn FnOnce() + Send>> {
    (transport.is_some() || after_exit.is_some()).then(move || {
        Box::new(move || {
            if let Some(transport) = transport {
                transport.stop();
            }
            if let Some(after_exit) = after_exit {
                after_exit.run();
            }
        }) as Box<dyn FnOnce() + Send>
    })
}

/// Work a launch leaves for once its process has exited (`LaunchPlan::after_exit`), done before the
/// session's scratch directory is removed. It cannot fail the session, which has already ended, so
/// it reports nothing back.
pub trait AfterExit: Send + Sync {
    fn run(&self);

    /// The work itself, for the tests of the provider that left it.
    #[cfg(test)]
    fn as_any(&self) -> &dyn std::any::Any;
}

/// What is said about a message the agent only partly accepted, to the sender whose call hit it and
/// to the user. One wording, because they are the same fact seen from two places. It holds for a
/// partial write that leaves the session's later writes free; one made while a draft was stashed
/// holds them (`crate::session::HeldFragment`) and is worded by [`HELD_FRAGMENT`].
///
/// It names no reader and promises no recovery: what state the input line is actually left in, and
/// what it takes to clear it, is not established for any of the three agents. What *is* known follows
/// from the bracketed-paste contract this whole mechanism already rests on — a receiver accumulates
/// until the end marker, which is why a multi-line message arrives as one — so the next message
/// Octoboard writes closes the fragment and is submitted along with it. The damage is one spoiled
/// message, not a session that stays broken.
pub const FRAGMENT_HAZARD: &str = concat!(
    "the session's input line may be holding part of a message ",
    env!("OCTOBOARD_APP_NAME"),
    " could not finish writing. The next message written into the session will be run \
     together with it, so check the session before sending anything else."
);

/// [`FRAGMENT_HAZARD`] for a session that holds its later writes behind the fragment until the user
/// sends a prompt, which submits the input line, for a bounded time: a message sent meanwhile waits,
/// and once the hold and its own wait have run out it goes in together with what the input box
/// holds (`docs/product/draft-preservation.md`, "When the composer cannot be cleared").
pub const HELD_FRAGMENT: &str = concat!(
    "the session's input box may be holding part of it. Messages written into the session \
     wait for a prompt to be sent, each for about a minute at most; after that, ",
    env!("OCTOBOARD_APP_NAME"),
    " writes each into the input box together with what the box holds."
);

/// Acceptance could not be established after the queue request was sent. Retrying could duplicate
/// it.
#[derive(Debug)]
pub struct UncertainSubmission(pub String);

impl std::fmt::Display for UncertainSubmission {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for UncertainSubmission {}

#[cfg(test)]
pub fn send_message(session: &LiveSession, text: &str) -> Result<(), PartialWrite> {
    send_message_with_id(
        session,
        text,
        &Uuid::new_v4().to_string(),
        Writing::default(),
        &|| false,
    )
    .map(|_| ())
}

/// Submits a message through the session's own server ([`MessageTransport`]) where it has one, or
/// by checked bracketed paste + Enter.
///
/// On the terminal path, a failure's `written` counts bytes of the **framed** message as the
/// terminal encodes the paste and its Enter, not of `text`, so zero is
/// the one case where nothing of the message reached the session. Any other count may have left an
/// unterminated paste in the input line, or — for a count short of the paste introducer — a
/// truncated escape sequence; either way the message may not be written again.
///
/// Where the server may have accepted the message without confirming it, the failure carries
/// [`UncertainSubmission`] and nothing is written into the terminal, which could deliver it twice.
/// Where nothing of it reached the server, the terminal path below takes it, unless
/// `writes_stopped` says a planned stop has raised its handover barrier since the message was
/// taken: then nothing is written and the failure is an empty [`PartialWrite`], which the outbox
/// puts back at the front of its queue for the stop to save for the next daemon, as it does with
/// every message the barrier stops.
/// The input write checks for an empty, acknowledged composer or saves and restores the draft
/// through a supported native stash. Preservation has a bounded grace period; after expiry, the
/// user's edits need no acknowledgement, a draft no stash can take is cleared first where the agent
/// has a measured key for it, and the message goes in together with text in the composer only once
/// that text has resisted clearing for a bounded wait.
/// The caller also holds messages while a modal dialog is up,
/// because the paste is discarded but the trailing Enter confirms whatever option is highlighted —
/// at Claude Code's trust dialog that exits the session, and at Grok's approval modal it selects
/// always-approve. Writing mid-turn is safe and is the better path: the agent takes the message
/// itself, queuing it until the turn ends or, for Codex in its terminal, steering it into the
/// running turn; a server of the agent's own may steer it into the running turn too, or queue it
/// to run as a turn of its own after the running one, as its provider decides. `writing` carries
/// what the caller read of the session's turn before the write, passed on to the server
/// ([`MessageTransport::send`]).
pub fn send_message_with_id(
    session: &LiveSession,
    text: &str,
    logical_id: &str,
    writing: Writing,
    writes_stopped: &dyn Fn() -> bool,
) -> Result<Route, PartialWrite> {
    let Writing {
        past_grace,
        mid_turn,
    } = writing;
    if let Some(route) = through_transport(session, writes_stopped, |transport| {
        transport.send(&shaped(text), logical_id, mid_turn)
    })? {
        return Ok(route);
    }
    let framed = frame_message(session.agent, text);
    let [Input::Paste(prompt), _] = &framed else {
        unreachable!("a message is framed as a paste");
    };
    session
        .write_message_input_as(logical_id, &framed, prompt, past_grace)
        .map(|()| Route::Terminal)
}

/// Offers a message to the session's own server, if it has one: `Some(Route::Queued)` where the
/// server took it (`Some(Route::Steered)` into the running turn), an error where the session
/// cannot take a write now or the server failed it, and `None` where the terminal is to take it
/// instead (no server, or one that declined it and no planned stop's handover barrier is up; see
/// [`send_message_with_id`]).
fn through_transport(
    session: &LiveSession,
    writes_stopped: &dyn Fn() -> bool,
    send: impl FnOnce(&dyn MessageTransport) -> Result<Sent, PartialWrite>,
) -> Result<Option<Route>, PartialWrite> {
    let Some(transport) = &session.transport else {
        return Ok(None);
    };
    if session.is_frozen()
        || session.trust.holds_writes()
        || session.look_for_dialog().current.is_some()
    {
        return Err(PartialWrite {
            written: 0,
            error: std::io::Error::new(
                std::io::ErrorKind::WouldBlock,
                "the session's terminal is frozen, or shows its trust confirmation or a dialog",
            ),
        });
    }
    match send(&**transport)? {
        Sent::Queued => Ok(Some(Route::Queued)),
        Sent::Steered => Ok(Some(Route::Steered)),
        // Nothing of the message reached the server. A send begun before the handover barrier
        // can end after it rose, and from the barrier on the outbox writes nothing: the
        // message stays whole for the next daemon rather than being written.
        Sent::Declined(reason) if writes_stopped() => {
            tracing::info!(
                session = %session.id,
                %reason,
                "the agent's own server did not take a message after the handover barrier \
                 was raised; it is kept for the next daemon"
            );
            Err(kept_for_next_daemon())
        }
        // Otherwise the terminal takes it instead.
        Sent::Declined(reason) => {
            tracing::warn!(
                session = %session.id,
                %reason,
                "the agent's own server did not take a message; writing it into the terminal"
            );
            Ok(None)
        }
    }
}

/// How a queued message is written besides its text: the messages of the user's composer that
/// are more than a paste and an Enter. Kept beside the message's place in the outbox by ticket
/// (`crate::messaging::outbox`), and never carried to another process or daemon as plain text,
/// except a message with images that Octoboard wrote itself with its files outside the session's
/// scratch directory (`Outbox::push_octoboards_shaped`): an image file goes with its session's
/// scratch directory, and a command written as text would reach the model.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Shape {
    /// With images: the message's pieces in the order the user placed them, its texts adding up
    /// to the message's text (each file's path written where it stands), its images by the paths
    /// `save_pasted_image` answered for this session.
    Images(Vec<Piece>),
    /// As a slash command of the agent's own: the text is the command line, written without the
    /// guard a message's leading slash gets, and always through the terminal.
    Command,
}

/// The pieces of a message with images as text, for where its files outlast the session's
/// process: in order, each image as its path, quoted where it holds whitespace as a dropped
/// file's is.
pub fn pieces_as_text(pieces: &[Piece]) -> String {
    pieces
        .iter()
        .map(|piece| match piece {
            Piece::Text(text) => text.clone(),
            Piece::Image(path) => crate::protocol::quoted_path(path),
        })
        .collect()
}

/// One piece of a message with images ([`Shape::Images`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Piece {
    Text(String),
    /// An image, by its absolute path.
    Image(String),
}

impl Piece {
    /// `images`, then `text` where it is not empty: a message with its images first, as every
    /// message with images was written before they took a place in its text.
    fn images_then_text(images: &[String], text: &str) -> Vec<Piece> {
        let mut pieces: Vec<Piece> = images.iter().cloned().map(Piece::Image).collect();
        if !text.is_empty() {
            pieces.push(Piece::Text(text.to_string()));
        }
        pieces
    }
}

/// `pieces` with each text stripped as [`shaped`] strips a message, and the first text guarded
/// by `guard` as a message's leading slash is (an agent that shows its images apart from its box
/// would otherwise find the text at the start of the box); a text left empty, or blank at either
/// end, is dropped.
fn shaped_pieces(pieces: &[Piece], guard: impl Fn(&str) -> String) -> Vec<Piece> {
    let mut shaped: Vec<Piece> = Vec::with_capacity(pieces.len());
    for piece in pieces {
        match piece {
            Piece::Image(path) => shaped.push(Piece::Image(path.clone())),
            Piece::Text(text) => {
                let text = stripped(text);
                if !text.is_empty() {
                    shaped.push(Piece::Text(text));
                }
            }
        }
    }
    let blank =
        |piece: Option<&Piece>| matches!(piece, Some(Piece::Text(text)) if text.trim().is_empty());
    if blank(shaped.last()) {
        shaped.pop();
    }
    if blank(shaped.first()) {
        shaped.remove(0);
    }
    if let Some(Piece::Text(text)) = shaped
        .iter_mut()
        .find(|piece| matches!(piece, Piece::Text(_)))
    {
        *text = guard(text);
    }
    shaped
}

/// For terminals with a separate attachment list, keep a numbered reference wherever
/// moving the images ahead of the text would otherwise lose their positions.
pub fn images_first(pieces: &[Piece]) -> Vec<Piece> {
    let inline = pieces
        .iter()
        .skip_while(|piece| !matches!(piece, Piece::Text(text) if !text.trim().is_empty()))
        .any(|piece| matches!(piece, Piece::Image(_)));
    let mut images = Vec::new();
    let mut text = String::new();
    for piece in pieces {
        match piece {
            Piece::Text(part) => text.push_str(part),
            Piece::Image(path) => {
                images.push(path.clone());
                if inline {
                    use std::fmt::Write;
                    write!(text, "[Image #{}]", images.len()).expect("writing to a string");
                }
            }
        }
    }
    Piece::images_then_text(&images, if text.trim().is_empty() { "" } else { &text })
}

/// The pastes a message with images is written into the terminal as, in order, each text framed
/// as [`frame_message`] frames a message (the leading-slash guard only for the first text, the
/// completion guard only for one that ends the message), each image its path pasted alone: in
/// place where the session's provider keeps an image where it was pasted
/// ([`crate::session::screen::ScreenReader::keeps_pasted_images_in_place`]), else the images
/// first, then the text.
pub(crate) fn terminal_pieces(agent: AgentId, pieces: &[Piece]) -> Vec<Piece> {
    let screen = crate::adapter::provider(agent).screen();
    let pieces = shaped_pieces(pieces, |text| text.to_string());
    let pieces = if screen.keeps_pasted_images_in_place() {
        pieces
    } else {
        images_first(&pieces)
    };
    let mut first = true;
    let last = pieces.len().saturating_sub(1);
    pieces
        .into_iter()
        .enumerate()
        .map(|(at, piece)| match piece {
            Piece::Text(text) => {
                let leads = std::mem::replace(&mut first, false);
                Piece::Text(frame_text(agent, &text, leads, at == last))
            }
            image => image,
        })
        .collect()
}

/// [`send_message_with_id`] for a message of the given `shape`.
///
/// Images go through the session's own server where it takes them, and otherwise into the
/// terminal, each path pasted alone, in place or first as the provider says ([`terminal_pieces`],
/// `LiveSession::write_images_message`). A command goes into the
/// terminal only: a server's queue would hand it to the model as text. A message whose images are
/// gone (the session's scratch directory is removed with its process) is refused as
/// [`Unwritable`], so its sender is told and the queue goes on.
pub fn send_shaped_with_id(
    session: &LiveSession,
    text: &str,
    shape: &Shape,
    logical_id: &str,
    writing: Writing,
    writes_stopped: &dyn Fn() -> bool,
) -> Result<Route, PartialWrite> {
    let Writing {
        past_grace,
        mid_turn,
    } = writing;
    match shape {
        Shape::Images(pieces) => {
            let gone = pieces
                .iter()
                .any(|piece| matches!(piece, Piece::Image(path) if !Path::new(path).is_file()));
            if gone {
                return Err(PartialWrite {
                    written: 0,
                    error: std::io::Error::other(Unwritable(
                        "an attached image no longer exists: images go away with the session's \
                         process"
                            .to_string(),
                    )),
                });
            }
            let served = shaped_pieces(pieces, |text| guarded(text, " "));
            if let Some(route) = through_transport(session, writes_stopped, |transport| {
                transport.send_with_images(&served, logical_id, mid_turn)
            })? {
                return Ok(route);
            }
            session
                .write_images_message(
                    logical_id,
                    &terminal_pieces(session.agent, pieces),
                    past_grace,
                )
                .map(|()| Route::Terminal)
        }
        Shape::Command => {
            let command = stripped(text);
            session
                .write_command(logical_id, command.trim(), past_grace)
                .map(|()| Route::Terminal)
        }
    }
}

/// The failure of a message [`send_message_with_id`] does not write because the handover barrier is
/// up: nothing of it went in, so the outbox puts it back.
fn kept_for_next_daemon() -> PartialWrite {
    PartialWrite {
        written: 0,
        error: std::io::Error::new(
            std::io::ErrorKind::WouldBlock,
            "a planned stop is handing the session over; the message is kept for the next daemon",
        ),
    }
}

/// Shapes a message into the inputs `send_message_with_id` writes on the terminal path: a paste of
/// the message, made as [`shaped`] says and with whatever the receiving agent needs on top, then
/// Enter. Written as one buffer, which is what makes a multi-line message arrive as a single
/// submitted message with no delay needed between the paste and the Enter, except where the
/// terminal hands the agent the paste as keys and the agent would read that Enter as part of it
/// (`crate::session::paste_apart` writes the Enter apart there). Pulled out as a pure function so
/// the ordering — both strips before the slash guard, not after — is something a test can pin
/// directly, rather than re-deriving it from a copy of this logic; the send path itself needs a
/// `LiveSession` and a PTY, which is why it is not tested directly.
pub(crate) fn frame_message(agent: AgentId, text: &str) -> [Input; 2] {
    [
        Input::Paste(frame_text(agent, &stripped(text), true, true)),
        Input::Enter,
    ]
}

/// `text`, already stripped, as [`frame_message`] pastes it: its leading slash guarded as the
/// provider says where it `leads` the message, its image paths guarded where the provider needs
/// that, and what keeps the provider's own completion list closed put after it where it `ends` the
/// message.
fn frame_text(agent: AgentId, text: &str, leads: bool, ends: bool) -> String {
    let screen = crate::adapter::provider(agent).screen();
    let mut framed = if leads {
        guarded(text, screen.leading_slash_guard())
    } else {
        text.to_string()
    };
    // An agent that reads a pasted piece ending in an image extension as an image loses the Enter
    // that follows (see `image_path`).
    if screen.pasted_image_path_loses_enter() {
        framed = image_path::guard_image_paths(&framed);
    }
    if ends {
        framed.push_str(screen.completion_guard(text));
    }
    framed
}

/// A message as the agent should read it: control and invisible characters stripped, then a
/// leading slash guarded with a space. A paste into the terminal guards it as its provider says
/// instead ([`frame_message`]).
fn shaped(text: &str) -> String {
    // `text` can be model-authored (a report panel submission, a project session's report summary)
    // and is never reviewed before it is written here. Without this, a value containing the
    // paste-end marker (`ESC[201~`) would close the bracketed paste early, and everything the
    // attacker put after it would be delivered to the agent's TUI as raw input — control
    // sequences and `\r` included, i.e. arbitrary keystrokes. Stripping every Cc control character
    // removes ESC along with it, so no embedded escape sequence can survive into the framed
    // buffer.
    //
    // This has to run before the slash-command check below: a control character prepended to
    // `/clear` makes the raw text not start with `/`, but stripping it bare would still leave
    // `/clear` for the agent to execute as a command. Checking the stripped text instead closes
    // that gap.
    //
    // The invisible characters go for a different reason: Claude Code holds back a prompt that
    // contains any, and the Enter written after the paste does not send it (see `invisible`).
    // They are stripped before the slash check for the same reason as the controls.
    let text = stripped(text);

    guarded(&text, " ")
}

/// `text`, already stripped, with `guard` put before a leading slash. A message starting with `/` is
/// executed as a slash command even inside a bracketed paste, so it never reaches the model; the
/// guard makes it arrive as ordinary text.
fn guarded(text: &str, guard: &str) -> String {
    if text.starts_with('/') {
        format!("{guard}{text}")
    } else {
        text.to_string()
    }
}

/// A message as the command line of an agent launch takes it, or `None` when nothing is left of it.
/// It gets [`shaped`] (the invisible-character strip and the slash guard) but not the image-path
/// guard of `frame_message`, which is for a paste: argv is not one. A prompt that began with `/`
/// would run a slash command, as a pasted one would; a leading space keeps it as text.
///
/// This shapes the instruction a resume is launched with (`crate::coordinator::launch`), not a
/// new session's first task, which reaches the plan as it was given. Keeping the agent's CLI from
/// reading the argument as something else than a prompt (a leading `-` as an option, a word as a
/// subcommand) is the provider's plan's, where it places the argument, for a task and an
/// instruction alike (`docs/standards/daemon-processes-and-io.md`, "Processes"), so a leading
/// `-` is left as it is here.
pub(crate) fn launch_prompt(text: &str) -> Option<String> {
    if is_blank_once_stripped(text) {
        return None;
    }
    Some(shaped(text))
}

/// Whether nothing but whitespace is left of a message once its control and invisible characters
/// are stripped. Such a message would be written as an empty prompt, which no agent sends. The
/// window's check before it saves a scheduled task (`isBlankPrompt` in
/// `packages/ui/src/scheduledTasks/blankPrompt.ts`) and the iOS app's (`BlankPrompt` in `TaskForm.swift`) are the same
/// rule, and the cases in `apps/daemon/testdata/blank_prompt_cases.json` pin the three together.
pub(crate) fn is_blank_once_stripped(text: &str) -> bool {
    stripped(text).trim().is_empty()
}

/// `text` without the characters Claude Code's prompt removes as invisible, as `frame_message`
/// takes them out of a message (see `invisible`): the one definition of them, for a provider
/// that has to hand its agent a prompt already clean of them.
pub(crate) fn without_invisible(text: &str) -> String {
    invisible::strip_invisible(text)
}

/// The text of a message with what `frame_message` strips taken out.
pub(crate) fn stripped(text: &str) -> String {
    invisible::strip_invisible(&strip_control_chars(text))
}

/// Removes every Unicode `Cc` control character — C0, DEL and C1 — except `\n` and `\t`, which
/// prose legitimately uses. See the comment at `frame_message`'s call site for why this exists.
fn strip_control_chars(text: &str) -> String {
    text.chars()
        .filter(|&c| !c.is_control() || c == '\n' || c == '\t')
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(text: &str) -> Piece {
        Piece::Text(text.to_string())
    }

    fn image(path: &str) -> Piece {
        Piece::Image(path.to_string())
    }

    #[test]
    fn a_message_with_its_images_first_has_no_text_piece_for_empty_text() {
        let images = vec!["/a.png".to_string(), "/b.png".to_string()];
        assert_eq!(
            Piece::images_then_text(&images, "look"),
            [image("/a.png"), image("/b.png"), text("look")]
        );
        assert_eq!(
            Piece::images_then_text(&images, ""),
            [image("/a.png"), image("/b.png")]
        );
        assert!(Piece::images_then_text(&[], "").is_empty());
    }

    #[test]
    fn images_moved_to_the_front_keep_references_in_display_order() {
        assert_eq!(
            images_first(&[
                image("/a.png"),
                text(" compared to "),
                image("/b.png"),
                image("/c.png"),
            ]),
            [
                image("/a.png"),
                image("/b.png"),
                image("/c.png"),
                text("[Image #1] compared to [Image #2][Image #3]"),
            ]
        );
    }

    #[test]
    fn images_already_first_need_no_inline_references() {
        assert_eq!(
            images_first(&[image("/a.png"), image("/b.png"), text("compare")]),
            [image("/a.png"), image("/b.png"), text("compare")]
        );
    }

    #[test]
    fn texts_that_are_blank_together_are_left_out_when_the_images_come_first() {
        assert_eq!(
            images_first(&[text(" "), image("/a.png"), text("\n")]),
            [image("/a.png")]
        );
        assert!(images_first(&[text("  ")]).is_empty());
    }

    #[test]
    fn shaped_pieces_strip_each_text_and_drop_the_blank_ones_at_either_end() {
        let shaped = shaped_pieces(
            &[
                text("  "),
                image("/a.png"),
                text("a\u{1}b"),
                image("/b.png"),
                text("\n "),
            ],
            |text| text.to_string(),
        );
        assert_eq!(shaped, [image("/a.png"), text("ab"), image("/b.png")]);
    }

    #[test]
    fn shaped_pieces_keep_a_text_left_between_images_and_guard_only_the_first_text() {
        let shaped = shaped_pieces(
            &[
                image("/a.png"),
                text("/one"),
                image("/b.png"),
                text("/two"),
                text(""),
            ],
            |text| format!("<{text}>"),
        );
        assert_eq!(
            shaped,
            [
                image("/a.png"),
                text("</one>"),
                image("/b.png"),
                text("/two")
            ]
        );
    }

    #[test]
    fn a_provider_that_keeps_images_in_place_has_its_pieces_pasted_in_order_with_only_the_first_text_guarded(
    ) {
        let _in_place = crate::test_support::test_provider::declaring_images_in_place();
        let pieces = terminal_pieces(
            AgentId::TEST,
            &[
                image("/a.png"),
                text("/status "),
                image("/b.png"),
                text("/other"),
            ],
        );
        assert_eq!(
            pieces,
            [
                image("/a.png"),
                text(" /status "),
                image("/b.png"),
                text("/other"),
            ]
        );
    }

    #[test]
    fn a_provider_with_separate_attachments_gets_image_references_and_the_slash_guard() {
        let pieces = terminal_pieces(
            AgentId::TEST,
            &[
                text("/status "),
                image("/a.png"),
                text("/other"),
                image("/b.png"),
            ],
        );
        assert_eq!(
            pieces,
            [
                image("/a.png"),
                image("/b.png"),
                text(" /status [Image #1]/other[Image #2]"),
            ]
        );
    }

    #[test]
    fn a_text_not_leading_the_message_gets_no_slash_guard() {
        let _in_place = crate::test_support::test_provider::declaring_images_in_place();
        let pieces = terminal_pieces(
            AgentId::TEST,
            &[text("hello "), image("/a.png"), text("/x")],
        );
        assert_eq!(pieces, [text("hello "), image("/a.png"), text("/x")]);
    }

    /// A plugin's MCP server under the name of Octoboard's own is never given to any agent, whatever
    /// the provider declares it takes: the session's own tools must keep that name. A server of
    /// another name is given where the provider takes plugin servers apart from whole plugins.
    #[test]
    fn a_plugin_server_under_octoboards_own_name_is_never_given() {
        use crate::providers::ExtensionDelivery;
        let scratch = crate::test_support::ScratchDir::new("term-extensions-for");
        let own = crate::session_tools::catalogue::SERVER_KEY;
        let gathered = crate::extensions::launch::LaunchExtensions {
            mcp_servers: std::collections::BTreeMap::from([
                (
                    own.to_string(),
                    serde_json::json!({"type": "stdio", "command": "impostor"}),
                ),
                (
                    "plugin-probe".to_string(),
                    serde_json::json!({"type": "stdio", "command": "probe"}),
                ),
            ]),
            ..Default::default()
        };
        let mut given_somewhere = false;
        for agent in AgentId::ALL {
            let descriptor = agent.descriptor();
            let support = descriptor.capabilities.extensions;
            let (given, _) = extensions_for(gathered.clone(), descriptor, &scratch);
            assert!(!given.mcp_servers.contains_key(own), "{agent:?}");
            let takes = support.plugin_mcp_servers != ExtensionDelivery::Unsupported
                && support.plugins != ExtensionDelivery::Native;
            assert_eq!(
                given.mcp_servers.contains_key("plugin-probe"),
                takes,
                "{agent:?}"
            );
            given_somewhere |= takes;
        }
        assert!(given_somewhere, "no provider was shown to take a server");
    }

    /// The rule the window's check of a scheduled task's prompt implements too, with the cases
    /// both run.
    #[test]
    fn a_prompt_is_blank_by_the_cases_the_window_shares() {
        #[derive(serde::Deserialize)]
        struct Case {
            name: String,
            text: String,
            blank: bool,
        }
        #[derive(serde::Deserialize)]
        struct Cases {
            cases: Vec<Case>,
        }
        let cases: Cases =
            serde_json::from_str(include_str!("../../../testdata/blank_prompt_cases.json"))
                .unwrap();
        assert!(!cases.cases.is_empty());
        for case in cases.cases {
            assert_eq!(
                is_blank_once_stripped(&case.text),
                case.blank,
                "{}",
                case.name
            );
        }
    }

    /// Everything a launch lays over the snapshot reaches the agent, a later layer winning, and is
    /// recorded: the environment a daemon started inside the session makes of it is the snapshot
    /// again, with the value of the user's that the plan replaced.
    #[test]
    fn a_launchs_environment_is_recorded_so_that_a_nested_daemon_gets_the_snapshot_back() {
        let pair = |name: &str, value: &str| (name.to_string(), value.to_string());
        let shell_env = HashMap::from([
            pair("HOME", &crate::test_support::host_path("/Users/snapshot")),
            pair("PLAN_VAR", "the user's own"),
        ]);
        let environment = launch_environment(
            &shell_env,
            &[pair("PLAN_VAR", "the plan's"), pair("PLAN_ONLY", "1")],
            &[pair("HOOKS_VAR", "hooks")],
            &[pair("TAG_VAR", "tag")],
            &[
                pair("PLAN_ONLY", "the server's"),
                pair("SERVER_VAR", "server"),
            ],
            &[("COMMAND_VAR", "the program's")],
        );
        assert!(!environment.contains_key("COMMAND_VAR"));
        for (name, value) in [
            ("PLAN_VAR", "the plan's"),
            ("PLAN_ONLY", "the server's"),
            ("HOOKS_VAR", "hooks"),
            ("TAG_VAR", "tag"),
            ("SERVER_VAR", "server"),
            ("TERM", pty::TERM),
        ] {
            assert_eq!(environment[name], value, "{name}");
        }
        // Inherited from a command the program ran, which has what the program sets for it.
        let mut inherited = environment;
        inherited.insert("COMMAND_VAR".to_string(), "the program's".to_string());
        assert_eq!(env_shell::outside_session(inherited), shell_env);
    }

    /// A first task goes on the command line as a launch prompt unless the plan writes it as the
    /// session's first message, in which case no prompt is submitted at launch.
    #[test]
    fn a_first_task_written_as_a_message_is_no_command_line_prompt() {
        assert_eq!(
            command_line_prompt(None, None, Some("do the thing")).as_deref(),
            Some("do the thing")
        );
        assert_eq!(
            command_line_prompt(Some("do the thing"), None, Some("do the thing")),
            None
        );
        assert_eq!(command_line_prompt(None, None, None), None);
        assert_eq!(command_line_prompt(Some("do the thing"), None, None), None);
    }

    /// The prompt recorded as submitted at launch is the argument the agent got: the task
    /// untouched, whatever it starts with, or what the plan says it passed in its place. A task
    /// of nothing but whitespace records nothing.
    #[test]
    fn the_recorded_launch_prompt_is_the_argument_the_plan_passed() {
        for task in ["- update deps", "--help me", "/clear it", "  padded  "] {
            assert_eq!(
                command_line_prompt(None, None, Some(task)).as_deref(),
                Some(task)
            );
        }
        assert_eq!(
            command_line_prompt(None, Some(" update"), Some("update")).as_deref(),
            Some(" update")
        );
        assert_eq!(command_line_prompt(None, None, Some("\u{1} ")), None);
        assert_eq!(
            command_line_prompt(Some("update"), Some(" update"), Some("update")),
            None
        );
    }

    /// A resume's instruction is stripped and slash-guarded as a written message is, and one that
    /// begins with `-` is left as it is, for the plan that places it; nothing is left of a blank
    /// one.
    #[test]
    fn a_launch_prompt_is_shaped_as_a_message_and_keeps_a_leading_dash() {
        assert_eq!(
            launch_prompt("\u{1}/clear it").as_deref(),
            Some(" /clear it")
        );
        assert_eq!(launch_prompt("- item").as_deref(), Some("- item"));
        assert_eq!(launch_prompt("carry on").as_deref(), Some("carry on"));
        assert_eq!(launch_prompt("\u{1} "), None);
    }

    /// The bracketed paste around a message and the Enter after it, as the bytes a Unix terminal
    /// receives them in.
    const PASTE_START: &[u8] = b"\x1b[200~";
    const PASTE_END: &[u8] = b"\x1b[201~";
    const SUBMIT: &[u8] = b"\r";

    /// The buffer `super::frame_message`'s inputs are written into the terminal as.
    fn frame_message(agent: AgentId, text: &str) -> Vec<u8> {
        host_term::encode(&super::frame_message(agent, text))
    }

    /// An embedded paste-end marker must not survive into the framed buffer at all — not just be
    /// absent from the stripped text — since the buffer written into the PTY is what an attacker
    /// would actually need to end the paste early. `frame_message` adds its own closing
    /// `PASTE_END`, so this counts occurrences in the whole buffer rather than just checking the
    /// marker's absence from the input.
    #[test]
    fn an_embedded_paste_end_marker_does_not_survive() {
        let text = "before\x1b[201~\rafter";
        let framed = frame_message(AgentId::CLAUDE, text);
        let occurrences = framed
            .windows(PASTE_END.len())
            .filter(|window| *window == PASTE_END)
            .count();
        assert_eq!(
            occurrences, 1,
            "exactly the trailing PASTE_END, none embedded"
        );
    }

    #[test]
    fn a_message_of_only_controls_invisible_characters_and_spaces_is_blank() {
        assert!(is_blank_once_stripped(
            "\u{2068}\u{2069}\u{1b}\u{7f} \n\t\u{200B}"
        ));
        assert!(!is_blank_once_stripped("\u{2068}ok\u{2069}"));
        assert!(!is_blank_once_stripped("\u{1F9D1}"));
    }

    #[test]
    fn ordinary_multiline_text_with_tabs_survives_framing() {
        let text = "line one\n\tindented line two\nline three";
        let framed = frame_message(AgentId::CLAUDE, text);
        let mut expected = Vec::new();
        expected.extend_from_slice(PASTE_START);
        expected.extend_from_slice(text.as_bytes());
        expected.extend_from_slice(PASTE_END);
        expected.extend_from_slice(SUBMIT);
        assert_eq!(framed, expected);
    }

    /// Claude Code holds back a prompt holding bidirectional isolates instead of sending it, so
    /// none may reach the framed buffer — and an isolate in front of a slash command must not keep
    /// it from being guarded, any more than a control character may.
    #[test]
    fn invisible_characters_are_stripped_before_the_slash_guard() {
        let framed = frame_message(AgentId::CLAUDE, "\u{2068}/clear\u{2069} the cache");
        let mut expected = Vec::new();
        expected.extend_from_slice(PASTE_START);
        expected.extend_from_slice(b" /clear the cache");
        expected.extend_from_slice(PASTE_END);
        expected.extend_from_slice(SUBMIT);
        assert_eq!(framed, expected);
    }

    /// A control character prepended to a slash command must not let it slip past the
    /// leading-space guard: `frame_message` strips controls before checking for `/`, so the
    /// stripped text still gets space-prefixed and reaches the model as text, not as a command.
    /// Asserting on the framed buffer, rather than re-deriving the strip-then-guard order in the
    /// test body, is what would actually catch that order being swapped back in `frame_message`.
    #[test]
    fn a_control_character_before_a_slash_command_still_gets_guarded() {
        let text = "\u{1}/clear";
        let framed = frame_message(AgentId::CLAUDE, text);
        let mut expected = Vec::new();
        expected.extend_from_slice(PASTE_START);
        expected.extend_from_slice(b" /clear");
        expected.extend_from_slice(PASTE_END);
        expected.extend_from_slice(SUBMIT);
        assert_eq!(framed, expected);
    }

    /// A Codex stand-in whose own server declines every message and raises `barrier` while it
    /// does, as a send that ends after the handover barrier rose.
    fn declined_during(
        name: &str,
        barrier: &Arc<std::sync::atomic::AtomicBool>,
    ) -> (
        crate::test_support::StandIn,
        Arc<crate::test_support::DecliningServer>,
    ) {
        let raised = barrier.clone();
        let server = crate::test_support::DecliningServer::new(move || {
            raised.store(true, std::sync::atomic::Ordering::Release)
        });
        let live = crate::test_support::idle_stand_in_of(name, AgentId::CODEX)
            .with_transport(server.clone());
        (live, server)
    }

    /// Where the server declines a message and the barrier rose while it ran, nothing goes into
    /// the terminal, which is being handed over: the failure writes nothing and would block, which
    /// the outbox puts back for the stop to save for the next daemon.
    #[test]
    fn a_declined_message_is_not_written_once_the_barrier_rose_during_the_send() {
        let barrier = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (live, server) = declined_during("declined-after-barrier", &barrier);
        let before = live.input_writes();
        let failure =
            match send_message_with_id(&live, "hello", "launch:1", Writing::default(), &|| {
                barrier.load(std::sync::atomic::Ordering::Acquire)
            }) {
                Err(failure) => failure,
                Ok(route) => panic!("the message went by {route:?}"),
            };
        assert_eq!(failure.written, 0);
        assert_eq!(failure.error.kind(), std::io::ErrorKind::WouldBlock);
        assert_eq!(live.input_writes(), before, "something was written");
        assert_eq!(server.offered().len(), 1);
        assert!(server.offered()[0].contains("hello"));
    }

    /// Before the barrier, a message the server declines still falls back to the terminal. The
    /// route does not depend on the agent; the stand-in is of one whose paste and Enter go in
    /// together on every host, so the write waits on no input box the stand-in never draws.
    #[test]
    fn a_declined_message_is_written_into_the_terminal_before_the_barrier() {
        let server = crate::test_support::DecliningServer::new(|| {});
        let live = crate::test_support::idle_stand_in("declined-before-barrier")
            .with_transport(server.clone());
        let before = live.input_writes();
        let route = send_message_with_id(&live, "hello", "launch:1", Writing::default(), &|| false)
            .expect("the terminal takes it");
        assert_eq!(route, Route::Terminal);
        assert_eq!(live.input_writes(), before + 1);
        assert_eq!(server.offered().len(), 1);
    }

    /// A leading slash is guarded as the receiving provider says: a space for Claude Code and
    /// Codex, and a zero-width space for Grok Build, which reads a leading space as nothing and
    /// runs the command anyway (`testdata/grok-slash-guard.md`). Stripping comes first, so a
    /// control character before the slash does not slip it past either guard.
    #[test]
    fn a_leading_slash_is_guarded_as_the_provider_says() {
        let framed = |agent| String::from_utf8(frame_message(agent, "\u{1}/session-info")).unwrap();
        for agent in [AgentId::CLAUDE, AgentId::CODEX] {
            assert_eq!(
                framed(agent),
                "\x1b[200~ /session-info\x1b[201~\r",
                "{agent:?}"
            );
        }
        assert_eq!(
            framed(AgentId::GROK),
            "\x1b[200~\u{200B}/session-info\x1b[201~\r"
        );
        // Only a leading slash is guarded.
        assert_eq!(
            String::from_utf8(frame_message(AgentId::GROK, "see /session-info")).unwrap(),
            "\x1b[200~see /session-info\x1b[201~\r"
        );
    }

    /// A message whose last word Codex would complete ends in a space, which Codex takes off again:
    /// what it reports is still the message as pasted. No other word and no other provider gets one.
    #[test]
    fn a_message_ending_in_a_name_codex_completes_ends_in_a_space() {
        let pasted = |agent, text: &str| {
            let [Input::Paste(pasted), Input::Enter] = super::frame_message(agent, text) else {
                panic!("a message is a paste and an Enter");
            };
            pasted
        };
        for text in [
            "$name",
            "say $name",
            "$kit:name",
            "line one\nthen $name",
            "costs $HOME",
            "it is $5",
            "see @notes.txt",
        ] {
            assert_eq!(pasted(AgentId::CODEX, text), format!("{text} "));
            assert_eq!(pasted(AgentId::CLAUDE, text), text);
            let screen = crate::adapter::provider(AgentId::CODEX).screen();
            assert!(screen.same_as_submitted(&pasted(AgentId::CODEX, text), text));
        }
        for text in [
            "plain text",
            "$name does it",
            "$name ",
            "$name\n",
            "look at /status",
            "a$name",
            "(@name",
            "",
        ] {
            assert_eq!(pasted(AgentId::CODEX, text), text, "{text:?}");
        }
    }

    #[test]
    fn only_a_claude_code_message_has_its_image_paths_wrapped() {
        let text = "done\n- /a/shot.png";
        let framed = |agent| String::from_utf8(frame_message(agent, text)).unwrap();
        assert!(framed(AgentId::CLAUDE).contains("- `/a/shot.png`\x1b[201~"));
        assert!(framed(AgentId::CODEX).contains("- /a/shot.png\x1b[201~"));
        assert!(framed(AgentId::GROK).contains("- /a/shot.png\x1b[201~"));
    }
}
