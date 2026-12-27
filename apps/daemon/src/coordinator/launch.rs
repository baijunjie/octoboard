//! Starting the agent process of a recorded session, a relaunch included, and stopping it, the
//! waits for it to go down, the launch settings a session starts with, and the checks of the
//! launch values a session is opened, switched, resumed or changed to.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Context, Result};

use crate::agents::launch_settings::{
    self, apply_compatibility, check_compatibility, normalize_session_launch_setting, LaunchCheck,
};
use crate::messaging::delivery;
use crate::messaging::owner_notices;
use crate::processes::ledger::PendingLaunch;
use crate::protocol::{
    error_code, AgentId, CodedError, GitWorkflowSettings, Launch, ProcessTree, Project, Session,
    SessionKind, SessionStatus, TerminalAppearance, Workspace,
};
use crate::providers::ProviderSettings;
use crate::session::dialogs;
use crate::session::relaunch::{EarlyExitRelaunch, LaunchAsked};
use crate::session::term;
use crate::session::trust;
use crate::session::LiveSession;
use crate::state::{session_archived, AppState};
use crate::terminal::pty::poll_exit_off_runtime;

use super::bindings::owner_of;
use super::resume::resumable_agent_session_id;

/// The relaunch a resume and a switch of the session's account both end in: everything Octoboard
/// injects is reassembled and every launch refusal applies, whichever of the two asked. `claim` is
/// the caller's, taken before it read anything and dropped by it when it is done; `reopen` says
/// whether an archived session may be relaunched (a resume reopens one, a switch must not);
/// `shell_env` is a snapshot the caller already resolved something from (see
/// [`term::LaunchRequest::preresolved_shell_env`]). `launch` is `term::launch` outside the tests,
/// which cannot start an agent.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn relaunch_session_with(
    state: &Arc<AppState>,
    claim: &crate::state::LaunchClaim,
    id: &str,
    instruction: Option<&str>,
    reopen: bool,
    shell_env: Option<crate::env_shell::LaunchEnv>,
    terminal_appearance: Option<TerminalAppearance>,
    launch: impl FnOnce(term::LaunchRequest) -> Result<term::Launch> + Send + 'static,
) -> Result<()> {
    relaunch_session_telling(
        state,
        claim,
        id,
        instruction,
        reopen,
        shell_env,
        terminal_appearance,
        Vec::new(),
        launch,
    )
    .await
}

