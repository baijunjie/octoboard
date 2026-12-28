//! Let a superseded holder drain even when a session stays at its prompt indefinitely.

use std::sync::Arc;
use std::time::Duration;

use tokio::sync::Semaphore;
use tokio::time::Instant;

use crate::protocol::{Session, SessionStatus};
use crate::records::{self, resumability::resumable_agent_session_id, Resumability};
use crate::session::LiveSession;
use crate::state::AppState;

// The sessions of one upgrade reach their first record and process scans together.
static SLOTS: Semaphore = Semaphore::const_new(crate::blocking_pass::BLOCKING_WIDTH);

const IDLE: Duration = Duration::from_secs(30 * 60);
const SAMPLE: Duration = Duration::from_secs(60);

/// Input and a whole turn can come and go between two looks at an idle session.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Activity {
    changed: i64,
    writes: u64,
    turns: u64,
}

#[derive(Default)]
struct Watch {
    since: Option<(Activity, Instant)>,
}

pub(super) fn watch(state: &Arc<AppState>, live: &Arc<LiveSession>) {
    let (state, live) = (Arc::downgrade(state), Arc::downgrade(live));
    tokio::spawn(async move {
        let mut watch = Watch::default();
        loop {
            let Ok(slot) = SLOTS.acquire().await else {
                return;
            };
            let (Some(state), Some(live)) = (state.upgrade(), live.upgrade()) else {
                return;
            };
            if state.stop_asked() || !state.is_current(&live) {
                return;
            }
            let Ok(Some(next)) = tokio::task::spawn_blocking(move || {
                let _slot = slot;
                let ended = watch.check(&state, &live, Instant::now());
                (!ended).then_some(watch)
            })
            .await
            else {
                return;
            };
            watch = next;
            tokio::time::sleep(SAMPLE).await;
        }
    });
}

fn idle_locked(state: &AppState, live: &Arc<LiveSession>) -> Option<(Session, Activity)> {
    let id = &live.id;
    let session = state.session_record(id).ok()?;
    let activity = Activity {
        changed: session.status_changed_at,
        writes: live.input_writes_locked(),
        turns: state.turn_opened(id),
    };
    if !state.is_current(live)
        || session.locked
        || live.holder_unlinked()
        || live.has_interactive_client()
        || !state.is_idle_with(&session, live)
        || state.shown_status(&session) != SessionStatus::Idle
        || !live.turn_reading().at_idle_prompt()
        || state.turn_is_open(id)
        || state.tool_call_activity(id).open
        || state.session_requests.is_waiting_for(id)
        || state.store.pending_question_set_of(id).ok()?.is_some()
        || state.outbox.len(id) != 0
        || !live.prompt_clear_for_exit()
    {
        return None;
    }
    Some((session, activity))
}

impl Watch {
    fn check(&mut self, state: &Arc<AppState>, live: &Arc<LiveSession>, now: Instant) -> bool {
        let previous = self.since.take();
        let sample = {
            let _input = live.lock_input();
            idle_locked(state, live)
        };
        let Some((session, activity)) = sample else {
            return false;
        };
        let since = previous
            .filter(|(last, _)| *last == activity)
            .map_or(now, |(_, at)| at);
        if now.duration_since(since) < IDLE {
            self.since = Some((activity, since));
            return false;
        }

        // Reading the agent's records can stall. Claim only after it, then check for work
        // transferred to this launch under the same claim and for input under the PTY gate.
        let Some(conversation) = resumable_agent_session_id(&session) else {
            return false;
        };
        let locator = records::Locator::default()
            .with_store(&state.store)
            .with_witnesses(&state.record_witnesses);
        if records::resumability(&locator, &session) != Resumability::Resumable {
            return false;
        }
        let Ok(_admission) = state.admit_change() else {
            return false;
        };
        let Ok(_claim) = state.begin_switch(&live.id) else {
            return false;
        };
        if !state.is_current(live)
            || !state.process_ledger.launch_clear_for_exit(&live.launch_id)
            || state
                .has_live_sessions_where(|child| child.bound_to.as_ref() == Some(&live.id))
                .unwrap_or(true)
        {
            return false;
        }
        live.end_if_idle(|| {
            !state.stop_asked()
                && idle_locked(state, live).is_some_and(|(current, stamp)| {
                    stamp == activity
                        && current.account_id == session.account_id
                        && current.config_dir == session.config_dir
                        && resumable_agent_session_id(&current).as_ref() == Some(&conversation)
                })
        })
    }
}

#[cfg(test)]
mod tests;
