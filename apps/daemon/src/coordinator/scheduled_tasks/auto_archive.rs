//! Archiving the session a run started once its first turn has ended, for a task whose
//! automatic-archiving switch was on at the run. The watch is one task per session, ended with the
//! decision; it holds the state weakly and lives only in memory, so a daemon restart forgets it
//! and the session is left for the user.
//!
//! What counts as the end of the first turn is read from the generic session state and never from
//! the agent: a turn of the session has ended ([`AppState::turn_ends`]), and the status a client is
//! shown is at the prompt, not waiting on the user. A turn that ended abnormally (the usage limit
//! included: it leaves the session paused), leaves a usage-limit dialog up or leaves questions
//! (`ask_questions`) waiting for the user's answers is not archived, and neither is a later turn,
//! since the first end settles the watch either way.

use std::sync::Arc;

use tokio::sync::broadcast::error::RecvError;

use crate::branch_cleanup;
use crate::protocol::{Event, SessionStatus};
use crate::state::AppState;

use super::super::lifecycle::{archive_finished, Finish, Finished};

/// What the session's state says the watch does next.
#[derive(Debug, PartialEq)]
enum Verdict {
    /// The first turn has not ended, or the session is not at its prompt yet.
    Wait,
    /// Nothing is archived, now or later.
    Leave,
    /// The first turn ended at the prompt: archive.
    Archive,
}

/// Watches the session `id`, just started by a run of a task with the switch on and reporting to
/// no owner, and archives it when its first turn ends. The events are subscribed to before the
/// first look, so an end that has already happened is judged and none is missed in between.
pub(super) fn watch_first_turn(state: &Arc<AppState>, id: &str) {
    let mut events = state.subscribe();
    let weak = Arc::downgrade(state);
    let id = id.to_string();
    tokio::spawn(async move {
        loop {
            {
                let Some(state) = weak.upgrade() else { return };
                if state.stop_asked() {
                    return;
                }
                match judge(&state, &id) {
                    Verdict::Wait => {}
                    Verdict::Leave => return,
                    Verdict::Archive => {
                        archive(&state, &id);
                        return;
                    }
                }
            }
            // A lagged receiver missed events, which the next look at the state makes up for.
            loop {
                match events.recv().await {
                    Ok(Event::SessionUpserted { session }) if session.id == id => break,
                    // Deleted: the watch has nothing left to archive.
                    Ok(Event::SessionDeleted { session }) if session == id => return,
                    Ok(_) => {}
                    Err(RecvError::Lagged(_)) => break,
                    Err(RecvError::Closed) => return,
                }
            }
        }
    });
}

/// What the state of session `id` says now.
fn judge(state: &Arc<AppState>, id: &str) -> Verdict {
    let Ok(session) = state.session_record(id) else {
        return Verdict::Leave;
    };
    if session.status.has_no_process() {
        return Verdict::Leave;
    }
    if state.turn_ends(id) == 0 {
        return Verdict::Wait;
    }
    match state.shown_status(&session) {
        SessionStatus::Idle if session.paused => Verdict::Leave,
        // Questions waiting for the user's answers are left for them, as a paused turn is.
        SessionStatus::Idle if state.pending_question_set_id(id).is_some() => Verdict::Leave,
        SessionStatus::Idle => Verdict::Archive,
        // A prompt or a question: the turn's end is the one that follows the answer. A usage-limit
        // dialog is also shown as waiting, over a turn that has ended.
        SessionStatus::WaitingUser if state.status_for_switch(&session) == SessionStatus::Idle => {
            Verdict::Leave
        }
        _ => Verdict::Wait,
    }
}

/// Archives the session as a finished one is: refused, and left as it is, for a lock or a session
/// bound to it that is not archived. Its branches are removed once its process has ended, as far
/// as they can be without forcing.
fn archive(state: &Arc<AppState>, id: &str) {
    let admission = match state.admit_change() {
        Ok(admission) => admission,
        Err(err) => {
            tracing::info!(session = %id, %err, "automatic archiving waited out by a stop");
            return;
        }
    };
    match archive_finished(state, &admission, id, Finished::Direct) {
        Ok(Finish::Archived(archived)) => {
            branch_cleanup::remove::remove_in_background(state, archived, state.track_change());
        }
        Ok(Finish::AlreadyArchived) => {}
        Ok(Finish::Refused(_)) => {
            tracing::info!(session = %id, "a session whose first turn ended was left unarchived");
        }
        Err(err) => {
            tracing::warn!(session = %id, %err, "archiving a session whose first turn ended failed");
        }
    }
}
