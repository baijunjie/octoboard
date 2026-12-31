//! Opening a session: resolving what a request opens, recording it as starting, settling its
//! launch, and refusing beforehand a session that could not be opened.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;

use anyhow::Result;
use uuid::Uuid;

use crate::agents::launch_settings::{apply_compatibility, check_compatibility};
use crate::env_shell;
use crate::protocol::{
    nested_params, notice_code, AgentId, CodedError, Notice, Origin, Project, Role, Session,
    SessionKind, SessionStatus, TerminalAppearance, Workspace,
};
use crate::session::term;
use crate::state::AppState;
use crate::store::LOCAL_HOST_ID;
use crate::text::trimmed_or_none;
use crate::time::now_millis;

use super::accounts::{refuse_unless_account_usable, AccountGate};
use super::bindings::resolve_owner;
use super::launch::{check_launch_settings, start_process, stop_process, SettingsChecked};
use super::resume::{
    checked_resume_id, locate_conversation_to_resume, refuse_if_conversation_recorded,
};
use super::Followup;
use crate::accounts::choice::{
    first_openable_agent, no_usable_account, opening_choice, refuse_if_agent_unavailable,
    refuse_unless_agent_added, session_account, session_agent,
};

/// One session to open. A struct rather than a parameter list because the two callers differ in
/// more than one field — the user opening a session by hand, and the hub session dispatching
/// one — and the fields that differ are all optional strings that would otherwise be positional.
#[derive(Clone)]
pub struct OpenRequest {
    pub workspace_id: String,
    pub project_id: Option<String>,
    pub agent: Option<AgentId>,
    /// The account chosen for this session, kept whatever its state: `Some(None)` is the default
    /// account. `None` has one of the agent's usable accounts taken (see
    /// [`crate::accounts::choice::opening_choice`]).
    pub account: Option<Option<String>>,
    /// A model or effort override, preserving absent versus explicitly unset.
    pub model: Option<Option<String>>,
    pub effort: Option<Option<String>>,
    /// The compatibility switches the session holds its own value for, by setting id: `Some`
    /// holds the value, `None` follows the project's (else the workspace's, else the agent's).
    /// Checked against the session's agent when the session is opened.
    pub compatibility: BTreeMap<String, Option<bool>>,
    pub task: Option<String>,
    pub title: Option<String>,
    pub default_title: Option<String>,
    pub origin: Origin,
    /// The session this (project) session should report to — a hub session, or an unbound
    /// project session of the same project — or `None` for one outside the orchestration. Ignored
    /// when a hub session itself is being opened, which is never bound.
    pub bound_to: Option<String>,
    /// The agent's own id of a conversation started outside Octoboard, which this (project)
    /// session continues instead of starting one. What is refused is in [`checked_resume_id`]; a
    /// record [`locate_conversation_to_resume`] does not find is told, not refused.
    pub resume_agent_session_id: Option<String>,
    /// The id to record the session under, for a caller that needs it before the session exists
    /// (a handoff names its package by it); `None` makes a new one.
    pub session_id: Option<String>,
    /// The appearance of the terminal this launch will be shown in. Not recorded on the session.
    /// See `protocol::TerminalAppearance`.
    pub terminal_appearance: Option<TerminalAppearance>,
}

/// A session that is recorded and published as `starting`, whose agent process is still to be
/// launched. The launch claim is held from here until [`finish_open`] has settled it, so nothing
/// else launches, switches or deletes the session meanwhile.
struct StartingSession {
    claim: crate::state::LaunchClaim,
    session: Session,
    cwd: PathBuf,
    /// The prompt the launch starts with: a new session's first task, or the instruction of a
    /// resume whose provider takes it there.
    task: Option<String>,
    /// The instruction of a resume whose provider takes no launch prompt, queued as a message
    /// once the launch begins.
    queued_instruction: Option<String>,
    /// The outside conversation the session continues, if it was opened with one.
    resume_agent_session_id: Option<String>,
    /// The login-shell snapshot that conversation's record was found with, which the launch must
    /// use too (see [`term::LaunchRequest::preresolved_shell_env`]).
    resume_shell_env: Option<env_shell::LaunchEnv>,
    /// See [`OpenRequest::terminal_appearance`].
    terminal_appearance: Option<TerminalAppearance>,
    /// What the opening already knows the launch has to tell (see
    /// [`term::LaunchRequest::notices`]).
    notices: Vec<Notice>,
}

