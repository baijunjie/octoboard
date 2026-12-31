//! Changing the model and effort of a session, restarting it where the agent cannot change them
//! in place.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use anyhow::Result;

use crate::agents::launch_settings::{
    apply_compatibility, check_compatibility, normalize_session_launch_setting,
};
use crate::env_shell;
use crate::messaging::texts;
use crate::protocol::{error_code, CodedError, Session, SessionStatus, TerminalAppearance};
use crate::session::term;
use crate::state::refusals::refuse_if_archived;
use crate::state::{session_archived, AppState};

use super::bindings::refuse_unless_still_askers;
use super::launch::{
    check_launch_settings, relaunch_session_with, session_scope, wait_until_down, LaunchEdit,
    SettingsChecked,
};
use super::restart::{self, came_up_under_claim, record_needs_shell_env};
use super::validate::field_required;

/// What [`set_session_model_with`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ModelChange {
    /// The session already had that model and effort as its own and `reapply` was not asked:
    /// nothing was written or restarted.
    Unchanged,
    /// The session had no process: the model and effort were recorded for its next resume, and
    /// what its records showed it running forgotten. Also when `reapply` repeats values an
    /// interrupted session already held.
    Recorded,
    /// The session's process was ended and relaunched with them, resuming its conversation.
    /// `continued` says whether it was sent the prompt to carry on with a turn the restart cut
    /// off or a usage limit had stopped.
    Restarted { continued: bool },
}

/// Changes the model and reasoning effort of a session that is not archived, as the user asks from
/// the window: see [`set_session_model_with`]. `model`, `effort` and `compatibility` are as
/// `open_session` takes them, each absent to keep what the session has; `reapply` is as in [`ModelAsker::User`].
pub async fn set_session_model(
    state: &Arc<AppState>,
    id: &str,
    model: Option<Option<String>>,
    effort: Option<Option<String>>,
    compatibility: BTreeMap<String, Option<bool>>,
    reapply: bool,
    terminal_appearance: Option<TerminalAppearance>,
) -> Result<ModelChange> {
    #[cfg(test)]
    let relauncher = state.model_launcher.lock().unwrap().clone();
    #[cfg(test)]
    let snapshot = if relauncher.is_some() {
        || Ok(crate::test_support::shell_env())
    } else {
        env_shell::launch_snapshot
    };
    #[cfg(test)]
    let launch = move |request| match relauncher {
        Some(start) => start(request),
        None => term::launch(request),
    };
    #[cfg(not(test))]
    let (snapshot, launch) = (env_shell::launch_snapshot, term::launch);
    set_session_model_with(
        state,
        id,
        LaunchEdit {
            model,
            effort,
            compatibility,
        },
        ModelAsker::User { reapply },
        terminal_appearance,
        snapshot,
        launch,
    )
    .await
}

/// The model, effort and compatibility switches `session` would have after a change giving
/// `model`, `effort` and `compatibility`, each absent keeping what it has, or `None` when it has
/// them already. Refused for an archived session and a switch its agent does not have.
fn changed_launch(
    session: &Session,
    model: &Option<Option<String>>,
    effort: &Option<Option<String>>,
    compatibility: &BTreeMap<String, Option<bool>>,
) -> Result<Option<LaunchValues>> {
    refuse_if_archived(session)?;
    let model = model.clone().or_else(|| session.model.clone());
    let effort = effort.clone().or_else(|| session.effort.clone());
    check_compatibility(session.agent, compatibility)?;
    let mut held = session.compatibility.clone();
    apply_compatibility(&mut held, compatibility);
    Ok(
        ((&model, &effort, &held) != (&session.model, &session.effort, &session.compatibility))
            .then_some((model, effort, held)),
    )
}

/// A session's model, effort and compatibility switches.
type LaunchValues = (
    Option<Option<String>>,
    Option<Option<String>>,
    BTreeMap<String, bool>,
);

/// The session the user's change of `id` by `edit` would restart, refused as the change would be
/// before it ends the process; `None` when it restarts nothing, a session without a process or
/// one that holds the values already.
pub(crate) async fn restarted_by_change(
    state: &Arc<AppState>,
    id: &str,
    edit: LaunchEdit,
) -> Result<Option<Session>> {
    if edit.model.is_none() && edit.effort.is_none() && edit.compatibility.is_empty() {
        return Ok(None);
    }
    let session = state.session_record(id)?;
    let model = normalize_session_launch_setting(edit.model);
    let effort = normalize_session_launch_setting(edit.effort);
    let Some((model, effort, _)) = changed_launch(&session, &model, &effort, &edit.compatibility)?
    else {
        return Ok(None);
    };
    if session.status.has_no_process() {
        return Ok(None);
    }
    state.refuse_if_claimed(id)?;
    check_restartable(state, &session, model, effort).await?;
    Ok(Some(session))
}