/// [`relaunch_session_with`], telling the session `notices` with the launch's own: what the
/// caller found before it (a resume's record not found, say), kept with what the launch was asked
/// so a launch one tier down after an early exit tells it too.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn relaunch_session_telling(
    state: &Arc<AppState>,
    claim: &crate::state::LaunchClaim,
    id: &str,
    instruction: Option<&str>,
    reopen: bool,
    shell_env: Option<crate::env_shell::LaunchEnv>,
    terminal_appearance: Option<TerminalAppearance>,
    notices: Vec<crate::protocol::Notice>,
    launch: impl FnOnce(term::LaunchRequest) -> Result<term::Launch> + Send + 'static,
) -> Result<()> {
    let mut session = state.session_record(id)?;
    if !session.status.has_no_process() {
        // The ordinary cause is a second click landing after the first relaunch already moved the
        // session, so it carries the same code as a launch that is already under way.
        return Err(CodedError::raised(
            error_code::SESSION_ALREADY_RUNNING,
            "this session is not interrupted or archived",
            &[("session", id)],
        ));
    }

    if !reopen && session.status == SessionStatus::Archived {
        return Err(session_archived(id));
    }

    // A change of owner the session was not running to be told of is told now, ahead of the
    // instruction, from the binding as it stands: Claude Code and Grok replay what they were first
    // told of their owner on every resume. Read and built with the refusals, before anything is
    // written, and cleared only for the count seen here, so a change marked since stays owed.
    let owed = state.store.owner_notice_pending(id)?;
    // What was kept for the session while it was interrupted, read with the refusals as well,
    // less the waits for the user that are over by now.
    let held = delivery::current_kept_messages(state, id)?;
    let combined = if owed > 0 {
        let notice = owner_notices::owner_notice(state, &session)?;
        Some(match instruction {
            Some(instruction) => format!("{notice}\n\n{instruction}"),
            None => notice,
        })
    } else {
        instruction.map(str::to_string)
    };
    let instruction = combined.as_deref();

    let previous_status = session.status;
    let previous_ended_at = session.ended_at;
    let cwd = session_cwd(state, &session)?;
    let resume_id = resumable_agent_session_id(&session);
    // A relaunch carries no task of its own, so the agent comes up at its prompt rather than
    // working (a Claude Code instruction given as the launch prompt is reported by its hook). On
    // Codex that is also the only correct value available: its `SessionStart` hook does not fire
    // until the first prompt submission, so an optimistic `working` would never be corrected.
    // The optimistic Idle row and its rollback belong to the same launch.
    let daemon = state.admit_job()?;
    let state = &*daemon;
    session.status = SessionStatus::Idle;
    session.ended_at = None;
    // Marked only here, once the refusals are past and whether the agent is handed a prompt is
    // known; the session is announced again with the launch's outcome below.
    if instruction.is_some() {
        state.expect_prompt_on_launch(id);
        state.publish_session_by_id(id);
    }
    if state
        .store
        .update_session_lifecycle_if(id, previous_status, SessionStatus::Idle, None)?
        .is_none()
    {
        return Err(session_archived(id));
    }

    let (prompt, queued) = route_instruction(session.agent, resume_id.is_some(), instruction);
    // The information is queued in the order it arrived. For a Claude Code resume the instruction
    // goes as the launch prompt, so the information is written after it; for the other agents it
    // is queued behind the information, except under a restart's hold, where it is put ahead of
    // the information and of what the restart carried over. Each row stays in the store until its message has been
    // written into the session (`AppState::flush_outbox`): a launch that fails, a process that
    // ends or a daemon that exits before then discards the queue and leaves the row for the next
    // resume.
    for (row, text) in &held {
        state.queue_kept_message(&session.id, text, *row);
    }
    // Queued with every refusal above already past, so a call that never launched leaves nothing
    // behind for a later launch to deliver. After a restart it goes ahead of what the restart
    // carried over.
    if let Some(instruction) = queued {
        state.queue_relaunch_instruction(&session.id, instruction);
    }

    // The snapshot the caller resolved something from is the one the launch must use.
    match start_process(
        &daemon,
        claim,
        &session,
        &cwd,
        LaunchAsked::new(prompt, resume_id, terminal_appearance, shell_env, notices),
        launch,
    )
    .await
    {
        Ok(()) => {
            // What was queued for the relaunched session — the instruction above, say — is
            // released by its first hook (for Claude Code, once bracketed paste is on as well);
            // for Codex, which runs none until its first prompt, also by Octoboard's successful
            // press of its trust screen, or once its trust watch has ended with none sighted
            // (`trust::supervise`). Never before, since the agent may be sitting on its trust or
            // approval screen, where the paste's trailing Enter would answer it.
            let recorded = match state.session_record(&session.id) {
                Ok(recorded) => recorded,
                Err(err) => {
                    // The caller will not watch the process come up.
                    state.release_launch_watch(&session.id);
                    return Err(err);
                }
            };
            if recorded.status == SessionStatus::Archived {
                // The archive may have landed while the launch was off the runtime, before
                // there was a registered process for it to end.
                if let Some(live) = state.live_session(&session.id) {
                    stop_process(state, live);
                }
                state.revoke_mcp_tokens(&session.id);
                state.discard_outbox(&session.id);
                return Err(session_archived(&session.id));
            }
            // The notice went out with the launch: a failure to clear it only means it is told
            // once more at the next one.
            if owed > 0 {
                if let Err(err) = state.store.clear_owner_notice(&session.id, owed) {
                    tracing::warn!(session = %session.id, %err, "clearing a delivered owner notice failed");
                }
            }
            state.publish_session(&recorded);
            // A hook of the relaunched agent may have tried the queue while the restart still
            // blocked it, and would not try again until its next event.
            if state.relaunched_after_restart(&session.id) {
                state.retry_pending_outbox(&session.id);
            }
            Ok(())
        }
        Err(err) => {
            // Back to where it was, archived included: a reopen that failed to launch must not
            // quietly move a session out of its project's Archive group. The recorded end time is
            // written back rather than left alone, since the relaunch above cleared it and
            // persisted that before launching; the archive is ordered and dated by it (see
            // "The archive view" in `docs/product/archive-view.md`), so a session this attempt did not
            // change would otherwise jump to the top with an incorrect archive date.
            // Restore only this attempt's optimistic status: a newer archive, including its
            // own end time, must survive a launch failure.
            if let Some(restored) = state.store.update_session_lifecycle_if(
                id,
                SessionStatus::Idle,
                previous_status,
                previous_ended_at,
            )? {
                state.publish_session(&restored);
            }
            state.revoke_mcp_tokens(&session.id);
            // Nothing will ever release what was queued for this relaunch, and leaving it would
            // deliver a stale instruction to whatever launch comes next. What a restart carried
            // over is its hold's to keep for a restore, all but this relaunch's instruction.
            if !state.relaunch_failed_after_restart(&session.id) {
                state.discard_outbox(&session.id);
            }
            Err(err)
        }
    }
}

/// How the instruction of a launch that is not a new session's reaches the agent: as the prompt
/// the launch starts with (the first of the pair), or queued to be written as a message (the
/// second). `resumes` says whether the launch resumes a conversation.
///
/// A provider that declares `resume_instruction_as_launch_prompt` shows a resume dialog at a
/// launch that resumes with no prompt on the command line — Claude Code asks "Resume this
/// conversation?" — and a message pasted into that dialog is discarded while its Enter picks a
/// row. With the instruction as the launch prompt the dialog is not shown, so it goes there,
/// shaped as [`term::launch_prompt`] shapes it; every other launch has it queued instead, since a
/// provider's plan gives a resume no prompt unless it declares this.
pub(super) fn route_instruction(
    agent: AgentId,
    resumes: bool,
    instruction: Option<&str>,
) -> (Option<String>, Option<&str>) {
    match instruction {
        Some(instruction)
            if resumes
                && agent
                    .descriptor()
                    .capabilities
                    .delivery
                    .resume_instruction_as_launch_prompt =>
        {
            (term::launch_prompt(instruction), None)
        }
        queued => (None, queued),
    }
}

/// A stored model as a launch reads it: a spelling the provider has retired (Claude Code's
/// `best` alias) is no model, so it reads as unset wherever it is stored.
fn readable_model(agent: AgentId, model: &Option<String>) -> Option<String> {
    let retired = agent.descriptor().model_display.retired;
    model
        .clone()
        .filter(|model| !retired.contains(&model.as_str()))
}