/// Opens a session and returns it once it has launched: running, or with the launch's refusal
/// as the error and nothing left behind. For a caller that has nothing to show before the agent
/// is up — an agent's `open_session` tool, or the approval of a session request — which
/// would otherwise be told of a session that may yet vanish. The user's window uses
/// [`open_session_detached`].
pub async fn open_session(state: &Arc<AppState>, request: OpenRequest) -> Result<Session> {
    open_session_with(state, request, term::launch).await
}

/// [`open_session`], launching through `launch`: `term::launch` outside the tests, which cannot
/// start an agent.
pub(crate) async fn open_session_with(
    state: &Arc<AppState>,
    request: OpenRequest,
    launch: impl FnOnce(term::LaunchRequest) -> Result<term::Launch> + Send + 'static,
) -> Result<Session> {
    let starting = begin_open(state, request, AccountGate::SignedIn).await?;
    finish_open(&state.commit_job(), starting, launch)
        .await
        .map_err(OpenError::into_error)
}

/// Wait for the launch result as in [`open_session`], with the same sign-in policy
/// as a user opening a session from a window.
pub(super) async fn open_for_connector(
    state: &Arc<AppState>,
    request: OpenRequest,
) -> Result<Session> {
    let starting = begin_open(state, request, AccountGate::OwnOpen).await?;
    finish_open(&state.commit_job(), starting, term::launch)
        .await
        .map_err(OpenError::into_error)
}

/// Opens a session and returns it as soon as it is recorded and published as `starting`, so a
/// client can show it at once: launching snapshots the user's shell environment and forks the
/// agent, which can take seconds on a busy machine. The launch is the returned [`Followup`]'s, to
/// run once the session has been handed to the client; the session's `session_upserted` then says
/// it is up, and one that could not be launched is deleted again and reported with a
/// `launch_failed` `session_notice`. As the user's own request it is not refused for an account
/// last read as logged out: the session opens and is told so (`account_sign_in_unconfirmed`).
pub async fn open_session_detached(
    state: &Arc<AppState>,
    request: OpenRequest,
) -> Result<(Session, Followup)> {
    open_detached_with(state, request, term::launch).await
}

/// [`open_session_detached`], launching through `launch`: `term::launch` outside the tests, which
/// cannot start an agent.
async fn open_detached_with(
    state: &Arc<AppState>,
    request: OpenRequest,
    launch: impl FnOnce(term::LaunchRequest) -> Result<term::Launch> + Send + 'static,
) -> Result<(Session, Followup)> {
    let starting = begin_open(state, request, AccountGate::OwnOpen).await?;
    let opened = starting.session.clone();
    let state = state.daemon_state();
    let runtime = tokio::runtime::Handle::current();
    let followup = Followup(Some(Box::new(move || {
        runtime.spawn(async move {
            let session = starting.session.clone();
            match finish_open(&state, starting, launch).await {
                Ok(_) => {}
                Err(OpenError::Launch(err)) => report_failed_launch(&state, &session, &err),
                // The process is up and the session stays; only settling it after the launch failed.
                Err(OpenError::Settling(err)) => {
                    tracing::warn!(session = %session.id, %err, "settling a launched session failed");
                }
            }
        });
    })));
    Ok((opened, followup))
}

/// Tells every client that the launch of `session` failed with `err`. The session is normally
/// already deleted; if it could not be deleted it is left interrupted, and the notice is sent all
/// the same. The notice carries the failure's own code as `reason_code` and its params beside
/// `title` and `reason` (the English account), so a client words the reason itself.
pub(crate) fn report_failed_launch(state: &Arc<AppState>, session: &Session, err: &anyhow::Error) {
    let (params, reason) = nested_params(err, &[("title", session.title.as_str())]);
    state.broadcast(
        Notice {
            code: notice_code::LAUNCH_FAILED,
            message: format!("could not start {}: {reason}", session.title),
            params,
            standing: false,
            skipped: Vec::new(),
        }
        .about(&session.id),
    );
}