/// Refuses `model` and `effort` for `session`, as a change of its launch settings does before it
/// touches the process: a change of its account's sharing under way, or a value its agent does not
/// offer.
async fn check_restartable(
    state: &Arc<AppState>,
    session: &Session,
    model: Option<Option<String>>,
    effort: Option<Option<String>>,
) -> Result<()> {
    crate::accounts::shared_config::refuse_if_changing(state, session.account_id.as_deref())?;
    let (project, workspace) = session_scope(state, session)?;
    check_launch_settings(
        state,
        session.agent,
        session.account_id.clone(),
        project.as_ref(),
        &workspace,
        model,
        effort,
        SettingsChecked::Changed {
            model: &session.model,
            effort: &session.effort,
        },
    )
    .await?;
    Ok(())
}

/// Who asks [`set_session_model_with`] for a change.
#[derive(Clone, Copy)]
pub(crate) enum ModelAsker<'a> {
    /// The user, from the window, who owns nothing to check and can see what the session waits on.
    /// With `reapply`, values the session already holds are treated as a change: a session with a
    /// process is restarted on them and an interrupted one has them recorded again (see
    /// [`set_session_model_with`]). Only the user can ask for it, so an owner repeating values a
    /// session holds never cuts its turn.
    User { reapply: bool },
    /// The owner whose id this is, over MCP: the session must still be bound to it once the change
    /// holds its claim, and a session waiting for the user or dormant is refused
    /// (`session_waiting_for_user`), since the restart would end the prompt the user alone answers
    /// or the background-agents view they are in — except where its only wait is a usage-limit
    /// dialog, which the restart is free to end, as an automatic account switch does
    /// (`AppState::status_for_switch`).
    Owner(&'a str),
}