/// The model, reasoning effort and compatibility switches a session of `project` launches `agent`
/// with when it chose none: for each value independently, the project's own, else its workspace's
/// project session value, else `None`, unset (a switch then follows the agent's own value): the
/// effort is then the agent's own default, and the model
/// [`launch_settings::launch_default_model`]'s (for Claude Code, the best one the account may use
/// unless Claude Code's own configuration names a model; see [`start_process`]). Each agent has its
/// own launch settings, since each has its own models, efforts and compatibility switches.
pub(crate) fn project_launch_settings(
    project: &Project,
    workspace: &Workspace,
    agent: AgentId,
) -> Launch {
    let own = project.launch.get(agent);
    let workspace_launch = workspace.project_session_launch.get(agent);
    let mut compatibility = workspace_launch.compatibility.clone();
    compatibility.extend(own.compatibility.clone());
    Launch {
        model: readable_model(agent, &own.model)
            .or_else(|| readable_model(agent, &workspace_launch.model)),
        effort: own
            .effort
            .clone()
            .or_else(|| workspace_launch.effort.clone()),
        compatibility,
    }
}

/// The model, reasoning effort and held compatibility switches a session of `agent` inherits:
/// a hub session (`project` none) reads its workspace's hub session settings, a project
/// session its project's with its workspace's project session settings behind them (see
/// [`project_launch_settings`]).
fn inherited_launch(project: Option<&Project>, workspace: &Workspace, agent: AgentId) -> Launch {
    match project {
        Some(project) => project_launch_settings(project, workspace, agent),
        None => {
            let launch = workspace.launch.get(agent);
            Launch {
                model: readable_model(agent, &launch.model),
                effort: launch.effort.clone(),
                compatibility: launch.compatibility.clone(),
            }
        }
    }
}

/// The model and reasoning effort `session` is launched with, for its own agent: a hub session
/// reads its workspace's hub session pair, a project session its project's with its workspace's
/// project session pair behind it (see [`project_launch_settings`]), unless that field has a
/// session override. Inherited values are read at every launch, while an override (including
/// explicitly leaving it unset, so that the default model applies) survives resumes and account
/// switches.
pub(crate) fn launch_settings(
    state: &Arc<AppState>,
    session: &Session,
) -> Result<(Option<String>, Option<String>)> {
    let (project, workspace) = session_scope(state, session)?;
    let inherited = inherited_launch(project.as_ref(), &workspace, session.agent);
    Ok((
        match &session.model {
            Some(own) => readable_model(session.agent, own),
            None => inherited.model,
        },
        session.effort.clone().unwrap_or(inherited.effort),
    ))
}

/// The compatibility switches `session` is launched with that some level holds a value for: its
/// own, else its project's, else its workspace's set for its kind of session (see
/// [`launch_settings`]); a switch no level holds is the agent's own value, which
/// [`launch_provider_settings`] adds.
pub(crate) fn launch_compatibility(
    state: &Arc<AppState>,
    session: &Session,
) -> Result<BTreeMap<String, bool>> {
    let (project, workspace) = session_scope(state, session)?;
    let mut held = inherited_launch(project.as_ref(), &workspace, session.agent).compatibility;
    held.extend(session.compatibility.clone());
    Ok(held)
}

/// The value each compatibility switch of `session`'s agent has when it is launched, a switch no
/// level holds taking the agent's own value: what [`launch_provider_settings`] gives the launch,
/// for a tool to report.
pub(crate) fn effective_compatibility(
    state: &Arc<AppState>,
    session: &Session,
) -> Result<BTreeMap<String, bool>> {
    let settings = launch_provider_settings(state, session)?;
    Ok(switches_of(session.agent, &settings))
}

/// The value in `settings` of each compatibility switch `agent` declares.
pub(crate) fn switches_of(agent: AgentId, settings: &ProviderSettings) -> BTreeMap<String, bool> {
    agent
        .descriptor()
        .overridable_settings()
        .map(|setting| (setting.id.to_string(), settings.switch(setting.id)))
        .collect()
}

/// The settings of `session`'s provider as its launch reads them: the application-wide values,
/// with the compatibility switches some level of the session's chain holds taking their place.
/// The held values are combined with application-wide values by
/// [`provider_settings_with_compatibility`].
pub(crate) fn launch_provider_settings(
    state: &Arc<AppState>,
    session: &Session,
) -> Result<ProviderSettings> {
    provider_settings_with_compatibility(
        state,
        session.agent,
        &launch_compatibility(state, session)?,
    )
}

/// Combines the provider's application-wide settings with the switches held by a launch chain.
pub(crate) fn provider_settings_with_compatibility(
    state: &AppState,
    agent: AgentId,
    held: &BTreeMap<String, bool>,
) -> Result<ProviderSettings> {
    Ok(state.store.provider_settings_of(agent)?.with_switches(held))
}

/// Which of the values given to [`check_launch_settings`] are held against what the agent offers.
#[derive(Clone, Copy)]
pub(super) enum SettingsChecked<'a> {
    /// Every value, as for a session being opened or moved to another account.
    All,
    /// Only the values that differ from the session's own overrides `model` and `effort`: a value
    /// it already runs with is not refused because the agent has stopped offering it since.
    Changed {
        model: &'a Option<Option<String>>,
        effort: &'a Option<Option<String>>,
    },
}