/// Why [`finish_open`] did not leave a running session.
enum OpenError {
    /// The agent could not be launched, and the session is deleted again.
    Launch(anyhow::Error),
    /// The agent is up, but recording that failed.
    Settling(anyhow::Error),
}

impl OpenError {
    fn into_error(self) -> anyhow::Error {
        match self {
            Self::Launch(err) | Self::Settling(err) => err,
        }
    }
}

/// What opening a session settles from its request before anything is awaited, launched or
/// recorded, and refuses for what cannot be opened.
pub(super) struct ResolvedOpen {
    kind: SessionKind,
    cwd: PathBuf,
    project: Option<Project>,
    workspace: Workspace,
    default_title: String,
    resume_agent_session_id: Option<String>,
    bound_to: Option<String>,
    role: Role,
    /// The agent the opening starts from: the one it names, else its target's default.
    pub(super) preferred: AgentId,
    /// The agent it opens with: `preferred`, or another one [`resolve_open_trying`] went on to.
    pub(super) agent: AgentId,
    pub(super) account_id: Option<String>,
    config_dir: Option<String>,
}

/// Resolves what an opening for someone other than the user at a window opens from `request`,
/// refusing an unknown workspace, project or owner, an agent that is not available or not added, an
/// account of another agent, and a disabled account or one found not logged in. A used-up account
/// is not refused: a session may open on one all the same.
#[cfg(test)]
pub(super) fn resolve_open(state: &Arc<AppState>, request: &OpenRequest) -> Result<ResolvedOpen> {
    resolve_open_with(state, request, AccountGate::SignedIn)
}

/// [`resolve_open`], refusing the account's states that `gate` names.
pub(super) fn resolve_open_with(
    state: &Arc<AppState>,
    request: &OpenRequest,
    gate: AccountGate,
) -> Result<ResolvedOpen> {
    resolve_open_trying(state, request, gate, false)
}

/// [`resolve_open_with`], which with `other_agents` goes on to the other added agents when the
/// agent `request` resolves to has no account that can be used. Only a scheduled task that leaves
/// its agent to the run asks for that: every other opening is refused instead.
pub(super) fn resolve_open_trying(
    state: &Arc<AppState>,
    request: &OpenRequest,
    gate: AccountGate,
    other_agents: bool,
) -> Result<ResolvedOpen> {
    let workspace = state.store.require_workspace(&request.workspace_id)?;

    let (kind, cwd, project, default_title) = match &request.project_id {
        Some(project_id) => {
            let project = state.store.require_project(project_id)?;
            let cwd = PathBuf::from(&project.path);
            let title = project.name.clone();
            (SessionKind::Project, cwd, Some(project), title)
        }
        None => {
            let workdir = PathBuf::from(&workspace.workdir);
            // The store reads the current workspace name when inserting the session.
            (SessionKind::Hub, workdir, None, String::new())
        }
    };

    // Before `bound_to` is resolved, which would drop a hub session's request for one.
    let resume_agent_session_id = checked_resume_id(
        state,
        kind,
        request.project_id.as_deref(),
        request.bound_to.as_deref(),
        request.resume_agent_session_id.clone(),
    )?;
    let owner = resolve_owner(
        state,
        &request.workspace_id,
        request.project_id.as_deref(),
        kind,
        request.bound_to.clone(),
    )?;

    // A session opened under a hub session is a coordinator and may open sessions of its own;
    // one opened under a project coordinator is a worker, which keeps orchestration two levels
    // deep. One with no parent is a coordinator too.
    let role = match &owner {
        Some(owner) if owner.kind == SessionKind::Project => Role::Worker,
        _ => Role::Coordinator,
    };
    let bound_to = owner.map(|owner| owner.id);

    let preferred = session_agent(request.agent, project.as_ref(), &workspace);
    // With the accounts unchecked, their state does not decide the agent either.
    let (starts_on, other_agents) = if gate == AccountGate::Unchecked && other_agents {
        (first_openable_agent(state, preferred)?, false)
    } else {
        (preferred, other_agents)
    };
    // A conversation to resume is in one account's records, so it is never looked for elsewhere.
    let searches = request.account.is_none() && request.resume_agent_session_id.is_none();
    let (agent, chosen) = if searches {
        opening_choice(
            state,
            starts_on,
            &workspace,
            project.as_ref(),
            None,
            other_agents,
        )?
    } else {
        (preferred, request.account.clone())
    };
    let (account_id, config_dir) =
        match settled_account(state, agent, &workspace, project.as_ref(), chosen, gate) {
            Ok(settled) => settled,
            // The choice found nothing `gate` admits, which one account's refusal would not say.
            Err(err) if searches => {
                return Err(no_usable_account(state, preferred, other_agents)?.unwrap_or(err));
            }
            Err(err) => return Err(err),
        };
    Ok(ResolvedOpen {
        kind,
        cwd,
        project,
        workspace,
        default_title,
        resume_agent_session_id,
        bound_to,
        role,
        preferred,
        agent,
        account_id,
        config_dir,
    })
}