/// Changes the model and reasoning effort `edit` gives a session, which become its own choices,
/// checked as opening a session checks them against what its agent offers under its own account
/// (only the values that change).
/// One mechanism serves every agent, the account switch's without the move: a session with a
/// running process has the process ended the way archiving ends it (archiving nothing), the new
/// values recorded, and is relaunched on the same account resuming its conversation, as a resume
/// does. What the process started (a dev server, say) is carried over to the relaunch as for a
/// switch, and kept among the processes of the session's project when the restart fails after it
/// ended the process (see [`keep_what_a_failed_restart_carried`]). A turn the restart cut off, or
/// one a usage limit had stopped, is sent the prompt to continue as the relaunch's
/// instruction, as after a switch; otherwise the session comes back awaiting instructions. A
/// session waiting on a prompt of its agent's has that prompt ended with the process, unless an
/// owner asks (see [`ModelAsker::Owner`]).
///
/// Every client is shown a running session `starting` from the moment the change holds its claim,
/// before anything is checked that takes time, until it is over (`AppState::mark_model_change`),
/// and the model and effort the agent's records showed are forgotten once the process is down,
/// for what it records after the relaunch to replace them.
///
/// Values the session already has are answered [`ModelChange::Unchanged`] with nothing done,
/// before anything else can refuse them, except while another change of its model is under way,
/// which claims the session (`session_already_starting`), and except with `reapply` (of [`ModelAsker::User`]), which treats
/// them as a change whose values are the ones held: a session with a process is restarted as a
/// change restarts it, for a process the agent was switched inside to other values, and an
/// interrupted one has them recorded again. An interrupted session only has the values recorded,
/// for its next resume, and the model and effort its records showed forgotten, the way a restart
/// forgets them (the observation boundary is set from the records as they stand). Refused, with nothing changed: no value given
/// (`field_required`), an archived session (`session_archived`; reopening one with another model is
/// `resume_session`'s), one being launched, resumed, switched, handed off or otherwise claimed
/// (`session_already_starting`) or shown starting, a value the agent does not offer, and a change
/// of its account's sharing under way. Refused after the process was asked to end, with nothing
/// recorded: `model_change_did_not_stop`. Once the process is down, a relaunch the launch rules
/// refuse, or one whose process ends at once (`model_change_did_not_come_up`), leaves the session
/// interrupted with the model and effort it had.
///
/// The shell snapshot the default account is resolved from comes from `snapshot`, and the process
/// is started by `launch`: `env_shell::launch_snapshot` and `term::launch` outside the tests.
///
/// [`keep_what_a_failed_restart_carried`]: super::restart::keep_what_a_failed_restart_carried
pub(crate) async fn set_session_model_with(
    state: &Arc<AppState>,
    id: &str,
    edit: LaunchEdit,
    asker: ModelAsker<'_>,
    terminal_appearance: Option<TerminalAppearance>,
    snapshot: impl FnOnce() -> Result<HashMap<String, String>> + Send + 'static,
    launch: impl FnOnce(term::LaunchRequest) -> Result<term::Launch> + Send + 'static,
) -> Result<ModelChange> {
    if edit.model.is_none() && edit.effort.is_none() && edit.compatibility.is_empty() {
        return Err(field_required("model"));
    }
    let reapply = matches!(asker, ModelAsker::User { reapply: true });
    let compatibility = edit.compatibility;
    let (model, effort) = (
        normalize_session_launch_setting(edit.model),
        normalize_session_launch_setting(edit.effort),
    );
    let changed = |session: &Session| -> Result<Option<_>> {
        if let ModelAsker::Owner(owner) = asker {
            refuse_unless_still_askers(session, Some(owner))?;
        }
        changed_launch(session, &model, &effort, &compatibility)
    };
    if changed(&state.session_record(id)?)?.is_none() && !reapply && !state.is_changing_model(id) {
        return Ok(ModelChange::Unchanged);
    }
    // Held until this function returns, as a switch holds its own: nothing else launches,
    // resumes, switches or deletes the session while its process is down or being watched.
    // It watches the process it relaunches come up (`came_up_under_claim`).
    let claim = state.begin_switch(id)?.following();
    let before = state.session_record(id)?;
    // What the session would have; what it has already, which only `reapply` carries on with.
    let (model, effort, compatibility) = match changed(&before)? {
        Some(values) => values,
        None if reapply => (
            before.model.clone(),
            before.effort.clone(),
            before.compatibility.clone(),
        ),
        None => return Ok(ModelChange::Unchanged),
    };
    if state.status_for_model_change(&before) == SessionStatus::Starting {
        return Err(CodedError::raised(
            error_code::SESSION_ALREADY_STARTING,
            "this session is already being started",
            &[("session", id)],
        ));
    }
    refuse_if_owner_must_wait(state, asker, &before)?;
    // Shown restarting at once, as an account switch is shown switching once it has its claim, so
    // that no window shows the old status or offers another change while the checks run. A clean-up
    // run, which would not relaunch it, refuses first, so that it is never shown starting; the
    // admission below is asked again, and a change that only records the model passes this one.
    if !before.status.has_no_process() {
        state.admit_launch()?;
        state.mark_model_change(id);
    }
    check_restartable(state, &before, model.clone(), effort.clone()).await?;
    let current = state.session_record(id)?;
    if current.status == SessionStatus::Archived {
        return Err(session_archived(id));
    }
    if current.status.has_no_process() {
        // What the records showed the process running is forgotten with the same boundary a
        // restart sets, since the values recorded are the ones its next launch takes.
        let shell_env = if record_needs_shell_env(&current) {
            Some(env_shell::launch_env_from(tokio::task::spawn_blocking(snapshot).await?).vars)
        } else {
            None
        };
        let reading_state = state.clone();
        let boundary = tokio::task::spawn_blocking(move || {
            crate::records::collector::observed_boundary(&reading_state, &current, shell_env)
        })
        .await?;
        let boundary = serde_json::to_string(&boundary)?;
        if !state.store.set_session_launch_unless_archived(
            id,
            &model,
            &effort,
            &compatibility,
            Some(&boundary),
        )? {
            return Err(session_archived(id));
        }
        state.publish_session_by_id(id);
        return Ok(ModelChange::Recorded);
    }

    // The default account has no directory of its own: the snapshot resolves it for the record
    // read below and for the relaunch, which must agree; never refused for want of a snapshot, the
    // relaunch telling a fallback.
    let shell_env = if record_needs_shell_env(&current) {
        Some(env_shell::launch_env_from(
            tokio::task::spawn_blocking(snapshot).await?,
        ))
    } else {
        None
    };
    let current = state.session_record(id)?;
    if current.status == SessionStatus::Archived {
        return Err(session_archived(id));
    }
    // A prompt may have come up while the snapshot was taken.
    refuse_if_owner_must_wait(state, asker, &current)?;
    // Admitted past the handover barrier before anything commits the session to the restart, and
    // held through it: a planned stop raised first refuses the change, leaving a waiting quota
    // recovery and the shown status alone, and one raised later waits for it. A clean-up run, which
    // would not relaunch the session, refuses here too, before its process is ended; a change
    // that only records the model, above, it takes.
    state.admit_launch()?;
    let admission = state.admit_change()?;
    let daemon = state.admit_job()?;
    let state = &*daemon;
    // Committed to the restart from here: a quota recovery waiting to resume the session would
    // only be cut off by it.
    state.cancel_recoveries(id);
    state.mark_model_change(id);
    // Borrowed by the restart below, so that it stays held until the restart is over.
    let claim_held = &claim;
    // From the process being down, a failure that follows is the restart's, whatever it was.
    let restarted = restart::run_admitted(
        &daemon,
        admission,
        id,
        |err| {
            if err
                .downcast_ref::<CodedError>()
                .is_some_and(|coded| coded.code == error_code::SESSION_DID_NOT_STOP)
            {
                CodedError::raised(
                    error_code::MODEL_CHANGE_DID_NOT_STOP,
                    "the session's process did not end in time, so its model was not changed",
                    &[("session", id)],
                )
            } else {
                err
            }
        },
        |ended_a_process, ended_trees| async move {
            // Archiving it meanwhile is the user's later word on the matter. Hooks may also have
            // learned the conversation's identity while validation or the shell snapshot was
            // pending.
            let stopped = state.session_record(id)?;
            if stopped.status == SessionStatus::Archived {
                return Err(session_archived(id));
            }
            let reading_state = state.clone();
            let shell = shell_env.as_ref().map(|env| env.vars.clone());
            let (carry_on, boundary) = tokio::task::spawn_blocking(move || {
                let boundary = crate::records::collector::observed_boundary(
                    &reading_state,
                    &stopped,
                    shell.clone(),
                );
                let carry_on =
                    restart::carry_on_in_place(&stopped, shell.as_ref(), ended_a_process);
                (carry_on, boundary)
            })
            .await?;

            let ended = texts::processes_ended_by_restart(&ended_trees);
            let boundary = serde_json::to_string(&boundary)?;
            if !state.store.set_session_launch_unless_archived(
                id,
                &model,
                &effort,
                &compatibility,
                Some(&boundary),
            )? {
                return Err(session_archived(id));
            }
            state.publish_session_by_id(id);
            if let Err(err) = relaunch_session_with(
                state,
                claim_held,
                id,
                carry_on
                    .then(|| texts::continue_prompt(ended.as_deref()))
                    .as_deref(),
                false,
                shell_env,
                terminal_appearance,
                launch,
            )
            .await
            {
                restart::put_back_launch_overrides(state, &before);
                return Err(err);
            }
            if !came_up_under_claim(state, claim_held, id).await {
                // Once the exit watcher has recorded it interrupted, so the record put back is the
                // one every client is left with.
                if let Err(err) = wait_until_down(state, id).await {
                    tracing::warn!(
                        session = %id,
                        %err,
                        "the relaunched process was not recorded as ended"
                    );
                }
                restart::put_back_launch_overrides(state, &before);
                return Err(CodedError::raised(
                    error_code::MODEL_CHANGE_DID_NOT_COME_UP,
                    "the session ended as soon as it was relaunched with the new model, so it \
                     keeps the model and effort it had",
                    &[("session", id)],
                ));
            }
            Ok((carry_on, ended.filter(|_| !carry_on)))
        },
    )
    .await
    .map_err(|failed| failed.error)?;
    // Written once the claim is let go: the write can block for seconds (an idle Claude Code
    // session's send wait), which would keep the claim held and delay the request's answer.
    drop(claim);
    let (continued, ended) = restarted;
    if let Some(ended) = ended {
        restart::tell_what_a_restart_ended(state, id, ended).await;
    }
    Ok(ModelChange::Restarted { continued })
}

/// Refuses a change of the model of `session` an owner asked for while the session waits for the
/// user, beyond a usage-limit dialog, which the restart is free to end, or shows a view of its
/// background agents, which the restart would end all the same (see [`ModelAsker::Owner`]).
fn refuse_if_owner_must_wait(
    state: &AppState,
    asker: ModelAsker<'_>,
    session: &Session,
) -> Result<()> {
    if !matches!(asker, ModelAsker::Owner(_)) {
        return Ok(());
    }
    let message = match state.status_for_model_change(session) {
        SessionStatus::WaitingUser => {
            "this session is waiting for the user, who alone can answer what it is showing; \
             restarting it would end that prompt"
        }
        SessionStatus::Dormant => {
            "the user is in this session's background-agents view; restarting it would close it"
        }
        _ => return Ok(()),
    };
    Err(CodedError::raised(
        error_code::SESSION_WAITING_FOR_USER,
        message,
        &[("session", &session.id)],
    ))
}

#[cfg(test)]
mod tests;