/// Normalises a session's model and effort override and refuses one `agent` does not offer under
/// `account_id`, as the launch of a session does, among the values `checked` names.
#[allow(clippy::too_many_arguments)]
pub(super) async fn check_launch_settings(
    state: &Arc<AppState>,
    agent: AgentId,
    account_id: Option<String>,
    project: Option<&Project>,
    workspace: &Workspace,
    model: Option<Option<String>>,
    effort: Option<Option<String>>,
    checked: SettingsChecked<'_>,
) -> Result<(Option<Option<String>>, Option<Option<String>>)> {
    // A stored `best` is no model, so it is no change when the model is edited back to unset.
    let model = normalize_session_launch_setting(model).map(|model| readable_model(agent, &model));
    let effort = normalize_session_launch_setting(effort);
    // A session that chose no model takes the project's, else the workspace's project session one,
    // or for a hub session the workspace's hub session one.
    let effective_model = match &model {
        Some(model) => model.clone(),
        None => inherited_launch(project, workspace, agent).model,
    };
    let given = |value: &Option<Option<String>>, had: Option<&Option<Option<String>>>| {
        value.clone().filter(|_| had != Some(value)).flatten()
    };
    let (had_model, had_effort) = match checked {
        SettingsChecked::All => (None, None),
        SettingsChecked::Changed { model, effort } => (Some(model), Some(effort)),
    };
    LaunchCheck {
        agent,
        account_id,
        model: given(&model, had_model),
        effort: given(&effort, had_effort),
        effective_model,
    }
    .run(state)
    .await?;
    Ok((model, effort))
}

/// The project a session belongs to, if any, and its workspace, which its launch settings fall
/// back on.
pub(super) fn session_scope(
    state: &AppState,
    session: &Session,
) -> Result<(Option<Project>, Workspace)> {
    let project = match &session.project_id {
        Some(project_id) => Some(state.store.require_project(project_id)?),
        None => None,
    };
    let workspace = state.store.require_workspace(&session.workspace_id)?;
    Ok((project, workspace))
}

/// The model, reasoning effort and compatibility switches a user changed for a switch or a resume,
/// each absent to leave the session's own override as it is, `Some(None)` for unset (the default
/// model, see [`launch_settings::launch_default_model`], with Claude Code's own configuration
/// winning); a switch in `compatibility` is held with `Some(value)` and goes back to following
/// with `None`.
#[derive(Default)]
pub(crate) struct LaunchEdit {
    pub model: Option<Option<String>>,
    pub effort: Option<Option<String>>,
    pub compatibility: BTreeMap<String, Option<bool>>,
}

/// The overrides a session has once a [`LaunchEdit`] is applied to it.
pub(crate) struct LaunchOverrides {
    pub model: Option<Option<String>>,
    pub effort: Option<Option<String>>,
    pub compatibility: BTreeMap<String, bool>,
}

impl LaunchOverrides {
    /// Records the overrides as the session's own and tells every client.
    pub(crate) fn record(&self, state: &AppState, id: &str) -> Result<()> {
        state.set_session_launch(id, &self.model, &self.effort, &self.compatibility)
    }
}

/// The overrides `session` would have with `edit` applied, each value left unchanged keeping what
/// the session has, refused for a value the agent does not offer under `account_id` or a switch
/// the agent does not declare; `None` when there is nothing to change.
pub(super) async fn checked_launch_overrides(
    state: &Arc<AppState>,
    session: &Session,
    account_id: Option<String>,
    edit: LaunchEdit,
) -> Result<Option<LaunchOverrides>> {
    if edit.model.is_none() && edit.effort.is_none() && edit.compatibility.is_empty() {
        return Ok(None);
    }
    check_compatibility(session.agent, &edit.compatibility)?;
    let mut compatibility = session.compatibility.clone();
    apply_compatibility(&mut compatibility, &edit.compatibility);
    let (project, workspace) = session_scope(state, session)?;
    let checked = check_launch_settings(
        state,
        session.agent,
        account_id,
        project.as_ref(),
        &workspace,
        edit.model.or_else(|| session.model.clone()),
        edit.effort.or_else(|| session.effort.clone()),
        SettingsChecked::All,
    )
    .await?;
    Ok(Some(LaunchOverrides {
        model: checked.0,
        effort: checked.1,
        compatibility,
    }))
}

/// The index of a project session's place's memory as it stands now, which its role description
/// carries as a launch snapshot; empty for a hub session, whose index its instruction file
/// carries instead, and while Octoboard's memory is off.
fn launch_memory(
    state: &AppState,
    session: &Session,
    memory_enabled: bool,
) -> Result<Vec<crate::protocol::MemoryIndexEntry>> {
    let Some(project) = session.project_id.as_deref().filter(|_| memory_enabled) else {
        return Ok(Vec::new());
    };
    let project = state.store.require_project(project)?;
    Ok(state
        .store
        .memory_index(&super::memory::place_of(&project))?)
}

/// What the extension library gives a launch of `session`: the packages its assignment rules
/// resolve for its workspace, its kind and its agent, read out of their directories off the runtime.
/// Resolved at every launch, so a change of rules reaches new and restarted sessions; the versions
/// resolved are recorded as the session's with them (`extensions::resolve_for_launch`) before the
/// agent starts. The connectors' secrets are read from the credential store with them.
async fn launch_extensions(
    state: &Arc<AppState>,
    session: &Session,
) -> Result<crate::extensions::launch::LaunchExtensions> {
    let resolved = super::extensions::resolve_for_launch(state, session)?;
    if resolved.is_empty() {
        return Ok(Default::default());
    }
    let state = state.clone();
    Ok(tokio::task::spawn_blocking(move || {
        let mut gathered = crate::extensions::launch::LaunchExtensions::gather(&resolved);
        gathered.resolve_connector_secrets(&resolved, &state.store, &state.secrets);
        gathered.resolve_plugin_secrets(&state.store, &state.secrets);
        gathered
    })
    .await?)
}