/// The account a session of `agent` launches with and its directory ([`session_account`]), or the
/// refusal of the agent (missing or not added) or of the account's state that `gate` names.
fn settled_account(
    state: &Arc<AppState>,
    agent: AgentId,
    workspace: &Workspace,
    project: Option<&Project>,
    chosen: Option<Option<String>>,
    gate: AccountGate,
) -> Result<(Option<String>, Option<String>)> {
    refuse_if_agent_unavailable(state, agent)?;
    // After the availability check, as in the UI, where "not installed" wins over "not added".
    refuse_unless_agent_added(state, agent)?;

    let (account_id, config_dir) = session_account(state, agent, workspace, project, chosen)?;
    refuse_unless_account_usable(
        state,
        agent,
        account_id.as_deref(),
        config_dir.as_deref(),
        gate,
    )?;
    if gate != AccountGate::Unchecked {
        // Asked again by the launch under its claim; asked here so that nothing is recorded.
        crate::accounts::shared_config::refuse_if_changing(state, account_id.as_deref())?;
    }
    Ok((account_id, config_dir))
}

/// Everything of opening a session that precedes launching its agent: the refusals of the
/// account's states that `gate` names among them, the record (`starting`) and its publication.
async fn begin_open(
    state: &Arc<AppState>,
    request: OpenRequest,
    gate: AccountGate,
) -> Result<StartingSession> {
    // Refused before a row is inserted or a session published: a clean-up run opens none.
    state.admit_launch()?;
    let ResolvedOpen {
        kind,
        cwd,
        project,
        workspace,
        default_title,
        resume_agent_session_id,
        bound_to,
        role,
        preferred: _,
        agent,
        account_id,
        config_dir,
    } = resolve_open_with(state, &request, gate)?;
    // What a gate that lets a signed-out account through tells the session instead: raised with
    // the launch's own notices and kept in its terminal's meta.
    let mut notices: Vec<Notice> = match gate {
        AccountGate::OwnOpen => crate::accounts::choice::sign_in_unconfirmed_notice(
            state,
            agent,
            account_id.as_deref(),
            config_dir.as_deref(),
        )?
        .into_iter()
        .collect(),
        _ => Vec::new(),
    };
    let OpenRequest {
        workspace_id,
        project_id,
        model,
        effort,
        compatibility,
        task,
        title,
        origin,
        session_id,
        terminal_appearance,
        ..
    } = request;
    check_compatibility(agent, &compatibility)?;
    let mut held = BTreeMap::new();
    apply_compatibility(&mut held, &compatibility);
    // A record not found is no refusal: the session opens on the agent's own resume and is told.
    let (resume_shell_env, not_found) = match resume_agent_session_id.clone() {
        Some(id) => {
            let dir = config_dir.clone();
            tokio::task::spawn_blocking(move || {
                locate_conversation_to_resume(
                    agent,
                    dir.as_deref(),
                    &id,
                    env_shell::launch_snapshot,
                )
            })
            .await??
        }
        None => (None, None),
    };
    notices.extend(not_found);
    let (model, effort) = check_launch_settings(
        state,
        agent,
        account_id.clone(),
        project.as_ref(),
        &workspace,
        model,
        effort,
        SettingsChecked::All,
    )
    .await?;
    let title = trimmed_or_none(title.as_deref());
    let default_title = trimmed_or_none(request.default_title.as_deref())
        .or_else(|| (kind == SessionKind::Project).then_some(default_title));
    let started_at = now_millis();

    let session = Session {
        id: session_id.unwrap_or_else(|| Uuid::new_v4().to_string()),
        agent,
        // Recorded with `has_conversation`, so an interrupt before the first prompt does not drop
        // the id on a relaunch (see [`resumable_agent_session_id`]).
        agent_session_id: resume_agent_session_id.clone(),
        workspace_id,
        project_id,
        host_id: LOCAL_HOST_ID.to_string(),
        kind,
        origin,
        title: title
            .clone()
            .or_else(|| default_title.clone())
            .unwrap_or_default(),
        default_title,
        // Until the process is up; `finish_open` moves it to what the launch implies.
        status: SessionStatus::Starting,
        terminal_title: None,
        record_titles: Default::default(),
        record_roots: Vec::new(),
        background_tasks: Vec::new(),
        switching_account: false,
        at_usage_limit: false,
        paused: false,
        prompt_on_launch: false,
        screen_inexact: false,
        holder_link: None,
        interaction: None,
        pending_question_set: None,
        push_observation: None,
        standing_notices: Vec::new(),
        default_effort: None,
        context: None,
        observed_model: None,
        observed_effort: None,
        has_conversation: resume_agent_session_id.is_some(),
        // Resolved now and kept: a resume must find the transcript where the first launch put it,
        // whatever the workspace's reference says by then.
        account_id,
        config_dir,
        model,
        effort,
        compatibility: held,
        role,
        bound_to,
        // Assigned by `insert_hub_session` below for a hub session; a project session
        // carries no colour or ordinal of its own.
        colour: None,
        ordinal: None,
        pinned: false,
        locked: false,
        send_mode: Default::default(),
        started_at,
        status_changed_at: started_at,
        ended_at: None,
    };
    let session = if kind == SessionKind::Hub {
        state.store.insert_hub_session(session, title)?
    } else {
        // `bound_to` was resolved before the launch check above awaited, so the owner may since
        // have been deleted, or have bound itself to a project session or been handed to one, and
        // so can no longer own sessions: a binding that lands in between must not leave a third
        // level. The store checks the owner in the insert itself, and once this row exists the
        // owner can neither be deleted nor change either way. Nothing has been launched yet. An
        // owner archived in between is refused too, as `resolve_owner` would have.
        match &session.bound_to {
            Some(owner) => {
                if !state.store.insert_session_under_owner(&session, owner)? {
                    return Err(match state.store.get_session(owner)? {
                        None => CodedError::unknown_session(owner),
                        Some(found) if found.status == SessionStatus::Archived => {
                            CodedError::unknown_session(owner)
                        }
                        Some(_) => anyhow::anyhow!(
                            "`{owner}` can no longer own sessions: it was bound to a project \
                             session while this one was being opened"
                        ),
                    });
                }
            }
            None => state.store.insert_session(&session)?,
        }
        session
    };
    // From the insert on, every refusal below leaves the guard to delete the row again.
    let daemon = state.commit_job();
    let state = &*daemon;
    let recorded = UnrecordOnDrop::new(state, &session.id);
    // The duplicate check ran before the awaits above, so another request may have recorded the
    // same conversation since. Nothing has been launched yet.
    if let (SessionKind::Project, Some(id)) = (kind, &resume_agent_session_id) {
        refuse_if_conversation_recorded(
            state,
            id,
            session.project_id.as_deref(),
            Some(&session.id),
        )?;
    }
    let claim = state.begin_launch(&session.id)?;
    // A directory change can land while account and model checks are pending.
    let cwd = match &session.project_id {
        Some(id) => PathBuf::from(state.store.require_project(id)?.path),
        None => cwd,
    };
    recorded.keep();
    // A task of nothing but whitespace is no task: no agent sends an empty prompt.
    let task = task.filter(|task| !term::is_blank_once_stripped(task));
    // A task given with a conversation to resume is that resume's instruction, and reaches the
    // agent as a relaunch's does: as the launch prompt where the provider takes one on a resume,
    // queued as a message otherwise, since a plan gives a resume no prompt of its own accord.
    let (task, queued_instruction) = match resume_agent_session_id {
        Some(_) => {
            let (prompt, queued) =
                super::launch::route_instruction(session.agent, true, task.as_deref());
            (prompt, queued.map(str::to_string))
        }
        None => (task, None),
    };
    if task.is_some() || queued_instruction.is_some() {
        state.expect_prompt_on_launch(&session.id);
    }
    state.publish_session(&session);
    Ok(StartingSession {
        claim,
        session,
        cwd,
        task,
        queued_instruction,
        resume_agent_session_id,
        resume_shell_env,
        terminal_appearance,
        notices,
    })
}