/// The git workflow settings in force for a project session's project as this launch is assembled,
/// which shape the rule its role text carries; none for a hub session, which is given no rule.
fn launch_git_workflow_settings(
    state: &Arc<AppState>,
    session: &Session,
) -> Result<Option<GitWorkflowSettings>> {
    let Some(project_id) = session
        .project_id
        .as_ref()
        .filter(|_| session.kind == SessionKind::Project)
    else {
        return Ok(None);
    };
    let project = state.store.require_project(project_id)?;
    Ok(Some(crate::git_workflow::effective(
        &state.store,
        &project,
    )?))
}

/// Launches the agent for an already-stored session, through `launch` (`term::launch` outside the
/// tests, which cannot start an agent), as `asked` says (the task, the conversation to resume, the
/// terminal's appearance, the shell environment the caller resolved something from and which the
/// launch then uses, the notices the caller knows of, and the tier and early exit the launch
/// follows), and starts watching it. What it was asked is kept with the live session for a launch
/// one tier down to repeat after an early exit (`super::early_exit`). The launch outlives this
/// call if it is dropped before the holder has answered: see [`run_launch`].
pub(super) async fn start_process(
    daemon: &crate::state::DaemonState,
    claim: &crate::state::LaunchClaim,
    session: &Session,
    cwd: &Path,
    asked: LaunchAsked,
    launch: impl FnOnce(term::LaunchRequest) -> Result<term::Launch> + Send + 'static,
) -> Result<()> {
    let state = &**daemon;
    let task = asked.task.as_deref();
    let resume_agent_session_id = asked.resume_agent_session_id.as_deref();
    let terminal_appearance = asked.terminal_appearance;
    let shell_env = asked.shell_env.as_ref().map(|env| env.vars.clone());
    // Counted while a planned stop waits, so that it waits for the process to be registered: the
    // claim the caller holds was refused once the stop raised its handover barrier. Refused once
    // the stop has stopped waiting, as a launch claimed before the barrier and started after the
    // wait would start a terminal the stop never lists.
    let _tracked = state.track_change_unless_passed()?;
    // Every launch of an agent comes through here, which a clean-up run refuses.
    state.admit_launch()?;
    // Stamped now, not when the terminal is built after the shell snapshot and the spawn, so a
    // display a client reports in the meantime is the newer of the two.
    let display = crate::terminal::display::DisplaySeed::new(
        state.display_fallback.clone(),
        terminal_appearance,
    );
    // Read once, so that the instruction file, the tools offered, the memory text and the agent's
    // own memory all follow the same value of the setting.
    let memory_enabled = state.store.memory_enabled()?;
    // Refresh the instruction file on every workspace launch, resume and account switch. A missing
    // directory is left to the launch, whose refusal names it, rather than failing here on the write.
    if session.kind == SessionKind::Hub && cwd.is_dir() {
        super::workspace_workdir::refresh_hub_session_instructions_with(
            &state.store,
            &session.workspace_id,
            memory_enabled,
        )?;
    }
    let (model, effort) = launch_settings(state, session)?;
    // Where nothing up the chain names a model, Claude Code gets the best one the account may use
    // rather than choosing for itself, unless its own configuration names one: `shell_env` is the
    // snapshot the launch runs in (the one the caller resolved something from, else the launch's).
    let model = match model {
        Some(model) => Some(model),
        None => {
            launch_settings::launch_default_model(
                state,
                session.agent,
                session.config_dir.clone(),
                cwd,
                shell_env,
            )
            .await?
        }
    };
    // A sharing account's links are repaired before its agent starts, and the agent is told
    // where the shared directory is.
    let sharing = crate::accounts::shared_config::before_launch(state, session).await?;
    for notice in sharing.notices {
        state.broadcast(notice.about(&session.id));
    }
    // Reserved until the process is registered (see `run_launch`), and given up if it never is.
    let pending_launch = state
        .process_ledger
        .begin_launch(&session.id)
        .context("creating the launch's process containment")?;
    // The guard fails open: a list that cannot be built launches the session without it.
    let guard = match crate::cross_project_guard::for_session(state, session).await {
        Ok(guard) => guard,
        Err(err) => {
            tracing::warn!(session = %session.id, error = ?err, "cross-project guard: launching without it");
            None
        }
    };
    let extensions = launch_extensions(state, session).await?;
    // Issued per launch: the previous process is gone, and a token outliving it would let a
    // stale child act on this session.
    let mcp_token = state.issue_mcp_token(&session.id);
    // Only the connectors the launch is given: what the agent's provider takes, as the launch's
    // own servers are settled from (see `adapter::launch_servers`). A provider that keeps the
    // account's own server of a name (`Capabilities::overrides_account_mcp_servers` false: Codex,
    // Pi) skips the launch's of that name in its own adapter, from what it reads of the account,
    // which generic code does not know, so such a connector is granted all the same: the launch
    // holds the token but is never given a bridge to it, and the connector is one the session's
    // rules assign it.
    let capabilities = &session.agent.descriptor().capabilities;
    let granted_extensions = extensions
        .clone()
        .for_provider(capabilities.extensions, capabilities.connector_cwd)
        .0;
    let mut granted = granted_extensions.forwarded_connector_ids();
    granted.extend(granted_extensions.forwarded_plugin_server_keys());
    state.connector_auth.grant(&mcp_token, granted, |token| {
        state.session_for_mcp_token(token).is_some()
    });
    let settings = launch_provider_settings(state, session)?;
    let request = term::LaunchRequest {
        session_id: session.id.clone(),
        agent: session.agent,
        kind: session.kind,
        owner: owner_of(state, session)?,
        git_workflow: launch_git_workflow_settings(state, session)?,
        ask_questions_as_choices: state.store.ask_questions_as_choices()?,
        user_language: state.store.interface_language()?,
        memory: launch_memory(state, session, memory_enabled)?,
        memory_enabled,
        extensions,
        cwd: cwd.to_path_buf(),
        task: task.map(str::to_string),
        resume_agent_session_id: resume_agent_session_id.map(str::to_string),
        config_dir: session.config_dir.as_ref().map(PathBuf::from),
        settings,
        shared_default_dir: sharing.shared_default_dir,
        run_homes: state.agent_query_homes.clone(),
        model,
        effort,
        terminal_appearance,
        display,
        preresolved_shell_env: asked.shell_env.clone(),
        daemon_port: state.port,
        daemon_key: state.key.clone(),
        // A copy of the running build where the daemon updates itself: an update replaces its own
        // path with the new build, which helpers would run against this one.
        self_exe: crate::self_update::helpers::helper_exe(state).await,
        install_exe: state.install_exe.clone(),
        mcp_token,
        guard,
        process_tag: pending_launch.tag().clone(),
        notices: asked.notices.clone(),
        highest_tier: asked.highest_tier,
        early_exit: asked.early_exit.clone(),
        lower_tiers: state.lower_tiers.clone(),
        record_roots: session.record_roots.clone(),
    };
    // Read on this thread, for a launch one tier down to wait its notices on.
    let window = super::early_exit::early_exit_window();

    // The rest runs as a task of its own, not as part of the request this was asked in. A holder
    // that has not confirmed the start may have the program running, and may answer long after
    // that request has been dropped: until it does, the task keeps the launch's claim and its
    // place in the ledger, so the session stays claimed and unavailable, and registers what
    // started whether or not anyone is still waiting for it.
    let (report, outcome) = tokio::sync::oneshot::channel();
    tokio::spawn(run_launch(
        state.daemon_state(),
        claim.share(),
        pending_launch,
        request,
        launch,
        Asked { asked, window },
        report,
    ));
    outcome
        .await
        .unwrap_or_else(|_| Err(anyhow::anyhow!("the launch ended without an outcome")))
}

/// What a launch was asked, kept with its live session, and the early-exit window its notices
/// wait on when it follows an early exit.
struct Asked {
    asked: LaunchAsked,
    window: Duration,
}

#[cfg(test)]
impl Asked {
    /// A first launch at the enhanced tier, asked nothing of its own.
    fn plain() -> Self {
        Self {
            asked: LaunchAsked::new(None, None, None, None, Vec::new()),
            window: super::early_exit::early_exit_window(),
        }
    }
}

/// Starts the program of `request` through `launch`, registers it as the session's live process
/// and starts watching it, then hands the outcome to `report`. Holds `claim` and the
/// ledger's reservation until it is done, whoever is left to hear the outcome.
async fn run_launch(
    state: crate::state::DaemonState,
    claim: crate::state::LaunchClaim,
    _pending_launch: PendingLaunch,
    request: term::LaunchRequest,
    launch: impl FnOnce(term::LaunchRequest) -> Result<term::Launch> + Send + 'static,
    asked: Asked,
    report: tokio::sync::oneshot::Sender<Result<()>>,
) {
    let session_id = request.session_id.clone();
    // Launching snapshots the user's shell environment and forks a process, so it goes off the
    // runtime rather than holding up the socket it was asked on.
    let launched = match tokio::task::spawn_blocking(move || launch(request)).await {
        Ok(launched) => launched,
        Err(err) => Err(err.into()),
    };
    match launched {
        Ok(launched) => {
            let registered = register_launched(&state, &claim, &session_id, launched, asked);
            report.send(registered).ok();
        }
        Err(err) => {
            let Err(Err(err)) = report.send(Err(err)) else {
                return;
            };
            // The request that asked for the launch is gone, and with it what it would have done
            // about the failure: nothing is left to move the session out of `starting`.
            tracing::warn!(session = %session_id, %err, "a launch nobody waited for failed");
            state.revoke_mcp_tokens(&session_id);
            state.discard_outbox(&session_id);
            if let Err(err) = state.interrupt_session_record(&session_id) {
                tracing::warn!(session = %session_id, %err, "marking a session whose launch failed interrupted failed");
            }
        }
    }
}