/// Deletes the row [`begin_open`] has inserted unless [`Self::keep`] is called, so that a refusal
/// after the insert leaves no session stuck in `starting`: nothing would ever move it, and
/// `starting` sessions refuse deletion and resume.
struct UnrecordOnDrop {
    state: Arc<AppState>,
    id: String,
    kept: bool,
}

impl UnrecordOnDrop {
    fn new(state: &Arc<AppState>, id: &str) -> Self {
        Self {
            state: state.clone(),
            id: id.to_string(),
            kept: false,
        }
    }

    fn keep(mut self) {
        self.kept = true;
    }
}

impl Drop for UnrecordOnDrop {
    fn drop(&mut self) {
        if self.kept {
            return;
        }
        if let Err(err) = self.state.store.delete_session(&self.id) {
            tracing::warn!(
                session = %self.id,
                %err,
                "deleting a session whose opening was refused failed"
            );
            // The row stays, so it must not stay `starting`.
            mark_interrupted(&self.state, &self.id);
        }
    }
}

/// Launches the agent of a session [`begin_open`] recorded, through `launch`, and publishes it
/// running. Without a process the session is deleted again: nothing ran, so there is nothing to
/// resume, and a session in the tree that never existed would only mislead.
async fn finish_open(
    daemon: &crate::state::DaemonState,
    starting: StartingSession,
    launch: impl FnOnce(term::LaunchRequest) -> Result<term::Launch> + Send + 'static,
) -> Result<Session, OpenError> {
    let state = &**daemon;
    let StartingSession {
        claim,
        session,
        cwd,
        task,
        queued_instruction,
        resume_agent_session_id,
        resume_shell_env,
        terminal_appearance,
        notices,
    } = starting;
    // Read inside the launch's own result: a failure here is one before anything ran, which is
    // the same as a launch that failed, and must delete the session the same way.
    let started = async {
        let recorded = state.session_record(&session.id)?;
        // Archived in the moment before the launch began: the user has already said they do not
        // want it, and there is nothing to end.
        if recorded.status != SessionStatus::Starting {
            return Ok(Some(recorded));
        }
        // Queued once the launch is certain to be tried, so an opening that never launched
        // leaves nothing behind; a launch that fails discards the queue below.
        if let Some(instruction) = &queued_instruction {
            state.queue_relaunch_instruction(&session.id, instruction);
        }
        // The snapshot the conversation to resume was found with is the one the launch must use.
        // The notices the opening already knows go with the launch's own.
        start_process(
            daemon,
            &claim,
            &session,
            &cwd,
            crate::session::relaunch::LaunchAsked {
                // A session another session opened has its task from that one, which it reports to;
                // one the user or a schedule opened may report to a session too.
                task_from: session
                    .bound_to
                    .clone()
                    .filter(|_| session.origin == Origin::Session),
                ..crate::session::relaunch::LaunchAsked::new(
                    task.clone(),
                    resume_agent_session_id,
                    terminal_appearance,
                    resume_shell_env,
                    notices,
                )
            },
            launch,
        )
        .await
        .map(|()| None)
    }
    .await;
    match started {
        Ok(Some(archived)) => Ok(archived),
        Ok(None) => settle_started(
            state,
            &session,
            task.is_some(),
            queued_instruction.is_some(),
        )
        .map_err(OpenError::Settling),
        Err(err) => {
            state.revoke_mcp_tokens(&session.id);
            state.discard_outbox(&session.id);
            // The claim is held through the deletion, so nothing acts on the session half-gone.
            if let Err(discard_err) = state.discard_session(&session.id) {
                tracing::warn!(session = %session.id, err = %discard_err, "deleting a session whose launch failed failed");
                // The row stays, so it must not stay `starting`: nothing would ever move it, and
                // `starting` sessions refuse deletion and resume.
                mark_interrupted(state, &session.id);
            }
            drop(claim);
            Err(OpenError::Launch(err))
        }
    }
}

/// Moves a session that has no process out of `starting`, to the status a click resumes from.
fn mark_interrupted(state: &Arc<AppState>, id: &str) {
    if let Err(err) = state.interrupt_session_record(id) {
        tracing::warn!(session = %id, %err, "marking a session that failed to launch interrupted failed");
    }
}

/// Moves a session whose process is up from `starting` to what the launch implies, and returns its
/// record.
fn settle_started(
    state: &Arc<AppState>,
    session: &Session,
    has_task: bool,
    instruction_queued: bool,
) -> Result<Session> {
    // A session opened without a task is sitting at its prompt, not working. This also matters for
    // Codex specifically: its `SessionStart` hook does not fire until the first prompt submission,
    // so an optimistic `working` here would stay until the user typed. Conditional on it still
    // starting: the agent's own first hook may have moved it on already, and an archive that landed
    // while the process was being forked stands.
    // A first task the launch queued as a message (`LaunchPlan::first_message`) has started no
    // turn yet: the agent sits at its prompt, or at a startup screen the trust watch shows, as a
    // session opened without a task does, and its own hook says it works once the message is in.
    let first_task_queued = state
        .live_session(&session.id)
        .is_some_and(|live| live.first_task_queued());
    let up = if has_task && !first_task_queued {
        SessionStatus::Working
    } else {
        SessionStatus::Idle
    };
    let settled = state.apply_reported_status_if(&session.id, SessionStatus::Starting, up)?;
    // A resume's instruction that was queued (`StartingSession::queued_instruction`) is in the
    // same place: the session is idle until it is written.
    if first_task_queued || instruction_queued {
        // The queue is written only to a session that reads as idle or working, which a drain
        // asked for while it still read as starting found it not to be.
        if let Ok(record) = state.session_record(&session.id) {
            state.spawn_flush_outbox(&session.id, state.agent_status(&record));
        }
    }
    if !settled {
        let record = state.session_record(&session.id)?;
        if record.status == SessionStatus::Archived {
            // Archived while the process was being forked, when there was none to end.
            if let Some(live) = state.live_session(&session.id) {
                stop_process(state, live);
            }
        }
        return Ok(record);
    }
    // Re-read rather than return the record we built: launching may have learned the agent's own
    // session id, and the stale copy has none.
    state.session_record(&session.id)
}