/// Makes `launched` the live process of session `session_id`, under `claim`, and starts watching
/// it.
fn register_launched(
    state: &Arc<AppState>,
    claim: &crate::state::LaunchClaim,
    session_id: &str,
    mut launched: term::Launch,
    asked: Asked,
) -> Result<()> {
    // Octoboard's own account switch, or the restoring of a session after one, watches the
    // process come up and reports the outcome itself.
    if claim.watches_launch() {
        launched.session.watch_under_claim();
    }
    // An operation that watches the process come up relaunches it itself after an early exit.
    if claim.follows_launch() {
        launched.session.follow_under_claim();
    }
    if let Ok(session) = state.session_record(session_id) {
        super::extensions::record_overrides(state, &session, launched.server_override_check.take());
    }
    // A plugin server's sign-in is for the address its URL settled to in the environment the
    // launch ran with; one the launch's environment moves expires. Judged off the runtime's
    // threads, as it reads the store and the credential store.
    if let Some(env) = launched.captured_environment.take() {
        let state = state.clone();
        tokio::task::spawn_blocking(move || {
            if super::extensions::plugin_servers_recheck(&state, &env) {
                super::extensions::announce_now(&state);
            }
        });
    }
    let Asked { mut asked, window } = asked;
    let follows_early_exit = asked.early_exit.is_some();
    asked.recorded_conversation = launched.agent_session_id.clone();
    let task_from = asked.task_from.clone();
    launched.session.startup.keep_asked(asked);

    tracing::info!(
        session = %session_id,
        tier = ?launched.tier(),
        version = ?launched.agent_version(),
        "the agent's CLI started"
    );
    // The live map now says the session is running; the claim stays with `run_launch`, which
    // drops it once it is done with the launch.
    state.register_live(launched.session.clone());
    // The output of an earlier run is stale from here on: were this process to end without saving
    // (a daemon killed outright), it must not stand in for what this one printed. It goes after
    // `register_live`, so a client attaching meanwhile finds either the process or the saved
    // output, never neither (and a launch that fails leaves it to show). It also goes before
    // `watch_exit`, so the exit save of this process is never the one removed; `stop_all_sessions`
    // saves too, but only after `terminate` has returned, which waits on the process, long past
    // this point.
    state.forget_saved_output(session_id);
    super::exit_watch::watch_exit(state, launched.session.clone());
    trust::supervise(state, &launched.session);
    dialogs::watch(state, &launched.session);
    crate::session::hook_absence::watch(state, &launched.session, false);
    if let Some(agent_session_id) = launched.agent_session_id {
        if let Err(err) = state.set_agent_session_id(session_id, &agent_session_id) {
            // Registered already, and the caller will not watch it come up.
            state.release_launch_watch(session_id);
            return Err(err);
        }
    }
    // Kept for as long as the session, so that its records are still looked for there once the
    // environment no longer selects the directory.
    if let Some(root) = &launched.record_root {
        if let Err(err) = state.store.add_session_record_root(session_id, root) {
            state.release_launch_watch(session_id);
            return Err(err.into());
        }
    }
    // A launch without hooks from its start (bare) that has no conversation id says so with its
    // other notices, and as they are: once up, where it follows an early exit.
    launched
        .notices
        .extend(crate::session::hook_absence::launch_notice(
            state,
            &launched.session,
        ));
    if follows_early_exit {
        // A launch one tier down tells its notices once it is seen to stay up.
        super::early_exit::raise_once_up(
            state,
            &launched.session,
            launched.notices,
            launched.notices_at,
            window,
        );
    } else {
        for notice in launched.notices {
            if notice.standing {
                state.raise_standing_notice(session_id, notice, launched.notices_at);
            } else {
                state.broadcast(notice.about(session_id));
            }
        }
    }
    // Held like any message for a session still starting, until the hold for its startup screens
    // lets it through (`trust::supervise`). That hold may have ended between the registration
    // above and here, with nothing queued to write, so a drain is asked for now: nothing else is
    // coming to ask for one in a session nobody writes to.
    if let Some(task) = launched.first_message {
        launched.session.note_first_task_queued();
        if let Err(err) = state.queue_first_task(session_id, &task, task_from.as_deref()) {
            state.release_launch_watch(session_id);
            return Err(err);
        }
        if let Ok(session) = state.session_record(session_id) {
            state.spawn_flush_outbox(session_id, state.agent_status(&session));
        }
    }
    Ok(())
}

/// Whether a launch one tier down can be started after an early exit: always, except under test,
/// where only a test that installed a stand-in for it (`AppState::relauncher`) relaunches, since
/// a test cannot start an agent and the other tests' stand-ins end as they please.
pub(crate) fn can_relaunch(
    #[cfg_attr(not(test), allow(unused_variables))] state: &AppState,
) -> bool {
    #[cfg(test)]
    {
        state.relauncher.lock().unwrap().is_some()
    }
    #[cfg(not(test))]
    true
}

/// What starts the agent of a launch one tier down after an early exit: `term::launch`, or under
/// test what the test installed (`AppState::relauncher`), since a test cannot start an agent.
fn relauncher(
    #[cfg_attr(not(test), allow(unused_variables))] state: &AppState,
) -> term::Relauncher {
    #[cfg(test)]
    if let Some(relauncher) = state.relauncher.lock().unwrap().clone() {
        return relauncher;
    }
    Arc::new(term::launch)
}

/// Starts the process of session `id` again one tier down after its launch exited as it started
/// (`super::early_exit`), under `claim`, through the shared launch entry, so that `admit_launch`
/// and every refusal apply: the same request (`relaunch.asked`), at the tier `relaunch.tier`
/// allows, handed the early exit. The session's record, which the caller set back to starting,
/// goes back to `relaunch.previous_status` once the process is registered. A new conversation
/// forgets the id the exited launch recorded for it, which named a conversation that never
/// started.
pub(crate) async fn relaunch_after_early_exit(
    state: &Arc<AppState>,
    claim: &crate::state::LaunchClaim,
    id: &str,
    relaunch: EarlyExitRelaunch,
) -> Result<()> {
    let EarlyExitRelaunch {
        mut asked,
        exit,
        tier,
        previous_status,
        ran_as: _,
    } = relaunch;
    let session = state.session_record(id)?;
    if session.status == SessionStatus::Archived {
        return Err(session_archived(id));
    }
    if state.live_session(id).is_some() {
        return Err(CodedError::raised(
            error_code::SESSION_ALREADY_RUNNING,
            "this session is already running",
            &[("session", id)],
        ));
    }
    let cwd = session_cwd(state, &session)?;
    if asked.resume_agent_session_id.is_none() {
        if let Some(stale) = asked.recorded_conversation.take() {
            state.forget_agent_session_id(id, &stale)?;
        }
    }
    tracing::info!(
        session = %id,
        from = ?asked.highest_tier,
        to = ?tier,
        "relaunching the agent one tier down after it exited as it started"
    );
    asked.highest_tier = tier;
    asked.early_exit = Some(exit);
    let launch = relauncher(state);
    start_process(
        &state.daemon_state(),
        claim,
        &session,
        &cwd,
        asked,
        move |request| launch(request),
    )
    .await?;
    if previous_status != SessionStatus::Starting {
        if let Some(restored) = state.store.update_session_lifecycle_if(
            id,
            SessionStatus::Starting,
            previous_status,
            None,
        )? {
            state.publish_session(&restored);
        }
    }
    Ok(())
}