/// Refuses a session that [`open_session`] would refuse for what `request` asks, a hub session
/// included, before anything is launched or recorded: an unknown workspace, project or owner, an
/// agent that is not available or not added, an account of another agent, a disabled account or
/// one the last quota reading found not logged in, a model or effort the agent does not offer. For
/// a session whose opening waits on the user's answer, so that a request which could never be
/// carried out is refused to the asker rather than put to the user. Returns the agent the session
/// would be of.
pub async fn check_open(state: &Arc<AppState>, request: &OpenRequest) -> Result<AgentId> {
    Ok(check_open_with(state, request, AccountGate::SignedIn)
        .await?
        .agent)
}

/// [`check_open`], returning the account the session would open on.
pub(super) async fn check_opening_account(
    state: &Arc<AppState>,
    request: &OpenRequest,
) -> Result<Option<String>> {
    Ok(check_open_with(state, request, AccountGate::SignedIn)
        .await?
        .account_id)
}

/// The account a session the user opens from `request` would open on, refusing what resolving the
/// request refuses.
pub(crate) fn account_to_open(
    state: &Arc<AppState>,
    request: &OpenRequest,
) -> Result<Option<String>> {
    Ok(resolve_open_with(state, request, AccountGate::OwnOpen)?.account_id)
}