/// Ends one session's process, waiting out the graceful period the agents' shutdown hooks depend
/// on, on a blocking thread. This is the whole of "ending a process" and nothing more: it decides
/// no status, archives nothing and reaches no other session. What archiving adds around it — the
/// status, and whatever later follows an archived session to the sessions bound to it — is
/// `archive_session`'s, which is why a switch of the session's account stops the process through
/// this and not through archiving. Answers whether it found the process running and stopped it
/// (see [`LiveSession::end`]), which the exit watcher reads to know the end was asked for.
///
/// The process ledger reads the table first, so that what the agent started a moment ago is
/// attributed to its launch while its chain through the agent still shows.
///
/// Counted by the handover barrier until the process has ended, from this call on rather than
/// from when the blocking thread starts, so that a planned stop waits for an end an archive or a
/// deletion began and returned before; never refused, since what began it was admitted.
pub(crate) fn stop_process(
    state: &Arc<AppState>,
    live: Arc<LiveSession>,
) -> tokio::task::JoinHandle<bool> {
    let ledger = Arc::clone(&state.process_ledger);
    let tracked = state.track_change();
    tokio::task::spawn_blocking(move || {
        let _tracked = tracked;
        ledger.scan_before_ending();
        live.end()
    })
}

/// [`stop_process`], answering with the trees of the session's launches that were running before
/// it was stopped as well, so a restart can tell what it ended. The listing reads the table, and
/// the read before the end is made again right after it, to keep what the agent started meanwhile
/// attributed while its chain through the agent still shows. Counted by the handover barrier as
/// [`stop_process`] is.
pub(crate) fn stop_process_listing_trees(
    state: &Arc<AppState>,
    live: Arc<LiveSession>,
) -> tokio::task::JoinHandle<(bool, Vec<ProcessTree>)> {
    let ledger = Arc::clone(&state.process_ledger);
    let tracked = state.track_change();
    tokio::task::spawn_blocking(move || {
        let _tracked = tracked;
        let running = ledger.trees_of_sessions(std::slice::from_ref(&live.id), Duration::ZERO);
        ledger.scan_before_ending();
        (live.end(), running)
    })
}

/// How long an operation that restarts a session waits for a process to be seen gone and recorded
/// down, which the exit watcher does on its own schedule: an account switch, a model change and a
/// change of an account's sharing wait this long for a process they ended, and the switch and the
/// model change also for a relaunched one that did not come up. Far above that schedule plus the
/// graceful period: reaching it means the process would not die, and an operation that ended it
/// does not go on: it answers `session_did_not_stop`, or its own code (the model change's
/// `model_change_did_not_stop`, the sharing change's `sharing_session_did_not_stop`). For a
/// relaunched process the operation is failing already, so reaching it is only logged.
pub(crate) const SWITCH_STOP_TIMEOUT: Duration = Duration::from_secs(30);

/// Waits for the exit watcher to have seen the session's process gone and recorded the session as
/// without a process — the state a relaunch starts from, and the one thing that must be true
/// before the watcher can no longer write over what the relaunch records.
pub(crate) async fn wait_until_down(state: &Arc<AppState>, id: &str) -> Result<()> {
    wait_until_down_within(state, id, SWITCH_STOP_TIMEOUT).await
}

/// [`wait_until_down`], giving up after `timeout`.
pub(crate) async fn wait_until_down_within(
    state: &Arc<AppState>,
    id: &str,
    timeout: Duration,
) -> Result<()> {
    let deadline = Instant::now() + timeout;
    while state.live_session(id).is_some() || !state.session_record(id)?.status.has_no_process() {
        if Instant::now() >= deadline {
            // The process may still be running, with nothing recorded and nothing copied.
            return Err(CodedError::raised(
                error_code::SESSION_DID_NOT_STOP,
                "the session's process did not end in time, so it was not switched",
                &[("session", id)],
            ));
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    Ok(())
}

/// How long an operation that ended a session's process waits for it to be recorded down, which a
/// restart and an open in the agent's application do: [`SWITCH_STOP_TIMEOUT`], shortened by a
/// test.
#[cfg_attr(not(test), allow(unused_variables))]
fn stop_timeout(state: &AppState) -> Duration {
    #[cfg(test)]
    if let Some(shorter) = *state.restart_stop_timeout.lock().unwrap() {
        return shorter;
    }
    SWITCH_STOP_TIMEOUT
}

/// Waits for `id`, a session a restart or an open in the agent's application ended, to be recorded
/// down, for [`stop_timeout`].
pub(crate) async fn wait_until_stopped(state: &Arc<AppState>, id: &str) -> Result<()> {
    wait_until_down_within(state, id, stop_timeout(state)).await
}

/// Whether the relaunched process is still running after `settle`.
pub(super) async fn came_up(live: &Arc<LiveSession>, settle: Duration) -> bool {
    let deadline = Instant::now() + settle;
    while Instant::now() < deadline {
        if poll_exit_off_runtime(live).await {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    !poll_exit_off_runtime(live).await
}

pub(super) fn session_cwd(state: &Arc<AppState>, session: &Session) -> Result<PathBuf> {
    state
        .store
        .session_working_directory(session)
        .map_err(Into::into)
}

#[cfg(test)]
mod tests;