/// [`check_open`] for a handoff whose opening waits on the user's choice of account, which is not
/// refused for an account that is not logged in (the user can pick another; the refusal comes
/// at approval). Returns the account the session would open on.
pub async fn check_handoff_open_asking(
    state: &Arc<AppState>,
    request: &OpenRequest,
) -> Result<Option<String>> {
    Ok(check_open_with(state, request, AccountGate::DisabledOnly)
        .await?
        .account_id)
}

/// [`check_open`] for launch settings saved to be opened later (a scheduled task). What the state
/// of an account decides is a matter of the moment it is opened: settings that name no account are
/// never refused for one, and an account they name only when it is turned off or its sharing is
/// being changed. Returns the model and effort override as a session opened now would record them.
/// `other_agents` as [`resolve_open_trying`] takes it: the saved settings are for the agent the
/// opening starts from, so where that agent cannot be opened at all and another one can, they are
/// returned as they are, with only the switches checked.
pub(super) async fn check_saved_open(
    state: &Arc<AppState>,
    request: &OpenRequest,
    other_agents: bool,
) -> Result<CheckedOpen> {
    let gate = if request.account.is_some() {
        AccountGate::DisabledOnly
    } else {
        AccountGate::Unchecked
    };
    let resolved = resolve_open_trying(state, request, gate, other_agents)?;
    if resolved.agent != resolved.preferred {
        check_compatibility(resolved.preferred, &request.compatibility)?;
        return Ok(CheckedOpen {
            agent: resolved.agent,
            account_id: resolved.account_id,
            model: request.model.clone(),
            effort: request.effort.clone(),
        });
    }
    // Boxed so that a request handler's future, which holds this one inline, stays small.
    Box::pin(check_resolved_open(state, request, resolved)).await
}

/// What [`check_open_with`] settled for the session `request` would open.
pub(super) struct CheckedOpen {
    pub(super) agent: AgentId,
    pub(super) account_id: Option<String>,
    /// The model and effort override as the session would record them.
    pub(super) model: Option<Option<String>>,
    pub(super) effort: Option<Option<String>>,
}

/// The checks of [`check_open`], refusing the account's states that `gate` names.
async fn check_open_with(
    state: &Arc<AppState>,
    request: &OpenRequest,
    gate: AccountGate,
) -> Result<CheckedOpen> {
    let resolved = resolve_open_with(state, request, gate)?;
    Box::pin(check_resolved_open(state, request, resolved)).await
}

/// The checks of [`check_open`] that follow resolving `request`.
async fn check_resolved_open(
    state: &Arc<AppState>,
    request: &OpenRequest,
    resolved: ResolvedOpen,
) -> Result<CheckedOpen> {
    let ResolvedOpen {
        project,
        workspace,
        agent,
        account_id,
        ..
    } = resolved;
    check_compatibility(agent, &request.compatibility)?;
    let (model, effort) = check_launch_settings(
        state,
        agent,
        account_id.clone(),
        project.as_ref(),
        &workspace,
        request.model.clone(),
        request.effort.clone(),
        SettingsChecked::All,
    )
    .await?;
    Ok(CheckedOpen {
        agent,
        account_id,
        model,
        effort,
    })
}

#[cfg(test)]
mod tests;
